// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4781 (audit wf20 d2-longrun-halt-1): the arbiter's slash payout (arbiter.js payOutSlash) read each peg-in's claim as the client's
// BALANCE RISE during one pegin-claim call. (a) A legacy-wallet claim credited while the arbiter was stopped mid-claim was never seen again
// (the #326 gap); (b) a walletv2 client has one peg-in address, so one slash booked another's deposit and the other waited for good (the #1093
// gap). Now each stage's peg-in is claimed by its outpoint and sats, a walletv2 answer without a per-outpoint claim is refused, and the legacy
// wallet reads the rise over a mark kept before the escrow spend, never more than the peg-in carried.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { payOutSlash, arbitrationMembers } from '../src/arbiter.js';

// A STAND-IN STAKE-LOCK TOOL: answers from <data-dir>/tool.json, records every call in <data-dir>/calls.json. With `byOutpoint` (a tool since
// #1093) a pegin-claim naming --outpoint answers what that outpoint was credited; without --outpoint it answers the balance only.
const TOOL = `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const a = process.argv.slice(2); const at = (k) => a.includes(k) ? a[a.indexOf(k) + 1] : undefined;
const dir = at('--data-dir'), mode = at('--mode');
const sf = path.join(dir, 'tool.json'); const s = JSON.parse(fs.readFileSync(sf, 'utf8'));
const cf = path.join(dir, 'calls.json'); let calls = []; try { calls = JSON.parse(fs.readFileSync(cf, 'utf8')); } catch {}
calls.push(a); fs.writeFileSync(cf, JSON.stringify(calls));
let out;
if (mode === 'pegin-claim') {
  const c = s.claims.length > 1 ? s.claims.shift() : s.claims[0];
  const op = at('--outpoint');
  out = s.byOutpoint && op && s.byOutpoint[op] !== undefined ? { ...c, outpoint: op, claimed_msat: s.byOutpoint[op] } : c;
}
else if (mode === 'balance') out = { msat: s.balance };
else if (mode === 'pay') { const list = at('--payouts').split(',').map((x) => x.split(':')); out = { txid: '99'.repeat(32), payouts: list.map(([k, m], i) => ({ refund_pk: k, out_idx: i, contract_id: 'cc'.repeat(32), amount_msat: Number(m) })) }; }
else if (mode === 'pay-sent') out = { mode: 'pay-sent', found: false };
else out = { error: 'no such mode ' + mode };
fs.writeFileSync(sf, JSON.stringify(s));
console.log(JSON.stringify(out));
`;
const FED = 'aa'.repeat(32), RESERVE = '03' + 'bb'.repeat(32);
function tool(state) {
  const root = mkdtempSync(join(tmpdir(), 'audit-4781-'));
  const bin = join(root, 'stake-lock.cjs'); writeFileSync(bin, TOOL); chmodSync(bin, 0o755);
  const dir = join(root, 'client'); mkdirSync(dir);
  writeFileSync(join(dir, 'tool.json'), JSON.stringify(state));
  return { bin, dir, calls: () => { try { return JSON.parse(readFileSync(join(dir, 'calls.json'), 'utf8')); } catch { return []; } } };
}

// a slash whose escrow spend already landed (stage recorded, not pending): one peg-in of 99,000 sats into FED, one wronged player owed 60,000,000 msat
const player = (n) => ({ key: String(n).repeat(64).slice(0, 64), msat: '60000000', federation: FED, entry: 'ee'.repeat(32) });
const slashState = (p, txid, extra = {}) => ({ posted: 'f0'.repeat(32), escrowSats: '100000', players: [p],
  stages: [{ txid, feeSats: '1000', players: true, pegIns: [{ federation: FED, reserveKey: RESERVE, address: 'tb1qsamewalletv2address', sats: '99000', playersMsat: '60000000', vout: 0, ...extra }], kept: null }] });
const rpc = async (m) => { throw new Error(`no ${m} needed`); };
const set = arbitrationMembers('regtest');

