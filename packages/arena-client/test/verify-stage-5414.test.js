// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE STAGE (kanban #5414): the login page stays and shows the lobby in a frame; what that frame may say, and what anybody else may not
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createStage, stageLoginAddress, STAGE_WHY, STAGE_PLACE_MAX, STAGE_SENTENCE } from '../src/verify-stage.js';
import { installPocket } from '../src/verify-pocket.js';
import { WALLET_FRAME_PROTO } from '../src/wallet-frame.js';
import { stageWindow } from './stage-window.js';

const NODE = 'https://seat1.example', HREF = 'https://arena-verify.github.io/login.html?net=testnet', URL_ = `${NODE}/site/verify-sw.html?h=1#arena-handover=x`;
const shown = () => { const w = stageWindow(HREF), stage = createStage({ win: w.win }); assert.equal(stage.show({ url: URL_, handover: { pocket: 1 } }), true); return { w, stage, frame: w.frame(), lobby: w.frame().contentWindow }; };
const PAIR = { proto: WALLET_FRAME_PROTO, ask: 'pair', nonce: 'n1' };
const ask = (o) => ({ t: 'arena-stage/1', ...o });

test('#5414 the frame: the node\'s page, no sandbox, its rights at every address it goes on to, under a strip with the node\'s address and the sentence', () => {
  const { w, frame } = shown();
  assert.equal(frame.src, URL_); assert.equal(frame.referrerPolicy, 'strict-origin'); assert.ok(!('sandbox' in frame) && !('sandbox' in frame.attrs));
  assert.equal(frame.attrs.allow, 'fullscreen *; autoplay *; clipboard-write *; screen-wake-lock *');
  // Next Block takes the lobby's place in this frame at the hosting seat's origin: no right names one origin, so none is lost there
  assert.ok(!frame.attrs.allow.includes('://'), 'a right for one origin alone is gone at another seat');
  const game = /f\.setAttribute\('allow', '([^']+)'\); f\.referrerPolicy = 'no-referrer'; f\.title = 'Your game'/.exec(readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'))[1];
  for (const f of game.split('; ')) assert.ok(frame.attrs.allow.includes(`${f} *`), `a game gets ${f} from the lobby`);
  const [strip, under] = w.box().kids; assert.equal(under, frame); assert.deepEqual(strip.kids.map((k) => k.textContent), ['seat1.example', STAGE_SENTENCE]);
  assert.ok(w.classes.has('staged'));
  const css = readFileSync(new URL('../src/verify-page.html', import.meta.url), 'utf8');
  assert.match(css, /#stage\{position:fixed;inset:0;display:flex;flex-direction:column/); assert.match(css, /#stage-strip\{flex:none/); assert.match(css, /#stage-frame\{flex:1;min-height:0;/);
});

test('#5414 a hand-over with a seed or a wallet connection, or without the pocket\'s mark, makes no frame', () => {
  for (const handover of [null, {}, { pocket: 1, seed: 'ab' }, { pocket: 1, nwc: 'x' }, { seed: 'ab' }, { pocket: true }]) {
    const w = stageWindow(HREF); assert.equal(createStage({ win: w.win }).show({ url: URL_, handover }), false); assert.equal(w.frame(), null); assert.equal(w.classes.size, 0);
  }
});

test('#5414 the lobby asks for the sign-in: the login page answers, takes the frame away and opens its own address again', () => {
  for (const why of STAGE_WHY) {
    const { w, lobby } = shown(); w.say(lobby, NODE, ask({ ask: 'login', why, to: 'https://other.example/' }));
    assert.deepEqual(lobby.told, [[{ t: 'arena-stage-answer/1', ask: 'login', ok: true }, NODE]]);
    assert.deepEqual(w.went, [HREF + (why === 'logout' ? '&logout=1' : '')], why); assert.equal(w.frame(), null);
    w.say(lobby, NODE, ask({ ask: 'login', why })); assert.equal(w.went.length, 1, 'once');
  }
  assert.equal(stageLoginAddress(new URL('https://a.example/login.html?logout=1&returned=x&via=y&net=testnet'), 'again'), HREF.replace('arena-verify.github.io', 'a.example'));
});

