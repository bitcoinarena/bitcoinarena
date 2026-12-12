// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4680 (from wf1489 a20 d1-collusion-donate-1): a contributor's signed ContributionLeave is kept only by the seat it was POSTed to
// (server.js POST /contribution-end -> contributionBook.addEnd, never forwarded or pulled), and per seat "the first of each kind stands".
// So the contributor (a recipient of the protocol developers' set) chooses which seats hold which leave height, and with two
// colluding seats the round's seats name no majority share: contributionSharesAgreed refuses, and every paid join of the network
// (every round whose network set carries the agreement) is refused at the page. Safe behaviour: every honest seat answers the same share.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { MILESTONES, contributionAgreementId } from '../../arena-protocol/src/contribution.js';
import { createContributionBook, CONTRIBUTION_LAG_BLOCKS } from '../src/contribution-book.js';
import { contributionSharesAgreed } from '../../arena-client/src/donation-pay.js';

const k = (s, i) => taggedHash(`TEST/${s}`, Uint8Array.of(i >> 8, i & 255));
const SITE = Uint8Array.of(0x03, ...k('site', 1));
const START = 1000;
const agreement = { recipientPk: Uint8Array.of(0x02, ...k('rk', 1)), siteKeys: [SITE], startHeight: START, base: { targetBps: 0, cliffBlocks: 0, days: 1 },
  tranches: MILESTONES.map((milestone) => ({ bps: 250, milestone, windowBlocks: 12960, expiresHeight: START + 157680 })), attributionFloorBps: 3000, tailBlocks: 52560 };
const rounds = Array.from({ length: 1000 }, (_, i) => ({ roundId: toHex(k('round', i)), gameId: 'ab'.repeat(32), startMs: 1n, void: false,
  entries: [{ player: toHex(k('id', i)), roundKey: toHex(k('rkey', i)), stakeMsat: 100000n, payoutMsat: 0n, outcome: 'FAILED', score: 0, name: null, frontendPk: toHex(SITE) }] }));
const merged = (list) => ({ ok: true, rounds: list, evidence: list.map((r) => ({ roundId: r.roundId, contract: `c:${r.roundId}` })) });
const heightOf = (c) => START + rounds.findIndex((r) => `c:${r.roundId}` === c);
const R = toHex(agreement.recipientPk);
const NODES = ['http://s1', 'http://s2', 'http://s3', 'http://s4', 'http://s5', 'http://s6', 'http://s7'];

async function sevenSeats() {
  const seats = [];
  for (let i = 0; i < 7; i++) { const b = createContributionBook({ db: new DatabaseSync(':memory:'), accountsFor: async () => merged(rounds), heightOf }); await b.refresh({}); seats.push(b); }
  return seats;
}

// the pull (server.js pullContributionEnds) hands every peer's GET /contribution-end list through the same door; modelled here
const exchange = (seats, notBelow = null) => { for (const from of seats) for (const e of from.ends()) for (const to of seats) to.addEnd(e.kind, { agreementId: fromHexStr(e.agreement_id), atHeight: e.at_height }, e.hex, { notBelow }); };
const fromHexStr = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));

test('a contributor\'s leave posted to two honest seats, plus two colluding seats, leaves the round with no agreed share: every paid join refused', async () => {
  const seats = await sevenSeats();
  const H = START + 999 + CONTRIBUTION_LAG_BLOCKS + 10;   // a round's census height: T1 vested, 250 bps
  const id = contributionAgreementId(agreement);
  // the contributor signs a leave dated before his T1 milestone and POSTs it to honest seats s1 and s2 only; the door's tip is H, so a leave
  // dated more than the lag below it is refused
  const notBelow = H - CONTRIBUTION_LAG_BLOCKS;
  for (const s of [seats[0], seats[1]]) assert.equal(s.addEnd('leave', { agreementId: id, atHeight: START + 500 }, 'leave-hex', { notBelow }).ok, false, 'a backdated leave is refused');
  exchange(seats.slice(0, 5), notBelow);
  const honest = [0, 1, 2, 3, 4].map((i) => seats[i].shareAt(agreement, H, 'testnet4').shareBps);
  console.log('  MEASURED honest seats\' shares:', JSON.stringify(honest));
  // s6 and s7 collude: any other value
  const byNode = { 'http://s1': honest[0], 'http://s2': honest[1], 'http://s3': honest[2], 'http://s4': honest[3], 'http://s5': honest[4], 'http://s6': 9999, 'http://s7': 9999 };
  const fetcher = async (url) => ({ status: 200, json: async () => ({ shares: [{ recipient: R, shareBps: byNode[url.split('/contribution-shares')[0]] }] }), text: async () => '' });
  const agreed = await contributionSharesAgreed({ rid: 'ab'.repeat(32), nodes: NODES, fetcher, recipients: [R] });
  console.log('  MEASURED page:', JSON.stringify({ ok: agreed.ok, why: agreed.why || null }));
  assert.equal(new Set(honest).size, 1, 'every honest seat answers the same contribution share for one round');
  assert.equal(agreed.ok, true, `five honest seats outvote two: ${agreed.why}`);
});

test('kanban #4680: different timely leaves posted to different seats: after the exchange every seat holds the earliest, whatever the order', async () => {
  const seats = await sevenSeats();
  const id = contributionAgreementId(agreement);
  const T = START + 999 + CONTRIBUTION_LAG_BLOCKS + 10, notBelow = T - CONTRIBUTION_LAG_BLOCKS;
  seats[0].addEnd('leave', { agreementId: id, atHeight: T + 40 }, 'cc', { notBelow });
  seats[1].addEnd('leave', { agreementId: id, atHeight: T + 20 }, 'dd', { notBelow });
  seats[2].addEnd('leave', { agreementId: id, atHeight: T + 20 }, 'bb', { notBelow });
  exchange(seats.slice(0, 5).reverse(), notBelow);
  const held = seats.slice(0, 5).map((s) => JSON.stringify(s.ends()));
  assert.equal(new Set(held).size, 1, 'every seat holds the same end');
  assert.equal(seats[3].endsOf(toHex(id)).leftAt, T + 20);
  assert.equal(seats[3].ends()[0].hex, 'bb', 'ties by the smaller hex');
  const shares = seats.slice(0, 5).map((s) => s.shareAt(agreement, T + 30, 'testnet4').state);
  assert.equal(new Set(shares).size, 1);
});
