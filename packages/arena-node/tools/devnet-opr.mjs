#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PAID ORANGE PILL RUN ROUND ON THE DEVNET (kanban #3899, from the 2.0 release check #3896). Orange Pill Run is its own service
// (packages/orange-pill-run/server/opr-server.mjs), not a seat's game: its entry invoices come from one lnd (OPR_LNCLI, OPR_LND,
// OPR_LN_NETWORK), its rounds are posted on chain (OPR_BITCOIN_CLI, OPR_WALLET) and its payouts were admin payout lists. This tool runs the
// whole path of one paid round against a devnet that tools/devnet.mjs started (`up`, then `liquidity` for the lnd B -> lnd A channel):
//
//   1. the devnet's chain and lnds answer, on regtest only (anything else is refused before a process starts)
//   2. a wallet of the service's own on the devnet's bitcoind (OPR_WALLET), funded from the devnet wallet
//   3. opr-server.mjs started on 127.0.0.1 (base + 60), OPR_LND = lnd A, OPR_LN_NETWORK=regtest, OPR_ENTRY_SATS > 0, its own sqlite file,
//      a fresh admin code known only to this process (its sha256 is handed to the service, the code itself is never written or printed)
//   4. POST /admin/test-round (10 min, a past chart day), blocks mined until its ARNO post confirms and the round opens
//   5. a player signs in (NIP-98, a fresh key) and opens an attempt: POST /attempt -> the entry invoice of lnd A
//   6. lnd B pays it (lncli payinvoice over the devnet's B -> A channel)
//   7. POST /attempt/check -> started and paid
//   8. a sim-valid run: the bot of src/sim plays the level the attempt names, and the run is sent no sooner than its game time
//      (POST /submit); the service's score must be the replay's
//   9. the round is waited to its end; GET /admin/rounds names it closed, GET /board ranks the run, lnd A holds the settled entry
//  10. the payout: GET /admin/lists, GET /admin/payable, POST /admin/list. On 2.0 the service pays nothing (kanban #3927, "no prize any more"):
//      no list is written and POST /admin/list answers 410 - the tool reports that as the payout's state instead of inventing a payment
//  11. the service is stopped (its own process group, by the pid this tool started), the devnet is left as it was
//
//   DEVNET_DIR=... DEVNET_BASE_PORT=... BITCOIN_BIN=... LND_BIN=... node packages/arena-node/tools/devnet-opr.mjs [run]
//
// Settings: OPR_ENTRY_SATS (default 1000), OPR_CHART_DAY (default the UTC day before yesterday; the service reads its 48 candles from the
// public price sources, read only), OPR_TEST_MINUTES (10, the service's least), DEVNET_OPR_PORT (default base + 60), DEVNET_OPR_KEEP=1 (leave
// the service running at the end; its pid is in DEVNET_DIR/opr/opr.pid). Each step prints one JSON line; the last is the report.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, openSync, chmodSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import { createConnection } from 'node:net';
import { schnorr } from '@noble/curves/secp256k1.js';
import { eventId } from '../src/nostr-relay.js';
import { devnetPorts, forbiddenWhy } from './devnet-plan.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OPR_PKG = resolve(HERE, '..', '..', 'orange-pill-run');
export const OPR_SERVER = join(OPR_PKG, 'server', 'opr-server.mjs');
export const OPR_PORT_OFFSET = 60;
/** Ports the service must never take: the live seat, the live round service's default, and what devnet-plan forbids. */
const NEVER = new Set([8570, 18877, 8080, 18789]);
const sha = (x) => createHash('sha256').update(x).digest('hex');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