test('#5414 the place is kept for this node only, and a log-out takes it away', () => {
  const { w, stage, lobby } = shown(), said = (search) => { w.say(lobby, NODE, ask({ ask: 'place', search })); return lobby.told.at(-1)[0]; };
  assert.deepEqual(said('?game=next-block&round=ab'), { t: 'arena-stage-answer/1', ask: 'place', ok: true });
  assert.equal(stage.placeAt(NODE), '?game=next-block&round=ab'); assert.equal(stage.placeAt('https://seat2.example'), '');
  for (const bad of ['game=x', '?a#b', '?a=//x', '?' + 'a'.repeat(STAGE_PLACE_MAX), 5, null, undefined, ['?a']]) assert.deepEqual(said(bad), { t: 'arena-stage-answer/1', ask: 'place', ok: false, why: 'search' });
  assert.equal(stage.placeAt(NODE), '?game=next-block&round=ab', 'a refused one changes nothing');
  said(''); assert.equal(stage.placeAt(NODE), ''); said('?a=1'); w.say(lobby, NODE, ask({ ask: 'login', why: 'logout' })); assert.equal(stage.placeAt(NODE), '');
  assert.equal(w.went.length, 1);
});

test('#5414 another window or another origin is neither acted on nor answered; an unknown word is refused', () => {
  const { w, stage, lobby } = shown(), other = { told: [], postMessage(...a) { this.told.push(a); } };
  for (const m of [ask({ ask: 'login', why: 'logout' }), ask({ ask: 'place', search: '?a=1' })]) for (const [src, at] of [[other, NODE], [lobby, 'https://other.example'], [lobby, 'null'], [null, NODE], [w.win, 'https://arena-verify.github.io']]) w.say(src, at, m);
  for (const m of [null, 'x', 5, {}, { t: 'arena-sw-refused', why: 'x' }]) w.say(lobby, NODE, m);
  assert.deepEqual([w.went, other.told, lobby.told, stage.placeAt(NODE)], [[], [], [], '']); assert.ok(w.frame());
  w.say(lobby, NODE, ask({ ask: 'login', why: 'because' })); w.say(lobby, NODE, ask({ ask: 'seed' }));
  assert.deepEqual(lobby.told.map(([m]) => m), [{ t: 'arena-stage-answer/1', ask: 'login', ok: false, why: 'reason' }, { t: 'arena-stage-answer/1', ask: null, ok: false, why: 'ask' }]);
  assert.deepEqual(w.went, []); w.say(lobby, NODE, ask({ ask: 'place', search: '?a=1' })); assert.equal(stage.placeAt(NODE), '?a=1', 'and the right one is heard');
});

test('#5414 the wallet frame is still answered while the stage is shown, and only a frame of this origin', () => {
  const w = stageWindow(HREF), self = 'https://arena-verify.github.io', seedHex = 'ab'.repeat(32);
  installPocket({ win: w.win, on: true, way: 'stage', pairing: () => ({ seedHex, nodes: [] }) });
  createStage({ win: w.win }).show({ url: URL_, handover: { pocket: 1 } });
  const wallet = { told: [], postMessage(...a) { this.told.push(a); } }, lobby = w.frame().contentWindow;
  w.say(wallet, self, PAIR); w.say(lobby, NODE, PAIR);
  assert.equal(wallet.told.length, 1); assert.equal(wallet.told[0][1], self); assert.ok(JSON.stringify(wallet.told[0][0]).includes(seedHex));
  assert.deepEqual(lobby.told, [], 'the node\'s own page gets nothing');
});

const KEPT = { node: 'ab'.repeat(32), endpoint: NODE };
const shownNode = () => { const w = stageWindow(HREF), stage = createStage({ win: w.win }); assert.equal(stage.show({ url: URL_, handover: { pocket: 1 }, node: { ...KEPT, operatorId: '2of2' } }), true); return { w, stage, lobby: w.frame().contentWindow }; };

test('#5414 the node whose lobby is shown is kept for this tab: a reload reads it, only its id and address', () => {
  const { w } = shownNode();
  assert.deepEqual(createStage({ win: w.win }).nodeKept(), KEPT);
  assert.deepEqual([...w.kept.values()].map((v) => JSON.parse(v)), [KEPT]);
});

test('#5414 a log-out takes the kept node away, a plain close and another ask do not; a refused hand-over keeps none', () => {
  for (const why of STAGE_WHY) {
    const { w, stage, lobby } = shownNode(); w.say(lobby, NODE, ask({ ask: 'login', why }));
    assert.deepEqual(stage.nodeKept(), why === 'logout' ? null : KEPT, why);
  }
  const { stage } = shownNode(); stage.close(); assert.deepEqual(stage.nodeKept(), KEPT);
  const w = stageWindow(HREF), none = createStage({ win: w.win });
  assert.equal(none.show({ url: URL_, handover: { pocket: 1, seed: 'ab' }, node: KEPT }), false); assert.equal(none.nodeKept(), null); assert.equal(w.kept.size, 0);
});

