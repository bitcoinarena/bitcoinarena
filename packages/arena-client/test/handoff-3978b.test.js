// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE RULING ON THE HANDOFF'S SIX QUESTIONS (kanban #3978, card comment 12083; (1), the same-origin frame for rounds below 40, stays as built):
// (3) a "looking" handoff (entry null) and the stake request that makes the entry on the page, the order request, the player's allowance;
// (4) the day round's hoster rank; (5) the notice's exact times; (6) the handoff only in the fragment.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {
  handoffRankKey, handoffHosters, handoffMake, handoffEncode, handoffDecode, handoffCheck, handoffRemember, handoffRecordOf, handoffNoticeTimes,
  confirmCheck, confirmWords, confirmOrderMost, confirmCostSats, confirmAllowanceSet, confirmAllowanceOf, confirmAllowanceCovers, confirmAllowanceSpend,
  CONFIRM_ALLOWANCE_KEY, HANDOFF_NOTICE_MS, HANDOFF_AUTO_MS, HANDOFF_AUTO_RUNNING_MS,
} from '../src/handoff.js';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';

const RID = 'ab'.repeat(32), EID = 'cd'.repeat(32), GAME = 'ef'.repeat(32), PUB = '5a'.repeat(32);
const memStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const base = { roundId: RID, gameId: GAME, clientHash: '11'.repeat(32), sessionKeyPkcs8: '30'.repeat(48), committee: [{ node: '22'.repeat(32), endpoint: 'https://n2.example' }],
  name: 'p', hoster: { node: '22'.repeat(32), rank: 1 }, expiresMs: 4102444800000, back: 'https://arena-verify.github.io/verify.html' };

test('#3978b (3) a looking handoff carries the session key and no entry; a malformed entry is never read as looking', () => {
  const h = handoffMake({ ...base, entryId: null });
  assert.equal(h.entry, null);
  assert.equal(handoffCheck(h).ok, true);
  const back = handoffDecode(handoffEncode(h), { nowMs: 1 });
  assert.equal(back.ok, true); assert.equal(back.handoff.entry, null); assert.equal(back.handoff.session, '30'.repeat(48));
  assert.equal(handoffMake({ ...base, entryId: EID }).entry, EID);
  assert.throws(() => handoffMake({ ...base, entryId: 'zz' }), /entry is malformed/);
  assert.equal(handoffCheck({ ...h, entry: 'x' }).ok, false);
  // the record keeps the session's public key for the stake request, never the secret
  const s = memStore();
  handoffRemember(s, { round: RID, game: GAME, entry: null, session: PUB, sent: [], expires: 2 });
  assert.equal(handoffRecordOf(s, RID).session, PUB);
  assert.throws(() => handoffRemember(s, { round: RID, session: '30'.repeat(48) }), /public key/);
});

test('#3978b (3) the stake request: for a looking round, its game, the session key handed over (its choice: #3978c, ruling 12093)', () => {
  const opener = {};
  const record = { round: RID, game: GAME, entry: null, session: PUB, sent: [{ node: '22'.repeat(32), origin: 'https://n2.example', rank: 1 }], expires: 5000 };
  const req = { type: 'arena-confirm-request', v: 1, id: 's1', round: RID, kind: 'stake', game: GAME, stake: 2500, session: PUB, commit: 'AB'.repeat(32) };
  const ev = (data) => ({ data, origin: 'https://n2.example', source: opener });
  const ok = confirmCheck({ event: ev(req), opener, record, round: RID, nowMs: 1 });
  assert.equal(ok.ok, true, ok.why);
  assert.deepEqual(ok.request, { id: 's1', kind: 'stake', round: RID, game: GAME, stake: 2500, session: PUB, commit: 'ab'.repeat(32) });
  const why = (over, rec = record) => confirmCheck({ event: ev({ ...req, ...over }), opener, record: rec, round: RID, nowMs: 1 }).why;
  assert.match(why({ session: '5b'.repeat(32) }), /not the session key this page handed over/);
  assert.match(why({ game: '12'.repeat(32) }), /not the game of this round/);
  assert.match(why({}, { ...record, entry: EID }), /already made/);
  assert.match(why({ allowance: 100000 }), /carries no allowance/, 'a game never asks for an allowance');
  assert.equal(confirmWords(ok.request, { title: 'Rock Paper Scissors' }),
    `Rock Paper Scissors asks to enter round ${RID.slice(0, 8)} with a stake of 2,500 sat from your wallet.\nYour choice was made in the game and is not shown here.`);
  assert.equal(confirmCostSats(ok.request), 2500);
});

