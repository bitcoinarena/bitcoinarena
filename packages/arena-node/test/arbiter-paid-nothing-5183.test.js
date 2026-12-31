// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5183: the arbiter's slash payout (arbiter.js payOutSlash) kept the string 'nothing' as a peg-in's paid txid when it had nothing to pay.
// A paid txid is a transaction id or null; an empty payout is `paidNothing`. A record kept before the fix is done too, and is left as it is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { payOutSlash, arbitrationMembers } from '../src/arbiter.js';

// A STAND-IN STAKE-LOCK TOOL that records every call in <data-dir>/calls.json and pays any list it is given
const TOOL = `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const a = process.argv.slice(2); const at = (k) => a.includes(k) ? a[a.indexOf(k) + 1] : undefined;
const cf = path.join(at('--data-dir'), 'calls.json'); let calls = []; try { calls = JSON.parse(fs.readFileSync(cf, 'utf8')); } catch {}
calls.push(a); fs.writeFileSync(cf, JSON.stringify(calls));
const mode = at('--mode');
if (mode === 'pay') console.log(JSON.stringify({ txid: '99'.repeat(32), payouts: at('--payouts').split(',').map((x, i) => ({ refund_pk: x.split(':')[0], out_idx: i, contract_id: 'cc'.repeat(32) })) }));
else if (mode === 'pay-sent') console.log(JSON.stringify({ mode: 'pay-sent', found: false }));
else console.log(JSON.stringify({ error: 'no such mode ' + mode }));
`;
function tool() {
  const root = mkdtempSync(join(tmpdir(), 'arbiter-5183-'));
  const bin = join(root, 'stake-lock.cjs'); writeFileSync(bin, TOOL); chmodSync(bin, 0o755);
  const dir = join(root, 'client'); mkdirSync(dir);
  return { bin, dir, calls: () => { try { return JSON.parse(readFileSync(join(dir, 'calls.json'), 'utf8')); } catch { return []; } } };
}

const FED = 'aa'.repeat(32), FED2 = 'ab'.repeat(32), RESERVE = '03' + 'bb'.repeat(32);
const rpc = async (m) => { throw new Error(`no ${m} needed`); };
const set = arbitrationMembers('regtest');
const pegIn = (federation, extra) => ({ federation, reserveKey: RESERVE, address: 'tb1qpegin', sats: '1000', playersMsat: '0', vout: 0, ...extra });
// a slash whose escrow spend landed, no wronged player in these federations: what a peg-in pays is its claim less the payout fee margin, to the reserve key
const slashState = (pegIns) => ({ posted: 'f0'.repeat(32), escrowSats: '100000', players: [], stages: [{ txid: 'd1'.repeat(32), feeSats: '1000', players: true, pegIns, kept: null }] });

test('#5183 an arbiter peg-in with nothing to pay records completion without a transaction id, and is not paid on the next pass', async () => {
  const t = tool();
  // FED's claim is all fee margin: nothing to pay. FED2 has no client here yet, so the first pass stops there.
  let v = slashState([pegIn(FED, { claimedMsat: '10000' }), pegIn(FED2, { claimedMsat: '10000' })]);
  let dirOf = (fid) => (fid === FED ? t.dir : null);
  const first = await payOutSlash({ proof: 'ab'.repeat(32), v, set, rpc, bin: t.bin, dirOf });
  assert.match(first.why, /no client of federation/);
  const empty = v.stages[0].pegIns[0];
  assert.equal(empty.paidTxid, null);
  assert.equal(empty.paidNothing, true);
  // THE NEXT PASS, from the state file, with money in that claim by now: the empty peg-in is done for good, the other pays nothing either, and the slash settles
  v = JSON.parse(JSON.stringify(v));
  v.stages[0].pegIns[0].claimedMsat = '1000000';
  dirOf = () => t.dir;
  const second = await payOutSlash({ proof: 'ab'.repeat(32), v, set, rpc, bin: t.bin, dirOf });
  assert.ok(!second.why, second.why);
  assert.equal(v.settled, true);
  assert.deepEqual(v.stages[0].pegIns.map((p) => [p.paidTxid, p.paidNothing]), [[null, true], [null, true]]);
  assert.deepEqual(t.calls(), [], 'no payout asked of the tool');
});

test('#5183 an arbiter peg-in kept as \'nothing\' by an older version is done: left as it is and never paid', async () => {
  const t = tool();
  // its claim leaves 990,000 msat for the reserve key: a reader that took the old row as unpaid would pay it
  const v = slashState([pegIn(FED, { claimedMsat: '1000000', paidTxid: 'nothing' })]);
  const before = structuredClone(v.stages[0].pegIns);
  const r = await payOutSlash({ proof: 'ab'.repeat(32), v, set, rpc, bin: t.bin, dirOf: () => t.dir });
  assert.ok(!r.why, r.why);
  assert.equal(v.settled, true);
  assert.deepEqual(v.stages[0].pegIns, before);
  assert.deepEqual(t.calls(), [], 'no payout asked of the tool');
  assert.equal(v.reserves, undefined);
});

test('#8032 a slash part whose reserve key waits is not paid, the other federation goes on and the slash stays open', async () => {
  const t = tool();
  const v = slashState([pegIn(FED, { claimedMsat: '1000000' }), pegIn(FED2, { claimedMsat: '10000' })]);
  const asked = [];
  const payee = (federation, key) => { asked.push([federation, key]); return { why: `reserve key of ${federation.slice(0, 16)} waits` }; };
  const r = await payOutSlash({ proof: 'ab'.repeat(32), v, set, rpc, bin: t.bin, dirOf: () => t.dir, payee });
  assert.match(r.why, /reserve key of aaaa.* waits/);
  assert.deepEqual(asked, [[FED, RESERVE]], 'nothing to pay asks for no key');
  assert.deepEqual([v.stages[0].pegIns[0].paidTxid, v.stages[0].pegIns[1].paidNothing], [undefined, true]);
  assert.ok(!v.settled && !v.stages[0].done);
  assert.deepEqual(t.calls(), [], 'no payout asked of the tool');
});
