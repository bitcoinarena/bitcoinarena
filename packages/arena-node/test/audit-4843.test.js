// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4843 (wf20 e0-outsider-census-2, 2026.2.0 audit, outsider): GET /census-key/census?height=<anything> (server.js) awaits
// censusKey.scan.recordProofs() BEFORE it looks at the height - and recordProofs (census-key-chain.js) reads, splits and parses EVERY
// transaction of the block of EVERY standing K anchor and builds a merkle branch over them, on the seat's thread, with no cache. GET
// /census-key/records does the same. Neither door is in DOOR_CACHE. A stranger's one-line GET with a junk height (answered 404) buys a
// whole-block parse per standing key, growing with every epoch; a loop of them holds the seat's loop.
// SAFE: a height that is not a number, or names no key, is refused without a block read; the record proofs (they change once an
// epoch) are kept and not rebuilt per request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';

const b32 = (n) => new Uint8Array(32).fill(n);

test('stranger GETs of /census-key/census with a junk height do not rebuild the record proofs (block reads) per request', async () => {
  let proofBuilds = 0;
  const scan = {
    standing: () => [], scannedTo: () => 0, planAt: async () => ({ deadKeys: [] }), reshareList: async () => null, generationOf: () => 0, keepHashes: 6,
    pass: async () => {}, readDead: async () => {}, status: () => ({}), thresholdOf: () => 1, totalOf: () => 1,
    // each call stands for: blockAt(anchor.blockHash) -> splitBlock -> parseTransaction of every tx -> merkleBranchOf, per standing K anchor
    recordProofs: async () => { proofBuilds++; return [{ height: 1000, censusHeight: 994, transaction: '00', position: 0, branch: [] }]; },
  };
  const censusKey = { scan, network: 'testnet4', networkId: b32(0x4e), firstHeight: 1, foundingWindow: 10, censusConfirmations: 6,
    tipHeight: async () => 1100, blockHashAt: async () => b32(1), censusEntriesAt: async () => null,
    censusEvidenceAt: async () => ({ ok: false, why: 'not read' }), everyMs: 1e9 };
  const d = await serve(openStore(':memory:'), { plugins: [], port: 0, censusKey });
  try {
    const base = `http://127.0.0.1:${d.port}`;
    for (let i = 0; i < 50; i++) {
      const r = await fetch(`${base}/census-key/census?height=junk${i}`);
      await r.text();
      assert.equal(r.status, 404);
    }
    console.log(`record-proof builds (every standing key's block parsed) for 50 junk-height GETs: ${proofBuilds}`);
    assert.ok(proofBuilds <= 1, `50 stranger GETs with a junk height rebuilt the census key's record proofs ${proofBuilds} times`);
  } finally { await d.close(); }
});
