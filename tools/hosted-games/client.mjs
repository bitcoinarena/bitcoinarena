#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ROCK PAPER SCISSORS, UP OR DOWN AND ORANGE PILL RUN AS HOSTED CLIENTS (kanban #3981, #3925 step 7; #3991 part 2 for Orange Pill Run; spec
// §25B.3, §25B.8, §25A.8): for each game the one HTML file a
// node serves at GET /play/<round_id> for a round of protocol 40 or later, and the assets it loads by hash at GET /asset/<sha256> - the
// package v2 of #3975, as tools/hosted-nextblock/client.mjs makes Next Block's.
//
// EACH CLIENT IS ONE HTML FILE AND FOUR SCRIPTS: the curve (lib/arena-curve.js: BIP-340 checks of the committee's certificates and results), the
// client library (lib/arena-client.js, both frozen copies - LIBS below: the handoff, the round from the committee, the hidden move and its certified reveal, the market's terms),
// the hosted client's own shared part (hosted.js: the handoff, the session key, the login page's confirmation window, the way back) and the
// game's own script (rps.js, updown.js; Orange Pill Run's opr.js, built from its tree by opr-build.mjs). Every script by hash: a script tag with its integrity, at /asset/<its sha256>. The page's look is an
// inline <style>, which the node's play policy allows by its hash (hosted-client.js inlineHashes). So the file is derived from this tree
// alone, and so is its hash - the one the game's 2.0 manifest names in clients[] (tools/manifest-v40.mjs).
//
//     node tools/hosted-games/client.mjs <game> [<out dir>]
//   <game>: rock-paper-scissors | btc-updown-15m | orange-pill-run. Without <out dir>: prints the client's hash. With it: client.html, assets/<sha256>.js and
//   hosted.json { client, assets: [{ hash, type, size, file }] } - a registration's clientUrls and assets read from it (registrationOf).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const sha = (b) => createHash('sha256').update(b).digest('hex');
const b64 = (hex) => Buffer.from(hex, 'hex').toString('base64');
/**
 * The libraries every hosted client of this file loads first, in order. THE CLIENT LIBRARY AND THE CURVE ARE THE GAMES' OWN FROZEN COPIES
 * (kanban #3980 ruling 12099 (4): "the app carries, as its own assets, the exact files of every library it uses ... pinned by hash in the
 * app's own repository; a rebuild of the frontend bundle or of the node does not touch them and does not move the game's manifest id"):
 * lib/ holds the page bundle and the curve as built at 2.0 commit c504cbddd with kanban #3981's changes (its signed-result reader among them), pinned here by hash. Taking a newer library is
 * copying it there and moving these hashes - a new client, a new game version, on purpose.
 */
export const LIBS = Object.freeze([
  ['curve', 'tools/hosted-games/lib/arena-curve.js', 'd8832a9024b75d11e24016d15629b8b4f344977cabc9829a9ee51a24aaab3f61'],
  ['client', 'tools/hosted-games/lib/arena-client.js', '74049eb0a8c990cd1ce7486791fceb17d7e8f34b64583913af1ef0f8d6ccf9e0'],
  ['hosted', 'tools/hosted-games/hosted.js', null]]);
/**
 * UP OR DOWN'S OWN NEWER LIBRARY (kanban #4414, #4410 ruling 12921 point 3): its 2.0 manifest names its market's kind (book) in the duty
 * template, which the library above (before #4410) misreads; its client takes the page bundle as built at 2.0 commit 83c8908b8 (arena-client.js
 * 182b1d4e, the market kind and the Round Contract's market_kind in it), frozen here beside the old one. Rock Paper Scissors and Orange Pill
 * Run keep theirs: their clients, manifests and game ids do not move.
 */
export const LIBS_BOOK = Object.freeze(LIBS.map((l) => (l[0] === 'client'
  ? ['client', 'tools/hosted-games/lib/arena-client-182b1d4e.js', '182b1d4e4787263eb1b42bc86f8852ed85aec534ef9ff18a2b769ca1ef1e168d'] : l)));

