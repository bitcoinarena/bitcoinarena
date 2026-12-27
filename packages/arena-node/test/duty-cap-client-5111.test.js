// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE #4912 CAP TAKES THE PINNED CLIENT'S MOST (kanban #5111, live on seat 6 2026-12-14 19:31Z): Orange Pill Run v3's manifest names no most and
// apps.lock's protocolMost did not apply, so raiseToInForce raised the late day to 41 and the #5111 dry run refused it ("LATE DAY NOT POSTED:
// client ec91b5ff cannot read protocol 41 (it reads up to 40)"). The cap's most is now min(the manifest's/apps.lock's, the pinned client's).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DUTY_TEMPLATE, NEXTBLOCK_SHAPE, raiseToInForce, gridClientRefusal, mostOfGame } from '../src/duty-poster.js';
import { buildGrid } from '../src/grid-build.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';

const GAME = new Uint8Array(32).fill(9), FED = new Uint8Array(32).fill(5), CLIENT = 'ec91b5ff'.padEnd(64, '0');
const check = (c) => (Number(c.protocolVersion) <= 40 ? { ok: true, client: CLIENT, most: 40 } : { ok: false, client: CLIENT, most: 40, why: 'cannot read' });

test('#5111 cap: no manifest most -> the client\'s; both -> the lower; neither -> none', () => {
  assert.equal(mostOfGame(null, 40), 40);
  assert.equal(mostOfGame(41, 40), 40);
  assert.equal(mostOfGame(40, null), 40);
  assert.equal(mostOfGame(null, null), null);
});

test('#5111 an OPR v3 grid with 41 in force is written at 40 and passes the dry run', () => {
  const r = raiseToInForce({ written: 40, inForce: 41, most: mostOfGame(null, 40), required: 40 });
  assert.deepEqual(r, { version: 40, held: true });
  const built = buildGrid({ contract: { ...DUTY_TEMPLATE, ...NEXTBLOCK_SHAPE, networkId: NETWORK_ID_TESTNET4, gameId: GAME, censusHeight: 165150, protocolVersion: r.version },
    kind: { creatorSecret: new Uint8Array(32).fill(3), fields: { gameId: GAME, censusHeight: 165150, donationSetId: new Uint8Array(32).fill(4) }, tableFields: [{ federationId: FED }] },
    slots: 3, firstCloseMs: 1_800_000_000_000n, committeeTimeMs: 1_800_000_000_000n - 3n * 3600000n, censusRootFor: () => new Uint8Array(32).fill(1) });
  assert.equal(gridClientRefusal(built.templates, check), null);
  assert.equal(raiseToInForce({ written: 40, inForce: 41, most: null, required: 40 }).version, 41, 'before: the raise past the client the dry run refused live');
});

test('#5111 openGrid and dayPlayableOf take the client\'s most', () => {
  const src = readFileSync(new URL('../src/duty-poster.js', import.meta.url), 'utf8');
  assert.equal((src.match(/mostOfGame\(base\.protocolMost, clientMostOf\(/g) || []).length, 4, 'the first pick, whether the grid can be too old (kanban #6964), the raise and the last check against the version in force (kanban #6066)');
  assert.match(src, /most: mostOfGame\(g && g\.manifest \? protocolMostOf\(g\.manifest\) : null, clientMostOf\(t\)\)/);   // kanban #5856: in dayPlayableOf's versionOf
});