test('#3978b (3) the order request: side, price, size, expiry - shown with the most that can be lost', () => {
  const opener = {};
  const record = { round: RID, game: GAME, entry: EID, sent: [{ node: '22'.repeat(32), origin: 'https://n2.example', rank: 1 }], expires: 5000 };
  const req = { type: 'arena-confirm-request', v: 1, id: 'o1', round: RID, kind: 'order', side: 0, price: 74000, size: 10, expiry: Date.UTC(2026, 10, 29, 12, 0) };
  const ok = confirmCheck({ event: { data: req, origin: 'https://n2.example', source: opener }, opener, record, round: RID, nowMs: 1 });
  assert.equal(ok.ok, true, ok.why);
  for (const [k, v] of [['side', 2], ['price', 0], ['price', 100000], ['size', 0], ['expiry', -1]]) {
    assert.match(confirmCheck({ event: { data: { ...req, [k]: v }, origin: 'https://n2.example', source: opener }, opener, record, round: RID, nowMs: 1 }).why, new RegExp(k));
  }
  // 10 shares at 0.74: 7.4 sat, 1 % fee on it: 7.474 sat, so at most 8 sat
  assert.equal(confirmOrderMost({ size: 10, price: 74000 }), 8);
  assert.equal(confirmOrderMost({ size: 1000, price: 50000, feeBps: 0 }), 500);
  assert.equal(confirmOrderMost({ size: 1000, price: 50000, feeBps: 200 }), 511);   // kanban #4767: grossed up, 500 / 0.98
  assert.equal(confirmWords(ok.request, { title: 'Bitcoin Up or Down', outcomes: ['Up', 'Down'] }),
    `Bitcoin Up or Down asks to place an order in round ${RID.slice(0, 8)}: buy Up, 10 shares at a price of at most 0.74, until 2026-11-29 12:00 UTC.\nThe most you can lose: 8 sat.`);
});

test('#3978b (3) the allowance: set by the player only, covers stake and order requests up to its amount, counts each act, never a top-up', () => {
  const s = memStore();
  assert.equal(confirmAllowanceOf(s, RID), null, 'default none');
  const order = { kind: 'order', side: 1, price: 50000, size: 100, expiry: 0 };   // 50 sat + 1 % = 51 sat at most
  assert.equal(confirmAllowanceCovers(confirmAllowanceOf(s, RID), order), false);
  confirmAllowanceSet(s, { round: RID, sats: 120, expires: 10000 });
  const a = confirmAllowanceOf(s, RID, { nowMs: 1 });
  assert.deepEqual({ sats: a.sats, spent: a.spent }, { sats: 120, spent: 0 });
  assert.equal(confirmAllowanceCovers(a, order), true);
  assert.equal(confirmAllowanceCovers(a, { kind: 'topup', sats: 1 }), false, 'a top-up is always asked');
  confirmAllowanceSpend(s, RID, { kind: 'order', sats: 51, ok: true, atMs: 5, id: 'o1' });
  confirmAllowanceSpend(s, RID, { kind: 'order', sats: 51, ok: true, atMs: 6, id: 'o2' });
  const b = confirmAllowanceOf(s, RID, { nowMs: 1 });
  assert.equal(b.spent, 102); assert.equal(b.acts.length, 2);
  assert.equal(confirmAllowanceCovers(b, order), false, '18 sat left: the next one is asked');
  assert.equal(confirmAllowanceCovers(b, { kind: 'stake', stake: 18, roundStakeSats: 18 }), true);
  assert.equal(confirmAllowanceCovers(b, { kind: 'stake', stake: 18 }), false, 'kanban #4511: a stake the page did not check against the round is asked');
  confirmAllowanceSpend(s, RID, { kind: 'stake', sats: 18, ok: false, atMs: 7, id: 's1' });
  assert.equal(confirmAllowanceOf(s, RID, { nowMs: 1 }).spent, 102, 'an act not done costs nothing');
  assert.equal(confirmAllowanceOf(s, RID, { nowMs: 20000 }), null, 'it ends with its round');
  confirmAllowanceSet(s, { round: RID, sats: 0 });
  assert.equal(confirmAllowanceOf(s, RID, { nowMs: 1 }), null, '0 takes it back');
  assert.ok(!JSON.stringify(JSON.parse(s.getItem(CONFIRM_ALLOWANCE_KEY) || '[]')).includes(RID));
  assert.throws(() => confirmAllowanceSet(s, { round: RID, sats: -1 }), /whole number/);
});