test('#5414 a kept node that is not a node id and an https address reads as none', () => {
  const { w, stage } = shownNode(), key = [...w.kept.keys()][0];
  for (const bad of ['x', 'null', '5', '{}', ...[{ node: KEPT.node }, { endpoint: NODE }, { ...KEPT, node: 'ab' }, { ...KEPT, node: 'zz'.repeat(32) }, { ...KEPT, node: [KEPT.node] }, { ...KEPT, endpoint: 'http://seat1.example' }, { ...KEPT, endpoint: 'javascript:alert(1)' }, { ...KEPT, endpoint: 'seat1.example' }, { ...KEPT, endpoint: [NODE] }].map((o) => JSON.stringify(o))]) {
    w.kept.set(key, bad); assert.equal(stage.nodeKept(), null, bad);
  }
});

// fastStart's own first lines, as the page has them: which node a visit starts with
const VP = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
const HEAD = VP.slice(VP.indexOf('\n', VP.indexOf('const fastStart = async')), VP.indexOf('const homeFailed = '));
const firstNode = async ({ choosing = false, way = 'stage', staged = null, chosen = null }) => {
  const run = new Function('choosing', 'pocket', 'stage', 'store', 'CHOSEN_KEY', 'confirmRound', 'rememberedP', 'show', 'crumb', 'progress', 'nodeName', `return (async () => { let homeRun = false;${HEAD}return { chosen, homeRun }; })();`);
  return run(choosing, { way }, { nodeKept: () => staged }, { get: () => chosen && JSON.stringify(chosen) }, 'arena.verify.chosen', null, Promise.resolve({}), () => {}, () => {}, () => {}, String);
};
const OTHER = { node: 'cd'.repeat(32), endpoint: 'https://seat2.example' };

test('#5414 after a reload the page starts with the node whose lobby it showed, before the chosen one', async () => {
  assert.deepEqual(await firstNode({ staged: KEPT, chosen: OTHER }), { chosen: KEPT, homeRun: true });
  assert.deepEqual(await firstNode({ staged: KEPT }), { chosen: KEPT, homeRun: true });
});

test('#5414 choosing shows the list; without a shown node, or on the way "move", the chosen one as before', async () => {
  assert.deepEqual(await firstNode({ choosing: true, staged: KEPT, chosen: OTHER }), { chosen: null, homeRun: false });
  assert.deepEqual(await firstNode({ chosen: OTHER }), { chosen: OTHER, homeRun: true });
  assert.deepEqual(await firstNode({ way: 'move', staged: KEPT, chosen: OTHER }), { chosen: OTHER, homeRun: true });
  assert.deepEqual(await firstNode({}), { chosen: null, homeRun: false });
});

// kanban #8110: THE BACK KEY WHILE A GAME RUNS. The login page holds two steps of its own above everything, so that a step back moves only itself
const LOBBY = `${NODE}/`, PLAY = `${NODE}/play/r1`, PLAY2 = 'https://seat2.example/play/r1';
const inLobby = () => { const s = shown(); s.w.load(); s.w.step(LOBBY); return s; };
const word = (s, on, framed) => s.w.say(s.lobby, NODE, ask({ ask: 'play', on, ...(framed ? { framed } : {}) }));
const nextBlock = () => { const s = inLobby(); word(s, true); s.w.navigate(PLAY); return s; };
const holds = (s, url, why) => { assert.equal(s.w.frameAt(), url, `${why}: the frame did not move`); assert.equal(s.w.free(), 2, `${why}: two steps above it`); assert.equal(s.w.frame(), s.frame); assert.equal(s.frame.src, URL_); };

test('#8110 a step back while Next Block runs moves only the login page', () => {
  const s = inLobby(), before = s.w.steps();
  word(s, true);
  assert.deepEqual(s.lobby.told, [[{ t: 'arena-stage-answer/1', ask: 'play', ok: true }, NODE]]);
  assert.equal(s.w.steps(), before, 'no step before the game\'s page is there (#6953)');
  s.w.navigate(PLAY); holds(s, PLAY, 'loaded');
  s.w.press(); holds(s, PLAY, 'after one press');
  assert.equal(s.w.win.location.href, HREF); assert.deepEqual(s.w.went, []);
});

