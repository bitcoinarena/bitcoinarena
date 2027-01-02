// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6120: a Rock Paper Scissors move staked in pocket mode is opened by a lobby reopened after its tab was closed. The tab's own seed ends with the tab, so the
// round's session key comes from the wallet frame - bound to the node whose page asks, and never the seed. The page's own code (index.html), the real frame and lobby
// parts, and the stand-in seats of kanban #6083.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as H from '../src/handoff.js';
import * as K from '../src/kept-move.js';
import * as POCKET from '../../arena-protocol/src/pocket.js';
import { forgetRounds, tabSeed, roundPays } from '../src/join.js';
import { walletFrameServer, walletFrameClient, WALLET_FRAME_PROTO, WALLET_FRAME_KEY, WALLET_LOGIN_KEY } from '../src/wallet-frame.js';
import { startPocketLobby, keepPocketSeed, pocketMode } from '../src/pocket-lobby.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { rpsTable } from './rps-table-6083.js';
import { pageFunction } from './page-script.js';

const PAGE_URL = new URL('../../../src/arena-ui/index.html', import.meta.url), PAGE = readFileSync(PAGE_URL, 'utf8');
const part = (from, to) => { const a = PAGE.indexOf(from), b = PAGE.indexOf(to, a); assert.ok(a > 0 && b > a, from); return PAGE.slice(a, b); };
const store = (o = {}) => { const m = new Map(Object.entries(o)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const TRUSTED = 'https://arena-verify.github.io', SEAT1 = 'https://seat1.example', SEAT2 = 'https://seat2.example', PLAYER = new Uint8Array(32).fill(9);
const NODES = [{ node: '01'.repeat(32), endpoint: SEAT1 }, { node: '02'.repeat(32), endpoint: SEAT2 }];
const until = async (f, ms, what) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error(`${what} not within ${ms} ms`); await new Promise((ok) => setTimeout(ok, 20)); } };
const nodeStorage = () => store({ [WALLET_FRAME_KEY]: `${TRUSTED}/wallet.html`, [WALLET_LOGIN_KEY]: `${TRUSTED}/verify.html` });

// the wallet frame inside the page of `origin`, its keys as wallet-page.js makes them
const frameAt = (origin, { seed = PLAYER } = {}) => walletFrameServer({ nodes: NODES, parentOrigin: origin, wallet: { balanceMsat: async () => '0' }, verify: () => false, committeeOf: async () => ({ ok: false }),
  identity: { pubkey: schnorr.getPublicKey(seed), sign: (d) => schnorr.sign(d, seed) },
  keys: { roundKey: () => ({ pubkey: schnorr.getPublicKey(seed) }), sessionSecret: (hoster, rid, i, d) => POCKET.pocketSessionSecret(seed, hoster, rid, i, d) } });
const ask = (server, origin, args, name = 'pocket.session') => server.handle({ proto: WALLET_FRAME_PROTO, id: 'x', ask: name, args }, origin);

