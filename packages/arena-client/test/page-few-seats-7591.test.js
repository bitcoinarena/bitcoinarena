// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7591, 2026-12-25: a device with an older page went straight to the lobby its login page had handed 3 nodes. The round's link named those and
// the node itself, 4 addresses; the stake needs 5 of the committee's 7. Refused twice, "too few of this round's nodes took your stake just now", and no
// seat had refused. The page's own step (moreSeatsBeforeStake) and the handout are run here as they are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageFunction } from './page-script.js';
import { moreSeatsForStake, SEATS_ASK_MS, SEATS_LISTED_PER_KEY } from '../src/bootstrap.js';
import { postHandout, handoutRefusalWords } from '../src/join.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const TEXT = readFileSync(PAGE, 'utf8');
const key = (n) => new Uint8Array(32).fill(n);
const hex = (n) => Buffer.from(key(n)).toString('hex');
const at = (n) => `https://seat${n}.example`;
const COMMITTEE = [1, 2, 3, 4, 5, 6, 7], KEPT = [at(1), at(2), at(3), at(4)];
const census = (names = COMMITTEE) => names.map((n) => ({ pubkey: key(n), advert: { endpoint: at(n) } }));
const answer = (body) => ({ ok: true, status: 200, headers: new Map(), text: async () => JSON.stringify(body), json: async () => body });
const listOf = (rows) => async () => answer({ node: hex(1), nodes: rows });
const silent = async () => { throw new TypeError('Failed to fetch'); };
const STAKE = { body: new Uint8Array([1]) };
const takes = async () => ({ ok: true, status: 201, headers: new Map() });
const lift = (head) => {
  const start = TEXT.indexOf(head);
  assert.ok(start > 0, `index.html has no ${head.trim()}`);
  return TEXT.slice(start, TEXT.indexOf('\n    }\n', start) + '\n    }\n'.length);
};

async function step({ nodes = KEPT, entries = census(), fetch = silent } = {}) {
  const said = [], tile = [];
  const join = { round: 'r', state: 'joining', loaded: false, stage: '', lockWait: null };
  const window = { ARENA_JOIN: join, ARENA_GIVEN_ROUND: 'r', ARENA_NODES: nodes };
  const ARENACLIENT = { moreSeatsForStake, sharesNeededFor: () => 5, checkedCensusFor: () => entries, localHostName: () => false };
  const run = pageFunction(PAGE, ['window', 'ARENACLIENT', 'location', 'fetch', 'console'], [lift('    async function moreSeatsBeforeStake(')], 'return moreSeatsBeforeStake;')(
    window, ARENACLIENT, { hostname: 'seat1.example' }, fetch, { log() {}, warn() {} });
  const named = { roundIdHex: 'r', nodes, round: {} };
  await run(named, COMMITTEE.map(key), (w) => { said.push(w); tile.push({ lockWait: join.lockWait, stage: join.stage }); });
  return { named, window, join, said, tile };
}

test('#7591 the kept list of 4 and the committee of 7: the handout to the 4 alone is refused, after the page\'s step it is taken', async () => {
  const before = await postHandout(STAKE, KEPT, { needed: 5, fetcher: takes });
  assert.equal(before.ok, false); assert.equal(before.accepted, 4); assert.deepEqual(before.refused, [], 'no seat had refused');
  const { named, window } = await step();
  assert.deepEqual(named.nodes, COMMITTEE.map(at), 'the four as they were, the committee\'s other three after them');
  assert.equal(window.ARENA_NODES, named.nodes);
  const after = await postHandout(STAKE, named.nodes, { needed: 5, fetcher: takes });
  assert.equal(after.ok, true); assert.equal(after.accepted, 7);
});

test('#7591 the tile says that nodes are asked, and no longer says it afterwards', async () => {
  const { said, tile, join } = await step();
  assert.deepEqual(said, ['Asking more game nodes of your round …']);
  assert.deepEqual(tile, [{ lockWait: said[0], stage: said[0] }]);
  assert.equal(join.lockWait, null); assert.equal(join.stage, '');
});

test('#7591 with enough addresses nothing is asked, said or changed', async () => {
  const five = COMMITTEE.slice(0, 5).map(at);
  let asked = 0;
  const { named, said } = await step({ nodes: five, fetch: async () => { asked += 1; return answer({}); } });
  assert.equal(named.nodes, five); assert.equal(asked, 0); assert.deepEqual(said, []);
});

test('#7591 the seats\' own lists add the committee\'s addresses the census does not name, and no others', async () => {
  const rows = [{ node: hex(5), endpoint: at(5) }, { node: hex(9), endpoint: at(9) }, { endpoint: at(8) },
    ...['a', 'b', 'c'].map((x) => ({ node: hex(6), endpoint: `https://${x}.seat6.example` }))];
  const asked = [];
  const fetch = async (u) => { asked.push(u); return listOf(rows)(); };
  const { named } = await step({ entries: null, fetch });
  assert.deepEqual(asked.sort(), KEPT.map((n) => n + '/bootstrap'));
  assert.deepEqual(named.nodes, [...KEPT, at(5), 'https://a.seat6.example', 'https://b.seat6.example']);
  assert.equal(SEATS_LISTED_PER_KEY, 2);
});

test('#7591 nothing learned: the list stays as it was, and the handout refuses as before', async () => {
  const { named, join } = await step({ entries: null });
  assert.equal(named.nodes, KEPT); assert.equal(join.lockWait, null);
});

