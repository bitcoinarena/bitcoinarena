// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE RULING ON THE ENTRY'S GAME BYTES (kanban #3978, card comment 12093, correcting "256 bytes opaque" of 12083 (3)): no entry field is
// added. A stake request carries the game's choice only in a form the Entry Contract already has - nothing (a plain entry), commit (exactly
// 32 bytes, the commitment of a hidden move, not shown) or pick (a market's outcome index, SHOWN by its label from the signed terms) - at
// most one of the two; any other field and any other length is refused by name.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as F from './entry-before-lock-fixture.mjs';
import { entryChoice, buildChosenEntry } from '../src/entry-before-lock.js';
import { playerFor } from '../src/join.js';
import { readFileSync } from 'node:fs';
import { confirmCheck, confirmWords } from '../src/handoff.js';

const RID = 'ab'.repeat(32), GAME = 'ef'.repeat(32), PUB = '5a'.repeat(32);
const opener = {};
const record = { round: RID, game: GAME, entry: null, session: PUB, sent: [{ node: '22'.repeat(32), origin: 'https://n2.example', rank: 1 }], expires: 5000 };
const base = { type: 'arena-confirm-request', v: 1, id: 's1', round: RID, kind: 'stake', game: GAME, stake: 2500, session: PUB };
const check = (over) => confirmCheck({ event: { data: { ...base, ...over }, origin: 'https://n2.example', source: opener }, opener, record, round: RID, nowMs: 1 });
const head = `Up or Down asks to enter round ${RID.slice(0, 8)} with a stake of 2,500 sat from your wallet.`;

test('#3978c nothing: a plain entry, the page says only the stake', () => {
  const r = check({});
  assert.equal(r.ok, true, r.why);
  assert.deepEqual(r.request, { id: 's1', kind: 'stake', round: RID, game: GAME, stake: 2500, session: PUB });
  assert.equal(confirmWords(r.request, { title: 'Up or Down' }), head);
});

test('#3978c commit: exactly 32 bytes, opaque, not shown', () => {
  const r = check({ commit: 'AB'.repeat(32) });
  assert.equal(r.ok, true, r.why);
  assert.equal(r.request.commit, 'ab'.repeat(32));
  assert.equal(confirmWords(r.request, { title: 'Up or Down' }), `${head}\nYour choice was made in the game and is not shown here.`);
  for (const bad of ['ab'.repeat(31), 'ab'.repeat(33), 'ab'.repeat(256), '', 'zz'.repeat(32), 7]) assert.match(check({ commit: bad }).why, /commit is missing or malformed/);
});

test('#3978c pick: the outcome index, shown by its label from the signed terms', () => {
  const r = check({ pick: 1 });
  assert.equal(r.ok, true, r.why);
  assert.equal(r.request.pick, 1);
  assert.equal(confirmWords(r.request, { title: 'Up or Down', outcomes: ['Up', 'Down'] }), `${head}\nYour pick: Down.`);
  assert.equal(check({ pick: 0 }).ok, true, 'index 0 is a pick');
  for (const bad of [-1, 1.5, '1', null, 256]) assert.match(check({ pick: bad }).why, /pick is missing or malformed/);
});

test('#3978c at most one of the two; the old opaque fields are refused by name', () => {
  assert.match(check({ commit: 'ab'.repeat(32), pick: 0 }).why, /a commit or a pick, not both/);
  assert.match(check({ fields: 'ab'.repeat(32) }).why, /carries no fields/);
  assert.match(check({ move: 'rock' }).why, /carries no move/);
});

test('#3978c the page enters the choice only as commit or pick, and refuses a pick its signed terms do not name', async () => {
  const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  assert.match(html, /window\.ARENA_STAKE_ASKED = \{ round: req\.round, session: req\.session, index: \(rec && rec\.index\) \|\| 0, commit: req\.commit, pick: req\.pick, stakeSats: req\.stake \};/);
  // kanban #7803: the entry of an asked stake is made by entry-before-lock.js, not in the page's text
  for (const [game, choice] of [['rps', { commit: 'ab'.repeat(32) }], ['updown', { pick: 1 }]]) {
    const round = F.roundOf(game), joinAs = await entryChoice(round, { asked: { session: '51'.repeat(32), stakeSats: Number(round.stakeMsat / 1000n), ...choice }, random: F.counted() });
    const { entry } = buildChosenEntry(joinAs, round, { seed: F.seed, curve: F.curve, playerPubkey: playerFor(round, { seed: F.seed, curve: F.curve }).pubkey, random: F.counted(), stake: F.stake, claimKey: F.claimKey, donationMsat: 0n, frontendPk: F.frontendPk });
    assert.deepEqual([entry.commit ? Buffer.from(entry.commit).toString('hex') : undefined, entry.pick], [choice.commit, choice.pick]);
  }
  assert.match(html, /if \(req\.kind === 'stake' && req\.pick !== undefined && !\(req\.pick < outcomes\.length\)\)/);
  assert.doesNotMatch(html, /fields: req\.fields/);
  const src = readFileSync(new URL('../src/handoff.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /CONFIRM_FIELDS_MOST/);
});