test('#8110 two presses in a row', () => {
  const s = nextBlock();
  s.w.press(2); holds(s, PLAY, 'two presses before the page heard of one');
  s.w.press(2); holds(s, PLAY, 'and two more');
  s.w.press(); s.w.press(); s.w.press(); holds(s, PLAY, 'three, one by one');
});

test('#8110 a game framed in the lobby', () => {
  const s = inLobby();
  word(s, true, true); holds(s, LOBBY, 'without a load');
  s.w.press(); holds(s, LOBBY, 'after a press');
  // the next game: the frame may have added steps above the last pair, so a new pair is made - the last one stays below, two presses without effect per game played
  word(s, false); word(s, true, true); assert.equal(s.w.frameAt(), LOBBY); assert.equal(s.w.free(), 4, 'the next one');
  s.w.press(2); assert.equal(s.w.frameAt(), LOBBY); assert.equal(s.w.free(), 4, 'and two presses');
});

test('#8110 after the game back is free', () => {
  for (const [name, over] of [['close', (s) => s.stage.close()], ['a login ask', (s) => s.w.say(s.lobby, NODE, ask({ ask: 'login', why: 'again' }))], ['a log-out', (s) => s.w.say(s.lobby, NODE, ask({ ask: 'login', why: 'logout' }))]]) {
    const s = nextBlock(), steps = s.w.steps(); s.w.press(); assert.equal(s.w.free(), 2, `${name}: armed first`);
    over(s); assert.equal(s.w.steps(), steps, `${name}: nothing steps back by itself`); assert.equal(s.w.free(), 2);
    s.w.press(); assert.equal(s.w.free(), 1, `${name}: nothing is pushed again`);
    s.w.load(); assert.equal(s.w.free(), 1, `${name}: nor at a load`);
  }
  // 'play off' after a game's own page took the frame does not free it (the finished game lies below the lobby): only the stage's end does, and that forgets the game
  const s = nextBlock(); word(s, false); assert.equal(s.w.frameAt(), PLAY, 'on:false: nothing steps back by itself');
  s.w.press(); assert.ok(s.w.free() >= 2, 'on:false: still pushed again');
  s.stage.close(); assert.equal(s.stage.show({ url: URL_, handover: { pocket: 1 } }), true);
  const lobby = s.w.frame().contentWindow;
  s.w.say(lobby, NODE, ask({ ask: 'play', on: true, framed: true })); s.w.say(lobby, NODE, ask({ ask: 'play', on: false }));
  const after = s.w.steps(); s.w.load(); assert.equal(s.w.steps(), after, 'the next stage: a game framed in the lobby alone leaves back free, at a load too');
});

test('#8110 only the lobby\'s window at the node\'s origin', () => {
  const s = inLobby(), before = s.w.steps(), other = { told: [], postMessage(...a) { this.told.push(a); } };
  for (const framed of [undefined, true]) for (const [src, at] of [[other, NODE], [s.lobby, 'https://other.example'], [s.lobby, 'null'], [null, NODE]]) s.w.say(src, at, ask({ ask: 'play', on: true, framed }));
  s.w.load(); assert.deepEqual([s.w.steps(), s.lobby.told, other.told], [before, [], []]);
  for (const on of [undefined, 'true', 1, null]) s.w.say(s.lobby, NODE, ask({ ask: 'play', on, framed: true }));
  s.w.load(); assert.equal(s.w.steps(), before, 'a word that is not yes or no arms nothing');
  assert.deepEqual(s.lobby.told.at(-1)[0], { t: 'arena-stage-answer/1', ask: 'play', ok: false, why: 'play' });
  word(s, true, true); assert.equal(s.w.steps(), before + 2, 'and the right one is heard');
});

test('#8110 Next Block moves to another node: two steps above the new page', () => {
  const s = nextBlock();
  s.w.navigate(PLAY2); holds(s, PLAY2, 'loaded');
  s.w.press(); holds(s, PLAY2, 'one press'); s.w.press(2); holds(s, PLAY2, 'two presses'); s.w.press(); s.w.press(); s.w.press(); holds(s, PLAY2, 'three, one by one');
  // the next game of the same tab, the steps of the last one still below
  s.w.navigate(LOBBY); word(s, false); s.w.load(); word(s, true); s.w.navigate(PLAY); holds(s, PLAY, 'the next game');
  s.w.press(2); holds(s, PLAY, 'the next game, two presses');
});