/**
 * ROCK PAPER SCISSORS' 3D TABLE (kanban #5122, owner playtest 2026-12-15: "no 3D hands any more"): its client loads, after the frozen libraries,
 * three.js r160 as its own pinned asset (lib/three-0.160.0.js, made by three-classic.mjs from the build the in-page client v14 pinned) and
 * the stage of v14 (rps-stage.js), then its game script. A new client, so a new game version (v18); the libraries above stay frozen.
 */
/**
 * THE LIBRARY OF THE TESTNET KEY-2 VERSIONS (kanban #5132, measured live 2026-12-16 02:44-02:53Z): Rock Paper Scissors v18 and Up or Down v30 are
 * signed by release key 2 alone (#5124), and their frozen libraries (74049eb0, 182b1d4e) predate #5124's rule - fetchGames dropped their own
 * manifests ("no seat of the round serves the game the handoff names, signed by its developer"). Their next versions (v19, v31) take the page
 * bundle as built from this branch (arena-client.js da745bfc: #5124's testnetKey2Stands in developerSigned, protocol up to 41), frozen beside the
 * old ones. A new client, so new game versions; the older versions keep theirs.
 */
export const LIB_KEY2 = Object.freeze(['client', 'tools/hosted-games/lib/arena-client-da745bfc.js', 'da745bfcaab485471193df08bee99747a7dfa9643c59e9fef33eccf9a445af73']);
/**
 * THE LIBRARY OF THE PROTOCOL 42 VERSIONS (kanban #5152): Rock Paper Scissors and Up or Down read rounds of protocol 42 (the pocket) only with a
 * library whose decoder lists 42; their next versions (RPS v20, Up or Down v34) take the page bundle as built from the protocol 42 candidate
 * (arena-client.js 03464721, protocol up to 42, the key-2 rule of #5124 in it), frozen beside the older ones. A new client, so new game
 * versions; the older versions keep their built packages on disk.
 */
export const LIB_P42 = Object.freeze(['client', 'tools/hosted-games/lib/arena-client-03464721.js', '03464721943ac38b08518cf9f07cbb739c6d8e076ba32c2b812c32fc423a11f5']);
/**
 * ROCK PAPER SCISSORS v21's CLIENT LIBRARY (kanban #6083): the bundle of this tree's own sources - Next Block v16's client (#6126, #6074) and this game's kept move,
 * so that a move is opened by whoever holds its session key, each seat asked on its own clock. Without its whole-line comments (kanban #5989: the same code as
 * 14967916, 2.2 MB for 4.0), and a series template
 * asked of the seat that answered the round first; a hidden move's looking ends by the seats' word, by
 * no date of the device, and a closed table is searched once more, and the
 * check of a seat's signed time handed out (#6901), and the game list given once more than half of the
 * seats hold the wanted game (#5990); the kept move as the critic of v21 asked it (#6083: the copy of an entry, the lengths of time, the seats' time before a move is
 * given up, a VOID table, a wait that always ends). THE SMALL BUILD (kanban #6928): only the modules the game's own calls reach (tools/entry-rps.json), 1.49 MB.
 */
export const LIB_RPS21 = Object.freeze(['client', 'tools/hosted-games/lib/arena-client-98da2459.js', '98da2459e7570a7b568c6edf799331c280b0e32624abcd16ee5c6ebcb601f0d0']);
const withKey2Lib = (libs) => libs.map((l) => (l[0] === 'client' ? LIB_RPS21 : l));   // v21; v20 keeps LIB_P42 on disk
export const LIBS_RPS = Object.freeze(withKey2Lib([...LIBS,
  ['three', 'tools/hosted-games/lib/three-0.160.0.js', 'a1d40c0e797f879de6b030b8b3146799399dd25bc1f48f598291538796a513f1'],
  ['stage', 'tools/hosted-games/rps-stage.js', null]]));

/**
 * ORANGE PILL RUN v4's SCRIPTS (kanban #6084): first the guard, inline in the page (opr-guard.js: the hosting seat dies while the client loads), then a library that reads protocol
 * 42 - v3's (74049eb0) reads up to 40, and a node writes and takes a game's rounds at what its client reads (arena-node client-reads.js).
 * THE LIBRARY IS NEXT BLOCK v16'S (3bc4ae7e) AND ONE CHANGE, without its whole-line comments (kanban #5989: 2.2 MB for 4.0; d496f430): a silent first seat no longer holds the read of a round and
 * its series template for 30 s each (kanban #6083, #5990), and the check of a seat's signed time handed out (#6901), and the game list given once more than
 * half of the seats hold the wanted game (#5990; ff829d30). v16's: the header reads held to a bound and read as new ones only,
 * one read of a chain at a time, the native bond's update and a dead node's proxy answer taken for silence (#5373, #5378, #6023, #5538, #6074).
 */