// ONE TAB of the lobby at SEAT1: its tab storage, the wallet frame connected after `connectMs`, and the page's own code
function tab({ local, session = store(), t = null, connectMs = 20, needsTap = false, answers = (r) => r } = {}) {
  keepPocketSeed(session);
  const server = frameAt(SEAT1), state = { paired: false, needsTap }; let on = null, paired;
  const ready = new Promise((r) => { paired = r; }), connect = () => { state.paired = true; paired({ ...state }); };
  if (connectMs !== null) setTimeout(connect, connectMs);
  const win = { postMessage: (m) => { server.handle(m, SEAT1).then((r) => on({ source: win, origin: TRUSTED, data: answers(r, m) })); } };
  const client = walletFrameClient(win, `${TRUSTED}/verify.html`, { listen: (f) => { on = f; }, ms: 500 });
  const pocket = startPocketLobby({ win: {}, doc: {}, session, local, mount: () => ({ client, state, ready }) }); pocket.stop();
  const w = { crypto: webcrypto, atob, TextEncoder, Uint8Array, DataView, Number, String, Object, Promise, Date, Set, Map, Math, Array, URLSearchParams, setTimeout, setInterval, clearInterval,
    console: { log() {}, warn: (x) => said.push(x), error: (x) => said.push(x) }, sessionStorage: session, location: new URL(`${SEAT1}/index.html`), fetch: t && t.fetch, verify: t && t.verify,
    C: { ...H, ...K }, tab: () => session, store: () => local, ARENA_POCKET: pocket, document: { createElement: () => ({}), addEventListener() {} }, goHosted() {},
    ARENACLIENT: { fromHex, toHex, tabSeed, roundPays, handoffSessionSecret: H.handoffSessionSecret, handoffSessionPkcs8: H.handoffSessionPkcs8 } }, said = [];
  w.window = w; vm.createContext(w);
  vm.runInContext(part('    window.ARENA_ENTRY_PROOF = async function entryProof', '    async function joinTheRoundIfOneWasNamed'), w);
  vm.runInContext(`(() => { let offered = null;\n${part('      const waitOwned = new Map()', '      // THE TAB WAS CLOSED WHILE HE WA')}${part('      const openingMoves = new Map();', '      // THE WAY BACK (§25B.4)')}})();`, w);
  return { w, session, connect, said, pocket };
}
// a paid move staked from the first tab: the record the page keeps of it (index.html ARENA_HANDOFF) carries the public half only
async function staked(local, first) {
  let key = null;
  const t = await rpsTable({ closeInMs: 1500, sessionOf: async (round) => { await first.pocket.ready?.(); key = await first.w.ARENA_HOSTED_SESSION_KEY(round, 0, 0); return key.pkcs8Hex; } });
  H.handoffRemember(local, { round: t.handoff.round, game: t.handoff.game, entry: t.mine, session: key.pubHex, name: 'p', drawn: t.handoff.committee.map((c) => c.node), threshold: 5, index: 0, clients: [t.handoff.client],
    hosters: t.handoff.committee.map((c, i) => ({ ...c, origin: c.endpoint, rank: i + 1 })), sent: [{ node: t.handoff.hoster, origin: SEAT1, rank: 1, atMs: Date.now() }], expires: t.handoff.expires, stake: 100 });
  return { t, key };
}

for (const [name, connectMs] of [['connected at once', 20], ['connected only after a while', 700]]) test(`#6120 the tab closed after the stake: a new tab from the login page opens the move itself (wallet ${name})`, async () => {
  forgetRounds(); const local = nodeStorage(), first = tab({ local }); await new Promise((ok) => setTimeout(ok, 50));
  const { t, key } = await staked(local, first);
  const next = tab({ local, t, connectMs });   // the first tab is gone: its storage, its seed and its handoff with it
  assert.notEqual(next.session.getItem('arena.player.seed'), first.session.getItem('arena.player.seed'));
  await next.w.ARENA_HOSTED_MOVE_ON();
  assert.deepEqual([next.w.ARENA_HANDOFF_LEFT && next.w.ARENA_HANDOFF_LEFT.round, next.said], [t.handoff.round, []], 'the round is found and its session key made again');
  await until(() => t.revealed.size === 7, 11000, 'the move at every seat'); t.close();
  assert.ok([...t.revealed.values()].every((r) => r.move === t.move && r.proofOk), 'the player\'s own move, signed by the entry\'s session key');
  assert.equal(new Set(t.bodies.map((b) => b.body)).size, 1, 'one move, one signature');
  assert.equal((await next.w.ARENA_HOSTED_SESSION_KEY(t.handoff.round, 0, 0)).pubHex, key.pubHex);
  assert.ok(!JSON.stringify([local.getItem(H.HANDOFF_STORE_KEY), t.sent]).includes(key.pkcs8Hex.slice(32)), 'the key is kept nowhere and sent nowhere');
});

