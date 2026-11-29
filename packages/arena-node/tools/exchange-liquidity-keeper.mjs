#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/*
 * THE SEATS' E-CASH EXCHANGE KEPT FILLED (kanban #4015). Measured 2026-11-29 ~11:30Z on testnet4: every stake whose sats sat in another
 * federation than the round failed - the page's exchange (ecash-exchange.js, POST /exchange) pays the player out of the seat's own notes in
 * the round's federation, and the seven Beelink seats' client of 337ae01a (one directory they share) held 28 sat: "409 this seat holds 28 sat
 * free". Exchanges only ever run one way (into the federation the rounds are in), so that client drains and nothing filled it: #3893's
 * top-up covers the test bots and the gateways, never the seats' exchange notes, and the health watcher did not look at them.
 *
 * Each pass: for every target (one seat client directory of one federation, `targetsOf`), the balance is read from a seat's GET /exchange
 * offer (the first that answers); below LOW the target is filled up to FILL: e-cash bought over Lightning into a keeper wallet of that
 * federation (faucet-ecash.mjs fund, the payer LND A, the gateways tried in turn), minted as one note of the amount, and reissued into the
 * seat client (`arena-stake-lock --mode ecash-receive`, as an exchange does). A note is kept as a file until the reissue answered Success or
 * AlreadyReceived, so a stop in the middle reissues it on the next pass instead of buying again. At most DAY sat in 24 h (a loop that buys
 * without end is an alert, not a drain). When a target cannot be filled the owner gets a Signal (at most hourly per target), and one
 * "resolved" when it is full again.
 *
 *   node tools/exchange-liquidity-keeper.mjs once|keep  with KEEPER_TARGETS (a JSON file: [{ federation, dataDir, seats: [url] , invite? }]),
 *   KEEPER_DIR (wallets, notes, state), KEEPER_INVITES (dir of invite-<fed8> files), STAKE_LOCK_BIN, WASM_PKG, FAUCET_LNCLI, PAYER, GATEWAYS,
 *   KEEPER_LOW_SAT (8000), KEEPER_FILL_SAT (25000), KEEPER_DAY_SAT (200000), KEEPER_EVERY_S (300), HW_SIGNAL_URL, HW_SIGNAL_TO or HW_SIGNAL_TO_FILE
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HOUR = 3_600_000;
const sat = (msat) => BigInt(msat) / 1000n;

/** One target per (federation, client directory): seats sharing a directory share its notes, so it is read and filled once. */
export function targetsOf(list) {
  const by = new Map();
  for (const t of list || []) {
    const fed = String(t.federation || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(fed) || !t.dataDir) continue;
    const k = `${fed}|${t.dataDir}`;
    const got = by.get(k) || { federation: fed, dataDir: String(t.dataDir), seats: [], invite: t.invite || null };
    for (const s of t.seats || []) if (!got.seats.includes(s)) got.seats.push(s);
    by.set(k, got);
  }
  return [...by.values()];
}

/**
 * ONE PASS over the targets. `io`: offer(seat, fed) -> msat held; fund(fed, gateway, sat) -> { ok, why }; mint(fed, msat) -> { file, ecash, msat };
 * leftovers(fed) -> notes minted and not yet reissued; receive(dataDir, ecash) -> { state }; markUsed(file); signal(text).
 * `state` is kept by the caller between passes (alerts, what was bought in the last 24 h). Answers one row per target.
 */