/**
 * THE SHARED PART AS UP OR DOWN v35 AND ORANGE PILL RUN v4 WENT OUT WITH IT (kanban #7726): hosted.js has moved on since (Rock Paper Scissors v21 has the
 * newest), so these two keep their own frozen copy and are built from this tree as players have them. The next version of either takes hosted.js again.
 */
const HOSTED_UD35 = Object.freeze(['hosted', 'tools/hosted-games/lib/hosted-3f44d463.js', '3f44d463a4ba0f0403590275cdd28162fd41909120773e05f6dc48d2f06dbe9c']);
const HOSTED_OPR4 = Object.freeze(['hosted', 'tools/hosted-games/lib/hosted-855a5827.js', '855a58277c8d3df892ccee5046c360770fbd35888b016dceb566a88d12324ec6']);
export const LIB_OPR = Object.freeze(['client', 'tools/hosted-games/lib/arena-client-d556903a.js', 'd556903af3fd17c50da652b8682e3f7a3f625d49b4eb074557b89f4967aece25']);
export const LIBS_OPR = Object.freeze([['guard', 'tools/hosted-games/opr-guard.js', null, true], ...LIBS.map((l) => (l[0] === 'client' ? LIB_OPR : l[0] === 'hosted' ? HOSTED_OPR4 : l))]);

/**
 * UP OR DOWN v30's SCRIPTS (kanban #5126): Up or Down's frozen libraries (LIBS_BOOK), then version 26's React view as 1.9 signed it inline
 * (lib/updown-view-v26.js, the bytes of index-v26.html's first script) and its market screen (updown-v30-market.js), then the game script.
 */
/**
 * UP OR DOWN v33's CLIENT LIBRARY (kanban #3666, owner 2026-12-16 20:55Z): the same source as da745bfc built again after its comments were made
 * neutral (b675455b52: no machine names in the shipped bytes; a comment-only change, the code is the same). Up or Down's newest client takes it;
 * Rock Paper Scissors keeps LIB_KEY2 (its signed versions name their clients), and Up or Down v31/v32 keep their built packages on disk.
 */
export const LIB_UPDOWN = Object.freeze(['client', 'tools/hosted-games/lib/arena-client-89b93f40.js', '89b93f4015eb1bc08b135a086c48cbe9a5b13e9f32e54dd9f1f5ce65b411b8a0']);
/** UP OR DOWN v35's CLIENT LIBRARY (kanban #5414): the page's own of the same day - protocol 42, the pocket, one read of the chain for all. */
export const LIB_UD35 = Object.freeze(['client', 'tools/hosted-games/lib/arena-client-39a9dc45.js', '39a9dc45b85806918ef497ecdfd5d881fea155daa05d1ae7eacea3073e09cbf1']);
export const LIBS_UPDOWN_V30 = Object.freeze([...LIBS_BOOK.map((l) => (l[0] === 'client' ? LIB_UD35 : l[0] === 'hosted' ? HOSTED_UD35 : l)),   // v35; v34 keeps LIB_P42 and v33 LIB_UPDOWN on disk
  ['view', 'tools/hosted-games/lib/updown-view-v26.js', '228e87327049089a94d3e30636631743fdd2abaaa605efc1c5c2a657f823895e'],
  ['market', 'tools/hosted-games/updown-v30-market.js', null]]);
