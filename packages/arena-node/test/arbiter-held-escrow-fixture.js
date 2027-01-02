// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The stage of the held escrow's tests (kanban #6936): the arbitration service run whole, each run a process of its own over one chain, one state file, seven
// seats and one payout tool. What a player has is read off the tool's ledger, never off the service's own account of it.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { movingBitcoind } from './stub-bitcoind.js';
import { seatDoors, falseRound } from './arbiter-seats-fixture.js';
import { b32 } from './window-fixture.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { arbitrationCommitmentIn } from '../../arena-protocol/src/arbitration-tx.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { REMAINDER_FEE_MARGIN_MSAT } from '../src/liquidation-claims.js';

// ARBITER_TOOL: the same cases against another copy of the service (the base of the change)
const TOOL = process.env.ARBITER_TOOL || fileURLToPath(new URL('../tools/arbiter.mjs', import.meta.url));
// a run is judged by its own processor time, not by the machine's clock: a case needs no limit beside it (kanban #7750)
const ENDS_ITSELF = new URL('./run-ends-itself.mjs', import.meta.url).href;
export const RUNS_END_THEMSELVES = { timeout: 2 ** 31 - 1 };   // the longest there is: Infinity would be the default of --test-timeout
const RESERVES = toHex(refundKeyOf(schnorr.getPublicKey(b32(0x55))));
const BOND_SATS = 1_000_000n, SLASH_FEE = 2000n, PEG_IN_FEE = 1000n;
/** What A lost by the round, and what the bond pays when a paying proof alone takes it: every case with one bond is held against it. */
const LOSS = 190000;
export const PAID = { A: LOSS, reserves: Number((BOND_SATS - SLASH_FEE - PEG_IN_FEE) * 1000n - REMAINDER_FEE_MARGIN_MSAT) - LOSS, others: 0 };
export const NOTHING = { A: 0, reserves: 0, others: 0 };
/** What an escrow pays that no player is owed from. */
export const ALL_TO_RESERVES = PAID.reserves + LOSS;

// THE PAYOUT TOOL: a deposit is worth its sats, and a key pays once. Asked what a key paid it answers as tools/stake-lock does (pay_sent, payouts_at): a contract its
// player collected is not found, and that ends it with an error. `<data-dir>/stop.json` { mode, when } ends the service that called it, once
const STAKE_LOCK = `#!/usr/bin/env node
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const a = process.argv.slice(2), at = (k) => a[a.indexOf(k) + 1];
const dir = at('--data-dir'), mode = at('--mode'), file = path.join(dir, 'ledger.json'), stopFile = path.join(dir, 'stop.json');
const ledger = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { addresses: 0, deposits: {}, pays: {} };
const stop = (when) => {
  const s = fs.existsSync(stopFile) ? JSON.parse(fs.readFileSync(stopFile, 'utf8')) : null;
  if (!s || s.mode !== mode || s.when !== when) return;
  fs.renameSync(stopFile, stopFile + '.used'); process.kill(process.ppid, 'SIGKILL'); process.exit(1);
};
stop('before');
let out;
if (mode === 'pegin-address') out = { address: crypto.createHash('sha256').update('address ' + ledger.addresses++).digest('hex') };
else if (mode === 'balance') out = { msat: 0 };
else if (mode === 'pegin-claim') { ledger.deposits[at('--outpoint')] = Number(at('--sats')) * 1000; out = { mode, outpoint: at('--outpoint'), claimed_msat: ledger.deposits[at('--outpoint')] }; }
else if (mode === 'pay') {
  const key = at('--key');
  ledger.pays[key] ||= { txid: crypto.createHash('sha256').update(key).digest('hex'), payouts: at('--payouts').split(',').map((x, i) => ({ refund_pk: x.split(':')[0], out_idx: i, contract_id: 'cc'.repeat(32), amount_msat: Number(x.split(':')[1]) })) };
  out = ledger.pays[key];
} else if (mode === 'pay-sent') {
  const key = at('--key'), paid = ledger.pays[key], asked = at('--payouts').split(',');
  const payouts = paid && !ledger.collected ? paid.payouts.filter((p) => asked.includes(p.refund_pk + ':' + p.amount_msat)) : [];
  if (paid && payouts.length !== asked.length) {
    console.error('Error: the payout transaction ' + paid.txid + ' was accepted, and ' + payouts.length + ' of its ' + asked.length + ' payouts were found at the guardians');
    process.exit(1);
  }
  out = paid ? { mode, key, found: true, txid: paid.txid, payouts } : { mode, key, found: false };
}
else out = { error: 'no such mode ' + mode };
fs.writeFileSync(file, JSON.stringify(ledger));
stop('after');
console.log(JSON.stringify(out));
`;

