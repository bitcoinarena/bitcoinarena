// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4575 (wf20 d0-pat-hosting-1, P5 / bypass of #4523 + #4524): the fix keeps only a drawn prober's attests ONCE the day's anchor census is
// read here; until then "an attest is kept under the per-prober cap only". The census of TOMORROW cannot be read for most of today (its anchor
// block - median time past tomorrow's start less 3 h - is not mined: main.js anchorCensus answers { ok: false }), and take() accepts day t+1.
// A stranger therefore posts, during day t, attests about a victim node for day t+1 under thousands of fresh keys (one attest each, so the
// per-prober cap of 4 never bites) whose hex sorts before the victim's drawn probers. The rows stay when day t+1 comes and the census is read;
// held(day, node) LIMIT 4096 reads them in index order (node, day, prober, at) and the drawn probers' five real passes fall past the limit:
// seenPasses (the absence rule that refuses a root naming a node without standing) and GET /hosting/attests see none of them.
// SAFE: attests of keys that turn out not to be drawn for the node do not hide the drawn probers' passes (or are not kept at all).
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { signHostingAttest, hostingDayOf, drawHostingProbers } from '../../arena-protocol/src/hosting-standing.js';
import { createHostingBook, ATTESTS_PER_POST } from '../src/hosting-book.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const DAYMS = 86400000;
const NID = '00'.repeat(32);

test('kanban #4575: attests for tomorrow under many stranger keys hide a node\'s drawn-prober passes once tomorrow comes', async () => {
  let now = Date.UTC(2026, 11, 11, 12);
  const today = hostingDayOf(now), tomorrow = today + 1;
  let censusReady = false;
  const victimSk = randomBytes(32), victim = toHex(schnorr.getPublicKey(victimSk));
  // the census of tomorrow: the victim and five probers (all five drawn: fewer than HOSTING_PROBERS nodes). Their keys sort in the upper half.
  const probers = [];
  while (probers.length < 5) { const sk = randomBytes(32), pk = toHex(schnorr.getPublicKey(sk)); if (pk < '8') continue; probers.push({ sk, pk }); }
  const entry = (pk, i) => ({ pubkey: fromHex(pk), txid: new Uint8Array(32).fill(i + 1), vout: 0, bondSats: 100000n });
  const entries = [entry(victim, 0), ...probers.map((p, i) => entry(p.pk, i + 1))];
  const anchorCensus = async (day) => (censusReady && day <= tomorrow
    ? { ok: true, anchor: 1000, subjects: entries, probers: entries }
    : { ok: false, why: `the anchor block of day ${day} is not mined yet` });
  const db = new DatabaseSync(':memory:');
  const book = createHostingBook({ db, networkIdHex: NID, verify, anchorCensus, nowMs: () => now });
  const drawn = drawHostingProbers({ networkId: fromHex(NID), day: tomorrow, subject: victim, entries });
  assert.deepEqual([...drawn].sort(), probers.map((p) => p.pk).sort(), 'the five probers are the victim\'s drawn probers');

  // DAY t: the stranger posts 4200 attests about the victim for day t+1, one per fresh key sorting in the lower half
  let lines = [], took = 0;
  for (let i = 0; i < 4200; i++) {
    let sk, pk; do { sk = randomBytes(32); pk = toHex(schnorr.getPublicKey(sk)); } while (pk >= '8');
    lines.push(toHex(signHostingAttest({ node: victim, day: tomorrow, prober: pk, passed: false, at: now }, (d) => schnorr.sign(d, sk))));
    if (lines.length === ATTESTS_PER_POST) { took += book.takeLines(lines.join('\n')).took; lines = []; await new Promise((r) => setImmediate(r)); }
  }
  if (lines.length) took += book.takeLines(lines.join('\n')).took;
  console.log(`stranger attests for day ${tomorrow} taken during day ${today}: ${took}`);

  // DAY t+1: the anchor is mined, the census is read; the drawn probers test the victim and hand their passes in
  now += DAYMS; censusReady = true;
  book.take(new Uint8Array(1));                // any ask: nothing; then let the census be read in the background
  book.takeLines(toHex(signHostingAttest({ node: victim, day: tomorrow, prober: probers[0].pk, passed: true, at: now }, (d) => schnorr.sign(d, probers[0].sk))));
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  for (const p of probers.slice(1)) {
    const t = book.takeLines(toHex(signHostingAttest({ node: victim, day: tomorrow, prober: p.pk, passed: true, at: now }, (d) => schnorr.sign(d, p.sk))));
    assert.equal(t.took, 1, `a drawn prober's pass is taken: ${JSON.stringify(t)}`);
  }
  const rows = db.prepare('SELECT COUNT(*) AS n FROM hosting_attests WHERE day = ?').get(tomorrow).n;
  const seen = book.seenPasses(victim, tomorrow, drawn);
  const listed = book.held(tomorrow, victim).filter((x) => drawn.includes(x.attest.prober)).length;
  console.log(`rows kept for day ${tomorrow}: ${rows}; drawn-prober passes seen ${seen}, listed ${listed}`);
  assert.ok(rows <= 64, `a stranger keeps ${rows} unfiltered rows for day ${tomorrow}`);
  assert.deepEqual({ seen, listed }, { seen: 5, listed: 5 }, 'stranger rows taken before the census was readable crowd the drawn probers\' passes out of what the seat reads');
});
