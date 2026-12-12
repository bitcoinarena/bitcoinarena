// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// FROM PROTOCOL 40 EVERY LISTED FAMILY'S DAY ITEMS PROVE (§25A.4, RULED 2026-11-29 on kanban #3970, comment 12041): a family's day items
// (the poster's names) are duty-proof items for a round of that family's game, with three bounds - (a) the game listed at the round's census,
// (b) a seating counts only against a node that census names as hosting the game, (c) the limits counted over all items together. Below 40
// only the three apps' items prove, as before.
import test from 'node:test';
import assert from 'node:assert/strict';

const b32 = (n) => new Uint8Array(32).fill(n);
const NET = b32(0x4e);

test('a family\'s day items from its manifest; a marker is read against the round\'s own family only', async () => {
  const { familyDutyItemsOf, familyDayItems, familyItemBase, dutyMarkerOf, dutyMarkerOutput, itemTag, DUTY_PROOF_ITEMS, DUTY_PROOF_APP_DEVS } = await import('../src/duty.js');
  const { templateFamilies } = await import('../../arena-node/src/duty-poster.js');
  const { toHex, fromHex } = await import('../src/hash.js');
  const { serializeSpend } = await import('../src/bond-spend.js');
  const dev = b32(0xd1), devHex = toHex(dev);
  const m = { gameName: 'Orbit Run', gameDevPubkey: dev, duty: [{}, {}] };
  const base = familyItemBase('Orbit Run', devHex);
  assert.equal(base, `t-orbit-run-${devHex.slice(0, 16)}`);
  // the poster names the same items (duty-poster.js templateFamilies)
  const fams = templateFamilies(new Map([['x', { name: 'Orbit Run', dev: devHex, manifest: { duty: [{}, {}] } }]]));
  assert.deepEqual([...fams.values()].map((f) => f.item).sort(), familyDayItems({ name: 'Orbit Run', devHex, shapes: 2 }).sort());
  const items = familyDutyItemsOf(m);
  assert.deepEqual([...items.values()].map((x) => x.item).sort(), [`${base}-day`, `${base}-day-emergency`, `${base}-day-s1`, `${base}-day-s1-emergency`].sort());
  for (const x of items.values()) assert.equal(x.primaryTag, toHex(itemTag(x.item.replace(/-emergency$/, ''))));
  assert.equal(familyDutyItemsOf({ ...m, duty: [] }).size, 0, 'no template, no items');
  // a legacy app's family (its name under its own developer key, kanban #4582): shape 0 is the app's own item (DUTY_PROOF_ITEMS), its further
  // shapes both names the poster may write
  const nbHex = DUTY_PROOF_APP_DEVS.nextblock[0], nbDev = fromHex(nbHex);
  const nb = [...familyDutyItemsOf({ gameName: 'nextblock', gameDevPubkey: nbDev, duty: [{}, {}] }).values()].map((x) => x.item).sort();
  assert.deepEqual(nb, ['nextblock-day-s1', 'nextblock-day-s1-emergency', `${familyItemBase('nextblock', nbHex)}-day-s1`, `${familyItemBase('nextblock', nbHex)}-day-s1-emergency`].sort());
  // the same name under any other key is a family like any other (kanban #4582)
  const nbClone = [...familyDutyItemsOf({ gameName: 'nextblock', gameDevPubkey: dev, duty: [{}, {}] }).values()].map((x) => x.item);
  assert.equal(nbClone.some((i) => i.startsWith('nextblock-')), false);
  assert.equal(Object.keys(DUTY_PROOF_ITEMS).length, 6, 'the three apps\' items are unchanged');
  // the marker: not a duty item without the family; the family's with it; another family's items do not read it
  const d = 20780;
  const tx = serializeSpend({ inputs: [{ txid: b32(7), vout: 0, sequence: 0xffffffff }], outputs: [dutyMarkerOutput(d, `${base}-day`)], witnesses: [[new Uint8Array(64)]] });
  assert.equal(dutyMarkerOf(tx), null);
  const got = dutyMarkerOf(tx, items);
  assert.equal(got.item, `${base}-day`); assert.equal(got.family, true); assert.equal(got.emergency, false);
  assert.equal(dutyMarkerOf(tx, familyDutyItemsOf({ gameName: 'Orbit Run', gameDevPubkey: b32(0xd2), duty: [{}] })), null, 'the same name under another developer key is another family');
});