const json = (value) => [200, JSON.stringify(value)];
/** the proof the slash `raw` commits to; none in any other transaction */
const proofIn = (raw) => { const c = arbitrationCommitmentIn(parseTransaction(raw).outputs); return c && toHex(c.proofId); };
// each run is a process of its own: two at a time
let running = 0; const queue = [];
const pooled = async (run) => {
  while (running >= 2) await new Promise((r) => queue.push(r));
  running++;
  try { return await run(); } finally { running--; queue.shift()?.(); }
};
/** [proof, node] of the named proofs of `a`, as `listed` takes them */
export const of = (a, ...names) => names.map((name) => [a[name], a.node]);

/** The false round (falseRound) with its `accused`, by the id of `pays`: the holder's proof signed again (A is owed), `below` and `above` two results (nobody is), by where their id sorts. */
export async function heldEscrow(options) {
  const round = await falseRound(options), { w } = round;
  const fid = toHex(round.contract.federationId);
  const keyA = toHex(refundKeyOf(fromHex(Object.entries(round.players).find(([, name]) => name === 'A')[0])));
  // `below` and `above` are drawn against `pays`: with an id at an end of the range that took minutes with the loop held, so it is drawn from the middle half first
  const accused = round.allListed.map(({ proof, node }) => {
    const secret = w.others.find((s) => toHex(schnorr.getPublicKey(s)) === node), pays = round.againOf(proof, secret, (id) => id >= '4' && id < 'c');
    return { node, pays, secret, below: round.doubleOf(secret, (id) => id < pays), above: round.doubleOf(secret, (id) => id > pays) };
  }).sort((a, b) => (a.pays < b.pays ? -1 : 1));
  const dir = mkdtempSync(join(tmpdir(), 'arbiter-6936-')), bin = join(dir, 'stake-lock.cjs');
  writeFileSync(join(dir, 'cookie'), 'u:p');
  writeFileSync(bin, STAKE_LOCK); chmodSync(bin, 0o755);
  let stages = 0;

  /**
   * One stage, over any number of runs. `listed` are the [proof, node] every seat lists, `silent` how many seats give no answer about the round, `refused` a proof
   * whose slash the mempool does not take; all three may change between runs. With `mineOnSend` a transaction is in a block as soon as it is sent.
   */
  async function stage(t, { listed, silent = 0, refused = null, mineOnSend = true }) {
    const at = join(dir, `stage-${stages++}`), state = join(at, 'state.json'), client = join(at, 'client');
    mkdirSync(client, { recursive: true });
    const chain = await movingBitcoind(round.view, Math.floor(Number(round.contract.committeeTimeMs) / 1000), { bondSats: BOND_SATS, mineOnSend });
    const s = { chain, listed, silent, refused,
      state: () => JSON.parse(readFileSync(state, 'utf8')),
      keepCopy: () => copyFileSync(state, `${state}.old`),
      putBackCopy: () => copyFileSync(`${state}.old`, state),
      rewriteState: (change) => { const kept = s.state(); change(kept); writeFileSync(state, JSON.stringify(kept)); },
      loseState: () => renameSync(state, `${state}.lost`) };
    chain.refuses = (raw) => !!s.refused && proofIn(raw) === s.refused;
    const doors = await seatDoors(w, async (i, path, announcements) => {
      if (path === '/slashes') return json({ slashes: s.listed.map(([proof, node]) => ({ proof, node })) });
      if (path.startsWith('/slash/') && round.proofs.has(path.slice(7))) return [200, Buffer.from(round.proofs.get(path.slice(7)))];
      if (path === '/address-announcements') return json({ announcements });
      if (path.startsWith('/audit-run')) return i < s.silent ? [503, ''] : json({ entries: [round.rows.A, round.rows.B, round.rows.C] });
      if (path === '/federations') return json({ federations: [{ federation: fid, status: 'OPEN', reserveSats: 0, exposureCapSats: 1_000_000_000 }] });
      if (path === '/reserves') return json({ federations: [{ federationId: fid, reserveKey: RESERVES }] });
      return [404, ''];
    });
    t.after(async () => { await chain.close(); await doors.close(); });
    const env = { ...process.env, ARENA_ARBITER_NETWORK: 'regtest', ARENA_ARBITER_SEATS: doors.bases.join(','),
      ARENA_BITCOIND_URL: chain.url, ARENA_BITCOIND_COOKIE: join(dir, 'cookie'), ARENA_ARBITER_PORT: '0', ARENA_ARBITER_STATE: state, ARENA_ARBITER_LOOKBACK: '20',
      ARENA_STAKE_LOCK_BIN: bin, ARENA_ARBITER_CLIENT_DIR: client, ARENA_APPS: new URL('../../nextblock/plugin/nextblock.js', import.meta.url).href };
    /**
     * One run of the service; `stop(method, params, when)` true ends it with that call unanswered, `stopTool` { mode, when } with the payout tool in that mode.
     * `unanswered(method, params, when)` true: that call alone gets no answer, and the run goes on.
     */
    s.run = ({ stop = null, stopTool = null, unanswered = null } = {}) => pooled(async () => {
      if (stopTool) writeFileSync(join(client, 'stop.json'), JSON.stringify(stopTool));
      let child;
      const ended = new Promise((done) => {
        child = execFile(process.execPath, ['--import', ENDS_ITSELF, TOOL, '--once'], { env }, (err, out, errOut) => done({ err, out: `${out}\n${errOut}` }));
      });
      let stopped = false;
      chain.watch = (...call) => { if (unanswered?.(...call)) return 'cut'; if (stopped || !stop?.(...call)) return stopped; stopped = true; child.kill('SIGKILL'); return true; };
      const { err, out } = await ended;
      chain.watch = () => false;
      if (stop || stopTool) assert.ok(err && (stopped || existsSync(join(client, 'stop.json.used'))), `the run was not stopped where it should be:\n${out}`);
      else assert.equal(err, null, out);
      s.out = out;
    });
    /** GET /status of a service whose chain gives no tip, once its first pass is over */
    s.statusWithoutChain = () => pooled(() => new Promise((done, fail) => {
      chain.watch = (method) => (method === 'getblockcount' ? 'cut' : false);
      let out = '', asked = false;
      const child = execFile(process.execPath, [TOOL], { timeout: 60000, env: { ...env, ARENA_ARBITER_EVERY_MS: '100' } }, () => { chain.watch = () => false; fail(new Error(out)); });
      child.stdout.on('data', async (text) => {
        out += text;
        if (asked || out.split('"chain":').length < 3) return;   // said by two passes
        asked = true;
        try { done(await (await fetch(`http://127.0.0.1:${/"up":(\d+)/.exec(out)[1]}/status`)).json()); } catch (e) { fail(e); } finally { child.kill('SIGKILL'); }
      });
    }));
    /** every player collects: the guardians hold none of the contracts paid so far any more */
    s.collect = () => { const file = join(client, 'ledger.json'); writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), collected: true })); };
    s.held = () => s.out.split('\n').filter((l) => l.includes('"escrowHeld"')).map((l) => JSON.parse(l.slice(l.indexOf('{'))).escrowHeld);
    /** what the payout tool paid: to A, to the reserves, and to anybody else */
    s.paid = () => {
      const file = join(client, 'ledger.json'), pays = existsSync(file) ? Object.values(JSON.parse(readFileSync(file, 'utf8')).pays) : [];
      const sum = { ...NOTHING };
      for (const p of pays.flatMap((x) => x.payouts)) sum[p.refund_pk === keyA ? 'A' : p.refund_pk === RESERVES ? 'reserves' : 'others'] += p.amount_msat;
      return sum;
    };
    /** the proofs whose slashes were sent, in order */
    s.slashes = () => chain.sent.map(proofIn).filter(Boolean);
    return s;
  }
  return { round, accused, stage, close: async () => { await w.close(); rmSync(dir, { recursive: true, force: true }); } };
}
