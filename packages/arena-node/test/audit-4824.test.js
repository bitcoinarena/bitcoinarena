// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4824 (wf20 e0-outsider-census-1, 2026.2.0 audit, outsider): POST /census-objection (server.js) takes a public round id and one of the
// operator's explorers, and for every post - no cached verdict, no per-round or per-caller limit, no bound on concurrent asks - the seat
// sends its own outbound GET <explorer>/block-height/<h> (8 s timeout each). A stranger who only knows a held round id turns N
// one-line posts into N explorer reads from the seat's address: the operator's explorer (mempool.space-like, rate-limited per IP)
// throttles the seat, and an honest client's real objection then gets "not upheld: the explorer answered 429" - the §5A.4
// protection against a census on another chain is switched off by a stranger.
// SAFE: one (round, explorer) objection just checked and not upheld is answered from that verdict for a while (or the asks are
// bounded), so 80 identical stranger posts cost at most a handful of explorer reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { displayHash } from '../../arena-client/src/explorer-check.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const CENSUS_HEIGHT = 964900;
const header = new Uint8Array(80).fill(7);
const contract = {
  networkId: b32(0x4e), configHash: b32(0x43), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: b32(0x47), simCoreHash: b32(1),
  startTimeMs: 1788200000000n, entryCloseMs: 1788200060000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: [], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: CENSUS_HEIGHT, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash',
  stakeMsat: 100000n, bondMinSats: 100000n, blockTicks: 600, exposureReference: 12451840, corridorHalfWidth: 3014656, spawnFreeRadius: 1441792,
  timeFloor: 16384, timeCeil: 98304, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4), b32(7), b32(9)],
};

test('80 identical stranger census objections for one public round do not cost 80 explorer reads', async () => {
  const store = openStore(':memory:');
  const bytes = encodeRoundContract(contract), rid = roundId(contract);
  // a round this seat holds (as after POST /round): its id is public on every lobby and explorer
  store.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)').run(rid, bytes, Date.now());
  let asked = 0;
  const explorer = createServer((req, res) => {   // the operator's honest explorer: it names the seat's own block
    asked++;
    res.writeHead(200); res.end(displayHash(blockHashOf(header)));
  });
  await new Promise((r) => explorer.listen(0, '127.0.0.1', r));
  const allowed = [`http://127.0.0.1:${explorer.address().port}`];
  const d = await serve(store, { plugins: [], port: 0, censusExplorers: allowed,
    chainFor: async () => ({ firstHeight: CENSUS_HEIGHT, blocks: [{ header }] }) });
  try {
    const base = `http://127.0.0.1:${d.port}`;
    const body = JSON.stringify({ round: toHex(rid), explorer: allowed[0] });
    const first = await fetch(`${base}/census-objection`, { method: 'POST', body });
    const firstText = await first.text();
    assert.equal(first.status, 409, firstText); assert.match(firstText, /not upheld: the explorer names the same block/);
    for (let i = 0; i < 39; i++) { const r = await fetch(`${base}/census-objection`, { method: 'POST', body }); await r.text(); }
    await Promise.all(Array.from({ length: 40 }, async () => { const r = await fetch(`${base}/census-objection`, { method: 'POST', body }); await r.text(); }));
    console.log(`explorer reads caused by 80 identical stranger objections of one round: ${asked}`);
    assert.ok(asked <= 4, `80 identical stranger objections made the seat ask its operator's explorer ${asked} times`);
  } finally { await d.close(); await new Promise((r) => explorer.close(r)); }
});