export async function keepPass({ targets, io, gateways, lowSat = 8000, fillSat = 25000, daySat = 200000, state, nowMs = Date.now(), log = () => {} }) {
  state.alerts = state.alerts || {}; state.bought = (state.bought || []).filter((b) => nowMs - b.ms < 24 * HOUR);
  const rows = [];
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
          const boughtSat = state.bought.reduce((a, b) => a + b.sat, 0);
          const buySat = Number(sat(wantMsat)) + 100;   // the federation's and the gateway's fees on the way in
          if (boughtSat + buySat > daySat) throw new Error(`day cap: ${boughtSat} sat bought in 24 h, ${daySat} allowed`);
          const tried = [];
          let ok = false;
          for (const gw of gateways) {
            const f = await io.fund(t.federation, gw, buySat).catch((e) => ({ ok: false, why: e.message }));
            if (f && f.ok) { ok = true; state.bought.push({ ms: nowMs, sat: buySat, federation: t.federation }); break; }
            tried.push(`${gw}: ${String((f && f.why) || 'no answer').slice(0, 80)}`);
          }
          if (!ok) throw new Error(`no gateway funded the keeper wallet (${tried.join('; ')})`);
          notes = [await io.mint(t.federation, wantMsat)];
        }
        for (const n of notes) {
          const r = await io.receive(t.dataDir, n.ecash);
          if (r.state !== 'Success' && r.state !== 'AlreadyReceived') throw new Error(`the seat client's reissue answered ${r.state}${r.why ? `: ${r.why}` : ''} (note kept: ${n.file})`);
          await io.markUsed(n.file);
        }
        row.did = 'topped up';
        log({ step: 'topped up', federation: t.federation.slice(0, 8), dataDir: t.dataDir, fromSat: row.heldSat });
      } catch (e) { why = String(e && e.message || e).slice(0, 300); row.did = 'cannot top up'; row.why = why; }
    }
    // the owner's phone: a target that cannot be filled, at most hourly; resolved once when it is filled or full again
    const a = state.alerts[key];
    if (why) {
      if (!a || nowMs - a.ms >= HOUR) {
        const text = `#4015 exchange liquidity: federation ${t.federation.slice(0, 8)} (${t.dataDir}) holds ${row.heldSat} sat and cannot be topped up: ${why}`;
        try { await io.signal(text); row.signal = 'sent'; } catch (e) { row.signal = `failed: ${e.message}`; }
        state.alerts[key] = { ms: nowMs };
      }
    } else if (a) {
      try { await io.signal(`#4015 exchange liquidity resolved: federation ${t.federation.slice(0, 8)} (${t.dataDir}) ${row.did}, ${row.heldSat} sat before`); } catch { /* said next time */ }
      delete state.alerts[key];
    }
    rows.push(row);
  }
  return rows;
}

// ---- the live io: the seats over HTTP, the keeper wallets through faucet-ecash.mjs, the reissue through the stake-lock tool ----
const here = dirname(fileURLToPath(import.meta.url));
const runJson = (bin, args, env, ms) => new Promise((ok) => {
  execFile(bin, args, { env: { ...process.env, ...env }, timeout: ms, maxBuffer: 4 << 20 }, (e, out, err) => {
    const lines = String(out).trim().split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    ok({ ok: !e, lines, err: String(err).slice(-300), code: e ? e.code : 0 });
  });
});