/** A NIP-98 sign-in (kind 27235) of `kp` for one request, as the page's feedback sign-in makes it. */
export function nip98(kp, { url, method, body = '' }) {
  const tags = [['u', url], ['method', method]];
  if (method === 'POST') tags.push(['payload', sha(body)]);
  const e = { pubkey: kp.pk, created_at: Math.floor(Date.now() / 1000), kind: 27235, tags, content: '' };
  e.id = eventId(e);
  e.sig = Buffer.from(schnorr.sign(Buffer.from(e.id, 'hex'), kp.sk)).toString('hex');
  return `Nostr ${Buffer.from(JSON.stringify(e)).toString('base64')}`;
}
export function newPlayer() { const sk = randomBytes(32); return { sk, pk: Buffer.from(schnorr.getPublicKey(sk)).toString('hex') }; }

/**
 * THE RUN THE BOT PLAYS on the level an attempt names (src/sim: buildLevel, recordLog, botInput, runLog - the code the page and the service
 * run). Every bot config is tried; a finished run wins over an unfinished one, then the shorter (the run must last its game time before it is
 * sent). Answers { log, want: runLog's score, config }.
 */
export async function botRun(level) {
  const sim = await import(join(OPR_PKG, 'src', 'sim', 'index.js'));
  const L = sim.buildLevel(level.candles, level.seed, level.gameVersion);
  let best = null;
  for (const [i, cfg] of sim.BOT_CONFIGS.entries()) {
    const { log } = sim.recordLog(L, (w) => sim.botInput(w, { ...cfg }));
    const want = sim.runLog(L, log);
    const better = !best || (want.finished && !best.want.finished) || (want.finished === best.want.finished && want.steps < best.want.steps);
    if (better) best = { log, want, config: i };
  }
  return best;
}

/** Where the devnet's parts are: the same DEVNET_DIR, DEVNET_BASE_PORT, BITCOIN_BIN and LND_BIN devnet.mjs reads. */
export function devnetOf(env = process.env) {
  const dir = resolve(env.DEVNET_DIR || 'devnet-data');
  const plan = devnetPorts(Number(env.DEVNET_BASE_PORT || 24000));
  const onPath = (bin) => (env.PATH || '').split(':').find((d) => d && existsSync(join(d, bin))) || null;
  const btc = env.BITCOIN_BIN || onPath('bitcoind');
  const lnd = env.LND_BIN || onPath('lnd');
  return {
    dir, plan, oprPort: Number(env.DEVNET_OPR_PORT || plan.base + OPR_PORT_OFFSET),
    bitcoinCli: btc ? join(btc, 'bitcoin-cli') : null,
    btcArgs: ['-regtest', `-datadir=${join(dir, 'btc')}`, `-rpcport=${plan.rpc}`],
    lncli: lnd ? join(lnd, 'lncli') : null,
    lnd: { a: { dir: join(dir, 'lnd-a'), rpc: `127.0.0.1:${plan.lnd.a.rpc}` }, b: { dir: join(dir, 'lnd-b'), rpc: `127.0.0.1:${plan.lnd.b.rpc}` } },
    devnetWallet: 'devnet',
  };
}

/** Whether a devnet with a chain and both lnds is there to run against (the node:test's skip). Never starts anything. */
export function devnetReady(env = process.env) {
  let d;
  try { d = devnetOf(env); } catch (e) { return { ok: false, why: e.message }; }
  if (!d.bitcoinCli || !existsSync(d.bitcoinCli)) return { ok: false, why: 'no bitcoin-cli (BITCOIN_BIN)' };
  if (!d.lncli || !existsSync(d.lncli)) return { ok: false, why: 'no lncli (LND_BIN)' };
  for (const p of ['bitcoind', 'lnd-a', 'lnd-b']) if (!existsSync(join(d.dir, 'pids', `${p}.pid`))) return { ok: false, why: `no ${p} of a devnet in ${d.dir} (devnet.mjs up)` };
  return { ok: true, devnet: d };
}

const portFree = (port) => new Promise((res) => { const s = createConnection({ port, host: '127.0.0.1' });
  s.once('connect', () => { s.destroy(); res(false); }); s.once('error', () => res(true)); });