// kanban #6550: TWO ROUNDS WITH A HIDDEN MOVE. Only the newest record's key was made again; the older move stayed hidden, and its stake was lost
const both = async () => { forgetRounds(); const local = nodeStorage(), first = tab({ local }); await new Promise((ok) => setTimeout(ok, 50)); const old = await staked(local, first), now = await staked(local, first), ofOld = new RegExp(`${old.t.handoff.round}|${old.t.mine}|${old.t.opp}`);
  return { local, old: old.t, now: now.t, key: now.key, t: { fetch: (u, o) => (ofOld.test(`${u}${(o && o.body) || ''}`) ? old.t : now.t).fetch(u, o), verify: now.t.verify }, end: () => { old.t.close(); now.t.close(); } }; };
const opened = (x) => x.revealed.size === 7 && [...x.revealed.values()].every((r) => r.move === x.move && r.proofOk) && new Set(x.bodies.map((b) => b.body)).size === 1;
test('#6550 the tab closed with both out: a new tab opens both, each once', async () => {
  const s = await both(), next = tab({ local: s.local, t: s.t, connectMs: 20 }); await next.w.ARENA_HOSTED_MOVE_ON(); try { await until(() => opened(s.now) && opened(s.old), 11000, 'both moves at every seat'); } finally { s.end(); } assert.deepEqual(next.said, []);
});
test('#6550 the newer round is this tab\'s own and it is reloaded: the older one of the closed tab is opened too', async () => {
  const s = await both(), session = store(); H.handoffPendingKeep(session, { ...s.now.handoff, session: s.key.pkcs8Hex }, { clients: [s.now.handoff.client], threshold: 5 }); const next = tab({ local: s.local, session, t: s.t, connectMs: 20 });
  await next.w.ARENA_HOSTED_MOVE_ON(); try { await until(() => opened(s.now) && opened(s.old), 11000, 'both moves at every seat'); } finally { s.end(); }
});
test('#6550 the newest record is another wallet\'s of this browser: this wallet\'s move is opened all the same, the other one left alone', async () => {
  const s = await both(); H.handoffRemember(s.local, { ...H.handoffRecordOf(s.local, s.now.handoff.round), session: 'ab'.repeat(32) }); const next = tab({ local: s.local, t: s.t, connectMs: 20 });
  await next.w.ARENA_HOSTED_MOVE_ON(); try { await until(() => opened(s.old), 11000, 'this wallet\'s move'); } finally { s.end(); } assert.equal(s.now.bodies.length, 0); assert.ok(!H.handoffRecordOf(s.local, s.now.handoff.round).returned, 'the other wallet still finds its round');
});
test('#6550 a round of a game that hides no choice is not looked at, nor is one without an entry', async () => {
  const s = await both(); H.handoffRemember(s.local, { ...H.handoffRecordOf(s.local, s.old.handoff.round), entry: null }); const next = tab({ local: s.local, t: s.t, connectMs: 20 }); next.w.ARENA_GAMES_FULL = [{ id: s.now.handoff.game, manifest: { resultType: 1 } }]; H.handoffRemember(s.local, { ...H.handoffRecordOf(s.local, s.now.handoff.round), session: 'ab'.repeat(32) });
  await next.w.ARENA_HOSTED_MOVE_ON(); await new Promise((ok) => setTimeout(ok, 1500)); s.end(); assert.deepEqual([s.old.bodies.length, s.now.bodies.length], [0, 0]); assert.ok(!H.handoffRecordOf(s.local, s.old.handoff.round).returned);
});
test('#7940 the pocket of a closed tab taken back for its round: that one is tried beside this tab\'s newer round, whatever its game is and before its entry has a name', async () => {
  for (const took of [true, false]) {
    const s = await both(), session = store(), asked = [], old = s.old.handoff.round; H.handoffPendingKeep(session, { ...s.now.handoff, session: s.key.pkcs8Hex }, { clients: [s.now.handoff.client], threshold: 5 }); H.handoffRemember(s.local, { ...H.handoffRecordOf(s.local, old), entry: null });
    if (took) session.setItem('arena.seed.tookback', 'ab'.repeat(8) + ':' + old); const next = tab({ local: s.local, session, t: s.t, connectMs: 20 }); next.w.ARENA_GAMES_FULL = [{ id: s.now.handoff.game, manifest: { resultType: 1 } }]; next.w.ARENA_STAKES_ON = (id) => { asked.push(id); return Promise.resolve(true); };
    try { await next.w.ARENA_HOSTED_MOVE_ON(); await until(() => asked.includes(s.now.handoff.round) && (!took || asked.includes(old)), 3000, 'the rounds are tried'); } finally { s.end(); } assert.equal(asked.includes(old), took);
  }
});
test('#6120 the node\'s address opened again without the login page: the kept seed is still a pocket\'s, so the lobby finds the wallet frame', () => {
  const src = part('function arenaSeedKeeper(', '\n    try {\n      window.ARENA_SEED_KEEPER'), Keeper = pageFunction(PAGE_URL, [], src, '; return arenaSeedKeeper;')();
  const local = nodeStorage(), open = (T) => { let left; Keeper({ L: local, T, now: () => 1, every() {}, on: (n, f) => { left = f; }, random: () => 't' }); return left; };
  const a = store(), player = '0a'.repeat(32); keepPocketSeed(a); open(a)();   // the tab closed
  // its row names the player, who is noted as signed in (kanban #8379: one that names nobody is not taken)
  local.setItem('arena.seeds', JSON.stringify(JSON.parse(local.getItem('arena.seeds')).map((x) => ({ ...x, player })))); local.setItem('arena.pocket.player', player);
  const b = store(); open(b);
  assert.equal(b.getItem('arena.player.seed'), a.getItem('arena.player.seed'));
  assert.equal(pocketMode({ session: b, local }), true, 'an ordinary lobby on a pocket\'s seed never asks the frame');
});