test('#3978b (4) a day round ranks its hosters per entry: taggedHash("ARENA/v1/Hoster", round_id || entry_id || node_pubkey)', () => {
  const node = '33'.repeat(32);
  const want = toHex(taggedHash('ARENA/v1/Hoster', fromHex(RID + EID + node)));
  assert.equal(handoffRankKey(RID, node, EID), want);
  assert.equal(handoffRankKey(RID, node), toHex(taggedHash('ARENA/v1/Hoster', fromHex(RID + node))), 'a round of its own: as before');
  assert.throws(() => handoffRankKey(RID, node, 'x'), /entry id/);
  const committee = Array.from({ length: 7 }, (_, i) => ({ node: String(i + 1).repeat(64), endpoint: `https://n${i}.example` }));
  const day = handoffHosters({ roundId: RID, committee, dayEntryId: EID }).map((r) => r.node);
  const sorted = [...committee.map((c) => c.node)].sort((a, b) => (handoffRankKey(RID, a, EID) < handoffRankKey(RID, b, EID) ? -1 : 1));
  assert.deepEqual(day, sorted);
});

test('#3978b (5) the notice: Go now from 2 s, by itself at 5 s, at 2 s when the round already runs', () => {
  assert.deepEqual(handoffNoticeTimes(), { goNowMs: 2000, autoMs: 5000 });
  assert.deepEqual(handoffNoticeTimes({ running: true }), { goNowMs: 2000, autoMs: 2000 });
  assert.deepEqual([HANDOFF_NOTICE_MS, HANDOFF_AUTO_MS, HANDOFF_AUTO_RUNNING_MS], [2000, 5000, 2000]);
});

