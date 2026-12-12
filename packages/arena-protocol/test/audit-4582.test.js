// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4582 (audit wf20 c0-game-census #1): a hostile game author's clone named 'nextblock' under its own developer key got the genuine
// Next Block family's `nextblock-day-s<i>` duty items, because familyDayItems matched the legacy app by name alone. Its posting of day d,
// confirmed first, took the dutyPostingKey slot of the real Next Block's shape-1 primary (dutyPostingsOf / presence-book earlierStanding): the
// real day's rounds then proved nothing, and the clone's primary also answered the real emergency grid's isPrimaryOf. A family is "a game name
// under one developer key": the legacy names belong to the legacy app's pinned developer key only (DUTY_PROOF_APP_DEVS).
import test from 'node:test';
import assert from 'node:assert/strict';
import { fromHex, toHex } from '../src/hash.js';
import { decodeManifest } from '../src/manifest.js';
import { NEXTBLOCK_MANIFEST_HEX } from '../../nextblock/plugin/nextblock-manifest.js';

const b32 = (n) => new Uint8Array(32).fill(n);

test('a same-name clone of a legacy app under another developer key shares no duty item with the genuine family (kanban #4582)', async () => {
  const { familyDutyItemsOf, dutyMarkerOf, dutyMarkerOutput, dutyPostingKey, dutyPostingsOf, isPrimaryOf, familyItemBase } = await import('../src/duty.js');
  const { serializeSpend } = await import('../src/bond-spend.js');
  const realDev = decodeManifest(fromHex(NEXTBLOCK_MANIFEST_HEX)).gameDevPubkey, cloneDev = b32(0xe6);
  const real = familyDutyItemsOf({ gameName: 'nextblock', gameDevPubkey: realDev, duty: [{}, {}] });
  const clone = familyDutyItemsOf({ gameName: 'nextblock', gameDevPubkey: cloneDev, duty: [{}, {}] });
  const d = 20780;
  const tx = (n, item = 'nextblock-day-s1') => serializeSpend({ inputs: [{ txid: b32(n), vout: 0, sequence: 0xffffffff }], outputs: [dutyMarkerOutput(d, item)], witnesses: [[new Uint8Array(64)]] });
  // the clone's (attacker's) posting, confirmed first; the genuine rank-1 node's posting of the real Next Block shape-1 day, confirmed after
  const cloneMarker = dutyMarkerOf(tx(1), clone);
  const realMarker = dutyMarkerOf(tx(2), real);
  assert.ok(realMarker, 'the genuine family reads its own s1 posting');
  assert.equal(cloneMarker, null, 'the clone does not read the legacy nextblock-day-s1 item as its own');
  const counted = dutyPostingsOf([{ txid: 'aa'.repeat(32), marker: cloneMarker }, { txid: 'bb'.repeat(32), marker: realMarker }]);
  assert.ok(counted.has('bb'.repeat(32)), 'the genuine Next Block s1 primary still counts after a clone family posted first');
  const shared = [...clone.keys()].filter((k) => real.has(k));
  assert.deepEqual(shared, [], 'no tag of the clone family (another developer key) is a tag of the genuine family');
  assert.equal(isPrimaryOf(cloneMarker, { ...realMarker, emergency: true }), false, 'the clone\'s posting is not the genuine emergency grid\'s primary');
  // the clone is a family like any other: its own t-<name>-<dev16> items, shape 0 included
  const base = familyItemBase('nextblock', toHex(cloneDev));
  assert.deepEqual([...clone.values()].map((x) => x.item).sort(), [`${base}-day`, `${base}-day-emergency`, `${base}-day-s1`, `${base}-day-s1-emergency`].sort());
  const own = dutyMarkerOf(tx(3, `${base}-day-s1`), clone);
  assert.ok(own && dutyPostingKey(own) !== dutyPostingKey(realMarker));
});