test('#6120 the frame hands a page only its own node\'s key of that round: no other origin, no other node, no ordinary lobby\'s key, never the seed', async () => {
  const R = 'ab'.repeat(32), one = frameAt(SEAT1), got = await ask(one, SEAT1, { round: R, index: 0, draw: 0 });
  assert.equal(got.ok, true, got.why); assert.match(got.secret, /^[0-9a-f]{64}$/); assert.deepEqual(Object.keys(got).sort(), ['id', 'ok', 'proto', 'round', 'secret']);
  assert.equal((await ask(frameAt(SEAT1), SEAT1, { round: R })).secret, got.secret, 'the same after the frame was loaded again');
  assert.equal(await ask(one, SEAT2, { round: R }), null, 'another origin is not answered');
  assert.equal((await ask(frameAt('https://stranger.example'), 'https://stranger.example', { round: R })).ok, false, 'a page at no verified node');
  const others = [(await ask(frameAt(SEAT2), SEAT2, { round: R })).secret, toHex(H.handoffSessionSecret(PLAYER, R)), toHex(PLAYER), (await ask(one, SEAT1, { round: 'ac'.repeat(32) })).secret,
    (await ask(one, SEAT1, { round: R, index: 1 })).secret, (await ask(one, SEAT1, { round: R, draw: 1 })).secret, (await ask(frameAt(SEAT1, { seed: new Uint8Array(32).fill(8) }), SEAT1, { round: R })).secret];
  assert.equal(new Set([got.secret, ...others]).size, 8, 'every node, round, index, draw and player has a key of its own');
  for (const bad of [{}, { round: 'ab' }, { round: R, index: -1 }, { round: R, draw: 1.5 }]) assert.equal((await ask(one, SEAT1, bad)).ok, false);
  assert.match(readFileSync(new URL('../src/wallet-page.js', import.meta.url), 'utf8'), /sessionSecret: \(hoster, rid, index, draw\) => pocketSessionSecret\(seed, hoster, rid, index, draw\)/);
});

