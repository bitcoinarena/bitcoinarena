// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/*
 * THE SEATS' E-CASH EXCHANGE KEPT FILLED (kanban #4015, #4025). The page's exchange (ecash-exchange.js, POST /exchange) pays a player out of
 * the seat's own notes in the round's federation; exchanges run into the federation a round is in, so that client only drains. Measured
 * 2026-11-29 ~11:30Z on testnet4: the seven Beelink seats' client of 337ae01a held 28 sat and every stake from another federation failed.
 *
 * ONE PASS (`keepPass`) over the targets - one client directory of one federation each: the balance is read (the first seat that answers);
 * below LOW the target is filled to FILL: e-cash bought over Lightning into a keeper wallet of that federation (the gateways tried in turn),
 * minted as one note of the amount, and reissued into the seat client (as an exchange does). What the keeper wallet already holds (a claim
 * that came in after its run was stopped, kanban #4025) is minted first; only the rest is bought. A note is kept as a file until its reissue
 * answered Success or AlreadyReceived, so a stop in the middle reissues it on the next pass instead of buying again. At most DAY sat in 24 h.
 * When a target cannot be filled the owner is told (at most hourly per target), and once "resolved" when it is full again.
 *
 * EVERY FEDERATION A ROUND CAN BE IN (kanban #4025): the targets are learnt from the seats - each federation they serve (OPEN, DRAINING or
 * CRITICAL) and, per seat, the client that pays its exchanges there: the home client (shared by seats that share it) or the seat's own
 * client of that federation (`clientsDir/<federation id>`). The page takes the first seat that holds enough, so for a federation that is
 * not the home one `perFederation` seats are kept filled, not every seat.
 *
 * IN THE SEAT (kanban #4025, `createSeatExchangeKeeper`): an operator's seat runs the same pass over its own clients (ARENA_EXCHANGE_KEEPER=1,
 * see server.js): the balance and the reissue through its own ports, the keeper wallet through tools/faucet-ecash.mjs, the alert in its log
 * and to the operator's Signal when one is named.
 */
import { join, dirname } from 'node:path';
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HOUR = 3_600_000;
const sat = (msat) => BigInt(msat) / 1000n;
const HEX64 = /^[0-9a-f]{64}$/;
// a round or a drain still uses it (FEDERATION_STATUS OPEN 1, DRAINING 2, CRITICAL 3 - a record's own number, or its word in an answer)
const SERVED = new Set([1, 2, 3, 'OPEN', 'DRAINING', 'CRITICAL']);
/** What minting one note and its reissue may cost on top of the amount (the federation's fees), sat. */
export const MINT_FEE_SAT = 100;

/** One target per (federation, client directory): seats sharing a directory share its notes, so it is read and filled once. */
export function targetsOf(list) {
  const by = new Map();
  for (const t of list || []) {
    const fed = String(t.federation || '').toLowerCase();
    if (!HEX64.test(fed) || !t.dataDir) continue;
    const k = `${fed}|${t.dataDir}`;
    const got = by.get(k) || { federation: fed, dataDir: String(t.dataDir), seats: [], invite: t.invite || null };
    for (const s of t.seats || []) if (!got.seats.includes(s)) got.seats.push(s);
    by.set(k, got);
  }
  return [...by.values()];
}

/** The federations a round can be in, from GET /federations answers (or a seat's own record list): ids hex, each once. */
export function servedFederations(rows) {
  const out = [];
  for (const r of rows || []) {
    const id = String((r && r.federation) || '').toLowerCase();
    const st = r && (typeof r.status === 'string' ? r.status.toUpperCase() : Number(r.status));
    if (HEX64.test(id) && SERVED.has(st) && !out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * THE TARGETS OF EVERY SERVED FEDERATION (kanban #4025). `seats`: [{ url, homeFederation, homeDir, clientsDir }]; `federations`: ids hex;
 * `exists(path)`: a client directory is there (its client.db). The home federation: one target per home directory, every seat that shares it.
 * Another federation: the seat's own client, for the first `perFederation` seats that hold one. A federation no seat holds a client of is
 * answered in `missing` (the keeper reports it: nothing there can be filled).
 */
export function seatTargets({ seats, federations, exists, perFederation = 2 }) {
  const list = [];
  const missing = [];
  for (const fed of federations || []) {
    const f = String(fed).toLowerCase();
    let others = 0, any = false;
    for (const s of seats || []) {
      if (String(s.homeFederation || '').toLowerCase() === f && s.homeDir) { list.push({ federation: f, dataDir: s.homeDir, seats: [s.url] }); any = true; continue; }
      if (!s.clientsDir || others >= perFederation) continue;
      const dir = join(s.clientsDir, f);
      if (exists(join(dir, 'client.db'))) { list.push({ federation: f, dataDir: dir, seats: [s.url] }); others++; any = true; }
    }
    if (!any) missing.push(f);
  }
  return { targets: targetsOf(list), missing };
}

/**
 * ONE PASS over the targets. `io`: offer(seat, fed) -> msat held; fund(fed, gateway, sat) -> { ok, why }; mint(fed, msat) -> { file, ecash, msat };
 * leftovers(fed) -> notes minted and not yet reissued; receive(dataDir, ecash) -> { state }; markUsed(file); signal(text); optional
 * walletMsat(fed) -> what the keeper wallet of fed holds (null: it cannot say). `missing`: federations served with no client to fill (one row
 * and an alert each). `state` is kept by the caller between passes (alerts, what was bought in the last 24 h). Answers one row per target.
 */
export async function keepPass({ targets, io, gateways, lowSat = 8000, fillSat = 25000, daySat = 200000, state, nowMs = Date.now(), log = () => {}, missing = [], tag = '#4015' }) {
  state.alerts = state.alerts || {}; state.bought = (state.bought || []).filter((b) => nowMs - b.ms < 24 * HOUR);
  const rows = [];
  const tell = async (key, row, why, text) => {
    const a = state.alerts[key];
    if (why) {
      if (!a || nowMs - a.ms >= HOUR) {
        try { await io.signal(text); row.signal = 'sent'; } catch (e) { row.signal = `failed: ${e.message}`; }
        state.alerts[key] = { ms: nowMs };
      }
    } else if (a) {
      try { await io.signal(`${tag} exchange liquidity resolved: federation ${row.federation.slice(0, 8)} (${row.dataDir}) ${row.did}, ${row.heldSat} sat before`); } catch { /* said next time */ }
      delete state.alerts[key];
    }
  };
  for (const f of missing) {
    const row = { federation: f, dataDir: null, did: 'cannot top up', why: 'no seat holds a client of this federation' };
    await tell(`${f.slice(0, 8)}@none`, row, row.why, `${tag} exchange liquidity: federation ${f.slice(0, 8)} is served, but no seat holds a client of it to pay exchanges from`);
    rows.push(row);
  }
  for (const t of targets) {
    const key = `${t.federation.slice(0, 8)}@${t.dataDir}`;
    let held = null;
    for (const s of t.seats) { try { held = await io.offer(s, t.federation); break; } catch { /* the next seat */ } }
    if (held === null) { rows.push({ federation: t.federation, dataDir: t.dataDir, did: 'unread', why: 'no seat answered its offer' }); continue; }
    const row = { federation: t.federation, dataDir: t.dataDir, heldSat: Number(sat(held)) };
    let why = null;
    if (held >= BigInt(lowSat) * 1000n) row.did = 'enough';
    else {
      try {
        // a note minted before a stop goes in first
        let notes = await io.leftovers(t.federation);
        if (!notes.length) {
          const wantMsat = BigInt(fillSat) * 1000n - held;
          // what the keeper wallet holds already (a late claim, an earlier fund) is used before anything is bought
          let inWallet = 0n;
          if (typeof io.walletMsat === 'function') { try { inWallet = BigInt((await io.walletMsat(t.federation)) ?? 0); } catch { inWallet = 0n; } }
          const shortMsat = wantMsat + BigInt(MINT_FEE_SAT) * 1000n - inWallet;
          if (shortMsat > 0n) {
            const boughtSat = state.bought.reduce((a, b) => a + b.sat, 0);
            const buySat = Number((shortMsat + 999n) / 1000n);
            if (boughtSat + buySat > daySat) throw new Error(`day cap: ${boughtSat} sat bought in 24 h, ${daySat} allowed`);
            const tried = [];
            let ok = false;
            for (const gw of gateways) {
              const f = await io.fund(t.federation, gw, buySat).catch((e) => ({ ok: false, why: e.message }));
              if (f && f.ok) { ok = true; state.bought.push({ ms: nowMs, sat: buySat, federation: t.federation }); break; }
              tried.push(`${gw}: ${String((f && f.why) || 'no answer').slice(0, 80)}`);
            }
            if (!ok) throw new Error(`no gateway funded the keeper wallet (${tried.join('; ')})`);
          } else row.fromWallet = true;
          notes = [await io.mint(t.federation, wantMsat)];
        }
        for (const n of notes) {
          const r = await io.receive(t.dataDir, n.ecash);
          if (r.state !== 'Success' && r.state !== 'AlreadyReceived') throw new Error(`the seat client's reissue answered ${r.state}${r.why ? `: ${r.why}` : ''} (note kept: ${n.file})`);
          await io.markUsed(n.file);
        }
        row.did = 'topped up';
        log({ step: 'topped up', federation: t.federation.slice(0, 8), dataDir: t.dataDir, fromSat: row.heldSat, ...(row.fromWallet ? { fromWallet: true } : {}) });
      } catch (e) { why = String(e && e.message || e).slice(0, 300); row.did = 'cannot top up'; row.why = why; }
    }
    // the owner's phone: a target that cannot be filled, at most hourly; resolved once when it is filled or full again
    await tell(key, row, why, `${tag} exchange liquidity: federation ${t.federation.slice(0, 8)} (${t.dataDir}) holds ${row.heldSat} sat and cannot be topped up: ${why}`);
    rows.push(row);
  }
  return rows;
}

/**
 * THE KEEPER IN THE SEAT (kanban #4025): every `everyMs`, the seat's own clients of every federation it serves are kept filled with keepPass.
 * `federations()` the served rows (fedRecords.list()); `homeFederation()` the home client's id; `portOf(fid)` the seat's port there (null: none);
 * `wallet` the keeper wallet io (fund, mint, leftovers, markUsed, walletMsat - the tool's `walletIo`); `signal(text)` the operator's alert.
 * The seat's own port answers its balance and takes the reissue, so no HTTP and no shared directory is named here. State lives in `state`
 * (the caller keeps it on disk). A pass never overlaps the last one.
 */
export function createSeatExchangeKeeper({ federations, portOf, wallet, signal, gateways, lowSat, fillSat, daySat, everyMs = 300000, state = {}, saveState = () => {},
  log = () => {}, now = () => Date.now() }) {
  let running = null, timer = null;
  const io = {
    offer: async (_seat, fed) => { const p = await portOf(fed); if (!p || typeof p.ecashBalance !== 'function') throw new Error('no client'); return BigInt(await p.ecashBalance()); },
    receive: async (fed, ecash) => { const p = await portOf(fed); if (!p) throw new Error('no client'); const r = await p.ecashReceive(ecash); return { state: r.state, why: r.why }; },
    fund: wallet.fund, mint: wallet.mint, leftovers: wallet.leftovers, markUsed: wallet.markUsed, walletMsat: wallet.walletMsat, signal,
  };
  async function pass() {
    if (running) return running;
    running = (async () => {
      const feds = servedFederations(await federations());
      const targets = [], missing = [];
      for (const f of feds) { (await portOf(f).catch(() => null)) ? targets.push({ federation: f, dataDir: f, seats: ['self'] }) : missing.push(f); }
      const rows = await keepPass({ targets, io, gateways, lowSat, fillSat, daySat, state, nowMs: now(), log, missing, tag: 'exchange keeper' });
      try { saveState(state); } catch { /* kept in memory */ }
      log({ pass: rows.map((r) => `${String(r.federation).slice(0, 8)} ${r.heldSat ?? '?'} ${r.did}${r.why ? `: ${r.why}` : ''}${r.signal ? ` [signal ${r.signal}]` : ''}`) });
      return rows;
    })().finally(() => { running = null; });
    return running;
  }
  return {
    pass,
    start() { if (!timer) { timer = setInterval(() => { pass().catch((e) => log({ pass: 'failed', why: e.message })); }, everyMs); if (timer.unref) timer.unref(); } return this; },
    stop() { if (timer) clearInterval(timer); timer = null; },
  };
}

// ---- THE KEEPER WALLET (one lock-client wallet per federation, tools/faucet-ecash.mjs) ----
const FAUCET_TOOL = join(dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'faucet-ecash.mjs');
export const runJson = (bin, args, env, ms) => new Promise((ok) => {
  execFile(bin, args, { env: { ...process.env, ...env }, timeout: ms, maxBuffer: 4 << 20 }, (e, out, err) => {
    const lines = String(out).trim().split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    ok({ ok: !e, lines, err: String(err).slice(-300), code: e ? e.code : 0 });
  });
});
/** What a faucet-ecash run that did not fund says, for the alert: the step that timed out (kanban #4025), the payment, the claim, or stderr. */
export function fundWhy(r) {
  const to = r.lines.find((l) => l.step === 'timeout'), paid = r.lines.find((l) => l.step === 'paid'), rec = r.lines.find((l) => l.step === 'receive');
  if (rec && /Claimed/.test(JSON.stringify(rec.final))) return null;
  if (to) return `${to.why}${paid ? (paid.ok ? ' (paid; the claim resumes at the next open)' : ' (not paid)') : ''}`;
  if (paid && !paid.ok) return `not paid: ${String(paid.out).slice(-80)}`;
  if (rec) return `claim ${JSON.stringify(rec.final)}`;
  if (!r.lines.some((l) => l.step === 'wallet open')) return `the keeper wallet did not open${r.code ? ` (exit ${r.code})` : ''}${r.err ? `: ${r.err.trim().slice(-120)}` : ''}`;
  return r.err || 'no answer';
}
/**
 * The keeper wallets' io: `dir` holds w-<fed8>/ (seed, wallet, pool) and used/; `inviteOf(fed)` the federation's invite (written to
 * w-<fed8>.invite for the tool); `wasmPkg` the lock client build; `lncli` + `payer` ("<lnddir>|<rpc>") the LND that pays the invoices;
 * `overrides` the guardian connect overrides (FM_WS_API_CONNECT_OVERRIDES) when the keeper runs beside the guardians; `runMs` per run.
 */
export function keeperWalletIo({ dir, inviteOf, wasmPkg, lncli, payer, overrides = '', runMs = 600000, node = process.execPath, run = runJson }) {
  const short = (fed) => fed.slice(0, 8);
  const inviteFile = (fed) => {
    const f = join(dir, `w-${short(fed)}.invite`);
    const inv = inviteOf(fed);
    if (inv) { mkdirSync(dir, { recursive: true }); if (!existsSync(f) || readFileSync(f, 'utf8') !== String(inv)) writeFileSync(f, String(inv)); }
    if (!existsSync(f)) throw new Error(`no invite of federation ${short(fed)}`);
    return f;
  };
  const walletEnv = (fed) => ({ ECASH_DIR: join(dir, `w-${short(fed)}`), INVITE_FILE: inviteFile(fed), WASM_PKG: wasmPkg, FAUCET_LNCLI: lncli, PAYER: payer,
    ...(overrides ? { FM_WS_API_CONNECT_OVERRIDES: overrides } : {}) });
  const shelf = (fed) => join(dir, `w-${short(fed)}`, 'pool', fed);
  const faucet = (fed, args, extra = {}) => run(node, [FAUCET_TOOL, ...args], { ...walletEnv(fed), ...extra }, runMs);
  return {
    async fund(fed, gateway, s) {
      const r = await faucet(fed, ['fund', String(s)], { GATEWAY: gateway });
      const why = fundWhy(r);
      return why ? { ok: false, why } : { ok: true };
    },
    async walletMsat(fed) {
      if (!existsSync(join(dir, `w-${short(fed)}`, 'wallet.json'))) return 0n;
      const r = await faucet(fed, ['balance']);
      const b = r.lines.find((l) => l.step === 'balance');
      return b ? BigInt(b.balanceMsat) : null;
    },
    async mint(fed, msat) {
      const before = new Set(existsSync(shelf(fed)) ? readdirSync(shelf(fed)) : []);
      const r = await faucet(fed, ['mint', '1', String(msat)]);
      const made = (existsSync(shelf(fed)) ? readdirSync(shelf(fed)) : []).filter((f) => f.endsWith('.json') && !f.startsWith('.') && !before.has(f));
      if (!made.length) throw new Error(`no note minted (${fundWhy(r) || r.err || JSON.stringify(r.lines.slice(-1))})`);
      const file = join(shelf(fed), made[0]);
      return { file, ecash: JSON.parse(readFileSync(file, 'utf8')).ecash, msat };
    },
    async leftovers(fed) {
      if (!existsSync(shelf(fed))) return [];
      return readdirSync(shelf(fed)).filter((f) => f.endsWith('.json') && !f.startsWith('.')).map((f) => {
        const file = join(shelf(fed), f); const j = JSON.parse(readFileSync(file, 'utf8')); return { file, ecash: j.ecash, msat: BigInt(j.msat) };
      });
    },
    async markUsed(file) {
      const used = join(dir, 'used'); mkdirSync(used, { recursive: true });
      renameSync(file, join(used, file.split('/').pop()));   // kept, never removed
    },
  };
}

/** The operator's Signal (signal-cli JSON-RPC `send`), as the health watcher sends it. */
export async function signalSend({ url = 'http://127.0.0.1:8080/api/v1/rpc', to, text }) {
  if (!to) throw new Error('no Signal recipient named');
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'send', params: { recipient: [to], message: text } }), signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`signal HTTP ${r.status}`);
  const j = await r.json().catch(() => ({})); if (j.error) throw new Error(`signal: ${j.error.message || 'error'}`);
}

/**
 * THE SEAT'S KEEPER FROM ITS ENVIRONMENT (kanban #4025), or null when ARENA_EXCHANGE_KEEPER is not 1 - an operator turns it on with:
 * ARENA_EXCHANGE_KEEPER_DIR (the keeper wallets, default <db>.exchange-keeper), ARENA_EXCHANGE_KEEPER_WASM (the lock client build),
 * ARENA_EXCHANGE_KEEPER_LNCLI + ARENA_EXCHANGE_KEEPER_PAYER ("<lnddir>|<rpc>", the LND that buys the e-cash), ARENA_EXCHANGE_KEEPER_GATEWAYS,
 * ARENA_EXCHANGE_KEEPER_LOW_SAT (8000), _FILL_SAT (25000), _DAY_SAT (200000), _EVERY_S (300), and for the alert ARENA_EXCHANGE_KEEPER_SIGNAL_TO
 * (+ _SIGNAL_URL, signal-cli's JSON-RPC). Seats that share one home client should leave it off and run tools/exchange-liquidity-keeper.mjs.
 */
export function seatExchangeKeeperFromEnv({ env = process.env, defaultDir, federations, portOf, inviteOf, log = (m) => console.log(m) }) {
  if (env.ARENA_EXCHANGE_KEEPER !== '1') return null;
  const dir = env.ARENA_EXCHANGE_KEEPER_DIR || defaultDir;
  const miss = ['ARENA_EXCHANGE_KEEPER_WASM', 'ARENA_EXCHANGE_KEEPER_LNCLI', 'ARENA_EXCHANGE_KEEPER_PAYER'].filter((k) => !env[k]);
  if (!dir) miss.push('ARENA_EXCHANGE_KEEPER_DIR');
  if (miss.length) { log(`[exchange keeper] off: ${miss.join(', ')} not set`); return null; }
  const stateFile = join(dir, 'state.json');
  let state = {};
  try { if (existsSync(stateFile)) state = JSON.parse(readFileSync(stateFile, 'utf8')); } catch { state = {}; }
  const gateways = String(env.ARENA_EXCHANGE_KEEPER_GATEWAYS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const wallet = keeperWalletIo({ dir, inviteOf, wasmPkg: env.ARENA_EXCHANGE_KEEPER_WASM, lncli: env.ARENA_EXCHANGE_KEEPER_LNCLI, payer: env.ARENA_EXCHANGE_KEEPER_PAYER,
    overrides: env.FM_WS_API_CONNECT_OVERRIDES || '' });
  const signal = async (text) => {
    log(`[exchange keeper] ALERT ${text}`);
    if (env.ARENA_EXCHANGE_KEEPER_SIGNAL_TO) await signalSend({ url: env.ARENA_EXCHANGE_KEEPER_SIGNAL_URL || undefined, to: env.ARENA_EXCHANGE_KEEPER_SIGNAL_TO, text });
  };
  return createSeatExchangeKeeper({ federations, portOf, wallet, signal, gateways, lowSat: Number(env.ARENA_EXCHANGE_KEEPER_LOW_SAT || 8000),
    fillSat: Number(env.ARENA_EXCHANGE_KEEPER_FILL_SAT || 25000), daySat: Number(env.ARENA_EXCHANGE_KEEPER_DAY_SAT || 200000),
    everyMs: Number(env.ARENA_EXCHANGE_KEEPER_EVERY_S || 300) * 1000, state,
    saveState: (s) => { mkdirSync(dir, { recursive: true }); const t = `${stateFile}.tmp`; writeFileSync(t, JSON.stringify(s)); renameSync(t, stateFile); },
    log: (o) => log(`[exchange keeper] ${typeof o === 'string' ? o : JSON.stringify(o)}`) });
}
