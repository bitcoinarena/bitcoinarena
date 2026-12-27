#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/*
 * THE SEATS' E-CASH EXCHANGE KEPT FILLED, AS A SERVICE BESIDE THE SEATS (kanban #4015, #4025): the logic is src/exchange-liquidity.js (a seat
 * runs the same pass in itself with ARENA_EXCHANGE_KEEPER=1); this tool keeps several seats at once - seats that share one home client are
 * filled once - over their HTTP doors.
 *
 * Each pass: the federations the seats serve (GET /federations: OPEN, DRAINING, CRITICAL - every federation a round can be in, kanban #4025),
 * each seat asked for its offer in all of them (GET /exchange, which also joins a federation the seat holds no client of yet), and the
 * targets made from KEEPER_SEATS (seatTargets): the shared home client, and in every other federation the own client of the first
 * KEEPER_SEATS_PER_FED seats that hold one. KEEPER_TARGETS (a fixed list, #4015) is still read and added.
 *
 *   node tools/exchange-liquidity-keeper.mjs once|keep  with KEEPER_SEATS (a JSON file: [{ url, homeFederation, homeDir, clientsDir }]) and/or
 *   KEEPER_TARGETS ([{ federation, dataDir, seats: [url] }]), KEEPER_DIR (wallets, notes, state), KEEPER_INVITES (dir of invite-<fed8> files, #4015;
 *   else each record's own invite), STAKE_LOCK_BIN, WASM_PKG, FAUCET_LNCLI, PAYER, GATEWAYS, KEEPER_LOW_SAT (8000), KEEPER_FILL_SAT (25000),
 *   KEEPER_DAY_SAT (200000), KEEPER_EVERY_S (300), KEEPER_SEATS_PER_FED (2), ARENA_DONATION_NETWORK (testnet4) and ARENA_EXCHANGE_FEDERATIONS as the seats have them, KEEPER_LEVELS ("<id prefix>:<low>:<fill>,..."), KEEPER_ALERT_EVERY_S (10800), FM_WS_API_CONNECT_OVERRIDES (the guardians' local doors, as the
 *   seats run with: the keeper wallets reach them without the Funnel), HW_SIGNAL_URL, HW_SIGNAL_TO or HW_SIGNAL_TO_FILE
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keepPass, targetsOf, seatTargets, keeperWalletIo, runJson, signalSend, parseLevels } from '../src/exchange-liquidity.js';
import { exchangeFederations } from '../src/exchange-federations.js';
import { servedRecords } from './gateway-keeper.mjs';

export { keepPass, targetsOf, seatTargets };

const getJson = async (url, ms = 20000) => { const r = await fetch(url, { signal: AbortSignal.timeout(ms) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); };
const base = (u) => String(u).replace(/\/+$/, '');

/** The served federations and their invites, from the seats' GET /federations (threshold-signed records only, gateway-keeper's rule). */
export async function learnFederations(seatUrls, get = getJson) {
  const answers = [];
  for (const s of seatUrls) { try { answers.push(await get(`${base(s)}/federations`)); } catch { /* the others */ } }
  const served = servedRecords(answers);
  return { federations: [...served.keys()], invites: new Map([...served].map(([id, r]) => [id, r.invite])), answered: answers.length };
}

export function liveIo(env, invites = new Map()) {
  const dir = env.KEEPER_DIR;
  const inviteOf = (fed) => {
    const f = join(env.KEEPER_INVITES || dir, `invite-${fed.slice(0, 8)}`);
    return existsSync(f) ? readFileSync(f, 'utf8').replace(/["\s]/g, '') : (invites.get(fed) || null);
  };
  const wallet = keeperWalletIo({ dir, inviteOf, wasmPkg: env.WASM_PKG, lncli: env.FAUCET_LNCLI, payer: env.PAYER, overrides: env.FM_WS_API_CONNECT_OVERRIDES || '' });
  return {
    ...wallet,
    async offer(seat, fed) {
      const j = await getJson(`${base(seat)}/exchange?federations=${fed}`);
      if (!j.holds || j.holds[fed] === undefined) throw new Error('no holding named');
      return BigInt(j.holds[fed]);
    },
    async receive(dataDir, ecash) {
      const r = await runJson(env.STAKE_LOCK_BIN, ['--mode', 'ecash-receive', '--data-dir', dataDir, '--ecash', ecash], {}, 180000);
      const j = r.lines[r.lines.length - 1];
      if (!j) throw new Error(`the stake-lock tool answered nothing (${r.err})`);
      return { state: String(j.state), why: j.why };
    },
    async signal(text) {
      // the number as the health watcher reads it (HW_SIGNAL_TO, or HW_SIGNAL_TO_FILE)
      const to = env.HW_SIGNAL_TO || (env.HW_SIGNAL_TO_FILE && existsSync(env.HW_SIGNAL_TO_FILE) ? readFileSync(env.HW_SIGNAL_TO_FILE, 'utf8').trim() : '');
      if (!to) throw new Error('HW_SIGNAL_TO / HW_SIGNAL_TO_FILE not set');
      await signalSend({ url: env.HW_SIGNAL_URL || undefined, to, text });
    },
  };
}

/** The targets of one pass: KEEPER_SEATS learnt (every served federation) plus KEEPER_TARGETS as listed. */
export async function passTargets(env, { learn = learnFederations, offerAll = null, exists = existsSync } = {}) {
  const fixed = env.KEEPER_TARGETS && existsSync(env.KEEPER_TARGETS) ? JSON.parse(readFileSync(env.KEEPER_TARGETS, 'utf8')) : [];
  if (!env.KEEPER_SEATS) return { targets: targetsOf(fixed), missing: [], invites: new Map() };
  const seats = JSON.parse(readFileSync(env.KEEPER_SEATS, 'utf8'));
  const { federations: served, invites } = await learn(seats.map((s) => s.url));
  // only the federations a seat's exchange deals in (kanban #6747), the list the seats read
  const federations = served.filter(exchangeFederations({ network: env.ARENA_DONATION_NETWORK || 'testnet4', named: env.ARENA_EXCHANGE_FEDERATIONS }));
  // each seat's offer in every served federation: a seat joins a federation it holds no client of on this ask (stake-lock-port forFederation)
  const ask = offerAll || (async (url, feds) => { try { await getJson(`${base(url)}/exchange?federations=${feds.join(',')}`, 200000); } catch { /* read per target */ } });
  await Promise.all(seats.map((s) => ask(s.url, federations)));
  const learnt = seatTargets({ seats, federations, exists, perFederation: Number(env.KEEPER_SEATS_PER_FED || 2) });
  return { targets: targetsOf([...fixed, ...learnt.targets]), missing: learnt.missing, invites };
}

async function main() {
  const env = process.env;
  for (const k of ['KEEPER_DIR', 'STAKE_LOCK_BIN', 'WASM_PKG', 'FAUCET_LNCLI', 'PAYER']) if (!env[k]) { console.error(`${k} is needed`); process.exit(2); }
  if (!env.KEEPER_SEATS && !env.KEEPER_TARGETS) { console.error('KEEPER_SEATS or KEEPER_TARGETS is needed'); process.exit(2); }
  const cmd = process.argv[2] || 'once';
  mkdirSync(env.KEEPER_DIR, { recursive: true });
  const stateFile = join(env.KEEPER_DIR, 'state.json');
  const gateways = String(env.GATEWAYS || 'https://gw-a.bitcoin-arena.io/,https://gw-b.bitcoin-arena.io/,https://gw-c.bitcoin-arena.io/').split(',').map((s) => s.trim()).filter(Boolean);
  for (;;) {
    const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {};
    let rows;
    try {
      const { targets, missing, invites } = await passTargets(env);
      rows = await keepPass({ targets, missing, io: liveIo(env, invites), gateways, state, lowSat: Number(env.KEEPER_LOW_SAT || 8000), fillSat: Number(env.KEEPER_FILL_SAT || 25000),
        daySat: Number(env.KEEPER_DAY_SAT || 200000), levelsOf: parseLevels(env.KEEPER_LEVELS), alertEveryMs: Number(env.KEEPER_ALERT_EVERY_S || 10800) * 1000, log: (o) => console.log(JSON.stringify({ at: new Date().toISOString(), ...o })) });
    } catch (e) { rows = [{ did: 'pass failed', why: e.message }]; }
    const t = `${stateFile}.tmp`; writeFileSync(t, JSON.stringify(state)); renameSync(t, stateFile);
    console.log(JSON.stringify({ at: new Date().toISOString(), pass: rows.map((r) => `${String(r.federation || '').slice(0, 8)}${r.dataDir ? ` ${String(r.dataDir).split('/').slice(-2).join('/').slice(0, 40)}` : ''} ${r.heldSat ?? '?'} ${r.did}${r.why ? `: ${r.why}` : ''}${r.signal ? ` [signal ${r.signal}]` : ''}`) }));
    if (cmd !== 'keep') break;
    await new Promise((ok) => setTimeout(ok, Number(env.KEEPER_EVERY_S || 300) * 1000));
  }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