/** Up or Down v30's look: version 26's own <style> as 1.9 signed it, and what the hosted page adds (no inline style attributes under the play policy). */
export function updownStyle(root = ROOT) {
  return `${readFileSync(join(root, 'tools/hosted-games/lib/updown-v26.css'), 'utf8')}
/* the hosted client (kanban #5126): the view's hosts take no layout of their own; a refusal in red */
.v30-contents{display:contents}.v30-say{color:var(--dim,#8b95a5);font-size:13px;margin:8px 16px;white-space:pre-line}.v30-say:empty{display:none}.v30-say.bad{color:#ff8a80}#poly:not([href]){display:none}
/* v35 (kanban #451, #453): what the 1.9 page put into this client's frame and no hosted version had - the side's column one width on every card, a past
   order's status on its own line, the totals on a phone in one line - and a long word on a card (#3710) breaks inside its column */
.ord{grid-template-columns:72px minmax(0,1fr) fit-content(48%)}.ord .sd{display:block;text-align:center;padding-left:0;padding-right:0}.ord .st .chip2{white-space:normal;text-align:right}
.pastc .ph{flex-wrap:wrap;row-gap:3px}.pastc .ph .rd{flex:1 1 auto;min-width:0}.pastc .ph .fin{flex:1 0 100%;order:3;text-align:right}
.pastc .ph .sd{width:72px;flex:none;padding-left:0;padding-right:0;box-sizing:border-box;text-align:center}
@media (max-width:999px){#histhead{flex-wrap:wrap;row-gap:2px}#histhead .tot{flex:1 0 100%;text-align:left;white-space:nowrap;font-size:11px;overflow:hidden;text-overflow:ellipsis}}${barCss('--blue')}#load{margin:8px 16px}
`;
}
/** The exchange's look as the frozen library draws it (its XV_CSS), so the page carries it by hash and the library finds it (#xv-style). */
export function xvCss(root = ROOT) {
  const m = /\nconst XV_CSS = `([^`]*)`;/.exec(readFileSync(join(root, LIB_KEY2[1]), 'utf8'));
  if (!m) throw new Error('the frozen library has no XV_CSS');
  return m[1];
}

const STYLE = `:root{color-scheme:dark;--bg:#0b0e13;--panel:#141922;--line:#2a3242;--dim:#8b95a5;--btc:#f7931a;--win:#2fd38a;--loss:#ff5d5d;--draw:#9aa7ff}
*{box-sizing:border-box}html,body{margin:0;background:var(--bg);color:#e6edf3;font:15px/1.45 system-ui,-apple-system,sans-serif}
main{max-width:560px;margin:0 auto;padding:16px}
header{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:4px 0 12px}
h1{margin:0;font-size:22px}
button{font:inherit;cursor:pointer;border-radius:10px;border:1px solid var(--line);background:#1a2130;color:inherit}
button:disabled{opacity:.45;cursor:default}
#back{font-size:13px;padding:6px 12px;background:transparent;color:var(--dim)}
.chip{font:700 12px/1 system-ui;padding:6px 10px;border-radius:999px;border:1px solid var(--line);color:var(--dim)}
.chip.paid{color:var(--btc);border-color:#6b4310}.chip.free{color:var(--win);border-color:#1f5a43}
.card{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:16px;margin:12px 0}
#who{font-size:12px;color:var(--dim);overflow-wrap:anywhere}#clock{color:var(--dim);margin:6px 0 0}
.moves,.sides{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}.sides{grid-template-columns:repeat(2,1fr)}
.moves button,.sides button{padding:18px 6px;font-size:17px}.moves button.mine,.sides button.mine{border-color:var(--btc);color:var(--btc)}
.table{display:grid;grid-template-columns:1fr 1fr;gap:10px;text-align:center}.table div{font-size:13px;color:var(--dim)}.table b{display:block;font-size:20px;color:#e6edf3;margin-top:4px}
.verdict{text-align:center;font-size:22px;font-weight:700;margin:10px 0 0}.verdict.win{color:var(--win)}.verdict.loss{color:var(--loss)}.verdict.draw{color:var(--draw)}
#price{font-size:28px;font-weight:700}#strike{color:var(--dim)}
#say{color:var(--dim);margin:10px 0 0;white-space:pre-line}#say.bad{color:#ff8a80}`;

/** ROCK PAPER SCISSORS' LOOK (kanban #5122): the shared look and v14's stage - the 3D table, the hands on the move buttons, the big verdict. */
const RPS_STYLE = () => `${STYLE}
main{display:flex;flex-direction:column;min-height:100dvh;padding:10px 12px calc(10px + env(safe-area-inset-bottom))}
#arena{padding:8px}#arena .stagehost{display:none}
body.stage-on #arena .stagehost{display:block}
.stage{position:relative;height:min(46vh,420px);min-height:220px;margin:0 0 8px;border-radius:12px;overflow:hidden;background:radial-gradient(90% 70% at 50% 35%,#1d2a44 0%,#0f1524 55%,#090c14 100%)}
.stage canvas{position:absolute;inset:0;width:100%;height:100%;display:block}
.stage .ov{position:absolute;inset:0;pointer-events:none}
.moves{position:relative}.moves button{touch-action:manipulation;-webkit-tap-highlight-color:transparent}
.moves button span.ic{display:none}.moves button span.gl{display:block;font-size:34px;margin-bottom:4px}
body.stage-on .moves button span.ic{display:block;width:72px;height:72px;margin:-6px auto 0;font-size:0}
body.stage-on .moves button span.gl{display:none}
body.stage-on .moves button{padding:4px 4px 10px}
.moves canvas.hand-icons{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:1}
.moves button.chosen,.moves button.chosen:disabled{opacity:1;border-color:var(--btc);box-shadow:0 0 0 3px rgba(247,147,26,.25)}
.moves button.picked{border-color:var(--btc);box-shadow:0 0 0 3px rgba(247,147,26,.6)}
.verdict-big{position:fixed;inset:0;z-index:50;display:grid;place-items:center;pointer-events:none;background:radial-gradient(60% 40% at 50% 50%,rgba(0,0,0,.55),rgba(0,0,0,0) 70%);animation:vb 2.7s ease-out forwards}
.verdict-big b{font:900 clamp(56px,20vw,180px)/1 system-ui,-apple-system,sans-serif;letter-spacing:.06em;animation:vbIn .35s cubic-bezier(.2,1.6,.4,1) both}
.verdict-big.win b{color:#2fd38a;text-shadow:0 0 28px rgba(47,211,138,.85),0 6px 0 #0b5a3a}.verdict-big.loss b{color:#ff4d4d;text-shadow:0 0 28px rgba(255,77,77,.8),0 6px 0 #6a1010}
.verdict-big.draw b{color:#9aa7ff;text-shadow:0 0 24px rgba(154,167,255,.75),0 6px 0 #2b3170}
@keyframes vb{0%{opacity:0}8%{opacity:1}78%{opacity:1}100%{opacity:0}}@keyframes vbIn{from{transform:scale(1.8);opacity:0}to{transform:scale(1);opacity:1}}${barCss('--btc')}`;

/**
 * THE LOADING BAR (kanban #6259): a player waits seconds for the scripts and then for the round. The bar stands in the first HTML, so it is seen before any script.
 * Its width is the step that is done (#load data-at); between two steps it creeps and stops short of the next one. No script: 0; the first one: 1; the client
 * library, the big one: 2; all of them: 3; the game as its seats serve it: 4; the round and its committee: 5 (hosted.js); 6 and 7 are a game's own. The game
 * script takes it away when it is ready; an error or a refusal (#say turns bad) takes it away too.
 */
const barHtml = (label) => `<div id="load" role="progressbar" aria-label="${label}"><i></i></div>`;
// [done %, creeps to %, seconds] per step
const BAR_STEPS = [[4, 12, 3], [15, 55, 10], [60, 66, 4], [68, 74, 4], [76, 80, 4], [82, 86, 4], [88, 91, 6], [93, 97, 8]];
const barCss = (fill) => '\n#load{height:4px;margin:8px 0;border-radius:2px;overflow:hidden;background:var(--line)}'
  + `#load i{display:block;height:100%;background:var(${fill})}`
  + BAR_STEPS.map(([done, to, s], at) => `\n#load${at ? `[data-at="${at}"]` : ''} i{width:${done}%;animation:load${at} ${s}s ease-out forwards}@keyframes load${at}{to{width:${to}%}}`).join('')
  + '\n@media (prefers-reduced-motion:reduce){#load i{animation:none!important}}\n';
// inline, before the first script by hash, so it hears them arrive; the play policy allows it by its hash. arenaBar(step) only moves on, arenaBar() takes the bar away
const BAR_JS = `(function(w,d){var el=d.getElementById('load'),say=d.getElementById('say'),n=0;`
  + `var bar=w.arenaBar=function(at){if(!el)return;if(!at){el.remove();el=null}else if(at>(Number(el.getAttribute('data-at'))||0))el.setAttribute('data-at',at)};`
  + `d.addEventListener('load',function(e){if(e.target.tagName==='SCRIPT'&&n<2)bar(++n)},true);`
  + `d.addEventListener('DOMContentLoaded',function(){bar(3)});`
  + `w.addEventListener('error',function(e){var t=e.target.tagName;if(!t||t==='SCRIPT')bar()},true);`
  + `new w.MutationObserver(function(){if(/\\bbad\\b/.test(say.className))bar()}).observe(say,{attributes:true})})(window,document);`;

/**
 * UP OR DOWN v35's LAST WORD OF THE PAGE (kanban #6074), inline, so it runs even when the seat died while its scripts came (the play policy allows inline
 * code by its hash): the lobby that frames it is told whether they are all here. No secret in it: the round is in the address.
 */
const UPDOWN_TAIL = `(function(){var w=window,r=/^\\/play\\/([0-9a-f]{64})$/.exec(location.pathname);if(!r||w.parent===w)return;`
  + `w.parent.postMessage({type:'arena-hosted-up',v:1,round:r[1],state:w.ARENACLIENT&&w.ARENA_CURVE&&w.ARENA_HOSTED&&w.UpDownView&&w.ARENA_UPDOWN_MARKET&&w.ARENA_UPDOWN_V30?'here':'broken'},'*')})()`;
/** Each game's hosted client: its title, the body it shows, its own script. */
export const GAMES = Object.freeze({
  'rock-paper-scissors': { title: 'Rock Paper Scissors', script: 'tools/hosted-games/rps.js', prechoice: 'tools/hosted-games/rps-prechoice.json', libs: LIBS_RPS, style: RPS_STYLE, card: 5132, body: `<main>
<header><h1>Rock Paper Scissors</h1><span id="stake" class="chip">…</span></header>
<button id="back" type="button">Back to the lobby</button>
<p id="who">Reading the round from its nodes …</p>
${barHtml('Loading the round')}
<section class="card" id="arena"><div class="stagehost" id="stagehost"></div>
<div class="moves" id="moves"><button id="move-0" type="button"><span class="ic"></span><span class="gl">✊</span>Rock</button><button id="move-1" type="button"><span class="ic"></span><span class="gl">✋</span>Paper</button><button id="move-2" type="button"><span class="ic"></span><span class="gl">✌️</span>Scissors</button></div>
<p id="clock"></p></section>
<section class="card"><div class="table"><div>You<b id="mine">?</b></div><div>Opponent<b id="theirs">?</b></div></div><p id="verdict" class="verdict"></p></section>
<p id="say" role="status">Loading …</p>
</main>` },
  // UP OR DOWN v30 (kanban #5126, the owner 2026-12-15: "Es muss auch die alte UI her aus 1.9, die war perfekt"): version 26's screen - its
  // markup and look (arena-app-up-or-down client/index-v26.html, its <style> as signed in 1.9, updown-v26.css), its React view (lib/updown-view-v26.js)
  // and its script (updown-v30-market.js) - over v28/v29's order and settlement (updown-v30.js). The exchange's look (chart, depth, book) as the
  // frozen library draws it, inline here so its hash is allowed (the play policy takes no injected style). v28/v29's updown.js stays as it was.
  'btc-updown-15m': { title: 'Bitcoin Up or Down · 15 min', script: 'tools/hosted-games/updown-v30.js', libs: LIBS_UPDOWN_V30, style: updownStyle, card: 5126, body: `<button class="back" type="button" id="back" title="Back to Bitcoin Arena">&larr; Arena</button>
<header><h1>Bitcoin Up or Down<span class="arrows" aria-hidden="true"><span class="up">&#9650;</span><span class="down">&#9660;</span></span></h1><span id="kind-host" class="v30-contents"></span></header>
<div id="view" class="v30-contents"></div>
<p id="say" class="v30-say">Reading the market from its nodes …</p>
${barHtml('Loading the market')}
<style id="xv-style">${xvCss()}</style>`, tail: UPDOWN_TAIL },
  // ORANGE PILL RUN (kanban #3991 part 2, #3926 step 6): the game's own screen - its canvas, its sheets and its look (the style of its page,
  // packages/orange-pill-run/client/index.template.html, without the font sheet: the play policy loads nothing from elsewhere) - and one game
  // script built from the game's tree (opr-build.mjs): the simulation, the core, the renderer and the run's wire to the seats
  'orange-pill-run': { title: 'Orange Pill Run', card: 6084, script: 'tools/hosted-games/opr.js', libs: LIBS_OPR, style: oprStyle,
    viewport: 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover', body: `<header>
  <h1>Orange Pill Run</h1>
  <p id="who">Reading the round from its nodes …</p>
  <button id="back" type="button">Back to the lobby</button>
</header>
<div id="stage">
  <canvas id="cv" aria-label="Game"></canvas>
  <div class="sheet" id="intro">
    <div class="box intro">
      <h2>Orange Pill Run</h2>
      <p class="line" id="iLine">Run yesterday's Bitcoin chart. Tap to jump. Don't fall.</p>
      <dl class="facts" id="iFacts" hidden></dl>
      <div class="price" id="iPrice"></div>
      <p class="why" id="say" role="status">Loading …</p>
      ${barHtml('Loading the round')}
      <nav class="links"><a href="#rules" id="rulesLink">Rules</a></nav>
    </div>
  </div>
  <div class="sheet" id="result" hidden>
    <div class="box">
      <h2 id="rTitle"></h2>
      <p class="entry" id="rEntry" role="status"></p>
      <div class="tw"><table id="rScore"></table></div>
      <p class="eyebrow" id="bLine">Today's board</p>
      <div class="iboard"><table id="bTable"></table></div>
      <p class="why" id="rSay" role="status"></p>
      <div class="row"><button class="primary" id="againBtn" type="button">Back to the lobby</button></div>
    </div>
  </div>
  <div class="sheet" id="rules" hidden>
    <div class="box wide rules">
      <h2 id="rulesTitle">Rules</h2>
      <ol id="rulesList"></ol>
      <div class="row"><button class="primary" id="rulesBack" type="button">Back</button></div>
    </div>
  </div>
  <div id="pill" hidden role="status"></div>
  <div id="hint" hidden>Tap: small hop · hold: high jump</div>
  <div id="hudctl"><button class="snd" id="sndBtn" type="button" aria-label="Sound">🔊</button><span class="tag" id="modeTag">·</span></div>
</div>` },
});

/** ORANGE PILL RUN'S LOOK: its page's own style (the template's one <style>), and what the hosted header adds. */
const OPR_TEMPLATE = 'packages/orange-pill-run/client/index.template.html';
export function oprStyle(root = ROOT) {
  const m = /<style>([\s\S]*?)<\/style>/.exec(readFileSync(join(root, OPR_TEMPLATE), 'utf8'));
  if (!m) throw new Error(`${OPR_TEMPLATE} has no <style>`);
  return `${m[1]}/* the hosted client (kanban #3991): who hosts the round, the way back, a refusal in red */
header { flex-wrap: nowrap; align-items: center; } header p#who { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: .78rem; color: var(--dim); }
#back { flex: none; font-size: .8rem; padding: 6px 12px; background: transparent; color: var(--soft); }
.why.bad { color: var(--red) !important; } #rSay { margin-top: 8px !important; } #bTable td:nth-child(2) { text-align: left; font-family: ui-monospace, monospace; }
@media (max-width: 600px) { header h1 { display: none; } header p#who { display: block !important; } }${barCss('--btc')}`;
}

/** The scripts of a game's client, in load order: [{ key, path, hash, bytes }]. */
export function scriptsOf(game, root = ROOT) {
  const g = GAMES[game];
  if (!g) throw new Error(`no hosted client for ${game}: ${Object.keys(GAMES).join(', ')}`);
  return [...(g.libs || LIBS), ['game', g.script, null]].map(([key, p, pinned, inline]) => {
    const bytes = readFileSync(join(root, p)), hash = sha(bytes);
    if (pinned && hash !== pinned) throw new Error(`${p} is not the frozen library (sha-256 ${hash.slice(0, 16)}, pinned ${pinned.slice(0, 16)})`);
    return { key, path: p, hash, bytes, ...(inline ? { inline: true } : {}) };   // inline: stands in the client's own HTML, no asset
  });
}

/**
 * THE OPTIONS A PAGE MAY DRAW BEFORE THE GAME IS THERE (kanban #6934, spec comment 19108 on #6928): a data block in the client's own HTML, so the hash the signed manifest
 * names covers it. The browser neither runs nor shows it, and no page reads it yet; the client takes the pick by the message arena-prechoice.
 */
const preChoice = (g, root) => (g.prechoice ? `<script type="application/json" id="arena-prechoice">${readFileSync(join(root, g.prechoice), 'utf8').trim()}</script>\n` : '');

/** THE CLIENT'S BYTES (deterministic: the same tree gives the same file). */
export function clientHtml(game, root = ROOT) {
  const g = GAMES[game], s = scriptsOf(game, root);
  const tag = (a) => a.inline ? `<script>${a.bytes.toString('utf8')}</script>` : `<script src="/asset/${a.hash}" integrity="sha256-${b64(a.hash)}"></script>`;
  // the loading bar's script goes into the inline block that stands first, the guard's (kanban #6259)
  const tags = s.map((a, i) => (i === 0 && a.inline ? `<script>${a.bytes.toString('utf8')}${BAR_JS}</script>` : tag(a)));
  return Buffer.from(`<!doctype html>
<!-- SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0 -->
<!-- ${g.title}, the hosted client (kanban #${g.card || 3981}): built by tools/hosted-games/client.mjs. -->
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="${g.viewport || 'width=device-width, initial-scale=1, viewport-fit=cover'}">
<meta name="referrer" content="no-referrer">
<title>${g.title}</title>
<style>${g.style ? g.style(root) : STYLE}</style>
</head>
<body>
${g.body}
${g.body.includes('id="load"') && !s[0].inline ? `<script data-load>${BAR_JS}</script>\n` : ''}${tags.join('\n')}${g.tail ? `\n<script>${g.tail}</script>` : ''}
${preChoice(g, root)}</body>
</html>
`, 'utf8');
}

/** The client's sha256 (hex): what the game's 2.0 manifest names in clients[]. */
export const clientHash = (game, root = ROOT) => sha(clientHtml(game, root));

/** THE PACKAGE'S FILES: the client and its scripts, written to `out` (assets/<hash>.js) with hosted.json. Answers { client, assets }. */
export function buildPackage(game, out, root = ROOT) {
  const html = clientHtml(game, root), s = scriptsOf(game, root);
  mkdirSync(join(out, 'assets'), { recursive: true });
  const assets = s.filter((a) => !a.inline).map((a) => { const file = `assets/${a.hash}.js`; writeFileSync(join(out, file), a.bytes); return { hash: a.hash, type: 'js', size: a.bytes.length, file }; });
  writeFileSync(join(out, 'client.html'), html);
  const hosted = { game, client: sha(html), assets };
  writeFileSync(join(out, 'hosted.json'), JSON.stringify(hosted, null, 1) + '\n');
  return hosted;
}

/** A registration's clientUrls and assets from a built package (plugins.js: each read and hashed again at the node's start). */
export function registrationOf(out) {
  const dir = resolve(out), hosted = JSON.parse(readFileSync(join(dir, 'hosted.json'), 'utf8'));
  return { clientUrls: [pathToFileURL(join(dir, 'client.html')).href],
    assets: hosted.assets.map((a) => ({ url: pathToFileURL(join(dir, a.file)).href, type: a.type, hash: a.hash })) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [game, out] = process.argv.slice(2);
  if (!GAMES[game]) { console.error(`usage: client.mjs <${Object.keys(GAMES).join(' | ')}> [<out dir>]`); process.exit(2); }
  if (!out) { console.log(JSON.stringify({ game, client: clientHash(game) })); process.exit(0); }
  const p = buildPackage(game, resolve(out));
  console.log(JSON.stringify({ game, client: p.client, assets: p.assets.length, bytes: p.assets.reduce((n, a) => n + a.size, 0), out: resolve(out) }));
}