test('a family\'s round proves from 40 only, only when its game is listed at its census, and names only the nodes hosting it', async () => {
  const { familyDutyItemsOf, familyItemBase, dutyMarkerOf, dutyMarkerOutput, dutyRoundStands, dutyDrawOrder, daySlotOf, isPrimaryOf } = await import('../src/duty.js');
  const { countsAgainst, absentFrom } = await import('../src/presence.js');
  const { toHex } = await import('../src/hash.js');
  const { serializeSpend } = await import('../src/bond-spend.js');
  const { schnorr } = await import('@noble/curves/secp256k1.js');
  const keys = Array.from({ length: 10 }, (_, i) => schnorr.getPublicKey(b32(i + 1)));
  const game = b32(0x9a), dev = b32(0xd1);
  const items = familyDutyItemsOf({ gameName: 'Orbit Run', gameDevPubkey: dev, duty: [{}] });
  const base = familyItemBase('Orbit Run', toHex(dev));
  const start = BigInt(Date.UTC(2026, 10, 30, 9, 15));
  const d = daySlotOf(Number(start)) - 1;
  const tx = (item) => serializeSpend({ inputs: [{ txid: b32(7), vout: 0, sequence: 0xffffffff }], outputs: [dutyMarkerOutput(d, item)], witnesses: [[new Uint8Array(64)]] });
  const marker = dutyMarkerOf(tx(`${base}-day`), items);
  // 8 of 10 nodes host it: listed (7 nodes, 80 % of the capital); the other two host nothing
  const entriesOf = (hosts) => keys.map((k, i) => ({ pubkey: k, txid: b32(0x60 + i), vout: i, bondSats: 1_000_000n, hostedGames: i < hosts ? [game] : [] }));
  const listed = entriesOf(8), alone = entriesOf(1);
  const order = dutyDrawOrder({ networkId: NET, slot: d, entries: listed, sw: null });
  const round = (v, over = {}) => ({ networkId: NET, startTimeMs: start, creatorPubkey: order[0], protocolVersion: v, gameId: game, ...over });
  // below 40: a family's item is no duty item
  assert.match(dutyRoundStands({ contract: round(38), marker, orderEntries: listed, sw: null }).why, /below 40 only the three apps' items prove/);
  // (a) at 40: listed - stands; hosted by one node - proves nothing
  const ok = dutyRoundStands({ contract: round(40), marker, orderEntries: listed, sw: null });
  assert.equal(ok.ok, true, ok.why);
  assert.deepEqual([...ok.named].sort(), keys.slice(0, 8).map(toHex).sort(), '(b) the round names the 8 hosts');
  const order1 = dutyDrawOrder({ networkId: NET, slot: d, entries: alone, sw: null });
  assert.match(dutyRoundStands({ contract: round(40, { creatorPubkey: order1[0] }), marker, orderEntries: alone, sw: null }).why, /not listed at the round's census .*proves nothing/);
  // the three apps' items at 40 are under the same bounds; below 40 exactly as before (no listing read)
  const legacy = dutyMarkerOf(tx('nextblock-day'));
  assert.match(dutyRoundStands({ contract: round(40, { creatorPubkey: order1[0] }), marker: legacy, orderEntries: alone, sw: null }).why, /not listed/);
  const old = dutyRoundStands({ contract: round(38, { creatorPubkey: order1[0] }), marker: legacy, orderEntries: alone, sw: null });
  assert.equal(old.ok, true, old.why); assert.equal(old.named, undefined, 'below 40 nothing is narrowed');
  // the emergency grid answers to its own family item's primary
  const em = dutyMarkerOf(tx(`${base}-day-emergency`), items);
  assert.equal(em.emergency, true);
  assert.equal(isPrimaryOf(marker, em), true);
  assert.equal(isPrimaryOf(dutyMarkerOf(tx('nextblock-day')), em), false, 'another item\'s primary is not it');
  // (b) a seating of that round counts against a host, never against a node that does not host the game - unless its census left it out already
  const host = toHex(keys[1]), other = toHex(keys[9]);
  const s = (rid, closeMs, drawn, leftOut = []) => ({ roundId: rid, role: 'settlement', closeMs: BigInt(closeMs), drawn, seated: [], present: [], leftOut });
  assert.equal(countsAgainst(host, s('aa', 0, [host, other]), ok), true);
  assert.equal(countsAgainst(other, s('aa', 0, [host, other]), ok), false);
  assert.equal(countsAgainst(other, s('aa', 0, [host], [other]), ok), true, 'absent stays absent');
  assert.equal(countsAgainst(other, s('aa', 0, [host, other]), old), true, 'below 40 every drawn node');
  // the posting side names a non-host from no such round; (c) its 3 misses an hour apart are counted over all items together
  const H = 3600000, t0 = Date.UTC(2026, 10, 30, 12);
  const seatings = [s('f1', t0, [host, other]), s('f2', t0 + H, [host, other]), s('l1', t0 + 2 * H, [host, other]), s('f3', t0 + 3 * H, [host])];
  const dutyOf = (rid) => (rid.startsWith('f') ? ok : old);
  const claims = absentFrom({ seatings, census: [host, other], window: { fromMs: BigInt(t0 - 24 * H), toMs: BigInt(t0 + 4 * H) }, dutyOf });
  assert.deepEqual(claims.map((c) => c.node), [host], 'the host is absent on 3 rounds of two items; the non-host on only one (the legacy round)');
  assert.deepEqual(claims[0].proofs.map((p) => p.roundId).sort(), ['f2', 'f3', 'l1'].sort());
});