test('#4781 (a): a legacy-wallet peg-in credited while the arbiter was stopped mid-claim is read over the mark kept before the escrow spend', async () => {
  const t = tool({ claims: [{ mode: 'pegin-claim', kind: 'wallet', balance_before_msat: 99_000_000, balance_after_msat: 99_000_000 }], balance: 99_000_000 });
  const v = slashState(player(1), 'd1'.repeat(32), { balanceBeforeMsat: '0' });
  const r = await payOutSlash({ proof: 'ab'.repeat(32), v, set, rpc, bin: t.bin, dirOf: () => t.dir });
  assert.ok(!r.why, r.why);
  assert.equal(v.stages[0].pegIns[0].claimedMsat, '99000000');
  assert.equal(v.players[0].paidMsat, '60000000');
});

test('#4781 (a): a rise over the mark beyond what the peg-in carried is not taken as its claim', async () => {
  const t = tool({ claims: [{ mode: 'pegin-claim', kind: 'wallet', balance_before_msat: 250_000_000, balance_after_msat: 250_000_000 }], balance: 250_000_000 });
  const v = slashState(player(1), 'd1'.repeat(32), { balanceBeforeMsat: '0' });
  const r = await payOutSlash({ proof: 'ab'.repeat(32), v, set, rpc, bin: t.bin, dirOf: () => t.dir });
  assert.match(r.why, /not claimed yet/);
  assert.equal(v.stages[0].pegIns[0].claimedMsat, undefined);
  assert.equal(t.calls().filter((c) => c.includes('pay')).length, 0);
});

test('#4781 (b): two slash stages into one walletv2 client - each is credited its own deposit by outpoint, never the other\'s', async () => {
  const t = tool({ claims: [
    { mode: 'pegin-claim', kind: 'walletv2', balance_before_msat: 0, balance_after_msat: 196_000_000 },
    { mode: 'pegin-claim', kind: 'walletv2', balance_before_msat: 196_000_000, balance_after_msat: 196_000_000 }], balance: 196_000_000,
    byOutpoint: { [`${'d1'.repeat(32)}:0`]: 98_000_000, [`${'d2'.repeat(32)}:0`]: 98_000_000 } });
  const a = slashState(player(1), 'd1'.repeat(32)), b = slashState(player(2), 'd2'.repeat(32));
  const ra = await payOutSlash({ proof: 'a1'.repeat(32), v: a, set, rpc, bin: t.bin, dirOf: () => t.dir });
  const rb = await payOutSlash({ proof: 'b2'.repeat(32), v: b, set, rpc, bin: t.bin, dirOf: () => t.dir });
  assert.ok(!ra.why && !rb.why, `${ra.why} / ${rb.why}`);
  assert.equal(a.stages[0].pegIns[0].claimedMsat, '98000000', 'slash A books only its own deposit');
  assert.equal(b.stages[0].pegIns[0].claimedMsat, '98000000', 'slash B books its own deposit');
  assert.equal(a.players[0].paidMsat, '60000000');
  assert.equal(b.players[0].paidMsat, '60000000');
  const claims = t.calls().filter((c) => c.includes('pegin-claim'));
  assert.ok(claims.every((c) => c.includes('--outpoint') && c.includes('--sats')), 'every claim names its deposit');
});

test('#4781 (b): a walletv2 answer without a per-outpoint claim (a tool from before #1093) is refused: nothing booked, nothing paid', async () => {
  const t = tool({ claims: [{ mode: 'pegin-claim', kind: 'walletv2', balance_before_msat: 0, balance_after_msat: 198_000_000 }], balance: 198_000_000 });
  const v = slashState(player(1), 'd1'.repeat(32));
  const r = await payOutSlash({ proof: 'a1'.repeat(32), v, set, rpc, bin: t.bin, dirOf: () => t.dir });
  assert.match(r.why, /walletv2/);
  assert.equal(v.stages[0].pegIns[0].claimedMsat, undefined);
  assert.equal(t.calls().filter((c) => c.includes('pay')).length, 0);
});
