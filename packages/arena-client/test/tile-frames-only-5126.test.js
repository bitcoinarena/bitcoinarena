// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5126 (measured live 2026-12-16 14:15Z, 16:01Z, 16:12Z): the Up or Down tile (v31, framed in the lobby's tab) sometimes joined a round of
// an older version of the family - game 38dae738, a client that does not frame - and the tab left the lobby for the hoster (owner ruling #5128: no new
// tabs for stakes). The tile's own version comes first (#5131), but with none of its rounds fitting at that moment the family's others were taken,
// framing or not. A tile whose version frames now lists and joins only rounds of versions that frame too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { frameSpeaks } from '../src/handoff.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');

const helpers = () => {
  const m = /const framesOf = \(gid\) => \{[^\n]*\};\n\s*const tileFrames = [^\n]*;/.exec(PAGE);
  assert.ok(m, 'framesOf and tileFrames in the tile lobby');
  return m[0];
};
const GAMES = [
  { id: 'c0'.repeat(32), manifest: { gameName: 'btc-updown-15m', version: 31 } },
  { id: '38'.repeat(32), manifest: { gameName: 'btc-updown-15m', version: 29 } },
  { id: '17'.repeat(32), manifest: { gameName: 'rock-paper-scissors', version: 17 } },
];
const run = (id, win = {}) => {
  const ctx = { window: Object.assign({ ARENA_GAMES_FULL: GAMES }, win), ARENACLIENT: { frameSpeaks }, id };
  vm.runInNewContext(helpers() + '; result = { tileFrames, v31: framesOf("' + 'c0'.repeat(32) + '"), v29: framesOf("' + '38'.repeat(32) + '") };', ctx);
  return JSON.parse(JSON.stringify(ctx.result));
};

test('#5126 which versions frame, as the tile sees them', () => {
  assert.deepEqual(run('c0'.repeat(32)), { tileFrames: true, v31: true, v29: false });
  assert.equal(run('17'.repeat(32)).tileFrames, false, 'RPS v17 does not frame: its tile keeps every version');
  assert.equal(run('c0'.repeat(32), { ARENA_PLAY_FRAME: false }).tileFrames, false, 'frame switched off: no filter');
  assert.equal(run('c0'.repeat(32), { ARENA_FRAME: {} }).tileFrames, false, 'inside the login page: it opens the round, no filter');
});

test('#5126 a framing tile lists and joins only rounds of versions that frame', () => {
  const i = PAGE.indexOf('const openRows = () => [...(window.ARENA_LOBBY_ROWS || [])');
  assert.ok(i > 0);
  const line = PAGE.slice(i, PAGE.indexOf('\n', PAGE.indexOf('\n', i) + 1));
  // kanban #6442: a tile that offers free rounds (a day game) keeps its older versions' rounds too
  assert.match(line, /&& \(!tileFrames \|\| freeOffered \|\| framesOf\(ARENACLIENT\.toHex\(r\.contract\.gameId\)\)\)/);
  assert.ok(PAGE.indexOf('const tileFrames = ') < i, 'defined before openRows');
});