test('#7591 a seat that never answers is waited for SEATS_ASK_MS on the clock handed in, and what came by then is used', async () => {
  const timers = [], cleared = [];
  let done = null;
  const asking = moreSeatsForStake({ nodes: KEPT, needed: 5, committee: COMMITTEE.map(key), census: census([1, 2, 3, 4, 5]),
    fetcher: () => new Promise(() => {}), setTimer: (f, ms) => { timers.push({ f, ms }); return 1; }, clearTimer: (t) => cleared.push(t) }).then((x) => { done = x; });
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  assert.equal(done, null, 'still asking'); assert.deepEqual(timers.map((t) => t.ms), [SEATS_ASK_MS]); assert.equal(SEATS_ASK_MS, 10000);
  timers[0].f(); await asking;
  assert.deepEqual(done.added, [at(5)]); assert.deepEqual(cleared, [1]);
});

test('#7591 the join takes the step once the committee is known, before the claim key, the handout and the lock', () => {
  const join = TEXT.slice(TEXT.indexOf('    async function joinNamedRound('));
  const order = ["joinStep('clientSettlementSignerNodes'", 'await moreSeatsBeforeStake(named, signerNodes.signerNodes', 'ARENACLIENT.awaitAttestedClaimKey(', 'ARENACLIENT.postHandout(', 'await ARENACLIENT.lockStake(']
    .map((x) => join.indexOf(x));
  assert.ok(order.every((x, i) => x > 0 && (i === 0 || x > order[i - 1])), order.join(' '));
});

// ENOUGH ADDRESSES, TOO FEW OF THE ROUND'S SEATS AMONG THEM: six addresses, three of them the committee's. The page's own lines from the handout to the lock are run.
const SIX = [at(1), at(2), at(3), at(11), at(12), at(13)];
async function order({ nodes = SIX, entries = census(), answerOf = null } = {}) {
  const posts = [], locks = [], said = [];
  const join = { round: 'r', state: 'joining', loaded: false, stage: '', lockWait: null };
  const window = { ARENA_JOIN: join, ARENA_GIVEN_ROUND: 'r', ARENA_NODES: nodes, ArenaText: { say: (el, w) => said.push({ w, locks: locks.length }) } };
  const seat = async (u) => { const i = Number(/seat(\d+)\./.exec(u)[1]); posts.push(i);
    const [status, why] = answerOf ? answerOf(i) : i <= 7 ? [201, ''] : [409, 'this node is not one of the signer nodes that handout was dealt to'];
    return new Response(why, { status }); };
  const ARENACLIENT = { moreSeatsForStake, handoutRefusalWords, sharesNeededFor: () => 5, bindsIdentity: () => false, checkedCensusFor: () => entries, localHostName: () => false,
    postHandout: (s, n, o) => postHandout(s, n, { ...o, fetcher: seat, verify: null }) };
  const more = pageFunction(PAGE, ['window', 'ARENACLIENT', 'location', 'fetch', 'console'], [lift('    async function moreSeatsBeforeStake(')], 'return moreSeatsBeforeStake;')(
    window, ARENACLIENT, { hostname: 'seat1.example' }, silent, { log() {}, warn() {} });
  const a = TEXT.indexOf('        putP = reuse ? '), b = TEXT.indexOf('        // AND A ROUND WHOSE STAKE GOES INTO A FEDERATION LOCK GETS ITS LOCK', a);
  assert.ok(a > 0 && b > a);
  const Async = Object.getPrototypeOf(async () => {}).constructor;
  const run = new Async('window', 'ARENACLIENT', 'named', 'stake', 'reuse', 'signerNodes', 'pickFor', 'joinStep', 'console', 'stageEl', 'moreSeatsBeforeStake', 'lock', `const pressed = {}, refuse = (why) => { window.ARENA_JOIN_REFUSED = why; }; const handedOut = {}; let putP;\n${TEXT.slice(a, b)}\nlock();\nreturn handedOut;`);
  const named = { roundIdHex: 'r', nodes, round: {} };
  const handedOut = await run(window, ARENACLIENT, named, STAKE, null, { signerNodes: COMMITTEE.map(key) }, () => null, (n, f) => f(), { log() {}, error() {} }, {}, more, () => locks.push(1));
  return { window, named, posts, locks, said, handedOut };
}

test('#7591 six addresses with three of the committee: refused once, the committee\'s other addresses are learned, the same stake goes through', async () => {
  const { window, named, posts, locks, said, handedOut } = await order();
  assert.deepEqual(said.map((x) => [x.w, x.locks]), [['Asking more game nodes of your round \u2026', 0]], 'said before anything is locked');
  assert.deepEqual(named.nodes, [...SIX, at(4), at(5), at(6), at(7)]);
  assert.equal(posts.length, SIX.length + named.nodes.length, 'the handout went out twice, the second time to the longer list');
  assert.equal(locks.length, 1); assert.equal(window.ARENA_JOIN_REFUSED, undefined);
  assert.deepEqual([...handedOut.posted.keys()], named.nodes, 'the entry follows the posts that counted');
});

test('#7591 nothing more to learn, or a seat that says why: one handout, refused as before, nothing locked', async () => {
  const known = await order({ entries: null });
  assert.equal(known.posts.length, SIX.length); assert.equal(known.locks.length, 0); assert.match(known.window.ARENA_JOIN_REFUSED, /^too few of this round's nodes/);
  const full = await order({ answerOf: () => [409, 'handout refused: that table is full'] });
  assert.equal(full.posts.length, SIX.length); assert.equal(full.locks.length, 0); assert.deepEqual(full.said, []); assert.match(full.window.ARENA_JOIN_REFUSED, /last seat/);
});
