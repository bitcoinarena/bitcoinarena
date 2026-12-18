#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A DEVELOPER DEVNET IN ONE COMMAND (docs/PLATFORM-RESEARCH.md item 15: "one command starts a local chain, a
// federation and seven nodes, with a game template and a replay simulator. The first hour decides whether a developer
// stays"). Regtest only: no testnet4, no mainnet, no bond or stake anywhere but the devnet's own chain.
//
//   BITCOIN_BIN=<dir with bitcoind, bitcoin-cli> FEDIMINT_BIN=<dir with fedimintd, fedimint-cli, arena-stake-lock> \
//     node packages/arena-node/tools/devnet.mjs up | status | play [--game name] | replay [round entry] | down
//   node packages/arena-node/tools/devnet.mjs new-game <dir> [name]      (the game template, made a game of your own)
//   devnet.mjs liquidity    channels, e-cash at the gateways, a payee and an LNURL door (needs LND_BIN): what a paid entry and a payout use
//
// NOTHING HERE IS NEW MACHINERY. Each step is the harness that already does it, run as it is run:
//   the chain        a regtest bitcoind on its own datadir, mined to maturity (as seating-regtest.mjs and the regtest stacks)
//   the federation   tools/testnet4-found.mjs with ARENA_TN4_NETWORK=regtest (as tn4-tools-regtest.sh): seven nodes, each
//                    one guardian, 5 of 7, founded through each node's own startGuardian
//   the seven nodes  `node src/main.js <port> <store>`, one process each, each starting its own guardian (node-start.js)
//   two gateways     two lnds, a gateway on each (tools/testnet4-gateway.sh), registered at all seven guardians as
//                    tn4-tools-regtest.sh registers them: a node opens a paying round only on two live gateways (§23.6)
//   the bonds and    round-2of2.mjs standUpRound in attach mode with ARENA_POST_FIRST_BONDS=1 (as run-testnet4-paid.mjs
//   the rounds       ARENA_ATTACH=1 and attach-regtest.mjs): keys from GET /identity, each node's first bond posted with the
//                    guardian it runs, the rounds published on the chain and posted over HTTP; a free round and a paid one
//   a play           tools/tn4-live-run.mjs's run without its deposit and lock: an entry, the world the round's randomness
//                    seeds, a closed-loop drive of the round's core (window-fixture drivenTape), its batches and marks over
//                    /play, then each seat's signed result
//   a replay         src/replay.js, the node's own replay in the core's sandbox, over a transcript a seat hands out
//
// EVERYTHING IN ONE DIRECTORY (DEVNET_DIR, default ./devnet-data): the chain, the node stores and their guardians, the
// federation clients, the logs, a pid file per process. `down` stops exactly the processes it started, by those pid files
// (each started in its own process group, so a node's fedimintd goes with it) - never by a name pattern.
//
// PORTS FROM ONE BASE (DEVNET_BASE_PORT, default 24000; tools/devnet-plan.mjs): all private, all below 32768, none of the
// live stacks'. `up` refuses to start when any of them is already taken by something that is not this devnet.
//
// OTHER SETTINGS: LOCK_BIN (default $FEDIMINT_BIN/arena-stake-lock), LND_BIN (lnd and lncli for the two gateways a paid round
// needs; none: free rounds only), DEVNET_APPS (more ARENA_APPS registration modules for the
// seven nodes - a game of your own, tools/devnet-template), DEVNET_PAID_STAKE_MSAT (default 10 000 000), DEVNET_BLOCK_SECONDS
// (a block every N s once the rounds are up; default 30, 0 for none), DEVNET_KEEPER=0 (no round opened on its own), ARENA_PROTOCOL_VERSION (the
// version the rounds are written at and the bonds name; 11 and up pays the protocol reserves), ARENA_BOND_SLACK_BLOCKS (a longer bond lock), DEVNET_PAGE (the page the printed links open, default
// https://testnet.bitcoinarena.io) or DEVNET_PAGE_DIR (a built page served on base + 3, which the links then open).
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, openSync, readdirSync, renameSync } from 'node:fs';
import { createServer as netServer, connect } from 'node:net';
import { join, resolve, dirname, delimiter } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { devnetPorts, clashes, parseListening, portsOfPart, NODE_COUNT, lnurlPayRequest, LNURL_METADATA } from './devnet-plan.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const NODE_PKG = resolve(HERE, '..');
const env = process.env;
const D = resolve(env.DEVNET_DIR || 'devnet-data');
const PLAN = (() => { try { return devnetPorts(Number(env.DEVNET_BASE_PORT || 24000)); } catch (e) { console.error(`devnet: ${e.message}`); process.exit(2); } })();
const WALLET = 'devnet';
const FREE_WINDOW_MS = 30 * 60000;          // the lobby's free round takes entries for half an hour after its start
const PAID_WINDOW_MS = 3600000;             // the paid round for an hour
const PLAY_WINDOW_MS = 45000;               // a round opened for one `play`: entries close 45 s after its start
const KEEP_LEAD_MS = 5 * 60000;             // a kind's next round is opened when its newest has under 5 min of entry left
const say = (o) => console.log(JSON.stringify(o, (k, v) => (typeof v === 'bigint' ? String(v) : v)));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const path = (...p) => join(D, ...p);
// NOTHING IS REMOVED (kanban #5126, the owner's rule: no delete on any machine): a stale pid file or runner state is moved aside, <file>.aside-<ms>
const setAside = (f) => { if (existsSync(f)) renameSync(f, `${f}.aside-${Date.now()}`); };
const storeOf = (k) => path('nodes', `node-${k + 1}.db`);
const dirOnPath = (bin) => (env.PATH || '').split(delimiter).find((d) => d && existsSync(join(d, bin))) || null;
const BTC = env.BITCOIN_BIN || dirOnPath('bitcoind');
const FED = env.FEDIMINT_BIN || dirOnPath('fedimintd');
const LOCK = env.LOCK_BIN || (FED ? join(FED, 'arena-stake-lock') : null);
const PAGE_DIR = env.DEVNET_PAGE_DIR || '';
// A DEVNET THAT SLASHES (DEVNET_SLASH=1, kanban #1044 B1 phase 4; as tools/slash-flow-regtest.mjs sets one up): census key 0 dealt among nodes 1..4 (3 of 4), every
// bond on template 3 with its presig, a filer stepping every ARENA_SLASH_FILE_STEP_MS (default 500), the devnet's wallet paying the slash start's fee, and each
// node reading its own regtest offence file (census/offence-<n>.txt, empty: nothing armed; test-named-offence.js). Kept in census/ for every later command
const SLASH = env.DEVNET_SLASH === '1' || existsSync(join(D, 'census', 'key0.json'));
const PAGE = PAGE_DIR ? `http://127.0.0.1:${PLAN.page}` : (env.DEVNET_PAGE || 'https://testnet.bitcoinarena.io').replace(/\/+$/, '');
// THE GAMES BEYOND NEXTBLOCK (DEVNET_APPS, registration modules exporting GAME): named once at `up` and kept in the devnet's
// own directory, so every later command - and the runner, started elsewhere - hosts, opens and replays the same games
const APP_FILES = env.DEVNET_APPS !== undefined
  ? env.DEVNET_APPS.split(',').map((x) => x.trim()).filter(Boolean).map((x) => resolve(x))
  : (() => { try { return JSON.parse(readFileSync(join(D, 'games.json'), 'utf8')); } catch { return []; } })();
/** The registrations of every game this devnet hosts: nextblock's first, then DEVNET_APPS'. */
async function registrations() {
  const out = [(await import('../../nextblock/plugin/nextblock.js')).GAME];
  for (const f of APP_FILES) out.push((await import(pathToFileURL(f).href)).GAME);
  return out;
}
const nodeUrl = (k) => `http://127.0.0.1:${PLAN.nodes[k]}`;
const NODES = PLAN.nodes.map((_, k) => nodeUrl(k));