/**
 * ONE PAID ROUND, END TO END. `d` is devnetOf(); the hooks are for the node:test: nodeArgs (extra node flags for the service, e.g. a stand-in
 * fetch), untilEnd(endMs) (how the round's end is waited for: on a devnet the real 10 minutes), say (each step's line). Answers the report;
 * never throws past the service's stop - a failed step is the report's `stoppedAt` with the service's last log lines.
 */
export async function runPaidOpr(d, { entrySats = 1000, chartDay = dayOf(Date.now() - 2 * 86400000), minutes = 10, keep = false, nodeArgs = [], extraEnv = {},
  untilEnd = null, say = () => {}, tickMs = 1000 } = {}) {
  const report = { ok: false, steps: {}, stoppedAt: null, why: null };
  const step = (name, o) => { report.steps[name] = o; say({ step: name, ...o }); };
  const oprDir = join(d.dir, 'opr');
  let child = null;
  const logFile = join(oprDir, 'opr.log');
  const logTail = () => { try { return readFileSync(logFile, 'utf8').trim().split('\n').slice(-12); } catch { return []; } };
  const fail = (name, why) => { const e = new Error(why); e.step = name; throw e; };
  // ---- the devnet's chain and lnds, regtest only ----
  const cli = (wallet, ...a) => execFileSync(d.bitcoinCli, [...d.btcArgs, ...(wallet ? [`-rpcwallet=${wallet}`] : []), ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 }).trim();
  const lnRaw = (x, ...a) => { const r = spawnSync(d.lncli, [`--lnddir=${d.lnd[x].dir}`, `--rpcserver=${d.lnd[x].rpc}`, '--network=regtest', ...a], { encoding: 'utf8', timeout: 120000 });
    if (r.status !== 0) throw new Error(`lncli ${x} ${a[0]}: ${String(r.stderr || r.stdout).trim().slice(-200)}`); return String(r.stdout); };
  const lncli = (x, ...a) => JSON.parse(lnRaw(x, ...a));
  const mine = (n = 1) => cli(d.devnetWallet, 'generatetoaddress', String(n), cli(d.devnetWallet, 'getnewaddress'));
  const base = `http://127.0.0.1:${d.oprPort}/api/opr`;
  const adminCode = randomBytes(24).toString('hex');   // this process only: never written, printed or handed to a child
  const http = async (method, path, { body = null, player = null, admin = false } = {}) => {
    const raw = body == null ? '' : JSON.stringify(body);
    const headers = { 'content-type': 'application/json' };
    if (player) headers.authorization = nip98(player, { url: base + path.replace(/\?.*$/, ''), method, body: raw });
    if (admin) headers['x-arena-admin'] = adminCode;
    const r = await fetch(base + path, { method, headers, body: method === 'POST' ? raw : undefined, signal: AbortSignal.timeout(30000) });
    let j = null; try { j = await r.json(); } catch { j = null; }
    return { code: r.status, body: j };
  };
  try {
    // 1. the devnet
    let info;
    try { info = JSON.parse(cli(null, 'getblockchaininfo')); } catch (e) { fail('devnet', `the devnet's bitcoind does not answer: ${e.message.slice(0, 200)}`); }
    if (info.chain !== 'regtest') fail('devnet', `the chain is ${info.chain}, not regtest: refused`);
    const net = {};
    for (const x of ['a', 'b']) {
      let g; try { g = lncli(x, 'getinfo'); } catch (e) { fail('devnet', `lnd ${x} does not answer: ${e.message}`); }
      const n = (g.chains && g.chains[0] && g.chains[0].network) || null;
      if (n !== 'regtest') fail('devnet', `lnd ${x} is on ${n}, not regtest: refused`);
      net[x] = g.identity_pubkey;
    }
    const chans = lncli('b', 'listchannels').channels || [];
    if (!chans.some((c) => c.remote_pubkey === net.a && c.active)) fail('devnet', 'lnd B has no active channel to lnd A: run devnet.mjs liquidity first');
    if (NEVER.has(d.oprPort) || forbiddenWhy(d.oprPort) || d.oprPort < 1024 || d.oprPort > 32767) fail('devnet', `port ${d.oprPort} is not one the service may take`);
    if (!(await portFree(d.oprPort))) fail('devnet', `port ${d.oprPort} is taken already`);
    step('devnet', { ok: true, chain: info.chain, height: info.blocks, lndA: net.a.slice(0, 16), lndB: net.b.slice(0, 16), channelsBA: chans.length });

    // 2. the service's own wallet
    const wallet = 'arena-opr-devnet';
    const wallets = JSON.parse(cli(null, 'listwallets'));
    if (!wallets.includes(wallet)) { try { cli(null, 'loadwallet', wallet); } catch { cli(null, 'createwallet', wallet); } }
    let funded = Number(cli(wallet, 'getbalance'));
    if (funded < 0.01) { cli(d.devnetWallet, 'sendtoaddress', cli(wallet, 'getnewaddress'), '0.1'); mine(1); funded = Number(cli(wallet, 'getbalance')); }
    if (!(funded > 0)) fail('wallet', 'the service wallet holds nothing after funding');
    step('wallet', { ok: true, wallet, btc: funded });

    // 3. the service
    mkdirSync(oprDir, { recursive: true });
    const cliWrap = join(oprDir, 'bitcoin-cli');   // the devnet's bitcoind is reached by its own -datadir and -rpcport: the wrapper adds them
    writeFileSync(cliWrap, `#!/bin/sh\nexec ${JSON.stringify(d.bitcoinCli)} ${d.btcArgs.map((a) => JSON.stringify(a)).join(' ')} "$@"\n`);
    chmodSync(cliWrap, 0o755);
    const db = join(oprDir, `opr-${Date.now()}.db`);
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, TZ: 'UTC', ...extraEnv,
      OPR_PORT: String(d.oprPort), OPR_DB: db, OPR_ADMIN_SHA256: sha(adminCode), OPR_PUBLIC_BASES: base,
      OPR_ENTRY_SATS: String(entrySats), OPR_LNCLI: d.lncli, OPR_LND: `${d.lnd.a.dir}|${d.lnd.a.rpc}`, OPR_LN_NETWORK: 'regtest',
      OPR_BITCOIN_CLI: cliWrap, OPR_WALLET: wallet, OPR_CONFIRMATIONS: '1', OPR_FEE_RATE: '2',
      OPR_DAILY: 'off', OPR_SHOW_TEST: 'on', OPR_ALERTS: 'off', OPR_TICK_MS: String(tickMs) };
    const out = openSync(logFile, 'a');
    child = spawn(process.execPath, [...nodeArgs, OPR_SERVER], { cwd: OPR_PKG, env, detached: true, stdio: ['ignore', out, out] });
    child.unref();
    writeFileSync(join(oprDir, 'opr.pid'), JSON.stringify({ name: 'opr', pid: child.pid, pgid: child.pid, started: new Date().toISOString(), port: d.oprPort }) + '\n');
    for (let i = 0; ; i++) {
      try { const r = await http('GET', '/rounds'); if (r.code === 200) break; } catch { /* not yet */ }
      if (child.exitCode != null) fail('service', `opr-server exited (${child.exitCode})`);
      if (i > 60) fail('service', 'opr-server did not answer in 30 s');
      await wait(500);
    }
    step('service', { ok: true, pid: child.pid, port: d.oprPort, entrySats, lnd: 'a', network: 'regtest' });

    // 4. the test round, posted and open
    const made = await http('POST', '/admin/test-round', { admin: true, body: { minutes, chartDay, maxAttempts: 3, by: 'devnet-opr' } });
    if (made.code !== 200 || !made.body.ok) fail('round', `POST /admin/test-round ${made.code}: ${made.body && made.body.why}`);
    const roundId = made.body.round.id;
    let round = null, postTxid = null;
    for (let i = 0; ; i++) {
      const r = (await http('GET', '/admin/rounds', { admin: true })).body.rounds.find((x) => x.id === roundId);
      postTxid = r && r.post ? r.post.txid : null;
      if (r && r.state === 'ready' && r.phase === 'open') { round = r; break; }
      if (postTxid) mine(1);
      if (i > 120) fail('round', `the round did not open in 2 min (${r ? `${r.state}${r.postWhy ? `: ${r.postWhy}` : ''}` : 'gone'})`);
      await wait(1000);
    }
    let postHex = null;
    try { const tx = JSON.parse(cli(null, 'getrawtransaction', postTxid, 'true')); const o = tx.vout.find((v) => v.scriptPubKey.type === 'nulldata'); postHex = o ? o.scriptPubKey.hex : null; } catch { /* read below */ }
    step('round', { ok: true, round: roundId, chartDay, entrySats: round.entrySats, free: round.free, postTxid, postHeight: round.post.height, levelHash: round.levelHash, endMs: round.endMs, postScript: postHex });
    if (round.free || round.entrySats !== entrySats) fail('round', `the round is not paid at ${entrySats} sat (entrySats ${round.entrySats})`);

    // 5. sign in and open an attempt
    const player = newPlayer();
    const me = await http('GET', `/me?round=${roundId}`, { player });
    if (me.code !== 200) fail('signin', `GET /me ${me.code}: ${me.body && me.body.why}`);
    const att = await http('POST', '/attempt', { player, body: { round: roundId } });
    if (att.code !== 200 || !att.body.ok) fail('attempt', `POST /attempt ${att.code}: ${att.body && att.body.why}`);
    step('attempt', { ok: true, player: player.pk.slice(0, 16), attempt: att.body.attempt, state: att.body.state, sats: att.body.sats, invoice: String(att.body.invoice).slice(0, 24) });

    // 6. lnd B pays the entry
    const t6 = Date.now();
    // payinvoice --json prints one JSON object per payment update (lnd 0.17+); the payment stands when one of them says SUCCEEDED
    let paid; try { paid = lnRaw('b', 'payinvoice', '--force', '--json', att.body.invoice); } catch (e) { fail('pay', e.message); }
    if (!/"status":\s*"SUCCEEDED"/.test(paid)) fail('pay', `lnd B's payment did not succeed: ${paid.trim().slice(-200)}`);
    step('pay', { ok: true, from: 'lnd b', ms: Date.now() - t6 });

    // 7. the service reads it settled
    let chk = null;
    for (let i = 0; i < 20; i++) {
      chk = await http('POST', '/attempt/check', { player, body: { attempt: att.body.attempt } });
      if (chk.code === 200 && chk.body.state === 'started' && chk.body.paid) break;
      await wait(500);
    }
    if (!(chk.code === 200 && chk.body.state === 'started' && chk.body.paid)) fail('check', `POST /attempt/check: ${JSON.stringify(chk.body).slice(0, 200)}`);
    step('check', { ok: true, state: chk.body.state, paid: chk.body.paid, deadlineMs: chk.body.deadlineMs });

    // 8. a sim-valid run, sent after its game time
    const run = await botRun(chk.body.level);
    const sendAt = chk.body.startedMs + Math.ceil((run.want.steps / 60) * 1000) + 1500;
    if (sendAt > Date.now()) await wait(sendAt - Date.now());
    const sub = await http('POST', '/submit', { player, body: { round: roundId, attempt: att.body.attempt, token: chk.body.token, log: run.log } });
    if (sub.code !== 200 || !sub.body.ok) fail('submit', `POST /submit ${sub.code}: ${sub.body && sub.body.why}`);
    if (!sub.body.score || sub.body.score.total !== run.want.total) fail('submit', `the service scored ${sub.body.score && sub.body.score.total}, the replay ${run.want.total}`);
    step('submit', { ok: true, score: sub.body.score.total, steps: run.want.steps, finished: run.want.finished, bot: run.config, paid: sub.body.paid !== false, state: sub.body.state || 'scored' });

    // 9. the round's end
    if (untilEnd) await untilEnd(round.endMs);
    else { const left = round.endMs - Date.now(); say({ step: 'waiting', untilEnd: new Date(round.endMs).toISOString(), seconds: Math.ceil(left / 1000) }); if (left > 0) await wait(left); }
    let ended = null;
    for (let i = 0; i < 60; i++) {
      ended = (await http('GET', '/admin/rounds', { admin: true })).body.rounds.find((x) => x.id === roundId);
      if (ended && ['closed', 'listed'].includes(ended.state)) break;
      await wait(1000);
    }
    if (!ended || !['closed', 'listed'].includes(ended.state)) fail('end', `the round did not close (${ended && ended.state})`);
    const board = (await http('GET', `/board?round=${roundId}`)).body;
    const rows = (board && (board.board || board.rows)) || [];
    const invoices = (lncli('a', 'listinvoices', '--max_invoices=200').invoices || []).filter((v) => String(v.memo || '').includes(`${roundId} entry`));
    const settled = invoices.filter((v) => v.state === 'SETTLED').reduce((a, v) => a + Number(v.amt_paid_sat || 0), 0);
    step('end', { ok: true, state: ended.state, potSats: ended.potSats, boardRows: rows.length, best: ended.best, entrySettledAtLndA: settled });
    if (settled < entrySats) fail('end', `lnd A holds ${settled} sat of the round's entries, not ${entrySats}`);
    if (ended.potSats !== entrySats) fail('end', `the pot is ${ended.potSats}, not the one entry ${entrySats}`);

    // 10. the payout
    const lists = await http('GET', `/admin/lists?round=${roundId}`, { admin: true });
    const payable = await http('GET', '/admin/payable', { admin: true });
    const decide = await http('POST', '/admin/list', { admin: true, body: { round: roundId, kind: 'pot', decision: 'approve' } });
    const listed = lists.body && Array.isArray(lists.body.lists) ? lists.body.lists.length : null;
    const payRows = payable.body && Array.isArray(payable.body.lists) ? payable.body.lists.filter((l) => l.round === roundId) : [];
    const payout = { lists: listed, payable: payRows.length, adminList: decide.code, why: decide.body && decide.body.why };
    if (decide.code === 410 && !payRows.length) step('payout', { ok: true, paid: false, ...payout, note: 'the 2.0 service pays no Orange Pill Run prize (kanban #3927): no list, nothing to pay' });
    else fail('payout', `a payout list stands for ${roundId} (${JSON.stringify(payout).slice(0, 200)}): this tool pays none - pay it from the admin page`);
    report.ok = true;
    report.round = roundId;
  } catch (e) {
    report.stoppedAt = e.step || 'harness';
    report.why = e.message;
    report.serviceLog = logTail();
    say({ step: report.stoppedAt, ok: false, why: e.message });
  } finally {
    // 11. stop the service this tool started - by its own pid and group, nothing else
    if (child && !keep) {
      const gone = () => { try { process.kill(-child.pid, 0); return false; } catch { return true; } };
      try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ }
      for (let i = 0; i < 40 && !gone(); i++) await wait(250);
      if (!gone()) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } await wait(300); }
      report.serviceStopped = gone();
      say({ step: 'stop', pid: child.pid, stopped: report.serviceStopped });
    } else if (child) report.serviceStopped = false;
  }
  return report;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const cmd = process.argv[2] || 'run';
  if (cmd !== 'run') { console.error('usage: devnet-opr.mjs [run]'); process.exit(2); }
  const env = process.env;
  const ready = devnetReady(env);
  const line = (o) => console.log(JSON.stringify(o));
  if (!ready.ok) { line({ step: 'devnet', ok: false, why: ready.why }); process.exit(1); }
  const r = await runPaidOpr(ready.devnet, { entrySats: Number(env.OPR_ENTRY_SATS || 1000), chartDay: env.OPR_CHART_DAY || undefined,
    minutes: Number(env.OPR_TEST_MINUTES || 10), keep: env.DEVNET_OPR_KEEP === '1', say: line });
  line({ report: r });
  process.exit(r.ok ? 0 : 1);
}
