// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #4189 (live 2026-12-06): the duty asked the seat's version in force with the day's fields alone - no federation, no times, no
// series - and the seat's inForceAt takes the round id of what it is handed: that threw, inForceAt answered null, and the 12-07 Next Block
// day went out at 11 with 33 in force ("round written at version 11, the version in force at its census height is 33"). The duty now asks
// again on the grid's own first template, which names a round id.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { DUTY_TEMPLATE, NEXTBLOCK_SHAPE } from '../src/duty-poster.js';
import { buildGrid } from '../src/grid-build.js';
import { seriesRound } from '../../arena-protocol/src/series.js';

const NET = new Uint8Array(32).fill(7), GAME = new Uint8Array(32).fill(9), FED = new Uint8Array(32).fill(5);

test('#4189 the day fields alone name no round id; the built grid template does', () => {
  const day = { ...DUTY_TEMPLATE, ...NEXTBLOCK_SHAPE, networkId: NET, gameId: GAME, censusHeight: 165150 };
  let threw = null; try { roundId(day); } catch (e) { threw = e.message; }
  console.log('  MEASURED #4189 day fields:', threw);
  assert.ok(threw, 'the pre-build contract has no round id (the live null)');
  const built = buildGrid({ contract: { ...day, protocolVersion: 11 }, kind: { creatorSecret: new Uint8Array(32).fill(3), fields: { gameId: GAME, censusHeight: 165150, donationSetId: new Uint8Array(32).fill(4) }, tableFields: [{ federationId: FED }] },
    slots: 3, firstCloseMs: 1_800_000_000_000n, committeeTimeMs: 1_799_990_000_000n, censusRootFor: () => new Uint8Array(32).fill(1) });
  const id = Buffer.from(roundId(seriesRound(built.templates[0], 0))).toString('hex');
  console.log('  MEASURED #4189 built template id:', id.slice(0, 16), 'version', built.templates[0].protocolVersion);
  assert.equal(id.length, 64);
});

test('#4189 openGrid asks the version in force on the built template and builds again at it', () => {
  const src = readFileSync(new URL('../src/duty-poster.js', import.meta.url), 'utf8');
  const at = src.indexOf('seat.versionInForceAt(seriesRound(built.templates[0], 0)');
  assert.ok(at > 0, 'asked on the built template');
  const after = src.slice(at, at + 1600);
  // kanban #4912: raised to the version in force, never past the most the game version speaks (raiseToInForce) - kanban #5111: nor past its
  // pinned client's
  assert.match(after, /const most = mostOfGame\(base\.protocolMost, clientMostOf\(/);
  assert.match(after, /raiseToInForce\(\{ written: protocolVersion, inForce: w, most, required/);
  assert.match(after, /r\.version > protocolVersion/);
  assert.match(after, /built = buildGrid\(/);
  assert.ok(at < src.indexOf('publishGridTx({ outs: built.outs'), 'before anything is sent');
});
