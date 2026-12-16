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
 * ORANGE PILL RUN V4'S OWN LIBRARY (kanban #5125): the paid day round of protocol 43 - its entry with the stake lock, the lock's one expiry
 * height and the network manifests the lock is checked against - is read only by the page bundle as built with #5125 (SUPPORTED up to
 * 43), frozen here beside the others: arena-client.js e16ff0ad, this tree's bundle with the source comments of b675455b52 and one more comment
 * in neutral words (code the same; the two differ in five comment lines). Versions 1 to 3 keep theirs: their clients, manifests and game ids
 * do not move.
 */
export const LIB_OPR_V4 = Object.freeze(['client', 'tools/hosted-games/lib/arena-client-e16ff0ad.js', 'e16ff0ad3facffa50736b2b31ce7673ffe1c6689cfb7769d0517e6b6e289fc32']);
export const LIBS_OPR_V4 = Object.freeze(LIBS.map((l) => (l[0] === 'client' ? LIB_OPR_V4 : l)));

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

/** Each game's hosted client: its title, the body it shows, its own script. */
export const GAMES = ({
  'rock-paper-scissors': { title: 'Rock Paper Scissors', script: 'tools/hosted-games/rps.js', body: `<main>
<header><h1>Rock Paper Scissors</h1><span id="stake" class="chip">…</span></header>
<button id="back" type="button">Back to the lobby</button>
<p id="who">Reading the round from its nodes …</p>
<section class="card"><div class="moves"><button id="move-0" type="button">✊ Rock</button><button id="move-1" type="button">✋ Paper</button><button id="move-2" type="button">✌️ Scissors</button></div>
<p id="clock"></p></section>
<section class="card"><div class="table"><div>You<b id="mine">?</b></div><div>Opponent<b id="theirs">?</b></div></div><p id="verdict" class="verdict"></p></section>
<p id="say">Loading …</p>
</main>` },
  'btc-updown-15m': { title: 'Up or Down', script: 'tools/hosted-games/updown.js', libs: LIBS_BOOK, card: 4414, body: `<main>
<header><h1>Up or Down</h1><span id="stake" class="chip">…</span></header>
<button id="back" type="button">Back to the lobby</button>
<p id="who">Reading the market from its nodes …</p>
<section class="card"><div id="price">–</div><div id="strike"></div><p id="clock"></p></section>
<section class="card"><div class="sides"><button id="side-0" type="button">▲ Up</button><button id="side-1" type="button">▼ Down</button></div></section>
<section class="card"><div class="table"><div>Your pick<b id="mine">–</b></div><div>Outcome<b id="outcome">–</b></div></div><p id="verdict" class="verdict"></p></section>
<p id="say">Loading …</p>
</main>` },
  // ORANGE PILL RUN (kanban #3991 part 2, #3926 step 6): the game's own screen - its canvas, its sheets and its look (the style of its page,
  // packages/orange-pill-run/client/index.template.html, without the font sheet: the play policy loads nothing from elsewhere) - and one game
  // script built from the game's tree (opr-build.mjs): the simulation, the core, the renderer and the run's wire to the seats
  'orange-pill-run': { title: 'Orange Pill Run', card: 3991, script: 'tools/hosted-games/opr.js', style: oprStyle,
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
      <p class="eyebrow" id="potLine" hidden>Today's pot</p>
      <div class="iboard"><table id="pTable" hidden></table></div>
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
// ORANGE PILL RUN V4 (kanban #5125 rule 9): the same screen - with room on the result sheet for a paid day's pot (the stake, the players, the
// pot, each place's share and payout and this player's place, as the round's seats name them: hosted-run.js showPot) - and its own library,
// LIB_OPR_V4. Versions 1 to 3 keep the packages built for them (packages/orange-pill-run/hosted, hosted-v2, and the seats' hosted-v3).
GAMES['orange-pill-run-v4'] = Object.freeze({ ...GAMES['orange-pill-run'], card: 5125, libs: LIBS_OPR_V4 });
Object.freeze(GAMES);

/** ORANGE PILL RUN'S LOOK: its page's own style (the template's one <style>), and what the hosted header adds. */
const OPR_TEMPLATE = 'packages/orange-pill-run/client/index.template.html';
export function oprStyle(root = ROOT) {
  const m = /<style>([\s\S]*?)<\/style>/.exec(readFileSync(join(root, OPR_TEMPLATE), 'utf8'));
  if (!m) throw new Error(`${OPR_TEMPLATE} has no <style>`);
  return `${m[1]}/* the hosted client (kanban #3991): who hosts the round, the way back, a refusal in red */
header { flex-wrap: nowrap; align-items: center; } header p#who { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: .78rem; color: var(--dim); }
#back { flex: none; font-size: .8rem; padding: 6px 12px; background: transparent; color: var(--soft); }
.why.bad { color: var(--red) !important; } #rSay { margin-top: 8px !important; } #bTable td:nth-child(2) { text-align: left; font-family: ui-monospace, monospace; }
@media (max-width: 600px) { header h1 { display: none; } header p#who { display: block !important; } }
`;
}

/** The scripts of a game's client, in load order: [{ key, path, hash, bytes }]. */
export function scriptsOf(game, root = ROOT) {
  const g = GAMES[game];
  if (!g) throw new Error(`no hosted client for ${game}: ${Object.keys(GAMES).join(', ')}`);
  return [...(g.libs || LIBS), ['game', g.script, null]].map(([key, p, pinned]) => {
    const bytes = readFileSync(join(root, p)), hash = sha(bytes);
    if (pinned && hash !== pinned) throw new Error(`${p} is not the frozen library (sha-256 ${hash.slice(0, 16)}, pinned ${pinned.slice(0, 16)})`);
    return { key, path: p, hash, bytes };
  });
}

/** THE CLIENT'S BYTES (deterministic: the same tree gives the same file). */
export function clientHtml(game, root = ROOT) {
  const g = GAMES[game], s = scriptsOf(game, root);
  const tag = (a) => `<script src="/asset/${a.hash}" integrity="sha256-${b64(a.hash)}"></script>`;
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
${s.map(tag).join('\n')}
</body>
</html>
`, 'utf8');
}

/** The client's sha256 (hex): what the game's 2.0 manifest names in clients[]. */
export const clientHash = (game, root = ROOT) => sha(clientHtml(game, root));

/** THE PACKAGE'S FILES: the client and its scripts, written to `out` (assets/<hash>.js) with hosted.json. Answers { client, assets }. */
export function buildPackage(game, out, root = ROOT) {
  const html = clientHtml(game, root), s = scriptsOf(game, root);
  mkdirSync(join(out, 'assets'), { recursive: true });
  const assets = s.map((a) => { const file = `assets/${a.hash}.js`; writeFileSync(join(out, file), a.bytes); return { hash: a.hash, type: 'js', size: a.bytes.length, file }; });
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
