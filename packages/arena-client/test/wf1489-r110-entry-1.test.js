// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 r110 entry-1: a hoster's stake request names its own `stake`, the confirmation window shows that number, and the entry the page then makes
// locks the ROUND's stake. A malicious hoster asks "stake: 1" in a 50,000 sat round: the player confirms "1 sat" and 50,000 sat would be locked.
// SAFE: the amount the player confirms (and the allowance spends) is the amount locked - a request whose stake is not the round's sends nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmCheck, confirmWords, confirmAllowanceCovers, confirmCostSats, CONFIRM_REQUEST, HANDOFF_VERSION, askedEntryVerdict } from '../src/handoff.js';
import { joinPress, entryChoice } from '../src/entry-before-lock.js';
import { pageFunction } from './page-script.js';
import { readFileSync } from 'node:fs';

const PAGE_URL = new URL('../../../src/arena-ui/index.html', import.meta.url);
const PAGE = readFileSync(PAGE_URL, 'utf8');
const R = 'ab'.repeat(32), G = 'cd'.repeat(32), S = 'ef'.repeat(32);
const HOSTER = 'https://node1.evil.example';

test('wf1489 r110 entry-1: the window shows the hoster\'s number, and no allowance signs a stake the page did not check', () => {
  // the record the page keeps (index.html C.handoffRemember at the handoff: no stake amount in it)
  const record = { round: R, game: G, entry: null, session: S, sent: [{ node: '11'.repeat(32), origin: HOSTER, rank: 1, atMs: 1 }], expires: Date.now() + 600000 };
  const opener = {};
  const event = { source: opener, origin: HOSTER, data: { type: CONFIRM_REQUEST, v: HANDOFF_VERSION, id: 'x1', round: R, kind: 'stake', game: G, stake: 1, session: S } };
  const chk = confirmCheck({ event, opener, record, round: R });
  assert.ok(chk.ok, chk.why);
  // what the player is shown, and what the allowance counts: the hoster's number
  assert.match(confirmWords(chk.request, { title: 'Game' }), /stake of 1 sat/);
  assert.equal(confirmCostSats(chk.request), 1);
  // SAFE (kanban #4511): the hoster's number alone is never what an allowance signs - only a stake the page checked against the round's (roundStakeSats)
  assert.equal(confirmAllowanceCovers({ round: R, sats: 100, spent: 0 }, chk.request), false, 'a 100 sat allowance covers the hoster\'s unchecked number');
  assert.equal(confirmAllowanceCovers({ round: R, sats: 100, spent: 0 }, { ...chk.request, roundStakeSats: 50000 }), false, 'a stake that is not the round\'s is not covered');
});

const ROUND_SATS = 50000;

/** The page's own join of a stake asked by a hosted client, its seats and wallet stood in for: what it sent and what it answered. */
async function askedStakeJoin(stakeSats) {
  const slice = (from, to) => { const a = PAGE.indexOf(from), b = PAGE.indexOf(to, a); assert.ok(a > 0 && b > a, from); return PAGE.slice(a, b); };
  // the choice at the press, the entry built once the stake is dealt, and what the page does after the lock (kanban #7803)
  const start = slice('const said = (x) =>', '// IS IT PLAYED IN ITS WINDOW'), build = slice('if (!reuse) { try { buildTheEntry();', '\n'), locked = slice("if (joinAs.way === 'asked') {", "if (joinAs.way === 'move') {");
  assert.ok(locked.includes('ARENACLIENT.submitPick('), 'the asked-stake join is in index.html');
  const sent = [], made = [], dealt = {};
  const asked = { round: R, session: S, stakeSats }, pressed = { round: R, asked };
  const env = {
    press: joinPress({ asked }, R), pressed, refuse: (why) => { pressed.refused = why; }, thisJoin: null, givenUp: () => false, atEnd: [], reuse: null, back: null, HIDDEN_KEEP_MS: 0,
    kept0: null, seedTag: () => null,
    window: { ARENA_STAKE_WORDS: (_, said) => said, ARENA_ENTRY_ENDS: () => 0, ARENA_ASKED_STAKE_PROOF: async () => new Uint8Array(64) },
    named: { roundIdHex: R, nodes: ['http://seat-a'], round: { stakeMsat: BigInt(ROUND_SATS) * 1000n, entryCloseMs: Date.now() + 60000 } },
    player: { pubkey: new Uint8Array(32), order: 0 }, seed: new Uint8Array(32), random: (n) => new Uint8Array(n), claimKey: null, stake: dealt,
    stakeLock: { needed: 1, fields: { amountMsat: BigInt(ROUND_SATS) * 1000n } }, donation: { donationMsat: 0n }, pageFrontendPk: () => null,
    pays: true, roundWithId: { id: new Uint8Array(32), stakeMsat: BigInt(ROUND_SATS) * 1000n }, vault: () => null,
    pocketKept: async () => null, pocketProof: async (round, order, entry, proof) => proof, console: { log() {}, error() {} },
    ARENACLIENT: {
      signedOnce: (storage, who, ask, sign) => sign(),
      fromHex: (h) => Uint8Array.from(Buffer.from(h, 'hex')), toHex: (b) => Buffer.from(b).toString('hex'), askedEntryVerdict,
      entryChoice, marketForRound: () => null, savedLock: () => null, buildChosenEntry: (choice, round, opts) => { made.push(opts); return {}; }, fillEntry: () => ({}), roundEndMs: () => 0, pressToKeep: () => ({}), entryToSend: async (storage, who, { entry }) => entry, entryId: () => new Uint8Array(32).fill(7),
      submitPick: async ({ stakeLock }) => {
        sent.push(Number(stakeLock.fields.amountMsat / 1000n));
        stakeLock.onHeld(1); stakeLock.onCommitted('07'.repeat(32));
        return { ok: true, entryId: '07'.repeat(32), entries: [{ status: 201 }] };
      },
    },
  };
  await pageFunction(PAGE_URL, Object.keys(env), [start, build, locked], '})();', 'return (async () => {')(...Object.values(env));
  return { sent, made, dealt, answer: pressed.done };
}

test('wf1489 r110 entry-1: a stake that is not the round\'s own locks nothing', async () => {
  for (const asked of [1, ROUND_SATS - 1, ROUND_SATS + 1, 2 * ROUND_SATS, String(ROUND_SATS), undefined]) {
    const { sent, answer } = await askedStakeJoin(asked);
    assert.deepEqual(sent, [], `the player confirmed ${asked} sat and a stake of ${sent} sat went to the seats`);
    assert.equal(answer.ok, false);
  }
});

test('wf1489 r110 entry-1: the round\'s own stake goes to the seats once', async () => {
  const { sent, made, dealt, answer } = await askedStakeJoin(ROUND_SATS);
  assert.deepEqual(sent, [ROUND_SATS]);
  assert.equal(made[0].stake, dealt, 'the entry names the stake dealt for the round');
  assert.equal(answer.ok, true, answer.why);
});
