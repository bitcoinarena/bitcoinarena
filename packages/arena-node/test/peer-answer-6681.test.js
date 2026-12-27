// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// a22 n10-pat-gossip-3: GAP IN #2521. The reserve peer pass (server.js reservePeerPass) reads each guardian seat's listed row with
// `${u} ${row.outpoint}` outside any catch: one row whose outpoint is {"toString":0,"valueOf":0} throws out of the whole pass, so the rows of
// every seat after it, and of every later federation, are never checked - on every pass.
// Safe behaviour: the malformed row is passed over and the honest seat's reserve row is checked and kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';

const curve = { ...feldmanGroup, tweakPoint };
const FED = toHex(new Uint8Array(32).fill(0x33)), KEY = new Uint8Array(33).fill(2), TX = toHex(new Uint8Array(32).fill(0x77));
const REAL = { outpoint: `${TX}:0`, roundId: 'aa'.repeat(32), entryId: TX, amountMsat: '2000', image: null };

async function passes(firstRows) {
  process.env.ARENA_RESERVE_DKG = '0';
  const answer = (rows) => createServer((req, res) => res.end(JSON.stringify({ federations: [{ federationId: FED, paidIn: rows }] })));
  const M = answer(firstRows), H = answer([REAL]);
  for (const s of [M, H]) await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const node = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true, poolCurve: curve });
  let asked = 0, kept = 0; const threw = [];
  try {
    const port = { async status(op) { if (toHex(op.txid) === TX) { asked++; return { stored: { contractId: 'x' } }; } return { stored: null }; }, async contractId() { return 'x'; } };
    const guardians = { [FED]: { members: [], peers: [M, H].map((s) => `http://127.0.0.1:${s.address().port}`) } };
    for (let i = 0; i < 3; i++) {
      try { kept += (await node.reserves.peerRound({ guardians, keyFor: async () => KEY, portOf: async () => port, now: () => i * 600000 })).kept || 0; } catch (e) { threw.push(e.message); }
    }
  } finally { await node.close(); M.close(); H.close(); delete process.env.ARENA_RESERVE_DKG; }
  return { asked, kept, threw };
}

test('control: an empty list from the first seat - the honest row is kept', async () => { assert.equal((await passes([])).kept, 1); });
test('one guardian seat\'s malformed reserve row does not end the pass before the honest seat\'s row', async () => {
  const r = await passes([{ outpoint: { toString: 0, valueOf: 0 } }]);
  console.log(`  FACTS: 3 passes, honest row asked ${r.asked}x, kept ${r.kept}, passes that threw: ${JSON.stringify(r.threw)}`);
  assert.equal(r.kept, 1, `the honest row was never kept: ${r.threw.length} of 3 passes threw (${r.threw[0]})`);
});