test('#6120 a frame of an older page: the tab\'s seed makes the key as before; a connected frame that does not answer: no key, not one that ends with the tab', async () => {
  const R = 'ab'.repeat(32), own = (x) => H.handoffSessionPkcs8(H.handoffSessionSecret(x.session.getItem('arena.player.seed'), R));
  const old = tab({ local: nodeStorage(), answers: (r, m) => ({ proto: r.proto, id: r.id, ok: false, why: `no such ask: ${m.ask}` }) }); await old.pocket.ready();
  assert.equal((await old.w.ARENA_HOSTED_SESSION_KEY(R)).pkcs8Hex, own(old));
  const mute = tab({ local: nodeStorage(), answers: () => null }); await mute.pocket.ready(); assert.equal(await mute.w.ARENA_HOSTED_SESSION_KEY(R), null);
  const away = tab({ local: nodeStorage(), connectMs: null, needsTap: true }); assert.equal((await away.w.ARENA_HOSTED_SESSION_KEY(R)).pkcs8Hex, own(away), 'not connected: a free round is still played');
});

test('#6120 a paid round is not opened under a key of the tab: the wallet is connected first, or the player is told', async () => {
  const look = part('    window.ARENA_HOSTED_LOOK = async', '      const sessionPubkey = k.pub'), run = async (o, stakeMsat) => {
    const x = tab({ local: nodeStorage(), ...o }); vm.runInContext(`${look} return k; };`, x.w); return x.w.ARENA_HOSTED_LOOK('ab'.repeat(32), { stakeMsat }).then((k) => k.pkcs8Hex.slice(32), (e) => e.message); };
  const framed = (await ask(frameAt(SEAT1), SEAT1, { round: 'ab'.repeat(32) })).secret;
  assert.equal(await run({ connectMs: 300 }, 100000n), framed, 'waited for');
  assert.match(await run({ connectMs: null, needsTap: true }, 100000n), /Connect your wallet/);
  assert.match(await run({ connectMs: null, needsTap: true }, 0n), /^[0-9a-f]{64}$/, 'a free round needs no wallet');
});

// kanban #8259: A SLOW WALLET FRAME. The look gave up after 10 s and the tile said "Could not start"; nothing went on when the frame answered
const PAID = 'ab'.repeat(32), NOT_YET = 'your wallet at the login page is not connected yet - try again in a moment', WAITS = 'Waiting for your wallet to answer …';
const lookAt = (o) => {
  const x = tab({ local: nodeStorage(), ...o }), join = x.w.ARENA_JOIN = { state: 'joining', round: PAID, lockWait: '' };
  vm.runInContext(`${part('    window.ARENA_HOSTED_LOOK = async', '      const sessionPubkey = k.pub')} return k; };`, x.w);
  return { ...x, join, look: () => x.w.ARENA_HOSTED_LOOK(PAID, { stakeMsat: 100000n }).then((k) => k.pkcs8Hex.slice(32), (e) => e.message) };
};

test('#8259 a wallet frame that connects after 25 s: the look waits and goes on', async () => {
  const x = lookAt(), real = x.pocket.ready;   // nothing waits here: the stand-in answers ok only to a look that would wait that long
  x.pocket.ready = async (ms) => (ms >= 25000 ? real(ms) : { ok: false, why: NOT_YET });
  assert.equal(await x.look(), (await ask(frameAt(SEAT1), SEAT1, { round: PAID })).secret);
});

