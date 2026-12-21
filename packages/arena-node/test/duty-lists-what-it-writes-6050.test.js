// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #6050, from the TLC trace H1_P1_as_the_code_is of spec/tla/protocol-activation: the duty poster asks "is this version listed" in the census
// read with the HELD template's protocol (duty-poster.js: censusEntriesAt = censusFor(contractAt(game, h))) and then writes the grid at the highest
// protocol the census can carry (gridProtocolOf) - a census of other nodes, in which the version may be unlisted (§25A.2: 7 nodes, 34 %). The seats take
// and draw such a grid; every page refuses its paid entries.
// createGridBase, pickTemplateVersion, gridProtocolOf, capitalListing and gameListing are the real ones; the wiring between them is duty-poster.js's
// (contractAt, openGrid's drawableAt and capitalAt), the census a fixture: 7 seats speak 27..42 and 6 of them name v14, 7 smaller ones speak up to 41 and name it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { DUTY_KIND } from '../../arena-protocol/src/manifest-info.js';
import { gameListing } from '../../arena-protocol/src/game-listing.js';
import * as guard from '../src/duty-guard.js';
import { createGridBase } from '../src/duty-day.js';
import { gridProtocolOf, capitalListing } from '../src/duty-poster.js';

const DEV = 'ab'.repeat(32), id = (n) => toHex(new Uint8Array(32).fill(n)), V12 = id(12), V14 = id(14);
const DUTY = [{ kind: DUTY_KIND.SERIES, roundMs: 90000n, entryMs: 45000n, lateJoinMs: 45000, players: 0, stakesSat: [100n], perDay: 960 }];
const core = { hash: fromHex(id(0x7d)), configs: [fromHex(id(0x21))] };
const version = (gid, v) => ({ id: gid, name: 'nextblock', version: v, dev: DEV, requiredProtocolVersion: 40, manifest: { gameName: 'nextblock', gameDevPubkey: fromHex(DEV), version: v,
  resultType: 1, cores: [core], minScore: 1, runTicksMax: 10800, rankNumerator: 3, rankDenominator: 4, requiredProtocolVersion: 40, duty: DUTY } });
const upTo = (most) => Array.from({ length: most - 26 }, (_, i) => 27 + i);
const seat = (i, most, bondSats, hosts) => ({ pubkey: new Uint8Array(32).fill(0x10 + i), bondSats, roles: ['game', 'verify', 'settlement'], hostedGames: hosts.map(fromHex), advert: { protocolVersions: upTo(most) } });
const NODES = [...Array.from({ length: 7 }, (_, i) => seat(i, 42, 5_000_000n, i < 6 ? [V12, V14] : [V12])), ...Array.from({ length: 7 }, (_, i) => seat(7 + i, 41, 1_000_000n, [V12, V14]))];
const censusOf = (protocolVersion) => NODES.filter((e) => e.advert.protocolVersions.includes(protocolVersion));   // census.js: the newest advert must name the round's version

test('#6050 P1: a version unlisted in the census of the protocol it is written at is caught before its upgrade grid is posted', async () => {
  const games = [version(V12, 12), version(V14, 14)];
  const held = { networkId: NETWORK_ID_TESTNET4, protocolVersion: 41 };                 // the held day's template (duty-poster.js dayTemplate)
  const base = createGridBase({ chainCall: async (m) => (m === 'getblockcount' ? 2000 : 'aa'.repeat(32)), censusEntriesAt: async () => censusOf(held.protocolVersion), contractAt: () => held,
    catalogSeats: async () => ['http://s1'], chainSeats: async () => [], devOf: { nextblock: DEV }, donationSetAt: () => new Uint8Array(32),
    decode: (b) => games.find((g) => g.id === toHex(b)).manifest, idOf: (m) => fromHex(games.find((g) => g.manifest === m).id), manifestSigned: () => true, blockHashOf: () => new Uint8Array(80),
    capitalAt: async () => capitalListing(censusOf(27), 40), fetchFn: async () => ({ ok: true, json: async () => ({ games: games.map((g) => ({ id: g.id, manifest: g.id })) }) }) });
  const f = await base.newestFields('nextblock', { censusHeight: 1994, slot: 1 });
  assert.equal(f.ok, true, f.why);
  const w = await gridProtocolOf({ templateVersion: held.protocolVersion, required: f.requiredProtocol, floor: null, most: 42,
    drawableAt: async (v) => { const c = { ...held, ...f.fields, protocolVersion: v }; return guard.hostsOf(censusOf(v), c, c.gameId); },
    capitalAt: async (v) => capitalListing(censusOf(27), v) });
  const own = gameListing(censusOf(w.version), f.id);
  console.log(`  posts v${f.version} at protocol ${w.version}; checked at ${held.protocolVersion}: ${gameListing(censusOf(held.protocolVersion), f.id).why}; in its own census: ${own.why}`);
  assert.equal(own.listed, false, 'the case of 2026-12-21: listed where it is asked, not where it is written');
  // the grid's own check (kanban #6051): an upgrade grid of it is not posted, a grid of a listed version is
  const grid = (gid, stakeMsat = 100000n) => guard.gridListed({ entries: censusOf(w.version), templates: [{ gameId: fromHex(gid), stakeMsat }] });
  assert.equal(grid(f.id).ok, false); assert.match(grid(f.id).why, /hosted by 6 nodes/);
  assert.equal(grid(V12).ok, true); assert.equal(grid(f.id, 0n).ok, true, 'a free grid takes no stake');
});
