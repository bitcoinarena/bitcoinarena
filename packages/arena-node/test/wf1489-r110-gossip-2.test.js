// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 r110 gossip 2 (kanban #1489 find-only): POST /hosting/attest (hosting-book.js takeLines/take) keeps every HOSTING_ATTEST signed by ANY key -
// the prober need not be a census node nor drawn for the subject, and one key may send any number (one row per distinct `at`). A stranger
// without bond fills hosting_attests with junk for today .. today+1 (256 per POST, no limit on POSTs); every GET /hosting/attests?day= then loads
// up to 65,536 rows and verifies each BIP340 signature synchronously (held()), and the duty node's bundleFor reads the same capped held(day):
// rows inserted first crowd the probers' real attests out of the LIMIT.
// SAFE: an attest whose prober is not drawn for its subject (or at least not a node of the day's anchor census) is not kept.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { signHostingAttest, hostingDayOf } from '../../arena-protocol/src/hosting-standing.js';
import { createHostingBook } from '../src/hosting-book.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const NOW = Date.UTC(2026, 11, 11, 12);
const DAY = hostingDayOf(NOW);

test('wf1489-r110-gossip-2: a stranger key\'s HOSTING_ATTESTs are kept without limit and every GET re-verifies them all', () => {
  const db = new DatabaseSync(':memory:');
  const anchorCensus = async () => ({ ok: false, why: 'not needed' });
  const book = createHostingBook({ db, networkIdHex: '00'.repeat(32), verify, anchorCensus, nowMs: () => NOW });
  const strangerSk = new Uint8Array(32).fill(0x77);
  const stranger = toHex(schnorr.getPublicKey(strangerSk));
  const subject = toHex(schnorr.getPublicKey(new Uint8Array(32).fill(3)));
  let took = 0;
  for (let post = 0; post < 4; post++) {
    const lines = [];
    for (let i = 0; i < 256; i++) lines.push(toHex(signHostingAttest({ node: subject, day: DAY + 1, prober: stranger, passed: false, at: post * 256 + i + 1 }, (d) => schnorr.sign(d, strangerSk))));
    took += book.takeLines(lines.join('\n')).took;
  }
  const rows = db.prepare('SELECT COUNT(*) AS n FROM hosting_attests').get().n;
  const t0 = process.hrtime.bigint();
  const held = book.held(DAY + 1);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  console.log(`one non-census key: took ${took} attests in 4 POSTs, ${rows} rows kept; one held(day) (GET /hosting/attests) verified ${held.length} signatures in ${ms.toFixed(0)} ms -> ~${(ms * 64).toFixed(0)} ms per GET at the 65,536-row cap`);
  assert.ok(rows <= 16, `a key that is no node of the census keeps ${rows} rows in hosting_attests (one per distinct "at", no limit)`);
});
