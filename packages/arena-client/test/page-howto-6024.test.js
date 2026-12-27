// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NEXT BLOCK'S HOW-TO PICTURES ARE ASKED FOR ONLY ON NEXT BLOCK'S SCREEN, AS WEBP (kanban #6024): its loading-page.js writes four <img> into
// #boot for every page, and a hidden <img> is fetched all the same - 1.9 MB beside every other game and the lobby. The page's own scripts
// around it are run here as the parser runs them, with a document that notes every address an <img> asks for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { sources } from '../../../tools/build-arena-page.mjs';

const UI = new URL('../../../src/arena-ui/', import.meta.url);
const HTML = readFileSync(new URL('index.html', UI), 'utf8');
const PLACED = new URL('../../nextblock/page/loading-page.js', import.meta.url);
// the line of the pinned loading-page.js that writes the pictures (the app is placed by tools/fetch-apps.mjs, not tracked here)
const HOWTO_LINE = 'track.insertAdjacentHTML(\'beforebegin\', \'<div id="howto"><img src="howto-1.png" alt="How to play, 1 of 4"><img src="howto-2.png" alt="How to play, 2 of 4"><img src="howto-3.png" alt="How to play, 3 of 4"><img src="howto-4.png" alt="How to play, 4 of 4"></div>\');';
const WEBP = [1, 2, 3, 4].map((n) => `howto-${n}.webp`);

/** The loading screen's markup step: the placed script's first part (the second only measures the panel), else its how-to line. */
function loadingPage() {
  if (!existsSync(PLACED)) return `const track = document.getElementById('track');\n${HOWTO_LINE}`;
  const src = readFileSync(PLACED, 'utf8');
  assert.ok(src.includes(HOWTO_LINE), 'the placed loading-page.js writes the pictures as this test knows it');
  return src.slice(0, src.indexOf("// UNITY'S LOBBY PANEL"));
}

/** A document that holds what these scripts touch, and notes every how-to picture an <img> asks for. */
function fakePage(classes) {
  const imgs = [], asked = [], cls = new Set(classes);
  const ask = (src) => { if (/howto-/.test(src)) asked.push(src); };
  class El {
    insertAdjacentHTML(where, html) {
      for (const m of String(html).matchAll(/<img\b([^>]*)>/g)) {
        const attrs = Object.fromEntries([...m[1].matchAll(/([\w-]+)="([^"]*)"/g)].map((a) => [a[1], a[2]]));
        const img = { attrs, getAttribute: (k) => attrs[k] ?? null, setAttribute: (k, v) => { attrs[k] = v; if (k === 'src') ask(v); }, removeAttribute: (k) => { delete attrs[k]; } };
        imgs.push(img);
        if (attrs.src) ask(attrs.src);
      }
    }
  }
  const els = { boot: new El(), track: new El(), stage: new El() };
  const classList = { contains: (c) => cls.has(c), add: (...c) => c.forEach((x) => cls.add(x)), remove: (...c) => c.forEach((x) => cls.delete(x)) };
  const document = { documentElement: { classList }, body: new El(), getElementById: (id) => els[id] || null,
    querySelectorAll: (q) => (q === '#howto img[data-src]' ? imgs.filter((i) => i.attrs['data-src']) : []) };
  return { window: {}, document, imgs, asked, els };
}

/** #boot's scripts from #stage to the backup warning, in their order, as the parser runs them. */
function parseBoot(page) {
  const from = HTML.indexOf('<div id="stage">'), to = HTML.indexOf('<div id="arena-backup-warn"', from);
  assert.ok(from > 0 && to > from);
  const region = HTML.slice(from, to).replace(/<!--[\s\S]*?-->/g, '');
  let loaded = 0;
  for (const m of region.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    const external = /src="legacy\/games\/nextblock\/loading-page\.js"/.test(m[1]);
    if (external) loaded += 1;
    new Function('window', 'document', external ? loadingPage() : m[2])(page.window, page.document);
  }
  assert.equal(loaded, 1, 'the loading page runs once');
  return page;
}

/** The page's own lines that turn the screen into Next Block's once it is the game chosen. */
function choose(page, unity) {
  const from = HTML.indexOf("      if (window.ARENA_UNITY && document.documentElement.classList.contains('arena-root'))");
  const to = HTML.indexOf('      if (window.ARENA_BOOT_PANEL) window.ARENA_BOOT_PANEL();', from);
  assert.ok(from > 0 && to > from);
  page.window.ARENA_UNITY = unity;
  new Function('window', 'document', HTML.slice(from, to))(page.window, page.document);
}

test('the lobby and another game ask for no how-to picture', () => {
  assert.deepEqual(parseBoot(fakePage(['other-game', 'arena-root'])).asked, [], 'the lobby');
  assert.deepEqual(parseBoot(fakePage(['other-game'])).asked, [], 'another game');
  const lobby = parseBoot(fakePage(['other-game', 'arena-root']));
  choose(lobby, false);
  assert.deepEqual(lobby.asked, [], 'another game chosen in the lobby');
});

test('Next Block asks for all four, as WEBP: at its own page, and once it is chosen in the lobby', () => {
  assert.deepEqual(parseBoot(fakePage([])).asked, WEBP);
  const lobby = parseBoot(fakePage(['other-game', 'arena-root']));
  choose(lobby, true);
  assert.deepEqual(lobby.asked, WEBP);
  choose(lobby, true);
  assert.deepEqual(lobby.asked, WEBP, 'each asked once');
  assert.ok(!Object.prototype.hasOwnProperty.call(lobby.els.track, 'insertAdjacentHTML'), 'the element has its own method back');
});

test('the WEBP pictures have the size of the PNGs, which stay; the page build takes all eight', () => {
  const listed = sources();
  let png = 0, webp = 0;
  for (const n of [1, 2, 3, 4]) {
    const p = readFileSync(new URL(`howto-${n}.png`, UI)), w = readFileSync(new URL(`howto-${n}.webp`, UI));
    assert.equal(w.toString('latin1', 0, 4) + w.toString('latin1', 8, 16), 'RIFFWEBPVP8X', `howto-${n}.webp: a WEBP with its canvas named`);
    assert.deepEqual([w.readUIntLE(24, 3) + 1, w.readUIntLE(27, 3) + 1], [p.readUInt32BE(16), p.readUInt32BE(20)], `howto-${n}: the same pixel size`);
    assert.ok(listed[`howto-${n}.png`] && listed[`howto-${n}.webp`], `howto-${n} is in the page`);
    png += p.length; webp += w.length;
  }
  assert.ok(webp * 6 < png, `${webp} bytes of WEBP against ${png} of PNG`);
});