// ---- PROCESSES: one pid file each, each in its own process group ----
const pidFile = (name) => path('pids', `${name}.pid`);
const readPid = (name) => { try { return JSON.parse(readFileSync(pidFile(name), 'utf8')); } catch { return null; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const groupAlive = (pgid) => { try { process.kill(-pgid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const running = (name) => { const p = readPid(name); return p && alive(p.pid) ? p : null; };
const PARTS = ['tls-proxy', 'bitcoind', 'lnd-a', 'lnd-b', 'lnd-c', 'gateway-a', 'gateway-b', ...PLAN.nodes.map((_, k) => `node-${k + 1}`), ...PLAN.auditors.map((_, k) => `auditor-${k + 1}`), ...PLAN.fed2.map((_, k) => `fed2-${k + 1}`), 'runner', 'page', 'lnurl', 'arbiter'];
const LND = env.LND_BIN || dirOnPath('lnd');
/** Start a process in a new session (its own process group: `detached`), its output to its log, its pid to its file. */
function startPart(name, cmd, args, { env: e = env, cwd = NODE_PKG } = {}) {
  mkdirSync(path('logs'), { recursive: true });
  mkdirSync(path('pids'), { recursive: true });
  const out = openSync(path('logs', `${name}.log`), 'a');
  const child = spawn(cmd, args, { cwd, env: e, detached: true, stdio: ['ignore', out, out] });
  child.unref();
  writeFileSync(pidFile(name), JSON.stringify({ name, pid: child.pid, pgid: child.pid, started: new Date().toISOString(), cmd: [cmd, ...args].join(' ') }) + '\n');
  return child.pid;
}
/** Stop one part: its whole group TERM, up to `graceMs` for it to go, then KILL. Answers what was done. */
async function stopPart(name, graceMs = 20000) {
  const p = readPid(name);
  if (!p) return null;
  const was = groupAlive(p.pgid) || alive(p.pid);
  if (was) { try { process.kill(-p.pgid, 'SIGTERM'); } catch { try { process.kill(p.pid, 'SIGTERM'); } catch { /* gone */ } } }
  const until = Date.now() + graceMs;
  while ((groupAlive(p.pgid) || alive(p.pid)) && Date.now() < until) await wait(250);
  let killed = false;
  if (groupAlive(p.pgid) || alive(p.pid)) { killed = true; try { process.kill(-p.pgid, 'SIGKILL'); } catch { try { process.kill(p.pid, 'SIGKILL'); } catch { /* gone */ } } await wait(500); }
  setAside(pidFile(name));
  return { name, pid: p.pid, wasRunning: was, killed, gone: !groupAlive(p.pgid) && !alive(p.pid) };
}

// ---- THE CHAIN ----
const btcArgs = () => ['-regtest', `-datadir=${path('btc')}`, `-rpcport=${PLAN.rpc}`];
const WALLET_FREE = new Set(['listwallets', 'loadwallet', 'createwallet', 'getblockcount', 'getblockchaininfo', 'stop', 'getblockhash', 'getblockheader', 'getblock']);
/** bitcoin-cli on the devnet's chain; every command but the chain and wallet-management ones on the devnet wallet. */
const cli = (...a) => execFileSync(join(BTC, 'bitcoin-cli'), [...btcArgs(), ...(WALLET_FREE.has(a[0]) ? [] : [`-rpcwallet=${WALLET}`]), ...a],
  { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const COOKIE = () => path('btc', 'regtest', '.cookie');
const RPC_URL = `http://127.0.0.1:${PLAN.rpc}`;

/** What listens on this machine: ss on Linux, lsof on macOS. */
function listening() {
  for (const [cmd, args] of [['ss', ['-ltnH']], ['lsof', ['-nP', '-iTCP', '-sTCP:LISTEN']]]) {
    const r = spawnSync(cmd, args, { encoding: 'utf8' });
    if (r.status === 0 || (r.stdout && r.stdout.length)) return parseListening(r.stdout);
  }
  return new Set();
}
/** And a bind of 127.0.0.1:port, closed again at once: free only when it binds. */
const bindable = (port) => new Promise((ok) => {
  const s = netServer();
  s.once('error', () => ok(false));
  s.listen(port, '127.0.0.1', () => s.close(() => ok(true)));
});
const answers = (port) => new Promise((ok) => {
  const c = connect({ port, host: '127.0.0.1' });
  c.setTimeout(1500, () => { c.destroy(); ok(false); });
  c.once('connect', () => { c.destroy(); ok(true); });
  c.once('error', () => ok(false));
});
const getJson = async (url, ms = 10000) => { const r = await fetch(url, { signal: AbortSignal.timeout(ms) }); if (!r.ok) throw new Error(`${url}: ${r.status} ${(await r.text()).slice(0, 160)}`); return r.json(); };

function needBins() {
  const want = [[BTC, 'bitcoind', 'BITCOIN_BIN'], [BTC, 'bitcoin-cli', 'BITCOIN_BIN'], [FED, 'fedimintd', 'FEDIMINT_BIN'], [FED, 'fedimint-cli', 'FEDIMINT_BIN']];
  const missing = want.filter(([dir, bin]) => !dir || !existsSync(join(dir, bin))).map(([, bin, v]) => `${bin} (${v})`);
  if (!LOCK || !existsSync(LOCK)) missing.push('arena-stake-lock (LOCK_BIN)');
  if (missing.length) throw new Error(`not found: ${missing.join(', ')} - name the directories, or put them on PATH`);
}

/** The environment every fedimint tool and node runs with: the fork's binaries first on PATH, HOME inside the devnet. */
/** One node's process, as `up` starts it; `extra` env on top (restart: ARENA_RELEASE_VERSION for a staged update, kanban #1093 part 3). */
function slashEnv(k) {
  if (!SLASH) return {};
  const offence = path('census', `offence-${k + 1}.txt`);
  if (!existsSync(offence)) writeFileSync(offence, '');
  // AND ITS DISSENT FILE (test-dissent.js, kanban #3901): empty, nothing armed. A line `<entry hex>` makes this seat's replay of that entry differ and its re-run
  // sign one score higher - with five seats armed an objection holds and their re-run contradicts the first result, and every AUDIT that vouched for it
  // (§13A.1: AUDIT_CONTRADICTED), as tools/slash-release-regtest.mjs arms its own seats
  const dissent = path('census', `dissent-${k + 1}.txt`);
  if (!existsSync(dissent)) writeFileSync(dissent, '');
  return { ARENA_CENSUS_KEY_FIRST_HEIGHT: '100000', ARENA_CENSUS_KEY_0: path('census', `key0-${k + 1}.json`), ARENA_CENSUS_KEY_EVERY_MS: '1500',
    ARENA_SLASH_FILE_STEP_MS: env.ARENA_SLASH_FILE_STEP_MS || '500', ARENA_DUTY_POST: 'on', ARENA_DUTY_WALLET: WALLET, ARENA_DUTY_APPS: 'none',
    ARENA_BOND_CLI: [join(BTC, 'bitcoin-cli'), ...btcArgs(), `-rpcwallet=${WALLET}`].join(','), ARENA_TEST_NAMED_OFFENCE_FILE: offence, ARENA_TEST_DISSENT_FILE: dissent,
    // THE STAKE-LOCK TOOL ON FEW THREADS (measured 2026-11-05 on the test laptop: seven seats' session exports and claim reads, each a tokio runtime on every core,
    // took the load to 150): every tool a seat spawns inherits this
    TOKIO_WORKER_THREADS: env.TOKIO_WORKER_THREADS || '1' };
}

/** Census key 0 among nodes 1..4 (3 of 4), each node's file (founders with their shares), dealt once (DEVNET_SLASH). */
async function censusKey0() {
  if (!SLASH || existsSync(path('census', 'key0.json'))) return;
  const { randomBytes } = await import('node:crypto');
  const { schnorr } = await import('@noble/curves/secp256k1.js');
  const { openStore, nodeIdentity } = await import('../src/store.js');
  const { CensusDkg } = await import('../src/dkg.js');
  const { feldmanGroup } = await import('../src/curve.js');
  const { censusKey0Shares } = await import('../../arena-protocol/src/census-key.js');
  const { founderRun } = await import('../../arena-protocol/src/census-dkg.js');
  const { toHex } = await import('../../arena-protocol/src/hash.js');
  mkdirSync(path('census'), { recursive: true });
  const ids = PLAN.nodes.map((_, k) => { const db = openStore(storeOf(k)); const id = nodeIdentity(db); db.close(); return id; });
  const founders = [0, 1, 2, 3].map((k) => ({ secret: ids[k].secret, key: schnorr.getPublicKey(ids[k].secret) }));
  const run = founderRun(censusKey0Shares({ holders: founders.map((f) => f.key), threshold: 3 }));
  const dkgs = founders.map((f) => new CensusDkg({ key: f.key, secret: f.secret, run, curve: feldmanGroup, random: (n) => new Uint8Array(randomBytes(n)) }));
  const deals = [];
  for (const d of dkgs) deals.push((await d.deal()).bytes);
  for (const d of dkgs) for (const b of deals) await d.accept(b);
  for (const d of dkgs) d.check();
  const said = dkgs.map((d) => d.statement());
  const made = dkgs.map((d) => d.finish(said));
  const genesis = { publicKey: toHex(made[0].groupPublicKey.subarray(1)), holders: founders.map((f) => toHex(f.key)), threshold: 3 };
  for (const k of PLAN.nodes.keys()) {
    const m = k < 4 ? made[k] : null;
    writeFileSync(path('census', `key0-${k + 1}.json`), JSON.stringify({ ...genesis, ...(m ? { held: { runId: toHex(run.runId), negated: !!m.negated,
      shares: [...m.shares].map(([x, v]) => [x, v.toString(16)]), commitments: m.commitments.map(toHex) } } : {}) }));
  }
  writeFileSync(path('census', 'key0.json'), JSON.stringify(genesis) + '\n');
  say({ step: 'census key 0', key: genesis.publicKey.slice(0, 16), holders: 'nodes 1..4', threshold: 3 });
}

/** An audit-only node's dissent file on a slashing devnet (test-dissent.js `blind`, kanban #3901): empty, nothing armed. */
function auditorDissent(k) {
  const f = path('census', `dissent-auditor-${k + 1}.txt`);
  mkdirSync(path('census'), { recursive: true });
  if (!existsSync(f)) writeFileSync(f, '');
  return f;
}
// A MIXED DEVNET (kanban #3918): DEVNET_DIR/mix.json {"<n>": {"tree": "<another line's packages/arena-node>", "fed": "<its custody bin dir>"}} runs node n
// from that tree with that custody (fedimintd, arena-stake-lock) - read on every start, so `move <n> <tree> <fed>` (or editing it and `restart <n>`)
// moves one node between lines; a node mix.json does not name runs this tree. The apps are taken from the node's own tree.
const PKGS = resolve(NODE_PKG, '..');
const mixOf = (k) => { try { return JSON.parse(readFileSync(path('mix.json'), 'utf8'))[String(k + 1)] || null; } catch { return null; } };
const mixApp = (a, m) => (m && a.startsWith(PKGS) ? join(resolve(m.tree, '..'), a.slice(PKGS.length)) : a);
function startNode(k, { invite, apps, extra = {} }) {
  const port = PLAN.nodes[k], client = path('clients', `node-${k + 1}`);
  mkdirSync(client, { recursive: true });
  const m = mixOf(k);
  // THE SECOND FEDERATION'S RESERVE WATCHED (DEVNET_RESERVE_AUDIT=1, kanban #1093 part 2): each seat audits fed2's signed history through its own client
  // of it (`liq audit-join` made them) and watches its reserve output on the chain, so a theft (`liq steal`) raises the seats' alarm
  const audit2 = env.DEVNET_RESERVE_AUDIT === '1' && existsSync(path('fed2-id')) ? { ARENA_RESERVE_AUDIT: `${readFileSync(path('fed2-id'), 'utf8').trim()}:${path('clients', `audit-fed2-node-${k + 1}`)}`,
    ARENA_RESERVE_SPEND_WATCH: '1' } : {};
  extra = { ...slashEnv(k), ...audit2, ...extra, ...(m ? { PATH: [m.fed, dirname(process.execPath), env.PATH || ''].join(delimiter) } : {}) };
  apps = apps.map((a) => mixApp(a, m));
  return startPart(`node-${k + 1}`, process.execPath, ['src/main.js', String(port), storeOf(k)], { cwd: m ? m.tree : NODE_PKG, env: fedEnv({
    ARENA_STAKE_LOCK_BIN: m ? join(m.fed, 'arena-stake-lock') : LOCK, ARENA_FEDERATION_CLIENT_DIR: client, ARENA_FEDERATION_CLIENTS_DIR: path('clients', `node-${k + 1}-others`),
    ARENA_FEDERATION_INVITE: invite, ARENA_CLOSE_AT_END: '1', ARENA_FUND_FREE_ROUNDS: '1', ARENA_DONATION_NETWORK: 'regtest',
    ARENA_LNURL_LOCAL_HOSTS: `127.0.0.1:${PLAN.lnurl}`,   // the devnet's own payee: a funding payout asks it past the #1809 guard (kanban #2323)
    // ITS OWN PROOF DIRECTORY (kanban #5126): its own bond with its merkle branch, written by the runner (seatProofs) - one shared bond.json was
    // node 1's, and six of seven seats answered GET /bond 409 "the bond proof this node was given is node X's", so no page could prove a seat
    ARENA_ATTACH_PROOF_DIR: path('runner', `proof-${k + 1}`), ARENA_FUNDED_ROUNDS_FILE: path('runner', 'funded.txt'),
    ARENA_APPS: apps.join(','), [`ARENA_WSS_${port}`]: endpointOf(k, port), ARENA_SEATING: SEATING, ARENA_PRICE_FEED: PRICE_FEED, ...CLAIMS_DOOR, ...extra }) });
}

// SEATING AND HEARTBEATS ON, as every install has them (src/arena-conf.js sets ARENA_SEATING=1 unless the operator chose otherwise; kanban
// #3900, measured 2026-11-27: without it no devnet node seated a round or beat, and GET /presence held nothing for any node)
const SEATING = env.ARENA_SEATING ?? '1';
// SEATS A BROWSER CAN REACH (kanban #5126): DEVNET_TLS_DIR (a directory devnet-tls-proxy.mjs cert fills) puts https+wss in front of each seat at
// its port + DEVNET_TLS_OFFSET (default 100) and the seats advertise that address - the login page and the page bundle connect to https: and wss:
// only. Every devnet process trusts the devnet's CA (NODE_EXTRA_CA_CERTS); nothing else does.
const TLS_DIR = env.DEVNET_TLS_DIR ? resolve(env.DEVNET_TLS_DIR) : '';
const TLS_OFFSET = Number(env.DEVNET_TLS_OFFSET || 100);
// a gateway's API behind TLS at its port + 240 (base + 270 and 280: past the seats' fronts at base + 200..260, before the auditors from base + 300):
// the page asks no http:// address from an https:// page
const gatewayFront = (x) => PLAN.gateway[x].api + 240;
// GUARDIANS AT wss, AS LIVE (kanban #5126, DEVNET_GUARDIAN_WSS=1 with DEVNET_TLS_DIR): the federation's config names each guardian at its seat's
// TLS front, wss://127.0.0.1:<port + DEVNET_TLS_OFFSET>/guardian, so a browser's wallet - which dials the config's api_endpoints, not the invite
// (measured: a wasm lock client joined through a wss-only invite then dialled all seven ws:// config addresses) - opens wss only; WebKit refuses
// ws:// from an https:// page as mixed content. The Rust parts reach the same guardians at ws:// as live seats do, through
// FM_WS_API_CONNECT_OVERRIDES (front -> local door): their guardian connector trusts only its built-in public roots (rustls-webpki with
// webpki-roots; measured "invalid peer certificate: UnknownIssuer" from fedimint-cli while the macOS trust store accepted the chain), so
// no devnet CA reaches them. fedimint-cli has no such variable (strings of the live 328fc346 build): with wss guardians the devnet joins
// its clients with the stake-lock binary and registers the gateways over the guardians' own websocket API.
const GUARDIAN_WSS = !!TLS_DIR && env.DEVNET_GUARDIAN_WSS === '1';
const guardianUrl = (port) => (GUARDIAN_WSS ? `wss://127.0.0.1:${port + TLS_OFFSET}/guardian` : `ws://127.0.0.1:${port}/guardian`);
const guardianOverrides = () => (GUARDIAN_WSS ? [...PLAN.nodes, ...PLAN.fed2].flatMap((p) => [`${guardianUrl(p)}=ws://127.0.0.1:${p}/guardian`, `${guardianUrl(p)}/=ws://127.0.0.1:${p}/guardian`]) : []);
const endpointOf = (k, port) => env[`DEVNET_PUBLIC_${k + 1}`] || (TLS_DIR ? `wss://127.0.0.1:${port + TLS_OFFSET}` : `ws://127.0.0.1:${port}`);
// AND THE PRICE FEED, as the live seats run it (blwp-tn4-node price-311.conf; kanban #3900, measured 2026-11-28 on the devnet: with seating on and no feed no seat
// signed a PRESENT for a Next Block round - server.js servesRound, kanban #2780 - so no round was seated and the paying client refused every entry, "the round is not
// seated"). It reads BTC/USD from the internet every 5 s; ARENA_PRICE_FEED=0 turns it off
const PRICE_FEED = env.ARENA_PRICE_FEED ?? '1';
// THE CLAIMS DOOR (DEVNET_ARBITER=1, kanban #3901): the devnet's arbitration set (`devnet.mjs arbiter`) on base + 9; every seat names it, as a seat names the set's endpoint
// (ARENA_LIQUIDATION_CLAIMS), so GET /liquidations says where claims go and the census-key escrow reads the one claims ledger from it
const CLAIMS_DOOR = env.DEVNET_ARBITER === '1' ? { ARENA_LIQUIDATION_CLAIMS: `http://127.0.0.1:${PLAN.arbiter}` } : {};
function fedEnv(extra = {}) {
  return { ...env, PATH: [FED, dirname(process.execPath), env.PATH || ''].join(delimiter), HOME: path('home'),
    ...(TLS_DIR ? { NODE_EXTRA_CA_CERTS: join(TLS_DIR, 'ca.pem') } : {}),
    ARENA_BITCOIND_URL: RPC_URL, ARENA_BITCOIND_COOKIE: COOKIE(), ARENA_TN4_NETWORK: 'regtest',
    // FROM PROTOCOL 11 AN ENTRY PAYS THE DEVELOPERS AND THE RESERVES AS KEYS: the seats serve, and the rounds name, the regtest key set
    // DEVNET_DONATION_SET=lnurl (kanban #1044, ruling #1145 A): the signed regtest LNURL set instead, so a walk-away's donation is a gateway send
    ...(Number(env.ARENA_PROTOCOL_VERSION || 1) >= 11 && env.DEVNET_DONATION_SET !== 'lnurl' ? { ARENA_REGTEST_DONATION_SET: 'keys' } : {}),
    // EACH GUARDIAN'S ENDPOINT, NAMED: the node's own /guardian door on 127.0.0.1. Derived from Tailscale otherwise
    // (guardian.js readTailscale), which on a machine with a Funnel asks it for every node - and a devnet is local.
    ...Object.fromEntries([...PLAN.nodes, ...PLAN.fed2].map((p) => [`ARENA_GUARDIAN_ENDPOINT_${p}`, guardianUrl(p)])),
    ...(GUARDIAN_WSS ? { FM_WS_API_CONNECT_OVERRIDES: [...guardianOverrides(), ...(env.FM_WS_API_CONNECT_OVERRIDES ? [env.FM_WS_API_CONNECT_OVERRIDES] : [])].join(',') } : {}),
    ...extra };
}
const fcli = (dir, args, ms = 60000) => spawnSync(join(FED, 'fedimint-cli'), ['--data-dir', dir, ...args],
  { encoding: 'utf8', timeout: ms, env: fedEnv() });

// =====================================================================================================================
// up
// =====================================================================================================================
async function up() {
  const t0 = Date.now();
  needBins();
  for (const d of ['btc', 'nodes', 'clients', 'runner', 'logs', 'pids', 'home', 'plays']) mkdirSync(path(d), { recursive: true });
  // ---- 0. NOTHING ELSE ON THE DEVNET'S PORTS ----
  const ours = new Set(PARTS.filter((n) => running(n)).flatMap((n) => portsOfPart(PLAN, n)));
  const wanted = { ...PLAN, all: PLAN.all.filter((x) => x.what !== 'page' || PAGE_DIR) };
  const taken = clashes(wanted, listening(), ours);
  for (const x of wanted.all) if (!ours.has(x.port) && !taken.includes(x) && !(await bindable(x.port))) taken.push(x);
  if (taken.length) throw new Error(`these ports are taken by something that is not this devnet: ${taken.map((x) => `${x.port} (${x.what})`).join(', ')}`
    + ' - pick another DEVNET_BASE_PORT');
  say({ step: 'ports', base: PLAN.base, rpc: PLAN.rpc, nodes: PLAN.nodes, guardians: `${PLAN.nodes[0] + 1000}..${PLAN.nodes[6] + 4000}`, control: PLAN.control, dir: D });
  // kanban #5126: the devnet's certificate first (every process started below trusts its CA), and the TLS fronts of the seats
  if (TLS_DIR) {
    execFileSync(process.execPath, [join(HERE, 'devnet-tls-proxy.mjs'), 'cert', TLS_DIR], { stdio: 'inherit' });
    if (!running('tls-proxy')) startPart('tls-proxy', process.execPath, [join(HERE, 'devnet-tls-proxy.mjs'), 'serve', TLS_DIR, String(TLS_OFFSET),
      [...PLAN.nodes, ...['a', 'b'].map((x) => `${PLAN.gateway[x].api}>${gatewayFront(x)}`)].join(',')]);
    say({ step: 'tls', seats: PLAN.nodes.map((p) => `https://127.0.0.1:${p + TLS_OFFSET}`), gateways: ['a', 'b'].map((x) => `https://127.0.0.1:${gatewayFront(x)}`) });
  }

  // ---- 1. THE CHAIN, mined to maturity ----
  if (!running('bitcoind')) {
    startPart('bitcoind', join(BTC, 'bitcoind'), [...btcArgs(), `-port=${PLAN.p2p}`, '-listen=0', '-listenonion=0', '-server=1', '-txindex=1',
      '-fallbackfee=0.0002', '-rpcbind=127.0.0.1', '-rpcallowip=127.0.0.1',
      // the feeds the two gateways' lnds read the chain from
      `-zmqpubrawblock=tcp://127.0.0.1:${PLAN.zmqBlock}`, `-zmqpubrawtx=tcp://127.0.0.1:${PLAN.zmqTx}`]);
  }
  for (let i = 0; ; i++) { try { cli('getblockcount'); break; } catch (e) { if (i > 120) throw new Error(`bitcoind did not answer: ${e.message}`); await wait(500); } }
  if (!JSON.parse(cli('listwallets')).includes(WALLET)) { try { cli('loadwallet', WALLET); } catch { cli('createwallet', WALLET); } }
  // 250: a hundred for coinbase maturity, and room for the bonds, the publications and the guardians' peg-in window
  const h0 = Number(cli('getblockcount'));
  if (h0 < 250) cli('generatetoaddress', String(250 - h0), cli('getnewaddress'));
  say({ step: 'chain', height: Number(cli('getblockcount')), rpc: RPC_URL });

  // ---- 2. THE FEDERATION: seven guardians, one per node, 5 of 7 (tools/testnet4-found.mjs on regtest) ----
  const { holdsGuardianKey } = await import('../src/node-start.js');
  const stores = PLAN.nodes.map((_, k) => storeOf(k));
  if (!stores.every((s) => holdsGuardianKey(s))) {
    const up = PLAN.nodes.filter((_, k) => running(`node-${k + 1}`));
    if (up.length) throw new Error(`nodes ${up.join(', ')} run but the federation is not founded: run down first`);
    const t = Date.now();
    // A MIXED DEVNET (kanban #3918) founds as DEVNET_FOUND_TREE's line with DEVNET_FOUND_FED's custody: the federation an older line already runs
    const ft = env.DEVNET_FOUND_TREE || NODE_PKG, ff = env.DEVNET_FOUND_FED || FED;
    const r = spawnSync(process.execPath, [join(ft, 'tools', 'testnet4-found.mjs'), ...PLAN.nodes.map((p, k) => `${p}:${stores[k]}`)],
      { cwd: ft, encoding: 'utf8', timeout: 900000, env: fedEnv({ ARENA_FEDERATION_NAME: 'devnet', PATH: [ff, dirname(process.execPath), env.PATH || ''].join(delimiter) }) });
    writeFileSync(path('logs', 'found.log'), `${r.stdout || ''}${r.stderr || ''}`);
    const got = (r.stdout || '').split('\n').filter((l) => l.startsWith('{"founded"')).map((l) => JSON.parse(l)).pop();
    if (r.status !== 0 || !got) throw new Error(`the founding failed (logs/found.log): ${String(r.stderr || r.error || '').trim().split('\n').slice(-3).join(' | ')}`);
    say({ step: 'federation founded', seconds: Math.round((Date.now() - t) / 1000), guardians: NODE_COUNT, threshold: 5 });
  }
  const invite = readFileSync(`${stores[0]}.guardian/invite-code`, 'utf8').replace(/["\s]/g, '');
  writeFileSync(path('invite-code'), invite + '\n');

  // ---- 3. THE SEVEN NODES, one process each, each starting its own guardian ----
  // THE GAMES THE NODES HOST, kept for every later command. A game added after the first `up` is hosted, and its bonds do not
  // advertise it (a bond is posted once): start a devnet on a fresh DEVNET_DIR for it, or its rounds find no committee
  const apps = [join(NODE_PKG, '..', 'nextblock', 'plugin', 'nextblock.js'), ...APP_FILES];
  writeFileSync(path('games.json'), JSON.stringify(APP_FILES) + '\n');
  await censusKey0();
  for (const k of PLAN.nodes.keys()) {
    if (running(`node-${k + 1}`)) continue;
    startNode(k, { invite, apps });
  }
  for (const [k, port] of PLAN.nodes.entries()) {
    for (let i = 0; ; i++) {
      try { if ((await fetch(`${nodeUrl(k)}/identity`, { signal: AbortSignal.timeout(3000) })).ok) break; } catch { /* not yet */ }
      if (!running(`node-${k + 1}`)) throw new Error(`node ${k + 1} (${port}) exited: see logs/node-${k + 1}.log`);
      if (i > 240) throw new Error(`node ${k + 1} (${port}) did not answer in 120 s: see logs/node-${k + 1}.log`);
      await wait(500);
    }
  }
  const guardians = await Promise.all(PLAN.nodes.map((_, k) => getJson(`${nodeUrl(k)}/guardian`).catch((e) => ({ error: e.message }))));
  say({ step: 'seven nodes', ports: PLAN.nodes, guardians: guardians.filter((g) => g.guardian === true).length });
  // ---- 3b. AUDIT-ONLY NODES (DEVNET_AUDITORS, kanban #1412): no guardian, no federation role - each bonded later with roles [audit] only
  // (`devnet.mjs auditors`), so no committee draws it and the §13A.1 lottery may
  for (const [k, port] of PLAN.auditors.entries()) {
    const name = `auditor-${k + 1}`;
    mkdirSync(path('clients', name), { recursive: true });
    if (!running(name)) startPart(name, process.execPath, ['src/main.js', String(port), path('nodes', `${name}.db`)], { env: fedEnv({
      // A FEDERATION CLIENT LIKE EVERY NODE (measured 12:39Z: without one each answered a round "reaches no federation to read the guardians of")
      ARENA_STAKE_LOCK_BIN: LOCK, ARENA_FEDERATION_CLIENT_DIR: path('clients', name), ARENA_FEDERATION_CLIENTS_DIR: path('clients', `${name}-others`),
      ARENA_FEDERATION_INVITE: invite,
      ARENA_APPS: apps.join(','), ARENA_DONATION_NETWORK: 'regtest', [`ARENA_WSS_${port}`]: `ws://127.0.0.1:${port}`, ARENA_SEATING: SEATING, ARENA_PRICE_FEED: PRICE_FEED,
      // THE ROUNDS IT MAY HOLD, AS THE SEVEN READ THEM (measured 2026-11-10 12:36Z: without these each auditor answered every v2 round's
      // post "402 this node stores nothing for a round nobody has funded", held no round, and so audited none)
      ARENA_ATTACH_PROOF_DIR: path('runner', 'proof'), ARENA_FUNDED_ROUNDS_FILE: path('runner', 'funded.txt'),
      // ON A DEVNET THAT SLASHES, CENSUS KEY 0 AS THE SEVEN HAVE IT (kanban #3896, measured 2026-11-27: without it each auditor derived another census root at
      // the round's height - it counts no template-3 bond - and refused every paid round "that round names census root ... and the chain gives ...")
      ...(SLASH ? { ARENA_CENSUS_KEY_FIRST_HEIGHT: '100000', ARENA_CENSUS_KEY_0: path('census', 'key0.json'), ARENA_TEST_DISSENT_FILE: auditorDissent(k) } : {}) }) });
  }
  for (const [k, port] of PLAN.auditors.entries()) {
    for (let i = 0; ; i++) {
      try { if ((await fetch(`http://127.0.0.1:${port}/identity`, { signal: AbortSignal.timeout(3000) })).ok) break; } catch { /* not yet */ }
      if (i > 240) throw new Error(`auditor ${k + 1} (${port}) did not answer in 120 s: see logs/auditor-${k + 1}.log`);
      await wait(500);
    }
  }
  if (PLAN.auditors.length) say({ step: 'audit-only nodes', ports: PLAN.auditors });

  // ---- 4. A FEDERATION CLIENT FOR THE RUNNER AND EACH NODE (each its own data dir: one client database is one flock) ----
  const clients = ['runner', ...PLAN.nodes.map((_, k) => `node-${k + 1}`), ...PLAN.auditors.map((_, k) => `auditor-${k + 1}`)].map((n) => path('clients', n));
  const t4 = Date.now();
  await Promise.all(clients.map(async (dir) => {
    mkdirSync(dir, { recursive: true });
    for (let i = 0; ; i++) {
      if (GUARDIAN_WSS && existsSync(join(dir, 'client.db'))) return;
      if (!GUARDIAN_WSS && fcli(dir, ['info'], 60000).status === 0) return;
      const j = GUARDIAN_WSS ? spawnSync(LOCK, ['--mode', 'join', '--data-dir', dir, '--invite', invite], { encoding: 'utf8', timeout: 120000, env: fedEnv() })
        : fcli(dir, ['join-federation', invite], 120000);
      if (j.status === 0) return;
      if (Date.now() - t4 > 600000) throw new Error(`the client in ${dir} did not join: ${String(j.stderr || '').trim().slice(-300)}`);
      await wait(3000);
    }
  }));
  say({ step: 'clients joined', clients: clients.length, seconds: Math.round((Date.now() - t4) / 1000) });

  // ---- 4b. TWO GATEWAYS OF DIFFERENT OPERATORS, LIVE IN THE FEDERATION: a node opens a paying round only then (§23.6, server.js
  // POST /round "at least two, run by different operators"). Each on an lnd of its own (two node keys), started by
  // tools/testnet4-gateway.sh as the testnet4 and regtest stacks start theirs, joined to the federation and registered at all
  // seven guardians as tn4-tools-regtest.sh registers them (http://localhost:<port>). No channel and no peg-in: a gateway
  // answers its routing info without either, and a deposit into a paid round needs both (`devnet.mjs liquidity` makes them).
  // Without lnd (LND_BIN) or gatewayd the devnet runs free rounds only, and says so.
  const gatewayd = FED && existsSync(join(FED, 'gatewayd')) && existsSync(join(FED, 'gateway-cli'));
  if (LND && existsSync(join(LND, 'lnd')) && gatewayd) await gateways(invite);
  else say({ step: 'gateways', skipped: `no ${!LND || !existsSync(join(LND, 'lnd')) ? 'lnd (LND_BIN)' : 'gatewayd in FEDIMINT_BIN'}: free rounds only, no paid round` });

  // ---- 5. THE RUNNER: bonds, a free round and a paid round, and the keeper (this file's `runner`) ----
  if (!running('runner')) {
    setAside(path('runner', 'state.json'));
    startPart('runner', process.execPath, [fileURLToPath(import.meta.url), 'runner'], { env: fedEnv({ DEVNET_DIR: D, DEVNET_APPS: APP_FILES.join(',') }) });
  }
  let state = null;
  for (let i = 0; ; i++) {
    try { state = JSON.parse(readFileSync(path('runner', 'state.json'), 'utf8')); } catch { state = null; }
    if (state && (state.status === 'up' || state.status === 'failed')) break;
    if (!running('runner')) throw new Error('the runner exited: see logs/runner.log');
    if (i > 900) throw new Error('the runner did not stand the rounds up in 15 min: see logs/runner.log');
    await wait(1000);
  }
  if (state.status === 'failed') throw new Error(`the runner failed: ${state.why} (logs/runner.log)`);
  // ---- 6. THE PAGE, when a built one is named ----
  if (PAGE_DIR && !running('page'))
    startPart('page', process.execPath, [fileURLToPath(import.meta.url), 'page'], { env: { ...env, DEVNET_DIR: D } });
  const summary = { step: 'up', seconds: Math.round((Date.now() - t0) / 1000), dir: D, chain: { rpc: RPC_URL, cookie: COOKIE(), height: Number(cli('getblockcount')) },
    nodes: NODES, invite, federation: state.federationId, freeRound: state.freeRound, paidRound: state.paidRound || null,
    paidWhy: state.paidWhy || undefined, lobby: state.lobbyUrl, page: PAGE, control: `http://127.0.0.1:${PLAN.control}/state` };
  say(summary);
  console.log(`\ndevnet up in ${summary.seconds} s - ${D}\n  chain     ${RPC_URL} (regtest, cookie ${COOKIE()})\n  nodes     ${NODES.join(' ')}`
    + `\n  invite    ${invite}\n  free      ${state.freeRound}\n  paid      ${state.paidRound || `(none: ${state.paidWhy})`}\n  page      ${state.lobbyUrl}\n`
    + '  next      devnet.mjs status | play | replay | down');
}

/** lncli on one of the devnet's lnds. */
const lncli = (x, ...a) => spawnSync(join(LND, 'lncli'), [`--lnddir=${path(`lnd-${x}`)}`, `--rpcserver=127.0.0.1:${PLAN.lnd[x].rpc}`, '--network=regtest', ...a],
  { encoding: 'utf8', timeout: 30000 });
const gwcli = (x, ...a) => spawnSync(join(FED, 'gateway-cli'), ['--address', `http://127.0.0.1:${PLAN.gateway[x].api}`, '--rpcpassword',
  readFileSync(path(`gateway-${x}`, 'password'), 'utf8').trim(), ...a], { encoding: 'utf8', timeout: 120000, env: fedEnv() });

const lndArgs = (x) => { const l = PLAN.lnd[x]; return [`--lnddir=${path(`lnd-${x}`)}`, '--bitcoin.regtest', '--bitcoin.node=bitcoind',
  `--bitcoind.rpchost=127.0.0.1:${PLAN.rpc}`, `--bitcoind.rpccookie=${COOKIE()}`,
  `--bitcoind.zmqpubrawblock=tcp://127.0.0.1:${PLAN.zmqBlock}`, `--bitcoind.zmqpubrawtx=tcp://127.0.0.1:${PLAN.zmqTx}`,
  `--rpclisten=127.0.0.1:${l.rpc}`, `--listen=127.0.0.1:${l.p2p}`, `--restlisten=127.0.0.1:${l.rest}`,
  '--noseedbackup', '--nobootstrap', `--alias=devnet-${x}`]; };

async function gateways(invite) {
  const t = Date.now();
  for (const x of ['a', 'b']) {
    if (running(`lnd-${x}`)) continue;
    mkdirSync(path(`lnd-${x}`), { recursive: true });
    startPart(`lnd-${x}`, join(LND, 'lnd'), lndArgs(x));
  }
  for (const x of ['a', 'b']) {
    for (let i = 0; ; i++) {
      const r = lncli(x, 'getinfo');
      if (r.status === 0 && /"synced_to_chain":\s*true/.test(r.stdout)) break;
      if (!running(`lnd-${x}`)) throw new Error(`lnd ${x} exited: see logs/lnd-${x}.log`);
      if (i > 180) throw new Error(`lnd ${x} did not sync in 180 s: ${String(r.stderr || r.stdout).trim().slice(-200)}`);
      await wait(1000);
    }
  }
  for (const x of ['a', 'b']) {
    if (running(`gateway-${x}`)) continue;
    startPart(`gateway-${x}`, 'bash', [join(HERE, 'testnet4-gateway.sh'), path(`lnd-${x}`), `127.0.0.1:${PLAN.lnd[x].rpc}`, String(PLAN.gateway[x].api),
      path(`gateway-${x}`)], { env: fedEnv() });
  }
  for (const x of ['a', 'b']) {
    for (let i = 0; ; i++) {
      if (existsSync(path(`gateway-${x}`, 'password')) && gwcli(x, 'info').status === 0) break;
      if (!running(`gateway-${x}`)) throw new Error(`gateway ${x} exited: see logs/gateway-${x}.log`);
      if (i > 180) throw new Error(`gateway ${x} did not answer in 180 s: see logs/gateway-${x}.log`);
      await wait(1000);
    }
    // JOINED ONCE: a gateway that already holds a federation (an `up` after a `down`) is not joined again
    const joined = () => { try { return (JSON.parse(gwcli(x, 'info').stdout).federations || []).length > 0; } catch { return false; } };
    if (!joined()) {
      const c = gwcli(x, 'connect-fed', invite);
      if (c.status !== 0 && !joined()) throw new Error(`gateway ${x} did not join the federation: ${String(c.stderr || c.stdout).trim().slice(-300)}`);
    }
  }
  // EACH GUARDIAN BY ITS OWN PEER ID AND ADMIN PASSWORD (<store>.guardian/local.json, admin-password)
  const lists = [];
  for (const k of PLAN.nodes.keys()) {
    const dir = `${storeOf(k)}.guardian`;
    const peer = String(JSON.parse(readFileSync(`${dir}/local.json`, 'utf8')).identity);
    const pw = readFileSync(`${dir}/admin-password`, 'utf8').trim();
    const urls = [...['a', 'b'].map((x) => `http://localhost:${PLAN.gateway[x].api}`),
      // AND AT ITS TLS FRONT (kanban #5126, DEVNET_TLS_DIR): the address a browser's wallet asks
      ...(TLS_DIR ? ['a', 'b'].map((x) => `https://127.0.0.1:${gatewayFront(x)}`) : [])];
    if (GUARDIAN_WSS) {
      // OVER THE GUARDIAN'S OWN WEBSOCKET API, at its local door (fedimint-cli cannot reach a wss guardian here, see GUARDIAN_WSS)
      const { wsGuardianCall } = await import('../src/halts.js');
      const cfg = JSON.parse(readFileSync(`${dir}/client.json`, 'utf8'));
      const lnv2 = Object.entries((cfg.global ? cfg.modules : cfg.modules) || {}).find(([, m]) => m && m.kind === 'lnv2');
      if (!lnv2) throw new Error(`${dir}/client.json names no lnv2 module`);
      const door = `ws://127.0.0.1:${PLAN.nodes[k]}/guardian`;
      for (const u of urls) await wsGuardianCall(door, `module_${lnv2[0]}_add_gateway`, { auth: pw, params: u, overrides: '' });
      const got = await wsGuardianCall(door, `module_${lnv2[0]}_gateways`, { overrides: '' });
      lists.push((JSON.stringify(got).match(/localhost:\d+/g) || []).length);
      continue;
    }
    for (const u of urls) fcli(path('clients', 'runner'), ['--our-id', peer, '--password', pw, 'module', 'lnv2', 'gateways', 'add', u]);
    const got = fcli(path('clients', 'runner'), ['module', 'lnv2', 'gateways', 'list', '--peer', peer]);
    lists.push((String(got.stdout).match(/localhost:\d+/g) || []).length);
  }
  say({ step: 'gateways', lnds: 2, gateways: [`http://localhost:${PLAN.gateway.a.api}`, `http://localhost:${PLAN.gateway.b.api}`],
    registeredPerGuardian: lists, seconds: Math.round((Date.now() - t) / 1000) });
}

// =====================================================================================================================
// liquidity: what a paid round and a payout need beyond the gateways `up` starts, each step skipped when it is done
// =====================================================================================================================
/** The chain, a block at a time so an lnd and a gateway see each one. */
const mine = (n) => cli('generatetoaddress', String(n), cli('getnewaddress'));
const lnJson = (x, ...a) => { const r = lncli(x, ...a); if (r.status !== 0) throw new Error(`lncli ${x} ${a[0]}: ${String(r.stderr || r.stdout).trim().slice(-200)}`); return JSON.parse(r.stdout); };
async function until(what, ok, seconds = 120) {
  for (let i = 0; i < seconds; i++) { if (await ok()) return; await wait(1000); }
  throw new Error(`${what}: not in ${seconds} s`);
}
/**
 * THE LIGHTNING SIDE OF A DEVNET: lnd B -> lnd A -> lnd C, and e-cash at both gateways. B pays a player's deposit through gateway A; C is the
 * payee of a payout, on no gateway's lnd, so whichever gateway pays it pays over a channel. Each gateway holds 50 000 000 sat by a real peg-in
 * (an incoming contract is funded from the gateway's own e-cash). The LNURL door then answers invoices of lnd C.
 */
async function liquidity() {
  const t = Date.now();
  const { lnurlFor } = await import('../../arena-protocol/src/bech32.js');
  if (!running('lnd-c')) {
    mkdirSync(path('lnd-c'), { recursive: true });
    startPart('lnd-c', join(LND, 'lnd'), lndArgs('c'));
  }
  await until('lnd c synced', () => { const r = lncli('c', 'getinfo'); return r.status === 0 && /"synced_to_chain":\s*true/.test(r.stdout); }, 180);
  const key = (x) => lnJson(x, 'getinfo').identity_pubkey;
  const balance = (x) => Number(lnJson(x, 'walletbalance').confirmed_balance);
  for (const x of ['a', 'b']) if (balance(x) < 100000000) cli('sendtoaddress', lnJson(x, 'newaddress', 'p2tr').address, '3');
  mine(3);
  await until('the lnds see their coins', () => balance('a') > 0 && balance('b') > 0);
  // ---- the two channels ----
  const channel = async (from, to, sats, push) => {
    const peer = key(to);
    if (lnJson(from, 'listchannels').channels.some((c) => c.remote_pubkey === peer && c.initiator)) return;   // one THIS side opened (a-b beside b-a)
    lncli(from, 'connect', `${peer}@127.0.0.1:${PLAN.lnd[to].p2p}`);
    await until(`${from} peers with ${to}`, () => lnJson(from, 'listpeers').peers.some((p) => p.pub_key === peer));
    lnJson(from, 'openchannel', `--node_key=${peer}`, `--local_amt=${sats}`, `--push_amt=${push}`);
    mine(1);
    await until(`${from}'s channel to ${to} leaves pending`, () => { mine(1); return !lnJson(from, 'pendingchannels').pending_open_channels.length; });
  };
  await channel('b', 'a', 5000000, 2000000);
  await channel('a', 'c', 5000000, 0);
  // AND A TO B (kanban #5126): a player's deposit invoice is gateway A's or B's - whichever the wallet asks first - and the other lnd pays it;
  // with b-a alone, an invoice of gateway B had no route ("FAILED" from a)
  await channel('a', 'b', 10000000, 0);
  mine(7);
  await until('every channel active and announced', () => lnJson('b', 'describegraph').edges.length >= 3 && ['a', 'b', 'c'].every((x) => lnJson(x, 'listchannels').channels.every((c) => c.active)), 120);
  // ---- e-cash at each gateway, by a real peg-in ----
  const fed = JSON.parse(gwcli('a', 'info').stdout).federations[0].federation_id;
  const ecash = (x) => { try { const b = JSON.parse(gwcli(x, 'get-balances').stdout).ecash_balances; return Number(b.length ? b[0].ecash_balance_msats : 0); } catch { return 0; } };
  for (const x of ['a', 'b']) {
    if (ecash(x) > 0) continue;
    const r = gwcli(x, 'ecash', 'pegin', '--federation-id', fed);
    const address = (String(r.stdout).match(/bcrt1[0-9a-z]+/) || [])[0];
    if (!address) throw new Error(`gateway ${x} gave no peg-in address: ${String(r.stderr || r.stdout).trim().slice(-200)}`);
    cli('sendtoaddress', address, '0.5');
  }
  mine(14);
  await until('both gateways hold e-cash', () => { mine(1); return ecash('a') > 0 && ecash('b') > 0; }, 180);
  if (!running('lnurl')) startPart('lnurl', process.execPath, [fileURLToPath(import.meta.url), 'lnurl'], { env: { ...env, DEVNET_DIR: D } });
  await until('the LNURL door', () => answers(PLAN.lnurl), 30);
  say({ step: 'liquidity', channels: { 'b-a': lnJson('b', 'listchannels').channels.length, 'a-c': lnJson('c', 'listchannels').channels.length }, ecashMsat: { a: ecash('a'), b: ecash('b') },
    lnurl: lnurlFor(`http://127.0.0.1:${PLAN.lnurl}/.well-known/lnurlp/payee`), tip: Number(cli('getblockcount')), seconds: Math.round((Date.now() - t) / 1000) });
}

// =====================================================================================================================
// lnurl (started by liquidity): LUD-06 on 127.0.0.1, invoices from lnd C
// =====================================================================================================================
async function lnurlDoor() {
  const { createServer } = await import('node:http');
  const { createHash } = await import('node:crypto');
  const descriptionHash = createHash('sha256').update(LNURL_METADATA).digest('hex');
  createServer((req, res) => {
    const send = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    // kanban #3151: a request target that is no URL threw here and ended the devnet process - answered 400
    let u; try { u = new URL(req.url, 'http://x'); } catch { return send(400, { status: 'ERROR', reason: 'that request target is no URL' }); }
    if (u.pathname.startsWith('/.well-known/lnurlp/')) return send(200, lnurlPayRequest(PLAN.lnurl));
    if (u.pathname !== '/invoice') return send(404, { status: 'ERROR', reason: 'no such door' });
    const msat = u.searchParams.get('amount');
    if (!/^[0-9]+$/.test(msat || '')) return send(400, { status: 'ERROR', reason: 'amount in msat' });
    const r = lncli('c', 'addinvoice', `--amt_msat=${msat}`, `--description_hash=${descriptionHash}`, '--expiry=3600');
    console.log(`[lnurl] ${msat} msat -> ${r.status === 0 ? JSON.parse(r.stdout).payment_request.slice(0, 40) : String(r.stderr).trim().slice(-160)}`);
    if (r.status !== 0) return send(500, { status: 'ERROR', reason: String(r.stderr).trim().slice(-160) });
    send(200, { pr: JSON.parse(r.stdout).payment_request, routes: [] });
  }).listen(PLAN.lnurl, '127.0.0.1');
}

// =====================================================================================================================
// runner (started by `up`, in its own process group): the bonds, the rounds, the keeper, the block clock, the control door
// =====================================================================================================================
async function runner() {
  const writeState = (o) => { writeFileSync(path('runner', 'state.json.tmp'), JSON.stringify(o, (k, v) => (typeof v === 'bigint' ? String(v) : v), 1) + '\n');
    execFileSync('mv', [path('runner', 'state.json.tmp'), path('runner', 'state.json')]); };
  const state = { status: 'starting', at: new Date().toISOString(), rounds: [] };
  writeState(state);
  try {
    const { stakeLockPort } = await import('../src/stake-lock-port.js');
    const { inviteForGuardians } = await import('../src/invite.js');
    const { bitcoindRpc } = await import('../src/chain-rpc.js');
    const { toHex } = await import('../../arena-protocol/src/hash.js');
    const { decodeRoundContract } = await import('../../arena-protocol/src/contracts.js');
    // THE FIRST BOND OF EACH NODE IS POSTED BY THE ATTACHED RUNNER (round-2of2.mjs): its secret read from the
    // node's own store, read-only, and the advertisement says what the running node says - its endpoint, that it is a
    // guardian and where, and which key of the federation it holds
    process.env.ARENA_POST_FIRST_BONDS = '1';
    // A DEVNET THAT SLASHES: every first bond on template 3 under census key 0, its presig posted beside it (round-2of2.mjs)
    if (SLASH) process.env.ARENA_BOND_TEMPLATE3_KEY = JSON.parse(readFileSync(path('census', 'key0.json'), 'utf8')).publicKey;
    const { standUpRound } = await import('./round-2of2.mjs');
    const lock = stakeLockPort({ bin: LOCK, dataDir: path('clients', 'runner') });
    const fed = await lock.guardians();
    if (fed.keys.length !== NODE_COUNT || fed.threshold !== 5) throw new Error(`the federation is ${fed.threshold} of ${fed.keys.length}, not 5 of 7`);
    // EACH NODE ADVERTISES THE KEY ITS OWN GUARDIAN HOLDS: its guardian's peer id (<store>.guardian/local.json) and that peer's
    // broadcast key in the federation's config, as run-testnet4-paid.mjs reads them
    const peers = PLAN.nodes.map((_, k) => {
      const dir = `${storeOf(k)}.guardian`;
      const id = JSON.parse(readFileSync(`${dir}/local.json`, 'utf8')).identity;
      const own = JSON.parse(readFileSync(`${dir}/consensus.json`, 'utf8')).broadcast_public_keys[String(id)];
      const key = fed.keys.find((x) => toHex(x) === own);
      if (!key) throw new Error(`${dir}: its guardian's key (peer ${id}) is not one the federation's config names`);
      return { id: Number(id), key };
    });
    const guardianOf = peers.map((p) => [{ federationId: fed.federationId, guardianKey: p.key }]);
    // THE INVITE NAMES EVERY GUARDIAN, each at its node's /guardian door, by its own peer id
    const invite = inviteForGuardians(fed.federationId, PLAN.nodes.map((port, k) => ({ url: guardianUrl(port), peer: peers[k].id })));
    const cliW = (...a) => cli(...a);
    const rpc = bitcoindRpc({ url: `${RPC_URL}/wallet/${WALLET}`, cookiePath: COOKIE() });
    // THE CHAIN ITSELF AT /headers: the seats serve this file, and a client that builds a committee on its own, as a paying one does,
    // proves its bonds into it. It names the chain's genesis as its anchor (ANCHOR_HASH in tools/tn4-live-run.mjs): no compiled-in
    // anchor names a private chain. Only blocks above the file are read; a reorg is not a case here, the devnet is its only miner.
    let kept = 0, prior = Buffer.alloc(0), writing = false;
    const writeHeaders = async () => {
      const tip = Number(await rpc('getblockcount', []));
      if (tip + 1 === kept) return;
      const out = Buffer.alloc((tip + 1) * 80);
      prior.copy(out, 0, 0, kept * 80);
      for (let h = kept; h <= tip; h++) Buffer.from(await rpc('getblockheader', [await rpc('getblockhash', [h]), false]), 'hex').copy(out, h * 80);
      // the shared directory (auditors, the second federation) and each seat's own (kanban #5126)
      for (const d of ['proof', ...PLAN.nodes.map((_, k) => `proof-${k + 1}`)]) {
        mkdirSync(path('runner', d), { recursive: true });
        writeFileSync(path('runner', d, 'headers.bin.tmp'), out);
        execFileSync('mv', [path('runner', d, 'headers.bin.tmp'), path('runner', d, 'headers.bin')]);
      }
      prior = out; kept = tip + 1;
    };
    setInterval(() => { if (writing) return; writing = true; writeHeaders().catch((e) => console.error(`[headers] ${e.message}`)).finally(() => { writing = false; }); }, 10000);
    const stake = BigInt(env.DEVNET_PAID_STAKE_MSAT || 10000000);
    const [pa, pb, ...more] = PLAN.nodes;
    const regs = await registrations();
    const { fromHex } = await import('../../arena-protocol/src/hash.js');
    // A GAME OF SEVERAL VERSIONS (kanban #5126: DEVNET_APPS names every version of btc-updown-15m, each one's parent must be held): a round
    // is opened on its newest - the version a test proves - unless DEVNET_GAME_ID names another by its game id (hex, a prefix will do)
    const newestReg = (name) => {
      const all = regs.filter((x) => x.name === name);
      const want = String(env.DEVNET_GAME_ID || '').toLowerCase();
      const named = want ? all.find((x) => toHex(x.gameId).startsWith(want)) : null;
      return named || all.sort((a, b) => Number((b.manifest && b.manifest.version) || 0) - Number((a.manifest && a.manifest.version) || 0))[0];
    };
    /** A free round of a game other than nextblock: its game, its core and config (the first the game installed), its whole run. */
    const fieldsOf = (name) => {
      const g = newestReg(name);
      if (!g) throw new Error(`this devnet hosts no game ${name}: ${regs.map((x) => x.name).join(', ')}`);
      // DEVNET_NB_NEWEST=1 (kanban #5410): a Next Block round of its newest hosted version (its game, core and config), as for any other game - the
      // default stays the runner's own nextblock round
      if (g.name === 'nextblock' && env.DEVNET_NB_NEWEST !== '1') return {};
      // A MARKET (kanban #3898, #3981): an attested game runs no game code - its game id, no core, no config, no run (tools/games-regtest.mjs MARKET_FIELDS)
      if (!g.cores || !g.cores.size) return { gameId: g.gameId, simCoreHash: new Uint8Array(32), configHash: new Uint8Array(32), blockTicks: 0 };
      const [coreHash, core] = [...g.cores.entries()][0];
      return { gameId: g.gameId, simCoreHash: fromHex(coreHash), configHash: fromHex([...core.configs.keys()][0]), blockTicks: g.manifest.runTicksMax };
    };
    // THE FIRST ROUND IS THE LOBBY'S FREE ONE, the paid one beside it (openNext): a paid round that a node refuses does not
    // take the devnet down with it - it is said, and the free round still plays
    const round = await standUpRound({ host: '127.0.0.1', portA: pa, portB: pb, extraPorts: more, store: path('runner'), network: 'regtest',
      // DEVNET_DONATION_SET=lnurl (kanban #1044): the set's recipients door on 18777 is the harness's (tools/named-offence-devnet.mjs donation-resend),
      // so the runner binds none - measured 2026-11-06 on s29b/s29c: both bound it and the runner's, with no Lightning node to invoice from, took every ask
      ...(env.DEVNET_DONATION_SET === 'lnurl' ? { donationRecipients: null } : {}),
      // each node's own store, read-only, for the secret its first bond is posted with
      storePaths: PLAN.nodes.map((_, k) => storeOf(k)),
      wallet: WALLET, cli: cliW, rpc, federationId: fed.federationId, invite, guardianOf, entryWindowMs: BigInt(FREE_WINDOW_MS),
      signerNode: { closeAtEnd: true }, page: PAGE,
      // THE GAMES THE BONDS ADVERTISE (hostedGames): every game the nodes host, so a round of any of them finds its committee
      plugins: regs,
      attach: { fundedFile: path('runner', 'funded.txt'), proofDir: path('runner', 'proof') } });
    Object.assign(state, { federationId: toHex(fed.federationId), invite, lobbyUrl: round.lobbyUrl, roundUrl: round.url, freeRound: round.id });
    // EACH SEAT'S OWN BOND PROOF (kanban #5126): the free round's census as node 1 serves it (GET /census: every bond with its merkle branch in
    // its block), each entry handed to the seat whose key its advertisement names, as { hex, merkle, pos } (+ update, reaffirm) - the shape
    // join.js bondProvider reads. Until every seat has one it is tried again each 20 s.
    const { advertInTransaction } = await import('../../arena-protocol/src/census.js');
    const asBond = (e) => ({ hex: e.transaction, merkle: e.branch, pos: e.position });
    let proofsLeft = new Set(PLAN.nodes.map((_, k) => k));
    const seatProofs = async () => {
      if (!proofsLeft.size) return;
      try {
        const r = await fetch(`${nodeUrl(0)}/census?round=${round.id}`);
        if (!r.ok) throw new Error(`GET /census ${r.status}: ${(await r.text()).slice(0, 120)}`);
        const byNode = new Map();
        for (const e of (await r.json()).entries || []) {
          const a = advertInTransaction(fromHex(e.transaction));
          if (a && a.nodePubkey) byNode.set(toHex(a.nodePubkey), { ...asBond(e), ...(e.update ? { update: asBond(e.update) } : {}), ...(e.reaffirm ? { reaffirm: asBond(e.reaffirm) } : {}) });
        }
        for (const k of [...proofsLeft]) {
          const id = await fetch(`${nodeUrl(k)}/identity`).then((x) => (x.ok ? x.arrayBuffer() : null)).catch(() => null);
          const bond = id && byNode.get(Buffer.from(id).toString('hex'));
          if (!bond) continue;
          mkdirSync(path('runner', `proof-${k + 1}`), { recursive: true });
          writeFileSync(path('runner', `proof-${k + 1}`, 'bond.json'), JSON.stringify(bond));
          proofsLeft.delete(k);
        }
        say({ step: 'seat bond proofs', written: PLAN.nodes.length - proofsLeft.size, of: PLAN.nodes.length });
      } catch (e) { console.error(`[bond proofs] ${e.message}`); }
    };
    await seatProofs();
    const proofTimer = setInterval(() => { if (!proofsLeft.size) clearInterval(proofTimer); else seatProofs(); }, 20000);
    const contractOf = async (id) => {
      const r = await fetch(`${nodeUrl(0)}/round?id=${id}`);
      if (!r.ok) throw new Error(`node 1 holds no round ${id.slice(0, 16)}: ${r.status}`);
      return decodeRoundContract(new Uint8Array(await r.arrayBuffer()));
    };
    const note = async (id, kind) => {
      const c = await contractOf(id);
      state.rounds.push({ id, kind, stakeMsat: String(c.stakeMsat), startMs: Number(c.startTimeMs), entryCloseMs: Number(c.entryCloseMs),
        start: new Date(Number(c.startTimeMs)).toISOString(), entryClose: new Date(Number(c.entryCloseMs)).toISOString() });
      state.rounds = state.rounds.slice(-40);
      state.at = new Date().toISOString();
      writeState(state);
    };
    await note(round.id, 'free');
    // ONE OPENING AT A TIME: the keeper, a play and the block clock all mine and fund on the one wallet
    let chain = Promise.resolve();
    const serial = (fn) => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };
    const open = (kind, fields) => serial(async () => { const id = await round.openNext(fields); await note(id, kind); return id; });
    try { state.paidRound = await open('paid', { stakeMsat: stake, entryAfterStartMs: PAID_WINDOW_MS }); }
    catch (e) { state.paidWhy = e.message; console.error(`[devnet] the paid round was not opened: ${e.message}`); }
    state.status = 'up';
    writeState(state);
    console.log(`[devnet] up: free ${round.id} paid ${state.paidRound || '-'} lobby ${round.lobbyUrl}`);

    // THE KEEPER: a free and a paid round always open for entries in the lobby
    // (DEVNET_KEEPER=0: none, for a tool that mines to exact heights and opens what it needs at the control door)
    const kinds = [['free', { stakeMsat: 0n, entryAfterStartMs: FREE_WINDOW_MS }], ...(state.paidRound ? [['paid', { stakeMsat: stake, entryAfterStartMs: PAID_WINDOW_MS }]] : [])];
    // A FAILED OPENING WAITS BEFORE THE NEXT (kanban #784, measured 2026-11-10 on the census run: after one node stopped, every opening failed
    // after its beacon loop had mined its 8 x 6 blocks, and the keeper tried again 15 s later - ~80 blocks a minute for 68 min, 5,400 blocks
    // past the census, so every census window moved on). Each failure doubles the wait, 1 min up to 30; an opening that works resets it.
    const backoff = new Map();
    if (env.DEVNET_KEEPER !== '0') setInterval(() => {
      for (const [kind, fields] of kinds) {
        if (state.rounds.some((r) => r.kind === kind && r.entryCloseMs > Date.now() + KEEP_LEAD_MS) || state.opening === kind) continue;
        const b = backoff.get(kind);
        if (b && Date.now() < b.next) continue;
        state.opening = kind;
        open(kind, fields).then((id) => { backoff.delete(kind); console.log(`[keeper] ${kind} ${id}`); }, (e) => {
          const waitMs = Math.min(b ? b.waitMs * 2 : 60000, 1800000);
          backoff.set(kind, { waitMs, next: Date.now() + waitMs });
          console.error(`[keeper] ${kind} not opened: ${e.message} - next try in ${waitMs / 1000} s`);
        }).finally(() => { state.opening = null; });
      }
    }, 15000);
    // THE BLOCK CLOCK: the chain moves on its own once the rounds are up
    const every = Number(env.DEVNET_BLOCK_SECONDS ?? 30);
    if (every > 0) setInterval(() => serial(async () => cli('generatetoaddress', '1', cli('getnewaddress'))).catch((e) => console.error(`[clock] ${e.message}`)), every * 1000);
    // THE CONTROL DOOR, 127.0.0.1 only: GET /state; POST /open-free?windowMs= opens a free round for one play
    const { createServer } = await import('node:http');
    createServer(async (req, res) => {
      const send = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      try {
        const u = new URL(req.url, 'http://x');
        if (req.method === 'GET' && u.pathname === '/state') return send(200, state);
        if (req.method === 'POST' && u.pathname === '/open-free') {
          const windowMs = Math.max(30000, Math.min(Number(u.searchParams.get('windowMs') || PLAY_WINDOW_MS), 3600000));
          const fields = fieldsOf(u.searchParams.get('game') || 'nextblock');
          const id = await open('play', { stakeMsat: 0n, entryAfterStartMs: windowMs, fields });
          return send(201, state.rounds.find((r) => r.id === id));
        }
        // POST /open-paid?stakeMsat=&windowMs= opens a paid round
        if (req.method === 'POST' && u.pathname === '/open-paid') {
          const windowMs = Math.max(60000, Math.min(Number(u.searchParams.get('windowMs') || PAID_WINDOW_MS), 3600000));
          // &game= a hosted game's round (kanban #1412: a head-to-head RPS round); &objectionMs= its objection window (under 600 s: the H2H short window)
          const g = u.searchParams.get('game'), om = u.searchParams.get('objectionMs');
          // &censusHeight= (kanban #3896): a census at a later height than the first round's - bonds posted after `up` (the audit-only nodes, `devnet.mjs auditors`) are in it
          const ch = u.searchParams.get('censusHeight');
          // a game whose plugin names its round fields (RPS_ROUND_FIELDS: run length, start deadline, min score) gets them
          // (its timing only, kanban #3981: the game, its core and its config are the hosted registration's - a 2.0 body built on v14 is not v1's game)
          const own = g === 'rock-paper-scissors' ? (({ gameId, simCoreHash, configHash, ...timing }) => timing)((await import('../../rock-paper-scissors/plugin/rock-paper-scissors.js')).RPS_ROUND_FIELDS) : {};
          const fields = { ...(g ? { ...fieldsOf(g), ...own } : {}), ...(om ? { objectionWindowMs: BigInt(Math.max(5000, Math.min(Number(om), 3600000))) } : {}), ...(ch ? { censusHeight: Number(ch) } : {}) };
          // A MARKET ON A PERIOD (kanban #3898, #3981): its entries close on its UTC grid - the end of its window (attested.js marketWindowOf), the
          // first grid point at least &leadMs ahead (default: a whole period and 6 min - its WINDOW must open after the round's start, since a
          // market is seated 120 s before the earlier of the two, seating.js seatingCloseMs) - and its locks run as long as its terms say it is
          // settled by (lock-expiry.js)
          const reg = g ? newestReg(g) : null, period = reg && reg.manifest && typeof reg.manifest.roundPeriodMs === 'bigint' ? reg.manifest.roundPeriodMs : 0n;
          const market = reg && (!reg.cores || !reg.cores.size) && period > 0n;
          // ITS KIND, AS ITS DEFINITION NAMES IT (kanban #4410): the market shape's book or pool, on a round of protocol 40 or later (below 40 none)
          const shapeKind = market && Array.isArray(reg.manifest.duty) ? (reg.manifest.duty.find((d) => d && d.kind === 3 && d.marketKind) || {}).marketKind : null;
          if (shapeKind && Number(env.ARENA_PROTOCOL_VERSION || 1) >= 40) fields.marketKind = shapeKind;
          const marketKind = market ? await (async () => {
            const { marketExpiryBlocks } = await import('../../arena-protocol/src/lock-expiry.js');
            const lead = BigInt(Math.max(Number(period) + 360000, Number(u.searchParams.get('leadMs') || Number(period) + 540000)));
            const closeAt = ((BigInt(Date.now()) + lead + period - 1n) / period) * period;
            // AND ITS SEATING AFTER IT IS POSTED (round-2of2.mjs selfSeatLeadMs, kanban #3900): with an exact entry close a round got no seats' lead,
            // started 45 s after it was opened and its seating had closed before any seat held it (measured on dn3981: "that round has no seats yet")
            return { seatItself: true, entryCloseAtMs: closeAt, stakeExpiryFor: (c) => { const x = marketExpiryBlocks(c, reg.manifest.marketTerms); if (!x.ok) throw new Error(x.why); return x.blocks; } };
          })() : {};
          const id = await open('paid', { stakeMsat: BigInt(u.searchParams.get('stakeMsat') || stake), entryAfterStartMs: windowMs, ...marketKind, ...(Object.keys(fields).length ? { fields } : {}) });
          return send(201, state.rounds.find((r) => r.id === id));
        }
        // POST /open-grid?stakeMsat=&slots=&windowMs=&leadMs=&censusHeight= (kanban #1346, ARENA_GRID_REGTEST=1): a paid grid of series rounds - the
        // rounds that count (#1218) - published on this chain; answers its first rounds' ids, starts and census height once posted to the seats
        if (req.method === 'POST' && u.pathname === '/open-grid') {
          const { decodeRoundContract, roundId } = await import('../../arena-protocol/src/contracts.js');
          const { toHex, fromHex } = await import('../../arena-protocol/src/hash.js');
          const windowMs = BigInt(Math.max(60000, Number(u.searchParams.get('windowMs') || 180000)));
          const slots = Math.max(1, Math.min(Number(u.searchParams.get('slots') || 4), 40));
          const committee = BigInt(Date.now() + Number(u.searchParams.get('leadMs') || 120000));
          // a grid starts at least 45 min after its committee time (series.js gridIsValid): the first close is lead + start + a window on
          const leadMin = 2700000n;
          const firstClose = committee + leadMin + 60000n + windowMs;
          const ch = u.searchParams.get('censusHeight');
          const ds = u.searchParams.get('donationSetId');
          const fields = { ...(ch ? { censusHeight: Number(ch) } : {}), ...(ds ? { donationSetId: fromHex(ds) } : {}) };
          // ANSWERED ONCE PUBLISHED: the grid's rounds are posted to the seats only after its beacon (45 min past its committee time, the grid rule),
          // so that part goes on in the background and is logged; a second grid does not wait for the first
          const answer = await new Promise((done) => {
            round.openGrid({ stakeMsat: BigInt(u.searchParams.get('stakeMsat') || stake), ...(Object.keys(fields).length ? { fields } : {}) },
              { slots, tables: 1, windowMs, entryAfterStartMs: windowMs, firstCloseMs: firstClose, committeeTimeMs: committee,
                onPublished: (p) => done({ ok: true, published: p }) })
              .then((got) => { console.log(`[grid] ${got.ok ? 'posted' : 'not posted'}: ${JSON.stringify({ txid: got.txid, why: got.why || null, posted: got.posted || null }).slice(0, 400)}`); done({ ok: !!got.ok, why: got.why || null, got }); },
                (e) => { console.error(`[grid] ${e.message}`); done({ ok: false, why: e.message }); });
          });
          const published = answer.published || null;
          const ids = (published && published.contracts ? published.contracts : []).map((h) => { const c = decodeRoundContract(fromHex(h)); return { id: toHex(roundId(c)), start: Number(c.startTimeMs), close: Number(c.entryCloseMs), censusHeight: c.censusHeight }; });
          return send(answer.ok ? 201 : 409, { ok: !!answer.ok, why: answer.why || null, txid: published ? published.txid : null, rounds: ids });
        }
        // POST /open-day?game=&dayMs=&leadMs= (kanban #3990): a day round of a game whose manifest names the day shape (ruling 12010) - free, its
        // run the template's, starting at the next multiple of the day (dayMs: a regtest devnet's short day; 86,400,000 the UTC day) at least
        // leadMs ahead, its entry close round_end - (run + 2 x start deadline), so every seat closes it at the day's end
        if (req.method === 'POST' && u.pathname === '/open-day') {
          const { dayEntryCloseMs, dayShapeOf } = await import('../../arena-protocol/src/day-round.js');
          const { START_DEADLINE_TICKS } = await import('../../arena-protocol/src/constants.js');
          const g = u.searchParams.get('game') || 'orange-pill-run', reg = newestReg(g);
          const shape = reg && dayShapeOf(reg.manifest);
          if (!shape) return send(409, { why: `${g} names no day shape in its manifest` });
          const dayMs = BigInt(u.searchParams.get('dayMs') || 1800000), lead = BigInt(u.searchParams.get('leadMs') || 600000);
          const start = ((BigInt(Date.now()) + lead) / dayMs + 1n) * dayMs;
          const fields = { ...fieldsOf(g), blockTicks: shape.runTicks, startTimeMs: start, objectionWindowMs: 600000n, minScore: Number(reg.manifest.minScore || 0),
            entryCloseMs: dayEntryCloseMs(start, { dayMs, runTicks: shape.runTicks, deadlineTicks: START_DEADLINE_TICKS }),
            protocolVersion: Math.max(40, Number(reg.manifest.requiredProtocolVersion || 0)) };
          const id = await open('day', { stakeMsat: 0n, committeeAtMs: start - lead / 2n, fields });
          return send(201, state.rounds.find((r) => r.id === id));
        }
        send(404, { why: 'GET /state, POST /open-free, POST /open-paid, POST /open-grid, POST /open-day' });
      } catch (e) { send(500, { why: e.message }); }
    }).listen(PLAN.control, '127.0.0.1');
  } catch (e) {
    Object.assign(state, { status: 'failed', why: e.message, at: new Date().toISOString() });
    writeState(state);
    console.error(e.stack || e.message);
    process.exit(1);
  }
}

// =====================================================================================================================
// page (with DEVNET_PAGE_DIR): the built page, served as games-regtest.mjs serves it
// =====================================================================================================================
async function page() {
  const { servePage } = await import('./round-2of2.mjs');
  const s = await servePage(PAGE_DIR, { host: '127.0.0.1', port: PLAN.page });
  console.log(`[page] ${PAGE_DIR} on http://127.0.0.1:${s.port}`);
}

// =====================================================================================================================
// status
// =====================================================================================================================
async function status() {
  const parts = PARTS.map((n) => { const p = readPid(n); return p ? { name: n, pid: p.pid, running: alive(p.pid), since: p.started } : null; }).filter(Boolean);
  let tip = null;
  if (BTC && running('bitcoind')) { try { tip = Number(cli('getblockcount')); } catch (e) { tip = `no answer: ${e.message.slice(0, 80)}`; } }
  const nodes = await Promise.all(PLAN.nodes.map(async (port, k) => {
    const out = { node: k + 1, port, up: await answers(port) };
    if (!out.up) return out;
    try { const g = await getJson(`${nodeUrl(k)}/guardian`, 5000); out.guardian = g.guardian === true; out.guardianApi = await answers(PLAN.guardians[k].api); } catch (e) { out.guardian = e.message; }
    return out;
  }));
  let rounds = [];
  if (nodes[0].up) {
    try {
      const list = (await getJson(`${nodeUrl(0)}/rounds?all=1`, 10000)).rounds || [];
      rounds = list.map((r) => ({ id: r.id, game: r.game && r.game.name, stakeMsat: r.stakeMsat, entryOpen: r.entryOpen,
        start: r.startTimeMs ? new Date(Number(r.startTimeMs)).toISOString() : undefined, entryClose: r.entryCloseMs ? new Date(Number(r.entryCloseMs)).toISOString() : undefined }));
    } catch (e) { rounds = [{ error: e.message }]; }
  }
  let runnerState = null;
  try { const s = JSON.parse(readFileSync(path('runner', 'state.json'), 'utf8')); runnerState = { status: running('runner') ? s.status : `not running (it last said ${s.status})`, freeRound: s.freeRound, paidRound: s.paidRound, paidWhy: s.paidWhy, lobby: s.lobbyUrl, opened: s.rounds.length }; } catch { /* none yet */ }
  const ports = await Promise.all(PLAN.all.map(async (x) => ({ ...x, listening: await answers(x.port) })));
  say({ step: 'status', dir: D, parts, tip, nodes, runner: runnerState,
    listening: ports.filter((x) => x.listening).map((x) => x.port), notListening: ports.filter((x) => !x.listening && x.what !== 'page' && x.what !== 'bitcoind p2p' && !x.what.endsWith(' iroh') && x.what !== 'lnurl door' && !x.what.startsWith('lnd c')).map((x) => `${x.port} ${x.what}`),
    rounds: rounds.slice(-12) });
}

// =====================================================================================================================
// play: one headless entry through a free round, end to end, and each seat's signed result
// =====================================================================================================================
async function play() {
  const { toHex, fromHex, sha256 } = await import('../../arena-protocol/src/hash.js');
  const { decodeRoundContract, roundId, encodeEntryContract, entryId } = await import('../../arena-protocol/src/contracts.js');
  const { worldIsShared } = await import('../../arena-protocol/src/seed.js');
  const { sharedWorldOf } = await import('../../arena-protocol/src/known-game.js');
  const { worldSeedFor } = await import('../../arena-client/src/join.js');
  const { signedBatchOf, batchId } = await import('../../arena-protocol/src/batch.js');
  const { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } = await import('../../arena-protocol/src/checkpoint.js');
  const { SIGNED_RECEIPT_BYTES } = await import('../../arena-protocol/src/receipt.js');
  const { receiptsNeeded } = await import('../../arena-protocol/src/threshold.js');
  const { roundEndMs } = await import('../../arena-protocol/src/first-mark.js');
  const { cutSignedResults, splitSignedResult, decodePlayerResult, resultId } = await import('../../arena-protocol/src/result.js');
  const { drivenTape, bedFrom, GENESIS_HASH } = await import('../test/window-fixture.js');
  const { NEXTBLOCK_CORES } = await import('../../nextblock/plugin/truck-cores.js');
  const { schnorr, secp256k1 } = await import('@noble/curves/secp256k1.js');
  const { ed25519 } = await import('@noble/curves/ed25519.js');
  const { default: WebSocket } = await import('ws');
  const { randomBytes } = await import('node:crypto');
  const t0 = Date.now();
  const rand = (n) => new Uint8Array(randomBytes(n));
  // ---- THE ROUND: the one named, else a free round the runner opens for this play ----
  const args = process.argv.slice(3);
  const gameAt = args.indexOf('--game');
  const gameName = gameAt >= 0 ? args[gameAt + 1] : 'nextblock';
  let rid = args.find((a, i) => /^[0-9a-f]{64}$/.test(a) && args[i - 1] !== '--game');
  if (!rid) {
    const r = await fetch(`http://127.0.0.1:${PLAN.control}/open-free?game=${encodeURIComponent(gameName)}`, { method: 'POST', signal: AbortSignal.timeout(600000) }).catch((e) => { throw new Error(`the runner does not answer on ${PLAN.control} (${e.message}): run up first`); });
    const got = await r.json();
    if (!r.ok) throw new Error(`the runner opened no round: ${got.why}`);
    rid = got.id;
  }
  const copies = await Promise.all(NODES.map(async (n) => { try { const x = await fetch(`${n}/round?id=${rid}`); return x.ok ? toHex(new Uint8Array(await x.arrayBuffer())) : `HTTP ${x.status}`; } catch (e) { return `down ${e.message}`; } }));
  if (new Set(copies).size !== 1 || !/^[0-9a-f]+$/.test(copies[0])) throw new Error(`the seven nodes do not all hold round ${rid.slice(0, 16)}: ${copies.map((h) => h.slice(0, 12)).join(' ')}`);
  const c = decodeRoundContract(fromHex(copies[0]));
  if (toHex(roundId(c)) !== rid) throw new Error('the nodes answered another round');
  if (c.stakeMsat !== 0n) throw new Error(`round ${rid.slice(0, 16)} takes a stake of ${c.stakeMsat} msat: play drives free rounds only`);
  say({ step: 'round', id: rid, game: gameName, seats: copies.length, start: new Date(Number(c.startTimeMs)).toISOString(), entryClose: new Date(Number(c.entryCloseMs)).toISOString(), blockTicks: c.blockTicks });
  // ---- THE ENTRY: a free one - no stake, no shares, no lock - under a fresh player key and session key ----
  let sk; do { sk = secp256k1.utils.randomSecretKey(); } while (secp256k1.getPublicKey(sk, true)[0] !== 0x02);
  const player = schnorr.getPublicKey(sk);
  const session = ed25519.utils.randomSecretKey();
  const z32 = new Uint8Array(32);
  const entry = { roundId: fromHex(rid), playerPubkey: player, sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: sha256(rand(32)),
    stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0,
    worldSecret: worldIsShared(c, sharedWorldOf(c.gameId)) ? z32 : rand(32), vssSharesRef: z32, stakePoint: new Uint8Array(33),
    feePreimage: z32, stakeLockOutpoint: { txid: z32, outIdx: 0n }, feeLockOutpoint: { txid: z32, outIdx: 0n }, claimKeyAttestationRef: z32 };
  const eid = toHex(entryId(entry));
  const took = await Promise.all(NODES.map(async (n) => { const r = await fetch(`${n}/entry`, { method: 'POST', body: encodeEntryContract(entry) }); return { node: n, status: r.status, said: (await r.text()).slice(0, 120) }; }));
  say({ step: 'entry', entry: eid, took: took.filter((x) => x.status < 300).length, refused: took.filter((x) => x.status >= 300) });
  if (took.filter((x) => x.status < 300).length < receiptsNeeded(c.gameVerifySlots)) throw new Error('fewer seats than needed took the entry');
  mkdirSync(path('plays'), { recursive: true });
  writeFileSync(path('plays', `${eid}.json`), JSON.stringify({ round: rid, entry: eid, entryHex: toHex(encodeEntryContract(entry)), at: new Date().toISOString() }) + '\n');
  // ---- THE RUN: the world the round's randomness seeds, played by the round's own core. Nextblock is driven to the gate
  // (window-fixture drivenTape, the truck's closed-loop driver, with the bed's load at tick 0); any other game presses a
  // fixed pattern of first words (0 .. 9), the other four 0 - enough to show its core, its marks and its replay agree ----
  // THE SEATS READ THE BEACON FROM THEIR OWN CHAIN ON THEIR OWN CADENCE: asked again, and on a chain with no block clock a block now and then
  let seed = null;
  for (let n = 0; !seed; n++) {
    try { seed = await worldSeedFor({ entry, round: rid, nodes: NODES, contract: c }); } catch (e) {
      if (n >= 40) throw e;
      if (n % 5 === 4 && env.DEVNET_BLOCK_SECONDS === '0') mine(1);
      await wait(3000);
    }
  }
  const reg = (await registrations()).find((g) => toHex(g.gameId) === toHex(c.gameId));
  if (!reg) throw new Error(`round ${rid.slice(0, 16)} is a game this devnet does not host`);
  const truck = reg.name === 'nextblock';
  const core = truck ? NEXTBLOCK_CORES.get(toHex(c.simCoreHash)) : reg.cores.get(toHex(c.simCoreHash));
  if (!core) throw new Error(`the round names core ${toHex(c.simCoreHash).slice(0, 16)}, which ${reg.name} does not install`);
  const config = core.configs.get(toHex(c.configHash)) || {};
  const N = c.blockTicks, FIRST = Math.min(60, c.blockTicks);
  const loadsAt0 = truck ? bedFrom(0) : [];
  const drive = truck ? drivenTape(seed.seedWord, N) : { tape: Array.from({ length: N }, (_, t) => [(t * 7 + 3) % 10, 0, 0, 0, 0]) };
  const A = truck ? core.adapter : (await import(core.url)).CORE;
  const st = A.start(seed.seedWord, config, { runTicks: N, ...(seed.slot === undefined ? {} : { slot: seed.slot }) });
  const ev = A.eventsOf({ loads: loadsAt0 });
  const stateAt = [];
  for (let t = 0; t < N; t++) { ev.before(st, t); A.step(st, drive.tape[t]); if (t + 1 === FIRST || t + 1 === N) stateAt[t + 1] = A.stateHash(st); }
  const local = A.result(st);
  say({ step: 'driven locally', seedWord: seed.seedWord, ticks: N, outcome: local.outcome, score: local.score, finalState: stateAt[N] });
  // ---- ITS BATCHES AND MARKS, as the page publishes them: 60 ticks and a first mark, then 600 at a time and a last mark ----
  const sign = (m) => joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), session));
  const msgs = [];
  let previousHash = GENESIS_HASH, previousMark = NO_PREVIOUS;
  for (let from = 0; from < N;) {
    const to = from === 0 ? FIRST : Math.min(N, from + 600);
    const b = { roundId: fromHex(rid), entryId: fromHex(eid), previousHash, firstTick: from, ticks: drive.tape.slice(from, to), liquidations: [], loads: from === 0 ? loadsAt0 : [] };
    msgs.push([signedBatchOf(b, (id) => ed25519.sign(id, session)), `batch ${from}..${to - 1}`]);
    previousHash = batchId(b);
    if (to === FIRST || to === N) {
      const m = { roundId: fromHex(rid), entryId: fromHex(eid), tick: to, stateHash: fromHex(stateAt[to]), inputChainHash: previousHash, previousHash: previousMark, sessionPubkey: entry.sessionPubkey };
      msgs.push([sign(m), `mark ${to}`]);
      previousMark = checkpointId(m);
    }
    from = to;
  }
  const sayAt = (node, message) => new Promise((ok, no) => {
    const ws = new WebSocket(`${node.replace(/^http/, 'ws')}/play`);
    const t = setTimeout(() => { try { ws.close(); } catch { /* closed */ } no(new Error('no answer in 20 s')); }, 20000);
    ws.on('open', () => ws.send(message));
    ws.on('message', (d, bin) => { clearTimeout(t); ok(bin ? new Uint8Array(d) : d.toString()); ws.close(); });
    ws.on('error', (e) => { clearTimeout(t); no(e); });
  });
  const waitMs = Number(c.startTimeMs) - Date.now() + 2000;
  if (waitMs > 0) { say({ step: 'waiting for the start', seconds: Math.round(waitMs / 1000) }); await wait(waitMs); }
  const published = await Promise.all(NODES.map(async (n) => {
    // a batch is answered with the ticks it stored, a mark with the seat's signed receipt for it
    let receipts = 0, batches = 0; const other = [];
    for (const [m, kind] of msgs) {
      let got; try { got = await sayAt(n, m); } catch (e) { got = `error ${e.message}`; }
      if (got instanceof Uint8Array && got.length === SIGNED_RECEIPT_BYTES) receipts++;
      else if (kind.startsWith('batch') && /^\d+$/.test(String(got))) batches++;
      else other.push(`${kind}: ${got instanceof Uint8Array ? `${got.length} bytes` : String(got).slice(0, 80)}`);
    }
    return { node: n, batches, receipts, ...(other.length ? { other: other.slice(0, 3) } : {}) };
  }));
  say({ step: 'published', batches: msgs.filter(([, k]) => k.startsWith('batch')).length, marks: msgs.filter(([, k]) => k.startsWith('mark')).length,
    batchesTakenPerSeat: published.map((p) => p.batches), receiptsPerSeat: published.map((p) => p.receipts), refused: published.filter((p) => p.other) });
  // ---- THE CLOSE: each seat closes the round at its end, replays the run in the core's sandbox and signs a result ----
  const endMs = Number(roundEndMs(c));
  say({ step: 'waiting for the close', roundEnd: new Date(endMs).toISOString(), seconds: Math.max(0, Math.round((endMs - Date.now()) / 1000)) });
  if (endMs > Date.now()) await wait(endMs - Date.now());
  const needed = receiptsNeeded(c.gameVerifySlots);
  let signed = [];
  for (const until = Date.now() + 10 * 60000; Date.now() < until;) {
    signed = [];
    for (const n of NODES) {
      try {
        const r = await fetch(`${n}/results?round=${rid}&entry=${eid}`);
        for (const one of cutSignedResults(new Uint8Array(await r.arrayBuffer()))) {
          const { body, signature } = splitSignedResult(one);
          const res = decodePlayerResult(body);
          let ok = false; try { ok = schnorr.verify(signature, resultId(res), res.nodePubkey); } catch { ok = false; }
          signed.push({ seat: n, signer: toHex(res.nodePubkey), outcome: res.outcome, score: res.score, transcriptHash: toHex(res.transcriptHash), signatureValid: ok, bytes: toHex(one) });
        }
      } catch { /* asked again */ }
    }
    const distinct = new Map(signed.filter((s) => s.signatureValid).map((s) => [s.signer, s]));
    if (distinct.size >= needed) break;
    await wait(5000);
  }
  const bySigner = [...new Map(signed.filter((s) => s.signatureValid).map((s) => [s.signer, s])).values()];
  const agree = bySigner.filter((s) => s.outcome === bySigner[0]?.outcome && s.score === bySigner[0]?.score && s.transcriptHash === bySigner[0]?.transcriptHash);
  const final = agree.length >= needed;
  say({ step: 'signed result', round: rid, entry: eid, signers: bySigner.length, agreeing: agree.length, needed, final,
    outcome: agree[0]?.outcome ?? null, score: agree[0]?.score ?? null, transcriptHash: agree[0]?.transcriptHash ?? null,
    localOutcome: local.outcome, localScore: local.score, sameAsLocal: !!agree[0] && agree[0].outcome === local.outcome && agree[0].score === local.score,
    signatures: bySigner.map((s) => ({ signer: s.signer.slice(0, 16), outcome: s.outcome, score: s.score, valid: s.signatureValid })),
    oneSignedResult: agree[0]?.bytes ?? null, seconds: Math.round((Date.now() - t0) / 1000) });
  if (!final) process.exitCode = 1;
}

// =====================================================================================================================
// replay [round entry]: the replay simulator - a seat's stored transcript replayed here, by the node's own replay
// =====================================================================================================================
async function replayCmd() {
  const { toHex, fromHex } = await import('../../arena-protocol/src/hash.js');
  const { decodeRoundContract, decodeEntryContract } = await import('../../arena-protocol/src/contracts.js');
  const { decodeTranscript, flatten, transcriptHash } = await import('../../arena-protocol/src/transcript.js');
  const { cutSignedResults, splitSignedResult, decodePlayerResult } = await import('../../arena-protocol/src/result.js');
  const { decodeCheckpoint, CHECKPOINT_BYTES, SIGNED_CHECKPOINT_BYTES } = await import('../../arena-protocol/src/checkpoint.js');
  const { hostedPlugins, pluginForRound } = await import('../src/plugins.js');
  const { replay } = await import('../src/replay.js');
  let [rid, eid] = process.argv.slice(3);
  if (!rid || !eid) {
    // the newest play, by default
    const plays = existsSync(path('plays')) ? readdirSync(path('plays')).map((f) => JSON.parse(readFileSync(path('plays', f), 'utf8'))).sort((a, b) => (a.at < b.at ? -1 : 1)) : [];
    if (!plays.length) throw new Error('replay <round> <entry>, or play first');
    ({ round: rid, entry: eid } = plays[plays.length - 1]);
  }
  const bin = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(`${u}: ${r.status} ${(await r.text()).slice(0, 120)}`); return { bytes: new Uint8Array(await r.arrayBuffer()), headers: r.headers }; };
  const c = decodeRoundContract((await bin(`${nodeUrl(0)}/round?id=${rid}`)).bytes);
  const entry = decodeEntryContract((await bin(`${nodeUrl(0)}/entry?id=${eid}`)).bytes);
  const randomness = (await bin(`${nodeUrl(0)}/randomness?round=${rid}`)).bytes;
  const t = decodeTranscript((await bin(`${nodeUrl(0)}/transcript?round=${rid}&entry=${eid}`)).bytes);
  // THE PLAYER'S SIGNED MARKS, as the seat received them: /transcript hands the inputs without them (round.js handOver), and
  // the transcript every seat receipted and signed a result over carries them - put back, its hash is the signed one, and
  // the replay checks each mark's state against its own
  const cps = (await bin(`${nodeUrl(0)}/checkpoints?round=${rid}&entry=${eid}`)).bytes;
  t.marks = Array.from({ length: Math.floor(cps.length / SIGNED_CHECKPOINT_BYTES) }, (_, i) => cps.subarray(i * SIGNED_CHECKPOINT_BYTES, (i + 1) * SIGNED_CHECKPOINT_BYTES));
  const marks = t.marks.map((m) => decodeCheckpoint(m.subarray(0, CHECKPOINT_BYTES)));
  // THE GAMES THIS DEVNET'S NODES HOST, checked as a node checks them (plugins.js), and the round's core, config and world
  const found = pluginForRound(c, hostedPlugins(await registrations()));
  if (!found.ok) throw new Error(found.why);
  const core = { ...found.core, config: found.config, runTicks: found.runTicks,
    world: { configHash: c.configHash, censusRoot: c.censusRoot, roundId: fromHex(rid), sharedWorld: [...found.plugin.sharedWorld] } };
  const flat = flatten(t);
  const inputs = { ...flat, ticks: flat.ticks.map((words, i) => ({ tick: flat.firstTick + i, words: [...words] })) };
  const t0 = Date.now();
  const got = replay(inputs, entry, { core, roundRandomness: randomness, marks });
  const signed = [];
  for (const n of NODES) {
    try { for (const one of cutSignedResults((await bin(`${n}/results?round=${rid}&entry=${eid}`)).bytes)) { const r = decodePlayerResult(splitSignedResult(one).body); signed.push({ signer: toHex(r.nodePubkey).slice(0, 16), outcome: r.outcome, score: r.score, transcriptHash: toHex(r.transcriptHash) }); } }
    catch { /* a seat that holds none */ }
  }
  const signers = [...new Map(signed.map((s) => [s.signer, s])).values()];
  const th = toHex(transcriptHash(t));
  say({ step: 'replay', round: rid, entry: eid, core: got.coreHash || toHex(c.simCoreHash), ms: Date.now() - t0, ok: got.ok, why: got.why,
    outcome: got.outcome, score: got.score, ticks: got.ticks, stateHash: got.stateHash, marksChecked: got.checked, marksAgree: got.agrees, transcriptHash: th,
    seatsSigned: signers.length, seatsAgreeWithThisReplay: signers.filter((s) => s.outcome === got.outcome && s.score === got.score && s.transcriptHash === th).length });
}

// =====================================================================================================================
// new-game <dir> [name]: the game template copied, its developer keys made, its manifest signed, and checked as a node checks it
// =====================================================================================================================
async function newGame() {
  const [dirArg, nameArg] = process.argv.slice(3);
  if (!dirArg) throw new Error('new-game <dir> [name]: the directory your game lives in, and its name (default coin-count)');
  const dir = resolve(dirArg), name = nameArg || 'coin-count';
  if (!/^[a-z][a-z0-9-]{1,30}$/.test(name)) throw new Error(`a game name is lower-case letters, digits and dashes, 2 to 31: not ${name}`);
  const title = name.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
  const T = join(HERE, 'devnet-template');
  const fill = (text) => text.replaceAll('__PROTOCOL__', pathToFileURL(resolve(NODE_PKG, '..', 'arena-protocol', 'src')).href)
    .replaceAll('__NAME__', name).replaceAll('__TITLE__', title);
  mkdirSync(join(dir, 'dev'), { recursive: true });
  // the template's files, never over a file the developer already changed
  for (const f of ['core.js', 'body.mjs', 'game.js']) {
    if (existsSync(join(dir, f))) continue;
    const text = readFileSync(join(T, f), 'utf8');
    writeFileSync(join(dir, f), f === 'core.js' ? text.replace("name: 'coin-count'", `name: '${name}'`) : fill(text));
  }
  // THE DEVELOPER'S TWO KEYS, made by the dev client and kept in dev/ (readable by the developer only; a node never sees them):
  // the donation key (key.json: where the game's share of the donations is paid) and the Ed25519 game key that signs the manifest
  const donor = join(NODE_PKG, '..', 'arena-donor', 'bin', 'arena-donor.mjs');
  const dev = (args) => { const r = spawnSync(process.execPath, [donor, ...args], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(`arena-donor ${args[0]}: ${String(r.stderr || r.stdout).trim().slice(-300)}`); return r.stdout; };
  if (!existsSync(join(dir, 'dev', 'key.json'))) dev(['init', join(dir, 'dev'), '--label', `${name} dev`]);
  if (!existsSync(join(dir, 'dev', 'game-dev.pkcs8'))) dev(['game-key', join(dir, 'dev')]);
  const signed = JSON.parse(dev(['sign', join(dir, 'dev'), join(dir, 'body.mjs')]).trim().split('\n').pop());
  // AS A NODE CHECKS IT: signature, core hash, the core loaded in its sandbox, configs, donation set
  const { hostedPlugins } = await import('../src/plugins.js');
  const { GAME } = await import(pathToFileURL(join(dir, 'game.js')).href);
  const hosted = hostedPlugins([GAME]);
  const { toHex } = await import('../../arena-protocol/src/hash.js');
  say({ step: 'new game', name, dir, gameId: signed.gameId, core: [...GAME.cores.keys()][0], hostedAs: [...hosted.keys()][0] === toHex(GAME.gameId),
    next: `DEVNET_APPS=${join(dir, 'game.js')} devnet.mjs up   (then: devnet.mjs play --game ${name})` });
}

// =====================================================================================================================
// down: everything `up` started, by its pid files, and a check that nothing of it is left
// =====================================================================================================================
async function down() {
  const stopped = [];
  // the runner and the page first (they post to the nodes), then the nodes with their guardians, then the chain
  // the audit-only nodes (kanban #1412) by every name they may have had: a down without DEVNET_AUDITORS still stops them (a pid file stops only what it started)
  for (const n of ['arbiter', 'runner', 'page', 'lnurl', ...Array.from({ length: 9 }, (_, k) => `auditor-${k + 1}`), ...Array.from({ length: 4 }, (_, k) => `fed2-${k + 1}`), ...PLAN.nodes.map((_, k) => `node-${k + 1}`).reverse(), 'gateway-a', 'gateway-b', 'lnd-a', 'lnd-b', 'lnd-c', 'bitcoind']) {
    const s = await stopPart(n, n === 'bitcoind' ? 60000 : 20000);
    if (s) stopped.push(s);
  }
  const left = [];
  for (const x of PLAN.all) if (await answers(x.port)) left.push(`${x.port} (${x.what})`);
  say({ step: 'down', stopped: stopped.map((s) => `${s.name} ${s.pid}${s.wasRunning ? '' : ' (was not running)'}${s.killed ? ' KILLED' : ''}`),
    allGone: stopped.every((s) => s.gone), portsStillAnswering: left, dir: D, kept: 'the directory is kept: up starts on it again' });
  if (left.length || !stopped.every((s) => s.gone)) process.exitCode = 1;
}

// restart <n>: one node stopped and started again as `up` starts it, with ARENA_RELEASE_VERSION from this process's environment when set (a staged
// update's step, kanban #1093 part 3: tools/stage-regtest.mjs); waits until it answers again
async function restartCmd() {
  const n = Number(process.argv[3]);
  if (!Number.isInteger(n) || n < 1 || n > PLAN.nodes.length) throw new Error(`restart <1..${PLAN.nodes.length}>`);
  const invite = readFileSync(path('invite-code'), 'utf8').trim();
  const apps = [join(NODE_PKG, '..', 'nextblock', 'plugin', 'nextblock.js'), ...JSON.parse(readFileSync(path('games.json'), 'utf8'))];
  const stopped = await stopPart(`node-${n}`);
  // DEVNET_PUBLIC_<n> (kanban #3997): the node restarted with another public address - e.g. a proxy in front of it - which it announces
  const pub = env[`DEVNET_PUBLIC_${n}`] ? { [`ARENA_WSS_${PLAN.nodes[n - 1]}`]: env[`DEVNET_PUBLIC_${n}`] } : {};
  startNode(n - 1, { invite, apps, extra: { ...(env.ARENA_RELEASE_VERSION ? { ARENA_RELEASE_VERSION: env.ARENA_RELEASE_VERSION } : {}), ...pub } });
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${nodeUrl(n - 1)}/identity`, { signal: AbortSignal.timeout(3000) })).ok) break; } catch { /* not yet */ }
    if (!running(`node-${n}`)) throw new Error(`node ${n} exited: see logs/node-${n}.log`);
    if (i > 240) throw new Error(`node ${n} did not answer in 120 s`);
    await wait(500);
  }
  say({ step: 'restart', node: n, was: stopped ? stopped.pid : null, pid: readPid(`node-${n}`).pid, version: env.ARENA_RELEASE_VERSION || 'the tree\'s' });
}

// restart-runner (kanban #3666): the runner alone started again with the games games.json names now - after a new version of a game was
// added to games.json and every node moved or restarted onto a tree holding it, so the rounds it opens are of that newest version.
// Its state.json is set aside, as `up` does; the bonds it finds on chain are reused (round-2of2.mjs).
async function restartRunnerCmd() {
  const stopped = await stopPart('runner');
  setAside(path('runner', 'state.json'));
  startPart('runner', process.execPath, [fileURLToPath(import.meta.url), 'runner'], { env: fedEnv({ DEVNET_DIR: D, DEVNET_APPS: APP_FILES.join(',') }) });
  let state = null;
  for (let i = 0; ; i++) {
    try { state = JSON.parse(readFileSync(path('runner', 'state.json'), 'utf8')); } catch { state = null; }
    if (state && (state.status === 'up' || state.status === 'failed')) break;
    if (i > 1200) throw new Error('the runner did not come up in 10 min: see logs/runner.log');
    await wait(500);
  }
  say({ step: 'restart-runner', was: stopped ? stopped.pid : null, pid: readPid('runner').pid, status: state.status, games: APP_FILES.length });
}

// move <n> <tree> <fed> (kanban #3918): node n moved to another line - its packages/arena-node tree and its custody bin dir - with its own store
// and guardian db, as an operator's update (or its way back) moves it: written into mix.json, then the node restarted. `move <n> here` runs it
// from this tree with FEDIMINT_BIN again. The store is the same file: a 1.9 store opened by 2.0 and back is what this measures.
async function moveCmd() {
  const n = Number(process.argv[3]), tree = process.argv[4], fed = process.argv[5];
  if (!Number.isInteger(n) || n < 1 || n > PLAN.nodes.length || !tree || (tree !== 'here' && !fed)) throw new Error(`move <1..${PLAN.nodes.length}> <packages/arena-node of a tree> <custody bin dir> | move <n> here`);
  let mix = {}; try { mix = JSON.parse(readFileSync(path('mix.json'), 'utf8')); } catch { mix = {}; }
  if (tree === 'here') mix[String(n)] = { tree: NODE_PKG, fed: FED };
  else {
    if (!existsSync(join(tree, 'src', 'main.js'))) throw new Error(`${tree} is not a packages/arena-node (no src/main.js)`);
    if (!existsSync(join(fed, 'fedimintd')) || !existsSync(join(fed, 'arena-stake-lock'))) throw new Error(`${fed} holds no fedimintd and arena-stake-lock`);
    mix[String(n)] = { tree: resolve(tree), fed: resolve(fed) };
  }
  writeFileSync(path('mix.json'), JSON.stringify(mix, null, 1) + '\n');
  const v = (() => { try { return readFileSync(join(mix[String(n)].tree, '..', '..', 'VERSION'), 'utf8').trim(); } catch { return null; } })();
  say({ step: 'move', node: n, tree: mix[String(n)].tree, fed: mix[String(n)].fed, version: v });
  await restartCmd();
}

// advert <n|all> (kanban #3918): node n's bond advertisement UPDATED on chain (spec §5A.2: an update, not a new bond), as an operator's node
// does after a release or a game change (arena-installer advert-refresh.js; a devnet node has no installer): the protocol versions its own
// line lists (the tree mix.json runs it from: arena-protocol constants advertisedVersions, ARENA_ADVERTISE_UP_TO as a node reads it) and the
// games it serves now (its GET /games, exactly those: #4019 servedOnly); guardians, roles and endpoint as in force. A bond is posted once at
// `up`, so without this a node moved to another line (`move`) or given a new game keeps the advertisement of its first line: a game only the
// new line hosts (Orange Pill Run, protocol 40) has no census node and no round of it is drawn. Mined at once; the census counts it from
// the next census height. Each node's secret is read from its store read-only.
async function advertCmd() {
  const arg = process.argv[3];
  const ks = arg === 'all' ? [...PLAN.nodes.keys()] : [Number(arg) - 1];
  if (!ks.every((k) => Number.isInteger(k) && k >= 0 && k < PLAN.nodes.length)) throw new Error(`advert <1..${PLAN.nodes.length}|all>`);
  const { DatabaseSync } = await import('node:sqlite');
  const { regtest } = await import('./regtest-bond.mjs');
  const { inForceOf, sendUpdateFromWallet } = await import('../src/add-bond-wallet.js');
  const { toHex, fromHex } = await import('../../arena-protocol/src/hash.js');
  const rt = regtest(cli, { network: 'regtest', wallet: WALLET });
  const posted = [];
  for (const k of ks) {
    const db = new DatabaseSync(storeOf(k), { readOnly: true });
    let secret; try { secret = new Uint8Array(db.prepare('SELECT secret FROM identity WHERE one = 0').get().secret); } finally { db.close(); }
    const bond = inForceOf(rt.bondsOf(secret));
    if (!bond) throw new Error(`node ${k + 1} has no confirmed bond on chain: run up first`);
    const now = (rt.newestUpdateOf(bond) || {}).advert || bond.advert;
    const tree = (mixOf(k) || {}).tree || NODE_PKG;
    const { advertisedVersions } = await import(pathToFileURL(join(tree, '..', 'arena-protocol', 'src', 'constants.js')).href);
    const versions = advertisedVersions(env.ARENA_ADVERTISE_UP_TO);
    const games = (await (await fetch(`${nodeUrl(k)}/games`, { signal: AbortSignal.timeout(20000) })).json()).games.map((g) => String(g.id).toLowerCase()).sort();
    if (!games.length) throw new Error(`node ${k + 1} serves no game (GET /games): nothing to advertise`);
    // DEVNET_ADVERT_TLS=1 (kanban #5411): the seat bonded at its TLS front (wss://127.0.0.1:<port + DEVNET_TLS_OFFSET>), as live seats are bonded at
    // their wss names - a page or wallet frame on https reads the census endpoints and refuses a plain ws:// or http:// one (mixed content)
    const tlsAt = env.DEVNET_ADVERT_TLS === '1' ? { endpoint: `wss://127.0.0.1:${PLAN.nodes[k] + Number(env.DEVNET_TLS_OFFSET || 100)}` } : {};
    const advert = { ...now, ...tlsAt, protocolVersions: versions, hostedGames: games.map((g) => fromHex(g)), timestamp: BigInt(Date.now()) };
    const sent = sendUpdateFromWallet({ cli, rt, secret, bond, advert, post: true });
    if (!sent.ok) throw new Error(`node ${k + 1}: the update was not sent: ${sent.why}`);
    const had = (now.hostedGames || []).map((g) => toHex(g));
    posted.push({ node: k + 1, txid: sent.txid, versions: `${Math.min(...versions)}..${Math.max(...versions)}`,
      addedGames: games.filter((g) => !had.includes(g)).map((g) => g.slice(0, 8)), droppedGames: had.filter((g) => !games.includes(g)).map((g) => g.slice(0, 8)) });
  }
  cli('generatetoaddress', '1', cli('getnewaddress'));
  say({ step: 'advert', height: Number(cli('getblockcount')), posted });
}

// stop <n>: one node stopped and left down - not stepped out, its bond untouched (kanban #784: the §5A.3 absence rule, a stopped bonded node
// leaves a protocol-22 census after a day); `restart <n>` brings it back
async function stopCmd() {
  const n = Number(process.argv[3]);
  if (!Number.isInteger(n) || n < 1 || n > PLAN.nodes.length) throw new Error(`stop <1..${PLAN.nodes.length}>`);
  const stopped = await stopPart(`node-${n}`);
  say({ step: 'stop', node: n, was: stopped ? stopped.pid : null, gone: stopped ? !!stopped.gone : true });
}

// THE AUDIT-ONLY NODES' BONDS (kanban #1412): each node's first bond, roles ['audit'] only and an operator of its own, read from its own store,
// included one by one and mined to maturity - so the census of a round created after this names them, no committee draws them, and the
// §13A.1 lottery may. Run after `up` with DEVNET_AUDITORS, before the head-to-head round is opened.
async function auditorsCmd() {
  if (!PLAN.auditors.length) throw new Error('no audit-only nodes: run up with DEVNET_AUDITORS=<n>');
  const { regtest } = await import('./regtest-bond.mjs');
  const { DatabaseSync } = await import('node:sqlite');
  const { schnorr } = await import('@noble/curves/secp256k1.js');
  const { BOND_TEMPLATE_V3 } = await import('../../arena-protocol/src/bond-script.js');
  const fromHexKey = (h) => Uint8Array.from(Buffer.from(h, 'hex'));
  // the module cli: chain, cookie and the devnet wallet already in it (kanban #1412)
  const rt = regtest(cli, { network: 'regtest', wallet: WALLET });
  const versions = Number(env.ARENA_PROTOCOL_VERSION || 1);
  // the games they may audit: what node 1's own bond advertises (the seven host the same games)
  const seatKey = new Uint8Array(await (await fetch(`${nodeUrl(0)}/identity`)).arrayBuffer());
  const seatBond = rt.bondsOf({ pubkey: seatKey })[0];
  if (!seatBond || !seatBond.advert) throw new Error('node 1 has no bond on chain yet: run up (its runner bonds the seven) first');
  const hosted = seatBond.advert.hostedGames;
  const out = [];
  for (const [k, port] of PLAN.auditors.entries()) {
    const db = new DatabaseSync(path('nodes', `auditor-${k + 1}.db`), { readOnly: true });
    let row; try { row = db.prepare('SELECT secret FROM identity WHERE one = 0').get(); } finally { db.close(); }
    if (!row) throw new Error(`auditor ${k + 1}: no identity in its store`);
    const secret = new Uint8Array(row.secret), key = schnorr.getPublicKey(secret);
    if (rt.bondsOf({ pubkey: key }).length) { out.push({ auditor: k + 1, bonded: 'already' }); continue; }
    // ON A DEVNET THAT SLASHES, TEMPLATE 3 UNDER CENSUS KEY 0 WITH ITS PRESIG, as the seven's first bonds (round-2of2.mjs; kanban #3901): an AUDIT a valid objection
    // contradicts (§13A.1, AUDIT_CONTRADICTED) is then started by the census key and takes the auditor's bond - on template 2 it waited for an arbitration set the devnet runs none of
    const t3 = SLASH ? { template: BOND_TEMPLATE_V3, censusKey: fromHexKey(JSON.parse(readFileSync(path('census', 'key0.json'), 'utf8')).publicKey) } : {};
    const p = rt.postBond(secret, { endpoint: `ws://127.0.0.1:${port}`, roles: ['audit'], operatorId: `audit-${k + 1}`, hostedGames: hosted,
      protocolVersions: Array.from({ length: versions }, (_, i) => i + 1), ...t3 });
    rt.include([p.hex, ...(SLASH ? [rt.postBondPresig(secret, p).hex] : [])]);
    out.push({ auditor: k + 1, port, key: Buffer.from(key).toString('hex').slice(0, 16), txid: p.txid });
  }
  rt.mine(8);
  say({ step: 'auditor bonds', bonds: out, height: rt.height() });
}

// fed2 (DEVNET_FED2=1, kanban #3901): A SECOND FEDERATION OF FOUR GUARDIAN NODES, 3 of 4, founded as `up` founds the first (testnet4-found.mjs, ARENA_FOUND_N=4), each node
// started as the seven are with its own guardian and its own client of it, and bonded as the seven: template 3 under census key 0 with its presig on a slashing devnet,
// guardian_of naming its guardian key. The seats then keep its record from the census and its guardian seats' signatures. It is the federation a liquidation run halts
// (two of its guardians stopped: 2 of 4 left, 3 needed) while the first one stays OPEN and safe - the federation the census key's carriers pay the claims into.
const fed2Store = (k) => path('nodes', `fed2-${k + 1}.db`);
async function fed2Cmd() {
  if (!PLAN.fed2.length) throw new Error('no second federation: run with DEVNET_FED2=1');
  needBins();
  const { openStore, nodeIdentity } = await import('../src/store.js');
  const { holdsGuardianKey } = await import('../src/node-start.js');
  const stores = PLAN.fed2.map((_, k) => fed2Store(k));
  for (const st of stores) { const db = openStore(st); nodeIdentity(db); db.close(); }
  if (!stores.every((st) => holdsGuardianKey(st))) {
    if (PLAN.fed2.some((_, k) => running(`fed2-${k + 1}`))) throw new Error('fed2 nodes run but their federation is not founded: stop them first');
    const t = Date.now();
    const r = spawnSync(process.execPath, [join(HERE, 'testnet4-found.mjs'), ...PLAN.fed2.map((p, k) => `${p}:${stores[k]}`)],
      { cwd: NODE_PKG, encoding: 'utf8', timeout: 900000, env: fedEnv({ ARENA_FEDERATION_NAME: 'devnet-2', ARENA_FOUND_N: '4' }) });
    writeFileSync(path('logs', 'found-fed2.log'), `${r.stdout || ''}${r.stderr || ''}`);
    if (r.status !== 0) throw new Error(`the second founding failed (logs/found-fed2.log): ${String(r.stderr || r.error || '').trim().split('\n').slice(-3).join(' | ')}`);
    say({ step: 'fed2 founded', seconds: Math.round((Date.now() - t) / 1000), guardians: 4, threshold: 3 });
  }
  const invite2 = readFileSync(`${stores[0]}.guardian/invite-code`, 'utf8').replace(/["\s]/g, '');
  writeFileSync(path('invite-code-fed2'), invite2 + '\n');
  const { readInvite } = await import('../src/invite.js');
  const fid2 = readInvite(invite2).federationId;
  const apps = [join(NODE_PKG, '..', 'nextblock', 'plugin', 'nextblock.js'), ...APP_FILES];
  for (const [k, port] of PLAN.fed2.entries()) {
    const name = `fed2-${k + 1}`;
    mkdirSync(path('clients', name), { recursive: true });
    if (!running(name)) startPart(name, process.execPath, ['src/main.js', String(port), stores[k]], { env: fedEnv({
      ARENA_STAKE_LOCK_BIN: LOCK, ARENA_FEDERATION_CLIENT_DIR: path('clients', name), ARENA_FEDERATION_CLIENTS_DIR: path('clients', `${name}-others`),
      ARENA_FEDERATION_INVITE: invite2, ARENA_CLOSE_AT_END: '1', ARENA_DONATION_NETWORK: 'regtest', ARENA_LNURL_LOCAL_HOSTS: `127.0.0.1:${PLAN.lnurl}`,
      ARENA_ATTACH_PROOF_DIR: path('runner', 'proof'), ARENA_FUNDED_ROUNDS_FILE: path('runner', 'funded.txt'),
      ARENA_APPS: apps.join(','), [`ARENA_WSS_${port}`]: `ws://127.0.0.1:${port}`, ARENA_SEATING: SEATING, ARENA_PRICE_FEED: PRICE_FEED,
      ...(SLASH ? { ARENA_CENSUS_KEY_FIRST_HEIGHT: '100000', ARENA_CENSUS_KEY_0: path('census', 'key0.json'), ARENA_CENSUS_KEY_EVERY_MS: '1500', TOKIO_WORKER_THREADS: env.TOKIO_WORKER_THREADS || '1' } : {}) }) });
  }
  for (const [k, port] of PLAN.fed2.entries()) {
    for (let i = 0; ; i++) {
      try { if ((await fetch(`http://127.0.0.1:${port}/identity`, { signal: AbortSignal.timeout(3000) })).ok) break; } catch { /* not yet */ }
      if (!running(`fed2-${k + 1}`)) throw new Error(`fed2 node ${k + 1} (${port}) exited: see logs/fed2-${k + 1}.log`);
      if (i > 240) throw new Error(`fed2 node ${k + 1} (${port}) did not answer in 120 s`);
      await wait(500);
    }
  }
  // A CLIENT OF IT FOR EACH OF ITS NODES, as `up` joins the seven's
  for (const [k] of PLAN.fed2.entries()) {
    const dir = path('clients', `fed2-${k + 1}`);
    for (let i = 0; ; i++) {
      if (fcli(dir, ['info'], 60000).status === 0) break;
      if (fcli(dir, ['join-federation', invite2], 120000).status === 0) break;
      if (i > 20) throw new Error(`the client in ${dir} did not join the second federation`);
      await wait(3000);
    }
  }
  // ITS BONDS, as the seven's (round-2of2.mjs): the guardian key its federation's config names for it, its guardian fields from the node itself
  const { regtest } = await import('./regtest-bond.mjs');
  const { DatabaseSync } = await import('node:sqlite');
  const { schnorr } = await import('@noble/curves/secp256k1.js');
  const { BOND_TEMPLATE_V3 } = await import('../../arena-protocol/src/bond-script.js');
  const { guardianFieldsFromNode } = await import('./round-2of2.mjs');
  const fromHexKey = (h) => Uint8Array.from(Buffer.from(h, 'hex'));
  const rt = regtest(cli, { network: 'regtest', wallet: WALLET });
  const versions = Number(env.ARENA_PROTOCOL_VERSION || 1);
  // THE GAMES THEY HOST: every game this devnet registers, as the seven's bonds name them (round-2of2.mjs hostedGames) - not read off a seat's bond, which a slash may have spent
  const hostedGames = (await registrations()).map((g) => g.gameId).sort((x, y) => Buffer.compare(Buffer.from(x), Buffer.from(y)));
  const out = [];
  for (const [k, port] of PLAN.fed2.entries()) {
    const db = new DatabaseSync(stores[k], { readOnly: true });
    let row; try { row = db.prepare('SELECT secret FROM identity WHERE one = 0').get(); } finally { db.close(); }
    const secret = new Uint8Array(row.secret), key = schnorr.getPublicKey(secret);
    if (rt.bondsOf({ pubkey: key }).length) { out.push({ fed2: k + 1, bonded: 'already' }); continue; }
    const dir = `${stores[k]}.guardian`;
    const id = JSON.parse(readFileSync(join(dir, 'local.json'), 'utf8')).identity;
    const guardianKey = fromHexKey(JSON.parse(readFileSync(join(dir, 'consensus.json'), 'utf8')).broadcast_public_keys[String(id)]);
    const g = await guardianFieldsFromNode(`http://127.0.0.1:${port}`);
    const t3 = SLASH ? { template: BOND_TEMPLATE_V3, censusKey: fromHexKey(JSON.parse(readFileSync(path('census', 'key0.json'), 'utf8')).publicKey) } : {};
    const p = rt.postBond(secret, { endpoint: `ws://127.0.0.1:${port}`, operatorId: `fed2-${k + 1}`, hostedGames,
      protocolVersions: Array.from({ length: versions }, (_, i) => i + 1), guardianOf: [{ federationId: fromHexKey(fid2), guardianKey }], ...g, ...t3 });
    rt.include([p.hex, ...(SLASH ? [rt.postBondPresig(secret, p).hex] : [])]);
    out.push({ fed2: k + 1, port, key: Buffer.from(key).toString('hex').slice(0, 16), guardian: g.guardianCapable, txid: p.txid });
  }
  rt.mine(8);
  say({ step: 'fed2 up', federation: fid2, invite: invite2, bonds: out, height: rt.height() });
}

// arbiter (DEVNET_ARBITER=1, kanban #3901): THE ARBITRATION SET'S SERVICE (tools/arbiter.mjs) on base + 9, its members the regtest set's derivable keys, reading every seat of the
// devnet (the seven, the audit-only nodes, the second federation's), its own state and claims book in arbiter/, a client of the second federation joined while it is OPEN
// to check presented notes (ARENA_LIQ_CLIENTS), census key 0 standing as the seats read it. Run it after `fed2`, before the halt.
async function arbiterCmd() {
  if (env.DEVNET_ARBITER !== '1') throw new Error('run with DEVNET_ARBITER=1 (the seats name the claims door from their start)');
  needBins();
  mkdirSync(path('arbiter'), { recursive: true });
  const seats = [...PLAN.nodes, ...PLAN.auditors, ...PLAN.fed2].map((p) => `http://127.0.0.1:${p}`);
  const liq = [];
  if (existsSync(path('invite-code-fed2'))) {
    const invite2 = readFileSync(path('invite-code-fed2'), 'utf8').trim();
    const { readInvite } = await import('../src/invite.js');
    const dir = path('arbiter', 'client-fed2');
    mkdirSync(dir, { recursive: true });
    for (let i = 0; ; i++) {
      if (fcli(dir, ['info'], 60000).status === 0) break;
      if (fcli(dir, ['join-federation', invite2], 120000).status === 0) break;
      if (i > 20) throw new Error('the arbiter\'s client did not join the second federation');
      await wait(3000);
    }
    liq.push(`${readInvite(invite2).federationId}=${dir}`);
  }
  if (!running('arbiter')) startPart('arbiter', process.execPath, [join(HERE, 'arbiter.mjs')], { env: fedEnv({
    ARENA_ARBITER_NETWORK: 'regtest', ARENA_ARBITER_SEATS: seats.join(','), ARENA_ARBITER_PORT: String(PLAN.arbiter), ARENA_ARBITER_STATE: path('arbiter', 'state.json'),
    ARENA_ARBITER_DOOR: `http://127.0.0.1:${PLAN.arbiter}`, ARENA_ARBITER_EVERY_MS: env.ARENA_ARBITER_EVERY_MS || '15000', ARENA_LIQ_CLAIMS_FILE: path('arbiter', 'claims.json'),
    ARENA_LIQ_CLIENTS: liq.join(','), ARENA_FEDIMINT_CLI: join(FED, 'fedimint-cli'), ARENA_FEDIMINT_HOME: path('home'), ARENA_STAKE_LOCK_BIN: LOCK,
    ...(SLASH ? { ARENA_CENSUS_KEY_0: path('census', 'key0.json') } : {}) }) });
  for (let i = 0; ; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PLAN.arbiter}/status`, { signal: AbortSignal.timeout(3000) })).ok) break; } catch { /* not yet */ }
    if (!running('arbiter')) throw new Error('the arbiter exited: see logs/arbiter.log');
    if (i > 240) throw new Error('the arbiter did not answer in 120 s: see logs/arbiter.log');
    await wait(500);
  }
  say({ step: 'arbiter', door: `http://127.0.0.1:${PLAN.arbiter}`, seats: seats.length, liquidationClients: liq.length });
}

// liq pegin | halt | claim | status (DEVNET_FED2=1 DEVNET_ARBITER=1, kanban #3901): A LIQUIDATION OF THE SECOND FEDERATION, END TO END AGAINST THE SEATS.
//   pegin   a player's client of the second federation (clients/player-fed2) pegs in DEVNET_LIQ_PEGIN_BTC (default 0.002) and claims it (arena-stake-lock pegin-claim,
//           blocks mined beside it): the notes a halt strands
//   halt    the guardians of fed2 nodes 3 and 4 frozen (SIGSTOP of their fedimintd; the nodes themselves run on): 2 of 4 left, 3 needed. abandon_blocks and more are
//           mined until the seats list the halt; their halt proof names the two ABANDONED, and the census key's holders start their bonds (HaltAbandonedProof)
//   claim   every note the player holds handed over as e-cash (mintv2 send, offline) and presented at the claims door, paid to the player's key (keys/player-fed2.json)
//   status  each seat's GET /liquidations row and events, the arbiter's claims, the slashes filed: what the run did, as the seats list it
async function liqCmd() {
  const sub = process.argv[3];
  const player = path('clients', 'player-fed2');
  const invite2 = existsSync(path('invite-code-fed2')) ? readFileSync(path('invite-code-fed2'), 'utf8').trim() : null;
  if (!invite2) throw new Error('no second federation: run fed2 first');
  const { readInvite } = await import('../src/invite.js');
  const fid2 = readInvite(invite2).federationId;
  const lockJson = (args, ms = 600000) => { const r = spawnSync(LOCK, args, { encoding: 'utf8', timeout: ms, env: fedEnv() }); const line = String(r.stdout || '').trim().split('\n').filter((l) => l.startsWith('{')).pop(); if (!line) throw new Error(`arena-stake-lock ${args[1]}: ${String(r.stderr || r.stdout).trim().slice(-300)}`); return JSON.parse(line); };
  if (sub === 'pegin') {
    mkdirSync(player, { recursive: true });
    if (fcli(player, ['info'], 60000).status !== 0) { const j = fcli(player, ['join-federation', invite2], 120000); if (j.status !== 0) throw new Error(`the player did not join: ${String(j.stderr).slice(-300)}`); }
    const address = lockJson(['--mode', 'pegin-address', '--data-dir', player]).address;
    const txid = cli('sendtoaddress', address, env.DEVNET_LIQ_PEGIN_BTC || '0.002');
    cli('generatetoaddress', '1', cli('getnewaddress'));
    const miner = setInterval(() => { try { cli('generatetoaddress', '1', cli('getnewaddress')); } catch { /* next */ } }, 3000);
    let claimed; try { claimed = await new Promise((done) => { const c = spawn(LOCK, ['--mode', 'pegin-claim', '--data-dir', player, '--address', address, '--timeout-s', '400'], { env: fedEnv() });
      let out = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; }); c.on('close', () => { const l = out.trim().split('\n').filter((x) => x.startsWith('{')).pop(); done(l ? JSON.parse(l) : { error: out.slice(-300) }); }); }); }
    finally { clearInterval(miner); }
    say({ step: 'player pegged into fed2', federation: fid2, address, txid, claimed, height: Number(cli('getblockcount')) });
    return;
  }
  if (sub === 'halt') {
    const frozen = [];
    for (const k of [3, 4]) {
      const p = readPid(`fed2-${k}`);
      if (!p) throw new Error(`fed2 node ${k} is not running`);
      const ps = spawnSync('ps', ['-Ao', 'pid=,pgid=,command='], { encoding: 'utf8' }).stdout.split('\n').map((l) => l.trim().split(/\s+/)).filter((x) => x.length > 2 && Number(x[1]) === p.pgid && /fedimintd$/.test(x[2]));
      for (const [pid] of ps) { process.kill(Number(pid), 'SIGSTOP'); frozen.push({ node: `fed2-${k}`, fedimintd: Number(pid) }); }
    }
    if (frozen.length !== 2) throw new Error(`froze ${frozen.length} guardians, wanted 2: ${JSON.stringify(frozen)}`);
    say({ step: 'fed2 halted: the guardians of fed2 nodes 3 and 4 frozen (2 of 4 left, 3 needed)', frozen, height: Number(cli('getblockcount')) });
    return;
  }
  if (sub === 'claim') {
    const { schnorr, secp256k1 } = await import('@noble/curves/secp256k1.js');
    const keyFile = path('keys', 'player-fed2.json');
    mkdirSync(path('keys'), { recursive: true });
    if (!existsSync(keyFile)) { const secret = secp256k1.utils.randomSecretKey(); writeFileSync(keyFile, JSON.stringify({ secret: Buffer.from(secret).toString('hex'), payoutPk: Buffer.from(secp256k1.getPublicKey(secret, true)).toString('hex') }) + '\n'); }
    const k = JSON.parse(readFileSync(keyFile, 'utf8'));
    let ecash = existsSync(path('keys', 'player-fed2.ecash')) ? readFileSync(path('keys', 'player-fed2.ecash'), 'utf8').trim() : null;
    if (!ecash) {
      const info = fcli(player, ['info'], 60000);
      const msat = info.status === 0 ? JSON.parse(info.stdout).total_amount_msat : null;
      const r = spawnSync(join(FED, 'fedimint-cli'), ['--data-dir', player, 'module', 'mintv2', 'send', String(msat)], { encoding: 'utf8', timeout: 300000, env: fedEnv() });
      if (r.status !== 0) throw new Error(`the hand-over failed: ${String(r.stderr).trim().split('\n').pop()}`);
      ecash = String(r.stdout).trim(); try { const j = JSON.parse(ecash); ecash = typeof j === 'string' ? j : (j.ecash || j.notes || ecash); } catch { /* raw */ }
      writeFileSync(path('keys', 'player-fed2.ecash'), ecash + '\n');
      say({ step: 'player handed over its notes', msat, chars: ecash.length });
    }
    const r = await fetch(`http://127.0.0.1:${PLAN.arbiter}/liquidation-claims`, { method: 'POST', body: JSON.stringify({ federation: fid2, ecash, payoutPk: k.payoutPk }), signal: AbortSignal.timeout(300000) });
    say({ step: 'claim presented', status: r.status, answer: (await r.text()).slice(0, 600), payoutPk: k.payoutPk });
    return;
  }
  // audit-join (kanban #1093 part 2): a client of the second federation for each of the seven seats' reserve audits, and its id for startNode
  if (sub === 'audit-join') {
    for (const [k] of PLAN.nodes.entries()) {
      const dir = path('clients', `audit-fed2-node-${k + 1}`);
      mkdirSync(dir, { recursive: true });
      if (fcli(dir, ['info'], 60000).status !== 0) { const j = fcli(dir, ['join-federation', invite2], 120000); if (j.status !== 0) throw new Error(`${dir} did not join: ${String(j.stderr).slice(-300)}`); }
    }
    writeFileSync(path('fed2-id'), fid2 + '\n');
    say({ step: 'audit clients of fed2', seats: PLAN.nodes.length, federation: fid2.slice(0, 16) });
    return;
  }
  // steal (kanban #1093 part 2): A THEFT BY A THRESHOLD OF THE SECOND FEDERATION'S GUARDIANS - three of its four bitcoin keys (each guardian's
  // private.json, walletv2's bitcoin_sk), tweaked by the reserve's own tweak as the federation signs it, spend the whole reserve output the guardians
  // name (federation_wallet) to an address outside the federation, by no consensus transaction: the unbacked spend the seats' reserve watch must mark
  if (sub === 'steal') {
    const { secp256k1 } = await import('@noble/curves/secp256k1.js');
    const { createHash } = await import('node:crypto');
    const N = secp256k1.CURVE ? secp256k1.CURVE.n : secp256k1.Point.CURVE().n;
    const fw = await new Promise((done, fail) => {
      const ws = new WebSocket(`ws://127.0.0.1:${PLAN.fed2Guardians[0].api}`); const t = setTimeout(() => { try { ws.close(); } catch { /* gone */ } fail(new Error('no federation_wallet answer')); }, 20000);
      ws.addEventListener('open', () => { for (let id = 0; id < 8; id++) ws.send(JSON.stringify({ jsonrpc: '2.0', id: 100 + id, method: `module_${id}_federation_wallet`, params: [{ auth: null, params: null }] })); });
      ws.addEventListener('message', (e) => { let j; try { j = JSON.parse(String(e.data)); } catch { return; } if (j && !j.error && j.result && j.result.outpoint) { clearTimeout(t); try { ws.close(); } catch { /* gone */ } done({ ...j.result, moduleId: j.id - 100 }); } });
    });
    const [ftxid, fvout] = String(fw.outpoint).split(':');
    const tweak = BigInt(`0x${fw.tweak}`);
    const keys = PLAN.fed2.map((_, k) => {
      const priv = JSON.parse(readFileSync(`${fed2Store(k)}.guardian/private.json`, 'utf8')).modules[String(fw.moduleId)];
      const sk = (BigInt(`0x${priv.bitcoin_sk}`) + tweak) % N;
      const bytes = Uint8Array.from(Buffer.from(sk.toString(16).padStart(64, '0'), 'hex'));
      return { bytes, pub: Buffer.from(secp256k1.getPublicKey(bytes, true)).toString('hex') };
    });
    const sha = (b) => createHash('sha256').update(b).digest();
    const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
    const wif = (bytes) => { const raw = Buffer.concat([Buffer.from([0xef]), Buffer.from(bytes), Buffer.from([1])]); const full = Buffer.concat([raw, sha(sha(raw)).subarray(0, 4)]);
      let x = BigInt(`0x${full.toString('hex')}`), out = ''; while (x > 0n) { out = B58[Number(x % 58n)] + out; x /= 58n; } for (const b of full) { if (b !== 0) break; out = '1' + out; } return out; };
    const btc = (w, ...a) => execFileSync(join(BTC, 'bitcoin-cli'), [...btcArgs(), ...(w ? [`-rpcwallet=${w}`] : []), ...a], { encoding: 'utf8' }).trim();
    const desc0 = `wsh(sortedmulti(3,${keys.slice(0, 3).map((k) => wif(k.bytes)).join(',')},${keys[3].pub}))`;
    const desc = `${desc0}#${JSON.parse(btc(null, 'getdescriptorinfo', desc0)).checksum}`;
    const pubDesc = JSON.parse(btc(null, 'getdescriptorinfo', desc0)).descriptor;
    const out = JSON.parse(btc(null, 'gettxout', ftxid, String(fvout), 'true') || 'null');
    if (!out) throw new Error(`the reserve output ${fw.outpoint} is not unspent`);
    const [derived] = JSON.parse(btc(null, 'deriveaddresses', pubDesc));
    if (derived !== out.scriptPubKey.address) throw new Error(`the keys do not open the reserve: ${derived} vs ${out.scriptPubKey.address}`);
    try { btc(null, 'createwallet', 'thief', 'false', 'true'); } catch { try { btc(null, 'loadwallet', 'thief'); } catch { /* loaded */ } }
    btc('thief', 'importdescriptors', JSON.stringify([{ desc, timestamp: 'now' }]));
    const sats = BigInt(Math.round(Number(out.value) * 1e8)), fee = 2000n;
    const to = cli('getnewaddress');
    const raw = btc(null, 'createrawtransaction', JSON.stringify([{ txid: ftxid, vout: Number(fvout) }]), JSON.stringify({ [to]: Number(sats - fee) / 1e8 }));
    const signed = JSON.parse(btc('thief', 'signrawtransactionwithwallet', raw, JSON.stringify([{ txid: ftxid, vout: Number(fvout), scriptPubKey: out.scriptPubKey.hex, amount: out.value }])));
    if (!signed.complete) throw new Error(`the theft is not signed: ${JSON.stringify(signed.errors || []).slice(0, 300)}`);
    const txid = btc(null, 'sendrawtransaction', signed.hex);
    cli('generatetoaddress', '1', cli('getnewaddress'));
    say({ step: 'fed2 reserve stolen: 3 of 4 guardian keys, no consensus transaction', reserve: fw.outpoint, sats: String(sats), spender: txid, to, height: Number(cli('getblockcount')) });
    return;
  }
  // collect (kanban #1093): THE PLAYER COLLECTS IN ITS OWN CLIENT OF THE SAFE FEDERATION what the arbitration set lists for its key at GET /liquidation-payouts
  // - the list a page reads (liquidation-claim.js collectLiquidationPayouts) - each lock refunded to the player's key, as the page does, and its balance read
  if (sub === 'collect') {
    const k = JSON.parse(readFileSync(path('keys', 'player-fed2.json'), 'utf8'));
    const safe = path('clients', 'player-safe');
    mkdirSync(safe, { recursive: true });
    const invite = readFileSync(path('invite-code'), 'utf8').trim();
    if (fcli(safe, ['info'], 60000).status !== 0) { const j = fcli(safe, ['join-federation', invite], 120000); if (j.status !== 0) throw new Error(`the player did not join the safe federation: ${String(j.stderr).slice(-300)}`); }
    const balance = () => { const r = fcli(safe, ['info'], 60000); return r.status === 0 ? BigInt(JSON.parse(r.stdout).total_amount_msat) : null; };
    const listed = await getJson(`http://127.0.0.1:${PLAN.arbiter}/liquidation-payouts?federation=${fid2}`);
    const mine = (listed.payouts || []).filter((p) => String(p.payoutPk).toLowerCase() === String(k.payoutPk).toLowerCase());
    const face = mine.reduce((a, p) => a + BigInt(p.msat), 0n);
    const before = balance();
    const miner = setInterval(() => { try { cli('generatetoaddress', '1', cli('getnewaddress')); } catch { /* next */ } }, 5000);
    let collected = 0n; const failed = [];
    try {
      for (const p of mine) {
        let r; try { r = lockJson(['--mode', 'redeem', '--witness', 'refund', '--data-dir', safe, '--outpoint', `${p.txid}:${p.outIdx}`, '--expiration', '0', '--signer-secret', k.secret,
          '--hash', '00'.repeat(32), '--claim-pk', k.payoutPk, '--refund-pk', k.payoutPk, '--amount-msat', String(p.msat)]); } catch (e) { r = { error: e.message }; }
        if (r.accepted) collected += BigInt(p.msat); else failed.push(`${String(p.txid).slice(0, 12)}:${p.outIdx} ${r.error || JSON.stringify(r).slice(0, 160)}`);
      }
    } finally { clearInterval(miner); }
    let after = balance();
    for (let i = 0; i < 30 && after !== null && before !== null && after - before < face; i++) { await wait(2000); after = balance(); }
    say({ step: 'player collected in the safe federation', listed: (listed.payouts || []).length, forPlayer: mine.length, faceMsat: String(face), into: [...new Set(mine.map((p) => p.into))],
      txids: [...new Set(mine.map((p) => String(p.txid).slice(0, 16)))], collectedMsat: String(collected), balanceBefore: String(before), balanceAfter: String(after), failed: failed.slice(0, 5), failedCount: failed.length });
    return;
  }
  if (sub === 'status') {
    const tip = Number(cli('getblockcount'));
    const rows = await Promise.all([...PLAN.nodes, ...PLAN.fed2].map(async (p) => { try { const j = await getJson(`http://127.0.0.1:${p}/liquidations`); const row = (j.liquidations || []).find((x) => x.federation === fid2) || null;
      return { seat: p, phase: row && row.phase, haltHeight: row && row.haltHeight, proof: row && row.haltProof ? { session: row.haltProof.session, abandoned: row.haltProof.abandoned.length } : null, spentSet: row && row.spentSet ? row.spentSet.session : null, claims: row && row.claims,
        events: (j.events || []).filter((e) => e.federation === fid2 || (e.event && e.event.federation === fid2)).map((e) => ({ kind: e.kind || (e.event && e.event.kind), status: e.status || (e.event && e.event.status) })) }; } catch (e) { return { seat: p, error: e.message }; } }));
    let slashes = null; try { const j = await getJson(`${nodeUrl(0)}/slashes`); slashes = (j.haltAbandonedSlashes || []).map((x) => ({ node: x.node.slice(0, 16), proof: x.proof.slice(0, 16), txid: x.txid.slice(0, 16), sats: x.sats })); } catch (e) { slashes = e.message; }
    let claims = null; try { claims = await getJson(`http://127.0.0.1:${PLAN.arbiter}/liquidation-claims?federation=${fid2}`); } catch (e) { claims = e.message; }
    say({ step: 'liquidation status', tip, federation: fid2.slice(0, 16), seats: rows, haltAbandonedSlashes: slashes, claims });
    return;
  }
  throw new Error('liq pegin | halt | audit-join | steal | claim | collect | status');
}

// =====================================================================================================================
// play-day [round] [--players n] [--attempts n] [--day-ms ms] (kanban #3990): a day round of Orange Pill Run played as the ruling says - entries
// from entry_open once the seats hold the attested level, each an attempt with its index, each run in real time from its own join tick (its
// batches sent as their ticks fall due, a first and a last mark), one run at a time per player; the provisional board during the day, then the
// close at the day's end, each entry's signed results, and the board from every seat
// =====================================================================================================================
async function playDay() {
  const { toHex, fromHex, sha256 } = await import('../../arena-protocol/src/hash.js');
  const { decodeRoundContract, roundId, encodeEntryContract, entryId } = await import('../../arena-protocol/src/contracts.js');
  const { signedBatchOf, batchId } = await import('../../arena-protocol/src/batch.js');
  const { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } = await import('../../arena-protocol/src/checkpoint.js');
  const { SIGNED_RECEIPT_BYTES } = await import('../../arena-protocol/src/receipt.js');
  const { receiptsNeeded } = await import('../../arena-protocol/src/threshold.js');
  const { cutSignedResults, splitSignedResult, decodePlayerResult, resultId } = await import('../../arena-protocol/src/result.js');
  const { entryProofDigest, dayEntryPlayerDigest, ENTRY_PROOF_HEADER } = await import('../../arena-protocol/src/entry-proof.js');
  const { dayRoundOf, ticksGone } = await import('../../arena-protocol/src/day-round.js');
  const { coreCandles } = await import('../../arena-protocol/src/day-level.js');
  const { msForTicks } = await import('../../arena-protocol/src/tick.js');
  const { GENESIS } = await import('../../arena-protocol/src/transcript.js');
  const sim = await import('../../orange-pill-run/src/sim/index.js');
  const { CORE } = await import('../../orange-pill-run/src/sim/core.js');
  const { schnorr, secp256k1 } = await import('@noble/curves/secp256k1.js');
  const { ed25519 } = await import('@noble/curves/ed25519.js');
  const { default: WebSocket } = await import('ws');
  const { randomBytes } = await import('node:crypto');
  const t0 = Date.now(), rand = (n) => new Uint8Array(randomBytes(n)), z32 = new Uint8Array(32);
  const args = process.argv.slice(3), opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
  const P = Number(opt('--players', 3)), A = Number(opt('--attempts', 2));
  let rid = args.find((a) => /^[0-9a-f]{64}$/.test(a));
  if (!rid) {
    // the opening waits for its beacon (minutes, past fetch's header timeout): asked once, then the runner's state read until the round is in it
    const before = new Set(((await getJson(`http://127.0.0.1:${PLAN.control}/state`)).rounds || []).map((x) => x.id));
    const asked = fetch(`http://127.0.0.1:${PLAN.control}/open-day?game=orange-pill-run&dayMs=${opt('--day-ms', 1800000)}`, { method: 'POST' }).then(async (r) => ({ status: r.status, j: await r.json() }), (e) => ({ status: 0, j: { why: e.message } }));
    for (let n = 0; !rid && n < 240; n++) {
      const st = await getJson(`http://127.0.0.1:${PLAN.control}/state`).catch(() => ({}));
      const fresh = (st.rounds || []).find((x) => x.kind === 'day' && !before.has(x.id));
      if (fresh) rid = fresh.id;
      else { const a = await Promise.race([asked, wait(5000).then(() => null)]); if (a && a.status >= 300) throw new Error(`the runner opened no day round: ${a.j.why}`); if (a) await wait(5000); }
    }
    if (!rid) throw new Error('the runner opened no day round in 20 min');
  }
  const copies = await Promise.all(NODES.map(async (n) => { try { const x = await fetch(`${n}/round?id=${rid}`); return x.ok ? toHex(new Uint8Array(await x.arrayBuffer())) : `HTTP ${x.status}`; } catch (e) { return `down ${e.message}`; } }));
  if (new Set(copies).size !== 1 || !/^[0-9a-f]+$/.test(copies[0])) throw new Error(`the seven nodes do not all hold round ${rid.slice(0, 16)}: ${copies.map((h) => h.slice(0, 12)).join(' ')}`);
  const c = decodeRoundContract(fromHex(copies[0]));
  const reg = (await registrations()).find((g) => toHex(g.gameId) === toHex(c.gameId));
  const dr = reg && dayRoundOf(c, reg.manifest);
  // THE COPIED-RUN RULE (§13D, kanban #3615/#3612): an entry into a shared-world round of protocol 39 or later names the rule's hash, as the
  // page's join and tn4-live-run.mjs do - the seats refuse one that names none (kanban #3918: every play-day entry was refused so)
  const { copiedRunApplies, copiedRunRuleHashFor } = await import('../../arena-protocol/src/copied-run.js');
  // the configs that share one world are the manifest's round facts, held as the page holds them (game-registry.js, kanban #3970)
  const { sharedWorldOf } = await import('../../arena-protocol/src/known-game.js');
  const { holdManifest } = await import('../../arena-protocol/src/game-registry.js');
  if (reg) holdManifest(reg.manifest);
  const shared = sharedWorldOf(c.gameId);
  const ruleOf = copiedRunApplies(c, shared) ? { copiedRunRule: copiedRunRuleHashFor(c) } : {};
  if (!dr || !dr.ok) throw new Error(`round ${rid.slice(0, 16)} is not a day round of a game this devnet hosts: ${dr ? dr.why : 'no such game'}`);
  const d = dr.day, iso = (ms) => new Date(Number(ms)).toISOString();
  say({ step: 'day round', id: rid, start: iso(d.startMs), entryOpen: iso(d.entryOpenMs), entryClose: iso(d.entryCloseMs), end: iso(d.endMs), runTicks: d.runTicks, attempts: d.attempts, players: P, attemptsEach: A });
  // ---- THE LEVEL: the seats' attested day, its seed derived here by the same core ----
  const untilMs = async (ms, what) => { const w = Number(ms) - Date.now(); if (w > 0) { if (what) say({ step: `waiting for ${what}`, seconds: Math.round(w / 1000) }); await wait(w); } };
  await untilMs(d.entryOpenMs + 2000n, 'entry_open');
  let board0 = null;
  for (let n = 0; !(board0 && board0.level) && n < 120; n++) {
    try { board0 = await (await fetch(`${NODES[0]}/day-board?round=${rid}`)).json(); } catch { board0 = null; }
    if (!(board0 && board0.level)) await wait(5000);
  }
  if (!(board0 && board0.level)) throw new Error('node 1 holds no attested level for the day round');
  const candles = coreCandles(board0.level.candles);
  const mine = CORE.levelSeed(candles, rid);
  say({ step: 'level held', seedHere: mine.seed, seedAtSeat: board0.level.seed, same: mine.seed === board0.level.seed, levelHash: board0.level.levelHash });
  const L = sim.buildLevel(candles, mine.seed, 'opr-6');
  const sayAt = (node, message) => new Promise((ok, no) => {
    const ws = new WebSocket(`${node.replace(/^http/, 'ws')}/play`);
    const t = setTimeout(() => { try { ws.close(); } catch { /* closed */ } no(new Error('no answer in 20 s')); }, 20000);
    ws.on('open', () => ws.send(message));
    ws.on('message', (m, bin) => { clearTimeout(t); ok(bin ? new Uint8Array(m) : m.toString()); ws.close(); });
    ws.on('error', (e) => { clearTimeout(t); no(e); });
  });
  // ---- ONE ATTEMPT: its entry, its run in real time, its marks ----
  const attempt = async (p, a, who) => {
    const session = ed25519.utils.randomSecretKey();
    const join = ticksGone(d.startMs, BigInt(Date.now())) + 60;
    const entry = { roundId: fromHex(rid), playerPubkey: who.pub, sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: sha256(rand(32)),
      stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: join, worldSecret: z32, vssSharesRef: z32, stakePoint: new Uint8Array(33), feePreimage: z32,
      stakeLockOutpoint: { txid: z32, outIdx: 0n }, feeLockOutpoint: { txid: z32, outIdx: 0n }, claimKeyAttestationRef: z32, attempt: a, ...(who.bot ? { bot: true } : {}), ...ruleOf };
    // kanban #4601: a day round's entry proof carries the round key's consent after the session key's signature
    const eid = toHex(entryId(entry)), proof = toHex(ed25519.sign(entryProofDigest(entryId(entry)), session)) + toHex(schnorr.sign(dayEntryPlayerDigest(entryId(entry)), who.sk));
    const took = await Promise.all(NODES.map(async (n) => { const r = await fetch(`${n}/entry`, { method: 'POST', body: encodeEntryContract(entry), headers: { [ENTRY_PROOF_HEADER]: proof } }); return { status: r.status, said: (await r.text()).slice(0, 140) }; }));
    const ok = took.filter((x) => x.status < 300).length;
    say({ step: 'entry', player: p, attempt: a, entry: eid.slice(0, 16), joinTick: join, took: ok, refused: took.filter((x) => x.status >= 300).map((x) => x.said).slice(0, 2) });
    if (ok < receiptsNeeded(c.gameVerifySlots)) return { p, a, eid, entered: false };
    // the run: player 0 the core's first scripted player, the others a press pattern of their own (each its own run)
    const tape = [];
    if (who.style === 'bot') { const cfg = { ...sim.BOT_CONFIGS[p % sim.BOT_CONFIGS.length] }, { log } = sim.recordLog(L, (w) => sim.botInput(w, cfg)); const res = sim.runLog(L, log, { maxSteps: d.runTicks });
      for (let t = 0; t < res.steps; t++) tape.push(log.presses.some(([s, e]) => s <= t && t < e) ? 1 : 0); }
    else { const every = 23 + 7 * p + 5 * a; for (let t = 0; t < d.runTicks; t++) tape.push(t % every < 9 ? 1 : 0); }
    const st = CORE.start(0, {}, { runTicks: d.runTicks, level: { candles, seed: mine.seed } });
    const hashAt = new Map();
    let steps = 0;
    // the run's end as the core sees it (the world done) - not result() per step, which replays the run for its bot score each time
    for (; steps < tape.length; steps++) { CORE.step(st, [tape[steps], 0, 0, 0, 0]); if (steps + 1 === 60) hashAt.set(60, CORE.stateHash(st)); if (st.W.done) { steps++; break; } }
    hashAt.set(steps, CORE.stateHash(st));
    const local = CORE.result(st);
    let prev = GENESIS, prevMark = NO_PREVIOUS, receipts = 0;
    const refusals = [];
    const sign = (m) => joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), session));
    for (let from = 0; from < steps;) {
      const to = from === 0 ? Math.min(60, steps) : Math.min(steps, from + 600);
      await untilMs(d.startMs + msForTicks(BigInt(join + to - 1)).ms, null);
      const b = { roundId: fromHex(rid), entryId: fromHex(eid), previousHash: prev, firstTick: join + from, ticks: tape.slice(from, to).map((x) => [x, 0, 0, 0, 0]), liquidations: [], loads: [] };
      const msgs = [signedBatchOf(b, (id) => ed25519.sign(id, session))];
      prev = batchId(b);
      if (hashAt.has(to)) { const m = { roundId: fromHex(rid), entryId: fromHex(eid), tick: join + to, stateHash: fromHex(hashAt.get(to)), inputChainHash: prev, previousHash: prevMark, sessionPubkey: entry.sessionPubkey };
        msgs.push(sign(m)); prevMark = checkpointId(m); }
      await Promise.all(NODES.map(async (n) => { for (const m of msgs) { let got; try { got = await sayAt(n, m); } catch (e) { got = `error ${e.message}`; }
        if (got instanceof Uint8Array && got.length === SIGNED_RECEIPT_BYTES) receipts++;
        else if (!(typeof got === 'string' && /^\d+$/.test(got)) && refusals.length < 3) refusals.push(`${n.slice(-4)} at ${from}: ${got instanceof Uint8Array ? `${got.length} bytes` : String(got).slice(0, 120)}`); } }));
      from = to;
    }
    say({ step: 'run', player: p, attempt: a, entry: eid.slice(0, 16), ticks: steps, localOutcome: local.outcome, localScore: local.score, localBot: local.bot && local.bot.score, receipts, ...(refusals.length ? { refusals } : {}) });
    // one run at a time: the next attempt joins at or after this one's end tick
    await untilMs(d.startMs + msForTicks(BigInt(join + d.runTicks)).ms + 1000n, null);
    return { p, a, eid, entered: true, local };
  };
  const players = Array.from({ length: P }, (_, p) => { let sk; do { sk = secp256k1.utils.randomSecretKey(); } while (secp256k1.getPublicKey(sk, true)[0] !== 0x02);
    return { sk, pub: schnorr.getPublicKey(sk), style: p === 0 ? 'bot' : 'pattern', bot: p === P - 1 && P > 2 }; });
  // a refused attempt: index out of range at every seat
  { const r = await Promise.all(NODES.map(async (n) => { const e = { roundId: fromHex(rid), playerPubkey: players[0].pub, sessionPubkey: ed25519.getPublicKey(ed25519.utils.randomSecretKey()), stakeCommitment: z32, stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n,
      joinTick: ticksGone(d.startMs, BigInt(Date.now())) + 60, worldSecret: z32, vssSharesRef: z32, stakePoint: new Uint8Array(33), feePreimage: z32, stakeLockOutpoint: { txid: z32, outIdx: 0n }, feeLockOutpoint: { txid: z32, outIdx: 0n }, claimKeyAttestationRef: z32, attempt: d.attempts, ...ruleOf };
    const resp = await fetch(`${n}/entry`, { method: 'POST', body: encodeEntryContract(e) }); return resp.status; }));
    say({ step: 'attempt index out of range', attempt: d.attempts, statuses: r }); }
  const played = await Promise.all(players.map(async (who, p) => { const out = []; for (let a = 0; a < A; a++) { if (BigInt(Date.now()) >= d.entryCloseMs - 5000n) break; out.push(await attempt(p, a, who)); } return out; }));
  const all = played.flat().filter((x) => x.entered);
  // ---- THE BOARD DURING THE DAY: provisional, the same at every seat ----
  const boards = async () => Promise.all(NODES.map(async (n) => { try { return await (await fetch(`${n}/day-board?round=${rid}`)).json(); } catch (e) { return { error: e.message }; } }));
  const brief = (b) => (b && b.boards ? { final: b.final, players: b.boards.players.map((r) => `${r.rank}:${r.player.slice(0, 6)}:${r.score}:${r.outcome}`), automated: b.boards.automated.map((r) => `${r.rank}:${r.player.slice(0, 6)}:${r.score}:${r.botScore}`) } : b);
  const during = await boards();
  say({ step: 'board during the day', seats: during.map(brief), allSeatsAgree: new Set(during.map((b) => JSON.stringify(brief(b)))).size === 1 });
  // ---- THE CLOSE AT THE DAY'S END: each entry's signed results; then the board from every seat ----
  await untilMs(d.endMs + 30000n, 'the day\'s end (round_end)');
  const needed = receiptsNeeded(c.gameVerifySlots);
  const results = [];
  for (const x of all) {
    let signed = [];
    for (const until = Date.now() + 15 * 60000; Date.now() < until;) {
      signed = [];
      for (const n of NODES) {
        try { const r = await fetch(`${n}/results?round=${rid}&entry=${x.eid}`);
          for (const one of cutSignedResults(new Uint8Array(await r.arrayBuffer()))) { const { body, signature } = splitSignedResult(one); const res = decodePlayerResult(body);
            let ok = false; try { ok = schnorr.verify(signature, resultId(res), res.nodePubkey); } catch { ok = false; }
            if (ok) signed.push({ signer: toHex(res.nodePubkey), outcome: res.outcome, score: Number(res.score) }); } } catch { /* asked again */ }
      }
      if (new Map(signed.map((s) => [s.signer, s])).size >= needed) break;
      await wait(10000);
    }
    const by = [...new Map(signed.map((s) => [s.signer, s])).values()];
    results.push({ player: x.p, attempt: x.a, entry: x.eid.slice(0, 16), signers: by.length, outcome: by[0] && by[0].outcome, score: by[0] && by[0].score, agree: by.every((s) => s.outcome === by[0].outcome && s.score === by[0].score),
      local: `${x.local.outcome}/${x.local.score}` });
  }
  say({ step: 'signed results', results });
  const after = await boards();
  say({ step: 'board after the close', seats: after.map(brief), allSeatsAgree: new Set(after.map((b) => JSON.stringify(brief(b)))).size === 1, seconds: Math.round((Date.now() - t0) / 1000) });
  if (!after.every((b) => b.final) || results.some((r) => r.signers < needed)) process.exitCode = 1;
}

const cmd = process.argv[2];
const run = { up, runner, page, status, play, 'play-day': playDay, replay: replayCmd, down, stop: stopCmd, restart: restartCmd, move: moveCmd, 'restart-runner': restartRunnerCmd, advert: advertCmd, 'new-game': newGame, liquidity, lnurl: lnurlDoor, auditors: auditorsCmd, fed2: fed2Cmd, arbiter: arbiterCmd, liq: liqCmd }[cmd];
if (!run) { console.error('devnet.mjs up | liquidity | status | play [round] [--game name] | replay [round entry] | down | new-game <dir> [name]     (DEVNET_DIR, DEVNET_BASE_PORT, BITCOIN_BIN, FEDIMINT_BIN)'); process.exit(2); }
run().catch((e) => { console.error(`devnet ${cmd}: ${e.message}`); process.exit(1); });
