// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DUTY'S DRY RUN AND ITS RE-CHECK OF THE POSTINGS MADE (kanban #5111, prevention after 2026-12-14: Orange Pill Run v2/v3 days were posted at
// protocol 41 for a client that reads to 40, and seen only at play). Before a grid is published its series' first rounds go to the seat's own
// client check (client-reads.js, #5110): one the game's pinned client cannot read is "NOT POSTED: client <hash> cannot read protocol N". And the
// postings already held for today and tomorrow are put to the same check on every pass and in GET /duty (days[].clientCheck), so a bad day is
// seen from committee time on, ~24 h before it starts; each unreadable one is said once ("POSTED BUT UNREADABLE").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DUTY_TEMPLATE, NEXTBLOCK_SHAPE, gridClientRefusal, notPostedEntry, createDutyPoster } from '../src/duty-poster.js';
import { buildGrid } from '../src/grid-build.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { dayStartMs, daySlotOf } from '../../arena-protocol/src/duty.js';

const GAME = new Uint8Array(32).fill(9), FED = new Uint8Array(32).fill(5);
const CLIENT = 'ab'.repeat(32);
// the seat's check as client-reads.js answers it for a client reading up to 40
const check = (c) => (Number(c.protocolVersion) <= 40 ? { ok: true, client: CLIENT, most: 40, game: 'orange-pill-run', version: 3 }
  : { ok: false, client: CLIENT, most: 40, game: 'orange-pill-run', version: 3, why: `orange-pill-run@3's pinned client ${CLIENT.slice(0, 8)} cannot read protocol ${c.protocolVersion}` });
const grid = (protocolVersion, firstCloseMs) => buildGrid({ contract: { ...DUTY_TEMPLATE, ...NEXTBLOCK_SHAPE, networkId: NETWORK_ID_TESTNET4, gameId: GAME, censusHeight: 165150, protocolVersion },
  kind: { creatorSecret: new Uint8Array(32).fill(3), fields: { gameId: GAME, censusHeight: 165150, donationSetId: new Uint8Array(32).fill(4) }, tableFields: [{ federationId: FED }] },
  slots: 3, firstCloseMs: BigInt(firstCloseMs), committeeTimeMs: BigInt(firstCloseMs) - 3n * 3600000n, censusRootFor: () => new Uint8Array(32).fill(1) });

test('#5111 the dry run: a grid at 41 for a client that reads to 40 is held back by name; at 40 it passes; no check answer holds nothing', () => {
  const now = 1797206400000;
  const no = gridClientRefusal(grid(41, now + 86400000).templates, check);
  console.log('  dry run at 41:', JSON.stringify(no));
  assert.deepEqual(no, { text: `client ${CLIENT.slice(0, 8)} cannot read protocol 41 (it reads up to 40)`, client: CLIENT, protocol: 41, most: 40 });
  assert.equal(gridClientRefusal(grid(40, now + 86400000).templates, check), null);
  assert.equal(gridClientRefusal(grid(41, now + 86400000).templates, () => null), null, 'a seat without the check: as before');
});

test('#6147 a refused client: the dry run says the check\'s why, and GET /duty marks the held series refused', async () => {
  const why = `orange-pill-run@3's pinned client is not read: script cdcdcdcd of client ${CLIENT.slice(0, 8)}: a SUPPORTED_PROTOCOL_VERSIONS list is longer than 4096 bytes`;
  const refused = () => ({ ok: false, refused: true, client: CLIENT, most: null, game: 'orange-pill-run', version: 3, why });
  const nowMs = dayStartMs(daySlotOf(1797206400000 + 13 * 3600000)) + 13 * 3600000;
  const held = grid(41, dayStartMs(daySlotOf(nowMs)) + 900000).templates;
  const no = gridClientRefusal(held, refused);
  assert.equal(no.text, why);
  assert.deepEqual(notPostedEntry(5, 'opr', no), { atMs: 5, game: 'opr', why, client: CLIENT, protocol: 41, most: null, refused: true }, 'GET /duty notPosted keeps the mark');
  const p = createDutyPoster({ walletCall: () => async () => { throw new Error('no wallet'); }, networkIdHex: () => toHex(NETWORK_ID_TESTNET4),
    censusEntriesAt: async () => [], dutyCensus: async () => ({ ok: false, why: 'none' }), chainBlocks: async () => ({ blocks: [] }),
    dir: mkdtempSync(join(tmpdir(), 'duty-6147-')), nodeSecret: new Uint8Array(32).fill(7), log: () => {}, now: () => nowMs,
    fetchFn: async () => ({ ok: false, status: 404 }), call: async () => { throw new Error('no chain here'); }, env: {} });
  p.attach({ port: 1, host: '127.0.0.1', endpoint: null, heldTemplates: () => held, nameFunded: () => {}, donationSetAt: () => new Uint8Array(32),
    nodeKey: new Uint8Array(32).fill(2), clientReads: refused });
  await p.pass();
  const next = p.status().days.find((d) => d.period === 'next');
  assert.equal(next.clientCheck.length, held.length);
  assert.ok(next.clientCheck.every((x) => x.refused === true));
  p.stop();
});

