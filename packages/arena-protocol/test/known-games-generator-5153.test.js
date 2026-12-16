// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5153: tools/known-games.js could not be run as its header says - it rebuilt the whole list from the imported module and wrote
// only the fields it knew, so a full regeneration dropped `seatsPerTable` (15 entries), the fee's `reserveBps` (11 Up/Down entries) and
// 13 comment blocks, and every update needed a hand merge. Now the list's text is kept byte for byte, a new game is written from its
// manifest with seatsPerTable and reserveBps, and the committed file is what the generator writes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { regenerate, entryOf, renderEntry, listedIds, gameOf, DEFAULT_OUT } from '../tools/known-games.js';
import { KNOWN_GOOD_GAMES } from '../src/known-games.js';
import { decodeManifest } from '../src/manifest.js';
import { fromHex } from '../src/hash.js';
import { KNOWN_GAME as UPDOWN_KNOWN } from '../../arena-node/test/plugins/updown/known.js';

const committed = readFileSync(DEFAULT_OUT, 'utf8');
const loadText = async (text) => {
  const dir = mkdtempSync(join(tmpdir(), 'known-games-5153-'));
  const f = join(dir, 'known-games.js');
  writeFileSync(f, text.replaceAll("'../../arena-protocol/", "'" + new URL('../../arena-protocol/', import.meta.url).pathname));
  return (await import(pathToFileURL(f).href)).KNOWN_GOOD_GAMES;
};

test('kanban #5153: the committed list is the generator\'s output - regenerated with every listed game, byte for byte', async () => {
  assert.equal(listedIds(committed).size, Object.keys(KNOWN_GOOD_GAMES).length, 'every entry of the list is found in its text');
  assert.equal(regenerate(committed, []).text, committed);
  // every game already listed given again (as a full regeneration gives them): nothing changes, nothing is dropped
  const again = Object.entries(KNOWN_GOOD_GAMES).map(([id, g]) => ({ id, entry: { ...g, cores: g.cores, sharedWorld: [...g.sharedWorld] } }));
  const out = regenerate(committed, again);
  assert.equal(out.added, 0);
  assert.equal(out.text, committed);
  const counts = (t) => [(t.match(/seatsPerTable: true/g) || []).length, (t.match(/reserveBps: 20/g) || []).length, (t.match(/^\s*\/\//gm) || []).length];
  assert.deepEqual(counts(out.text), counts(committed));
});

test('kanban #5153: a new game is written from its manifest with seatsPerTable and the fee\'s reserveBps, the list before it kept', async () => {
  const m = decodeManifest(fromHex(UPDOWN_KNOWN.manifestHex));
  assert.ok(m.marketTerms, 'the test market names its terms');
  // a manifest naming a reserve and a table seat (fields the old generator never wrote)
  const m2 = { ...m, marketTerms: { ...m.marketTerms, reserveBps: 20 }, roundFacts: { sharedWorld: [], seatsPerTable: 2 } };
  const entry = entryOf(m2, UPDOWN_KNOWN);
  assert.equal(entry.fee.reserveBps, 20);
  assert.equal(entry.seatsPerTable, true);
  const id = 'ab'.repeat(32);
  const out = regenerate(committed, [{ id, entry }]);
  assert.equal(out.added, 1);
  assert.ok(out.text.startsWith(committed.slice(0, -'});\n'.length)), 'every entry before it is kept as it was');
  assert.ok(out.text.endsWith(renderEntry(id, entry) + '});\n'));
  const list = await loadText(out.text);
  assert.equal(Object.keys(list).length, Object.keys(KNOWN_GOOD_GAMES).length + 1);
  assert.equal(list[id].seatsPerTable, true);
  assert.equal(list[id].fee.reserveBps, 20);
  assert.equal(list[id].fee.donationBps, m.marketTerms.donationBps);
  for (const [k, g] of Object.entries(KNOWN_GOOD_GAMES)) assert.deepEqual(list[k], g, `entry ${k.slice(0, 8)} changed`);
  // and once listed, given again, it stays as written
  assert.equal(regenerate(out.text, [{ id, entry }]).text, out.text);
});

test('kanban #5153: a KNOWN_GAME module is read as before (the test market), and a manifest naming no reserve writes none', async () => {
  const g = await gameOf(new URL('../../arena-node/test/plugins/updown/known.js', import.meta.url).pathname);
  assert.match(g.id, /^[0-9a-f]{64}$/);
  assert.deepEqual(g.entry.attested.networks, UPDOWN_KNOWN.networks);
  const text = renderEntry(g.id, g.entry);
  assert.equal(/reserveBps/.test(text), !!decodeManifest(fromHex(UPDOWN_KNOWN.manifestHex)).marketTerms.reserveBps);
  assert.doesNotMatch(text, /seatsPerTable/);
});