test('#8259 while it waits the tile says so, and the words are gone afterwards', async () => {
  // the look's own 1 s timer is held, and `ready` answers when the test lets it
  const held = async ({ round = PAID } = {}) => {
    const x = lookAt(), real = x.pocket.ready, timers = [];
    let answer, fail, asked = false;
    x.join.round = round;
    x.w.setTimeout = (f, ms) => (ms === 1000 ? timers.push(f) : setTimeout(f, ms));
    x.pocket.ready = () => new Promise((ok, no) => { asked = true; answer = ok; fail = no; });
    const done = x.look(); await until(() => asked, 2000, 'the wallet is asked');
    return { ...x, done, second: () => timers.forEach((f) => f()), connect: async () => answer(await real(2000)), refuse: () => answer({ ok: false, why: NOT_YET }), fail: () => fail(new Error('the frame broke')) };
  };
  for (const [end, result] of [['connect', /^[0-9a-f]{64}$/], ['refuse', new RegExp(NOT_YET)], ['fail', /the frame broke/]]) {
    const x = await held(); assert.equal(x.join.lockWait, '', 'no words in the first second'); x.second(); assert.equal(x.join.lockWait, WAITS);
    await x[end](); assert.match(await x.done, result); assert.equal(x.join.lockWait, '', `the words are gone (${end})`);
  }
  const other = await held(); other.second(); other.join.lockWait = 'checking your earlier stake'; await other.connect(); await other.done; assert.equal(other.join.lockWait, 'checking your earlier stake', 'another step\'s words stay');
  const quick = await held(); await quick.connect(); await quick.done; quick.second(); assert.equal(quick.join.lockWait, '', 'a timer that fires after the wait writes nothing');
  const elsewhere = await held({ round: 'cd'.repeat(32) }); elsewhere.second(); assert.equal(elsewhere.join.lockWait, '', 'the join of another round is not written on'); await elsewhere.connect(); await elsewhere.done;
});

test('#8259 a frame that needs the player\'s tap is refused at once, as before', async () => {
  const x = lookAt({ connectMs: null, needsTap: true });
  assert.match(await x.look(), /Connect your wallet/); assert.equal(x.join.lockWait, '');
});

// the look's wait is held until the test moved the player; `after` notes what of the look runs after the wait
const movedWhileWaiting = async (move) => {
  const x = lookAt(), real = x.pocket.ready, read = x.pocket.read, key = x.w.ARENA_HOSTED_SESSION_KEY, after = [];
  let answer, asked = false;
  x.pocket.ready = () => new Promise((ok) => { asked = true; answer = ok; });
  x.pocket.read = (...a) => { after.push('wallet read'); return read(...a); };
  x.w.ARENA_HOSTED_SESSION_KEY = (...a) => { after.push('session key'); return key(...a); };
  const done = x.look(); await until(() => asked, 2000, 'the wallet is asked'); move(x); answer(await real(2000));
  return { result: await done, after };
};
const otherJoin = () => ({ state: 'joining', round: 'cd'.repeat(32) });

test('#8259 the player went on to another round while the look waited: the look ends, nothing is handed over', async () => {
  for (const [how, move] of [['replaced and cancelled', (x) => { x.join.cancelled = true; x.w.ARENA_JOIN = otherJoin(); }], ['replaced', (x) => { x.w.ARENA_JOIN = otherJoin(); }], ['cancelled', (x) => { x.join.cancelled = true; }]]) {
    const { result, after } = await movedWhileWaiting(move);
    assert.equal(result, 'you went on to another round', how); assert.deepEqual(after, [], how);
  }
});

test('#8259 the join still in place after the wait, or none of this round to begin with: the look goes on', async () => {
  const kept = await movedWhileWaiting(() => {});
  assert.match(kept.result, /^[0-9a-f]{64}$/); assert.deepEqual(kept.after, ['wallet read', 'session key']);
  for (const start of [null, otherJoin()]) {
    const x = lookAt(); x.w.ARENA_JOIN = start;
    assert.match(await x.look(), /^[0-9a-f]{64}$/);
  }
});