test('#8110 the pocket seed goes into the frame only as 64 hex; a seed stays refused', () => {
  const ok = stageWindow(HREF);
  assert.equal(createStage({ win: ok.win }).show({ url: URL_, handover: { pocket: 1, pocketSeed: 'ab'.repeat(32), pocketAgain: true } }), true);
  assert.ok(ok.frame());
  for (const handover of [{ pocket: 1, pocketSeed: 'ab'.repeat(32), seed: 'ab'.repeat(32) }, { pocket: 1, pocketSeed: 'ab' }, { pocket: 1, pocketSeed: 'AB'.repeat(32) },
    { pocket: 1, pocketSeed: ['ab'.repeat(32)] }, { pocket: 1, pocketSeed: null }, { pocket: 1, pocketSeed: undefined }]) {
    const w = stageWindow(HREF); assert.equal(createStage({ win: w.win }).show({ url: URL_, handover }), false, JSON.stringify(handover)); assert.equal(w.frame(), null);
  }
});

const PK = 'ab'.repeat(32);
const stageShows = (handover) => { const w = stageWindow(HREF), shows = createStage({ win: w.win }).show({ url: URL_, handover }); assert.equal(Boolean(w.frame()), shows); return shows; };
test('#8306 a pocket with its player\'s key and no other pockets is shown', () => {
  assert.equal(stageShows({ pocket: 1, pocketSeed: PK, pocketPlayer: PK }), true);
});
test('#8306 a player\'s key without the pocket\'s seed is not shown', () => {
  assert.equal(stageShows({ pocket: 1, pocketPlayer: PK }), false);
});
test('#8306 a player\'s key that is not 64 hex is not shown', () => {
  for (const pocketPlayer of ['x', 'AB'.repeat(32), [PK], null, undefined]) assert.equal(stageShows({ pocket: 1, pocketSeed: PK, pocketPlayer }), false, String(pocketPlayer));
});
test('#8306 other pockets without the player\'s key are not shown', () => {
  assert.equal(stageShows({ pocket: 1, pocketSeed: PK, pocketMore: [PK] }), false);
});

// The run is over and the game left with a step of its own, above the login page's two. The lobby's "play off" and the frame's load of the lobby may come in either order
for (const [order, ended] of [
  ['the lobby loads, then play off', (s) => { s.w.navigate(LOBBY); word(s, false); }],
  ['play off, then the lobby loads', (s) => { s.w.step(LOBBY); word(s, false); s.w.load(); }],
]) {
  test(`#8110 after Next Block ended and the lobby is back, a step back moves only the login page (${order})`, () => {
    const s = nextBlock();
    ended(s);
    const seen = [], look = () => seen.push([s.w.frameAt(), s.w.free() >= 2]);
    look(); s.w.press(); look(); s.w.press(2); look();   // one press, two in a row
    for (let i = 0; i < 3; i++) { s.w.press(); look(); }   // three, one by one
    assert.deepEqual(seen.map((x) => x[0]), Array(6).fill(LOBBY), 'the finished game does not open again');
    assert.deepEqual(seen.map((x) => x[1]), Array(6).fill(true), 'two steps above the lobby each time');
    assert.equal(s.w.frame(), s.frame);
    assert.equal(s.w.win.location.href, HREF); assert.deepEqual(s.w.went, []);
  });
}

test('#8375 the first point of a pocket: only whole, only from the frame, and to the one who asked for it', async () => {
  const w = stageWindow(HREF), stage = createStage({ win: w.win }), got = [], FED = 'fe'.repeat(32), good = { ask: 'born', print: 'ab'.repeat(8), federation: FED, n: 7 }; stage.show({ url: URL_, handover: { pocket: 1 }, pocketBorn: (b) => { got.push(b); } });
  const lobby = w.frame().contentWindow, said = (o) => { w.say(lobby, NODE, ask({ ...good, ...o })); return lobby.told.at(-1)[0]; };
  assert.deepEqual(said({ hex: 'x' }), { t: 'arena-stage-answer/1', ask: 'born', ok: true }); assert.equal(said({ n: 0 }).ok, true);
  for (const bad of [{ print: 'x' }, { federation: 'fe' }, { federation: 5 }, { n: -1 }, { n: 1.5 }, { n: '7' }, { n: undefined }]) assert.deepEqual(said(bad), { t: 'arena-stage-answer/1', ask: 'born', ok: false, why: 'born' });
  w.say(lobby, 'https://other.example', ask(good)); assert.deepEqual(got, [7, 0].map((n) => ({ print: 'ab'.repeat(8), federation: FED, n })));
  const old = shown(); old.w.say(old.lobby, NODE, ask(good)); assert.equal(old.w.went.length, 0, 'nobody asked for it: nothing happens');
});