test('#5111 openGrid runs the dry run after its last build and before anything is sent, and says NOT POSTED', () => {
  const src = readFileSync(new URL('../src/duty-poster.js', import.meta.url), 'utf8');
  // the first dry run, and - when the grid is written down to the client's most (kanban #5111 write-down) - a second one after that rebuild
  const first = src.indexOf('let no = clientDryRun(built.templates || [])');
  assert.ok(first > 0);
  const send = src.indexOf('publishGridTx({ outs: built.outs');
  const at = src.lastIndexOf('no = clientDryRun(built.templates || [])', send);
  assert.ok(at >= first);
  assert.ok(at > src.lastIndexOf('built = buildGrid(', send), 'after the grid is built for the last time');
  assert.ok(at < send, 'before the transaction is made or sent');
  assert.match(src.slice(first, first + 2000), /dutyDay: 'WRITTEN DOWN TO THE CLIENT'/);
  assert.match(src.slice(at, at + 600), /dutyDay: 'NOT POSTED'/);
  assert.match(src.slice(at, at + 600), /notPosted\.set\(game, notPostedEntry\(now\(\), game, no\)\)/);
  assert.match(src.slice(at, at + 600), /return \{ ok: false, why: `NOT POSTED: \$\{no\.text\}` \}/);
  const srv = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.match(srv, /clientReads: \(c\) => \{ const g = entryOfRound\(hosted, c\); return \{ \.\.\.clientReadsRound\(g, c\)/, 'the seat hands its own check (#5110)');
});

test('#5111 the postings held for tomorrow are read again: GET /duty days[].clientCheck names the unreadable one, a pass says it once', async () => {
  const nowMs = dayStartMs(daySlotOf(1797206400000 + 13 * 3600000)) + 13 * 3600000;   // 13:00Z, after committee time for tomorrow
  const slot = daySlotOf(nowMs), tomorrow = dayStartMs(slot);
  const bad = grid(41, tomorrow + 900000).templates, good = grid(40, tomorrow + 3600000).templates;
  const logs = [];
  const p = createDutyPoster({ walletCall: () => async () => { throw new Error('no wallet'); }, networkIdHex: () => toHex(NETWORK_ID_TESTNET4),
    censusEntriesAt: async () => [], dutyCensus: async () => ({ ok: false, why: 'none' }), chainBlocks: async () => ({ blocks: [] }),
    dir: mkdtempSync(join(tmpdir(), 'duty-5111-')), nodeSecret: new Uint8Array(32).fill(7), log: (l) => logs.push(l), now: () => nowMs,
    fetchFn: async () => ({ ok: false, status: 404 }), call: async () => { throw new Error('no chain here'); }, env: {} });
  p.attach({ port: 1, host: '127.0.0.1', endpoint: null, heldTemplates: () => [...bad, ...good], nameFunded: () => {}, donationSetAt: () => new Uint8Array(32),
    nodeKey: new Uint8Array(32).fill(2), clientReads: check });
  await p.pass(); await p.pass();
  const st = p.status();
  const next = st.days.find((d) => d.period === 'next');
  console.log('  next day clientCheck:', JSON.stringify(next.clientCheck.map((x) => ({ protocol: x.protocol, ok: x.ok, game: x.game }))));
  assert.equal(next.clientCheck.length, bad.length + good.length);
  assert.deepEqual(next.clientCheck.filter((x) => !x.ok).map((x) => x.protocol), bad.map(() => 41));
  assert.match(next.clientCheck.find((x) => !x.ok).why, /cannot read protocol 41/);
  assert.equal(st.days.find((d) => d.period === 'today').clientCheck.length, 0);
  const said = logs.filter((l) => l.includes('POSTED BUT UNREADABLE'));
  assert.equal(said.length, bad.length, 'each unreadable series said once, not at every pass');
  assert.deepEqual(st.notPosted, []);
  p.stop();
});