// the whole look up to the hand-over: the player does `move` while the later wait `at` is out; `start` is the join the look begins with
const handedAfter = async (at, move, { stakeMsat = 100000n, start = { state: 'joining', round: PAID, lockWait: '' } } = {}) => {
  const x = tab({ local: nodeStorage() }), handed = [], moved = [];
  x.w.ARENA_JOIN = start;
  x.w.ARENA_GAMES_FULL = [{ id: 'aa'.repeat(32), manifest: { clients: ['cc'.repeat(32)] } }];
  x.w.ARENA_HOSTED_COMMITTEE = async () => [{}, {}];
  x.w.ARENA_HANDOFF = async (o) => { handed.push(o.roundIdHex); return { ok: true }; };
  vm.runInContext(part('    window.ARENA_HOSTED_LOOK = async', '    window.ARENA_EXCHANGE_INTO = async'), x.w);
  const of = at === 'read' ? x.pocket : x.w, real = of[at];
  of[at] = async (...a) => { const r = await real(...a); moved.push(at); move(x.w, start); return r; };
  const said = await x.w.ARENA_HOSTED_LOOK(PAID, { stakeMsat, gameId: new Uint8Array(32).fill(0xaa), startTimeMs: 1 }).then((r) => r, (e) => e.message);
  return { said, handed, moved };
};
const replaced = (w) => { w.ARENA_JOIN = otherJoin(); }, cancelled = (w, join) => { join.cancelled = true; };

test('#8259 the player goes on to another round in a later wait of the look: nothing is handed over', async () => {
  for (const at of ['read', 'ARENA_HOSTED_SESSION_KEY', 'ARENA_HOSTED_COMMITTEE']) {
    const r = await handedAfter(at, replaced);
    assert.deepEqual(r.moved, [at], 'the later wait ran'); assert.deepEqual(r.handed, [], `handed over the round he left (${at})`); assert.equal(r.said, 'you went on to another round', at);
  }
});

test('#8259 a free round, no wallet wait: the join is replaced or cancelled while the committee is asked: nothing is handed over', async () => {
  for (const [how, move] of [['replaced', replaced], ['cancelled', cancelled]]) {
    const r = await handedAfter('ARENA_HOSTED_COMMITTEE', move, { stakeMsat: 0n });
    assert.deepEqual(r.moved, ['ARENA_HOSTED_COMMITTEE'], how); assert.deepEqual(r.handed, [], `handed over the round he left (${how})`); assert.equal(r.said, 'you went on to another round', how);
  }
});

test('#8259 the join still in place through the later waits, or none of this round to begin with: the round is handed over', async () => {
  for (const stakeMsat of [100000n, 0n]) assert.deepEqual((await handedAfter('ARENA_HOSTED_COMMITTEE', () => {}, { stakeMsat })).handed, [PAID], `join kept, stake ${stakeMsat}`);
  for (const start of [null, otherJoin()]) assert.deepEqual((await handedAfter('ARENA_HOSTED_COMMITTEE', replaced, { stakeMsat: 0n, start })).handed, [PAID], 'no join of this round');
});

