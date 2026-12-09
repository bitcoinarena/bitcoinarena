// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LOGIN PAGE RELAYS A CONFIRMATION, NOTHING ELSE (kanban #4501, RULED comment 13888 points 1, 2, 6): opened as <login page>?confirm=<round>, it boots its
// frame with that round; it hands its frame only the confirm messages of its window.opener, with the origin the browser gave; it posts an answer only to
// the origin that asked in this window (the window's "ready" to the origin the frame names - the game waits for it before it asks); with no opener, nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { confirmOfSearch, confirmRelayIn, confirmRelayOut } from '../src/confirm-relay.js';

const R = 'cd'.repeat(32);
const opener = { name: 'the game page' };

test('#4501 the round of ?confirm=, or none', () => {
  assert.equal(confirmOfSearch(`?confirm=${R}`), R);
  assert.equal(confirmOfSearch(`?confirm=${R.toUpperCase()}`), R);
  assert.equal(confirmOfSearch('?confirm=nothex'), null);
  assert.equal(confirmOfSearch(''), null);
});

test('#4501 in: only the opener\'s confirm messages, with the browser\'s origin', () => {
  const askers = new Set();
  const req = { type: 'arena-confirm-request', v: 1, id: 'r1', round: R };
  assert.deepEqual(confirmRelayIn({ event: { source: opener, origin: 'https://node.example', data: req }, opener, confirm: R, askers }),
    { t: 'confirm-in', origin: 'https://node.example', data: req });
  assert.deepEqual([...askers], ['https://node.example']);
  assert.equal(confirmRelayIn({ event: { source: {}, origin: 'https://node.example', data: req }, opener, confirm: R, askers: new Set() }), null, 'not the opener');
  assert.equal(confirmRelayIn({ event: { source: opener, origin: 'https://node.example', data: { type: 'store-put' } }, opener, confirm: R, askers: new Set() }), null, 'not a confirm kind');
  assert.equal(confirmRelayIn({ event: { source: opener, origin: 'https://node.example', data: req }, opener, confirm: null, askers: new Set() }), null, 'no confirmation asked here');
  assert.equal(confirmRelayIn({ event: { source: null, origin: 'https://node.example', data: req }, opener: null, confirm: R, askers: new Set() }), null, 'the opener is gone');
});

test('#4501 out: an answer only to an origin that asked here; the ready to the origin the frame names; never with no opener', () => {
  const askers = new Set(['https://node.example']);
  const answer = { type: 'arena-confirm-answer', v: 1, id: 'r1', ok: true };
  assert.deepEqual(confirmRelayOut({ message: { t: 'confirm-out', origin: 'https://node.example', data: answer }, opener, askers }), { origin: 'https://node.example', data: answer });
  assert.equal(confirmRelayOut({ message: { t: 'confirm-out', origin: 'https://evil.example', data: answer }, opener, askers }), null, 'not the asker\'s origin');
  const ready = { type: 'arena-confirm-ready', v: 1, round: R };
  assert.deepEqual(confirmRelayOut({ message: { t: 'confirm-out', origin: 'https://other-node.example', data: ready }, opener, askers: new Set() }), { origin: 'https://other-node.example', data: ready });
  assert.equal(confirmRelayOut({ message: { t: 'confirm-out', origin: 'https://node.example', data: answer }, opener: null, askers }), null, 'the opener is closed');
  assert.equal(confirmRelayOut({ message: { t: 'confirm-out', origin: '*', data: ready }, opener, askers }), null, 'never a wildcard');
});