test('#3978b the page: the notice\'s times, the running flag, a looking handoff, the allowance and the stake/order acts are wired', async () => {
  const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  assert.match(html, /const times = C\.handoffNoticeTimes\(\{ running: !!o\.running \}\);/);
  assert.match(html, /if \(t >= Math\.max\(ms, autoMs\)\) finish\(true\);/);
  assert.doesNotMatch(html, /const AUTO_MS = 3000;/);
  assert.match(html, /window\.ARENA_HOSTED_LOOK = async \(roundIdHex, round\) => \{/);
  assert.match(html, /entryIdHex: null, gameId: ARENACLIENT\.toHex\(round\.gameId\)/);
  assert.match(html, /session: o\.sessionPubHex \|\| null/);
  assert.match(html, /if \(C\.confirmAllowanceCovers\(C\.confirmAllowanceOf\(store\(\), rid\), req, \{ feeBps \}\)\) \{/);
  assert.match(html, /stake: \(req, rec\) => \{[^\n]*confirmJoin\(req\.round/);
  // kanban #6086: the order takes its number and its round's close first, then the same confirmed join
  assert.match(html, /\n      order: \(req, rec\) => \{ let mine = null, [^\n]*\n[^\n]*\n        return confirmJoin\(req\.round, \(retry\) => \{/);
  // the stake and order acts, run: each joins the round with what the player confirmed, and answers with the entry made
  const from = html.indexOf('    // A TOP-UP ASKED FROM A HOSTED ROUND'), to = html.indexOf('    function openMoney(', from);
  assert.ok(from > 0 && to > from, 'the page has its confirmation acts');
  const joined = [], made = 'cd'.repeat(32); let asked = null;
  const w = { console: { log() {}, warn() {} }, sessionStorage: { getItem: () => null, setItem() {} }, location: { pathname: '/', search: '' },
    history: { state: null, replaceState() {} }, URLSearchParams, Date, Promise, setTimeout, clearTimeout, setInterval, clearInterval,
    ARENACLIENT: { lobbyStakeSats: () => 2500, confirmOrderMost }, openMoney: async () => ({ ok: true }), showTheLobbyIfOneWasNamed: async () => true,
    ARENA_LOBBY_ROWS: [{ id: RID, joinable: true, stakeSats: 2500 }],
    ARENA_LOBBY_ACT: { join: (id) => {
      joined.push(id); asked = w.ARENA_STAKE_ASKED || asked;
      w.ARENA_STAKE_DONE = w.ARENA_STAKE_ASKED && { round: id, ok: true, entry: made };
      if (w.ARENA_PICK_CHOSEN) w.ARENA_PICKED = { round: id, entryIdHex: made, orderIndex: w.ARENA_PICK_CHOSEN.orderIndex };
      return true;
    } } };
  w.window = w;
  vm.createContext(w);
  vm.runInContext(html.slice(from, to), w);
  const stake = await w.ARENA_CONFIRM_ACTS.stake({ kind: 'stake', round: RID, stake: 2500, session: PUB, commit: 'ab'.repeat(32) }, { round: RID, game: GAME, index: 3 });
  assert.equal(stake.result?.entry, made, stake.why);
  assert.deepEqual([asked.round, asked.session, asked.index, asked.commit, asked.stakeSats], [RID, PUB, 3, 'ab'.repeat(32), 2500], 'the join gets the stake as asked');
  assert.equal(w.ARENA_STAKE_ASKED, null, 'and the next PLAY does not take it up again (kanban #7803)');
  const order = await w.ARENA_CONFIRM_ACTS.order({ kind: 'order', round: RID, side: 1, price: 74000, size: 10, expiry: 0 }, { round: RID, game: GAME });
  assert.equal(order.result?.entry, made, order.why);
  const chosen = w.ARENA_PICK_CHOSEN;
  assert.deepEqual([chosen.round, chosen.pick, chosen.confirmed, chosen.limitPrice, chosen.gameId, chosen.stakeMsat], [RID, 1, true, 74000, GAME, '8000'], 'the join gets the order as confirmed');
  assert.deepEqual(joined, [RID, RID]);
  assert.doesNotMatch(html, /askedStake\.fields/, 'ruling 12093: no fields travel');
  // (6) the handoff goes in the fragment only: the page logs the hoster, never the address it navigates to
  const handoff = html.slice(html.indexOf('window.ARENA_HANDOFF = async (o) => {'), html.indexOf('// THE WAY BACK (§25B.4)'));
  // the navigation goes through goHosted (kanban #4406): the url as before, or in the login page's frame the handoff to the page, which navigates
  assert.match(handoff, /goHosted\(url, pick\.hoster\.origin, h\);/);
  // kanban #5121 (owner ruling #5128 "Spiel wird in die Lobby eingebettet"): else the play page in this tab's frame, or the url as before when it is switched off
  assert.match(html, /const goHosted = \(url, hoster, h\) => \{ const leave = [^\n]*\n\s+if \(window\.ARENA_FRAME\) leave\(\(\) => window\.ARENA_FRAME\.openRound\(hoster, h\)\);\s+else if \(C\.frameSpeaks\(\{ off: window\.ARENA_PLAY_FRAME === false, game: gameOfHandoff\(h\) \}\)\) playFrame\(url, hoster, h\); else leave\(\(\) => location\.assign\(url\)\); \};/);
  assert.doesNotMatch(handoff, /console\.[a-z]+\([^;]*\burl\b/, 'no log line carries the handoff address');
});