// kanban #8259, its second half: THE FRAME ANSWERS "RESTORING" FIRST. The look took that as a no; seconds later the balance was right and nothing went on. The clock of the look is
// the test's: each of its pauses takes `step` ms, and `at` maps a pause's number to what happens in it
const restoringLook = async ({ pauses = 3, closeInMs = Infinity, step = 500, at = {} } = {}) => {
  const x = lookAt(), T0 = 1_800_000_000_000, seen = []; let now = T0, left = pauses, n = 0;
  x.w.Date = class extends Date { static now() { return now; } };
  x.pocket.ready = async () => ({ ok: true }); x.pocket.read = async () => null;
  x.w.ARENA_WALLET_RESTORING = () => (left > 0 ? { percent: 40, words: 'Your wallet is being restored on this device: 40 % read.' } : null);
  x.w.setTimeout = (f, ms) => { if (ms >= 1000) return 0; setTimeout(() => { n += 1; left -= 1; now += step; seen.push(x.join.lockWait); if (at[n]) at[n](x); f(); }, 0); return 0; };
  const said = await x.w.ARENA_HOSTED_LOOK(PAID, { stakeMsat: 100000n, entryCloseMs: T0 + closeInMs }).then((k) => k.pkcs8Hex.slice(32), (e) => e.message);
  return { said, seen, pauses: n, lockWait: x.join.lockWait, waitedMs: now - T0 };
};
test('#8259 the wallet is still being restored when the frame answers: the look waits, says so, and goes on by itself', async () => {
  const r = await restoringLook();
  assert.match(r.said, /^[0-9a-f]{64}$/); assert.equal(r.pauses, 3); assert.ok(r.seen.every((t) => /being restored/.test(t)), 'the tile says the wallet\'s words'); assert.equal(r.lockWait, '', 'the words are gone');
});
test('#8259 a wallet restored for longer than the wait: refused in its own words, nothing is placed', async () => {
  const r = await restoringLook({ pauses: Infinity });
  assert.match(r.said, /being restored.*Nothing was placed\.$/); assert.ok(r.waitedMs >= 90000 && r.waitedMs < 95000, String(r.waitedMs)); assert.equal(r.lockWait, '');
});
test('#8259 the round closes while the wallet is being restored, also over a sleep that ends with the wallet ready: it is not opened', async () => {
  assert.match((await restoringLook({ pauses: Infinity, closeInMs: 2000 })).said, /being restored.*Nothing was placed\.$/);
  for (const o of [{ closeInMs: 60000 }, {}]) { const r = await restoringLook({ pauses: 1, step: 300000, ...o }); assert.match(r.said, /took too long.*Nothing was placed\./); assert.equal(r.lockWait, ''); }
});
test('#8259 the player goes on to another round while the wallet is being restored: the look ends', async () => {
  for (const move of [(x) => { x.w.ARENA_JOIN = otherJoin(); }, (x) => { x.join.cancelled = true; }]) {
    const r = await restoringLook({ pauses: Infinity, at: { 2: move } }); assert.equal(r.said, 'you went on to another round'); assert.equal(r.pauses, 2); assert.equal(r.lockWait, '');
  }
});

// kanban #8415: connected, but the frame names no node for this page: it would refuse the session key, which is asked only after the lock
import { NO_HOSTER_WORDS as noHoster8415 } from '../src/pocket-lobby.js';
const lobby8415 = (state, client = {}) => { const session = store(); keepPocketSeed(session); const p = startPocketLobby({ win: {}, doc: {}, session, local: nodeStorage(), mount: () => ({ client, state, ready: Promise.resolve() }) }); p.stop(); return p; };
test('#8415 a connected frame that names no node for this page: ready refuses in the player\'s words, so the join stops before a lock', async () => {
  for (const ms of [null, 0, 200]) assert.deepEqual(await lobby8415({ paired: true, hoster: null }).ready(ms), { ok: false, why: noHoster8415 }, String(ms));
});
test('#8415 the newer node list on its way is waited for; a hoster named, or a frame that says no such field, is ready as before', async () => {
  const late = { paired: true, hoster: null }; setTimeout(() => { late.hoster = 'aa'.repeat(32); }, 80);
  assert.deepEqual(await lobby8415(late).ready(), { ok: true });
  assert.deepEqual(await lobby8415({ paired: true, hoster: 'aa'.repeat(32) }).ready(), { ok: true });
  assert.deepEqual(await lobby8415({ paired: true }).ready(), { ok: true });
});
test('#8415 a connected frame that names no node refuses hello: framedKeys throws in those words, so no lock is made for a key of this tab; no such ask, or a frame that says no hoster field: false as before', async () => {
  const elsewhere = 'https://seat3.example', real = { hello: () => ask(frameAt(elsewhere), elsewhere, {}, 'hello') };
  assert.equal((await real.hello()).ok, false, 'the real frame refuses at a node it has no hoster for');
  await assert.rejects(lobby8415({ paired: true, hoster: null }, real).framedKeys(), { message: noHoster8415 });
  assert.equal(await lobby8415({ paired: true }, real).framedKeys(), false);
  assert.equal(await lobby8415({ paired: true, hoster: null }, { hello: async () => ({ ok: false, why: 'no such ask: hello' }) }).framedKeys(), false);
  assert.equal(await lobby8415({ paired: true, hoster: 'aa'.repeat(32) }, { hello: () => ask(frameAt(SEAT1), SEAT1, {}, 'hello') }).framedKeys(), true);
});