export function liveIo(env) {
  const dir = env.KEEPER_DIR;
  const walletEnv = (fed) => ({ ECASH_DIR: join(dir, `w-${fed.slice(0, 8)}`), INVITE_FILE: join(env.KEEPER_INVITES || dir, `invite-${fed.slice(0, 8)}`), WASM_PKG: env.WASM_PKG,
    FAUCET_LNCLI: env.FAUCET_LNCLI, PAYER: env.PAYER });
  const shelf = (fed) => join(dir, `w-${fed.slice(0, 8)}`, 'pool', fed);
  const faucet = (fed, args, extra = {}) => runJson(process.execPath, [join(here, 'faucet-ecash.mjs'), ...args], { ...walletEnv(fed), ...extra }, 300000);
  return {
    async offer(seat, fed) {
      const r = await fetch(`${String(seat).replace(/\/+$/, '')}/exchange?federations=${fed}`, { signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      if (!j.holds || j.holds[fed] === undefined) throw new Error('no holding named');
      return BigInt(j.holds[fed]);
    },
    async fund(fed, gateway, s) {
      const r = await faucet(fed, ['fund', String(s)], { GATEWAY: gateway });
      const paid = r.lines.find((l) => l.step === 'paid'), rec = r.lines.find((l) => l.step === 'receive');
      if (rec && /Claimed/.test(JSON.stringify(rec.final))) return { ok: true };
      return { ok: false, why: paid && !paid.ok ? `not paid: ${String(paid.out).slice(-80)}` : (rec ? `claim ${JSON.stringify(rec.final)}` : (r.err || 'no answer')) };
    },
    async mint(fed, msat) {
      const before = new Set(existsSync(shelf(fed)) ? readdirSync(shelf(fed)) : []);
      const r = await faucet(fed, ['mint', '1', String(msat)]);
      const made = (existsSync(shelf(fed)) ? readdirSync(shelf(fed)) : []).filter((f) => f.endsWith('.json') && !f.startsWith('.') && !before.has(f));
      if (!made.length) throw new Error(`no note minted (${r.err || JSON.stringify(r.lines.slice(-1))})`);
      const file = join(shelf(fed), made[0]);
      return { file, ecash: JSON.parse(readFileSync(file, 'utf8')).ecash, msat };
    },
    async leftovers(fed) {
      if (!existsSync(shelf(fed))) return [];
      return readdirSync(shelf(fed)).filter((f) => f.endsWith('.json') && !f.startsWith('.')).map((f) => {
        const file = join(shelf(fed), f); const j = JSON.parse(readFileSync(file, 'utf8')); return { file, ecash: j.ecash, msat: BigInt(j.msat) };
      });
    },
    async receive(dataDir, ecash) {
      const r = await runJson(env.STAKE_LOCK_BIN, ['--mode', 'ecash-receive', '--data-dir', dataDir, '--ecash', ecash], {}, 180000);
      const j = r.lines[r.lines.length - 1];
      if (!j) throw new Error(`the stake-lock tool answered nothing (${r.err})`);
      return { state: String(j.state), why: j.why };
    },
    async markUsed(file) {
      const used = join(dir, 'used'); mkdirSync(used, { recursive: true });
      renameSync(file, join(used, file.split('/').pop()));   // kept, never removed
    },
    async signal(text) {
      // the number as the health watcher reads it (HW_SIGNAL_TO, or HW_SIGNAL_TO_FILE)
      const to = env.HW_SIGNAL_TO || (env.HW_SIGNAL_TO_FILE && existsSync(env.HW_SIGNAL_TO_FILE) ? readFileSync(env.HW_SIGNAL_TO_FILE, 'utf8').trim() : '');
      if (!to) throw new Error('HW_SIGNAL_TO / HW_SIGNAL_TO_FILE not set');
      const r = await fetch(env.HW_SIGNAL_URL || 'http://127.0.0.1:8080/api/v1/rpc', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'send', params: { recipient: [to], message: text } }), signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(`signal HTTP ${r.status}`);
      const j = await r.json().catch(() => ({})); if (j.error) throw new Error(`signal: ${j.error.message || 'error'}`);
    },
  };
}

async function main() {
  const env = process.env;
  for (const k of ['KEEPER_TARGETS', 'KEEPER_DIR', 'STAKE_LOCK_BIN', 'WASM_PKG', 'FAUCET_LNCLI', 'PAYER']) if (!env[k]) { console.error(`${k} is needed`); process.exit(2); }
  const cmd = process.argv[2] || 'once';
  mkdirSync(env.KEEPER_DIR, { recursive: true });
  const stateFile = join(env.KEEPER_DIR, 'state.json');
  const gateways = String(env.GATEWAYS || 'https://gw-a.bitcoin-arena.io/,https://gw-b.bitcoin-arena.io/,https://gw-c.bitcoin-arena.io/').split(',').map((s) => s.trim()).filter(Boolean);
  const io = liveIo(env);
  for (;;) {
    const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {};
    const targets = targetsOf(JSON.parse(readFileSync(env.KEEPER_TARGETS, 'utf8')));
    let rows;
    try {
      rows = await keepPass({ targets, io, gateways, state, lowSat: Number(env.KEEPER_LOW_SAT || 8000), fillSat: Number(env.KEEPER_FILL_SAT || 25000),
        daySat: Number(env.KEEPER_DAY_SAT || 200000), log: (o) => console.log(JSON.stringify({ at: new Date().toISOString(), ...o })) });
    } catch (e) { rows = [{ did: 'pass failed', why: e.message }]; }
    const t = `${stateFile}.tmp`; writeFileSync(t, JSON.stringify(state)); renameSync(t, stateFile);
    console.log(JSON.stringify({ at: new Date().toISOString(), pass: rows.map((r) => `${String(r.federation || '').slice(0, 8)} ${r.heldSat ?? '?'} ${r.did}${r.why ? `: ${r.why}` : ''}${r.signal ? ` [signal ${r.signal}]` : ''}`) }));
    if (cmd !== 'keep') break;
    await new Promise((ok) => setTimeout(ok, Number(env.KEEPER_EVERY_S || 300) * 1000));
  }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
