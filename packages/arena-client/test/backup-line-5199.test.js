// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5199: a wallet the login page made (12 words, shown there; its encrypted backup on the nodes) got "This wallet has no backup ...
// write your 24 words down now" on the lobby's first loading screen - the line the page shows before its client is read. A wallet brought in
// (arena.player.seed.from = imported) is backed up, as the client's paint says (seedBroughtIn); the early line now says so too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const at = HTML.indexOf("// FROM THE LOADING SCREEN'S FIRST FRAME (kanban #1033)");
const SCRIPT = HTML.slice(at, HTML.indexOf('</script>', at));

function run({ from = null, quiet = null }) {
  const el = { notice: { textContent: '' }, warn: { style: { display: 'none' } } };
  const session = new Map(from ? [['arena.player.seed.from', from]] : []), local = new Map(quiet ? [['arena.backup.quiet', quiet]] : []);
  const ctx = vm.createContext({
    window: { ARENA_BROWSER_STORE: () => ({ getItem: (k) => local.get(k) ?? null }) },
    sessionStorage: { getItem: (k) => session.get(k) ?? null },
    document: { getElementById: (id) => (id === 'arena-backup-notice' ? el.notice : id === 'arena-backup-warn' ? el.warn : null) },
  });
  vm.runInContext(SCRIPT, ctx);
  return { text: el.notice.textContent, shown: el.warn.style.display === 'flex' };
}

test('#5199 the first loading screen: no backup line for a wallet brought in (the login page\'s); a wallet made here still gets it', () => {
  assert.ok(at > 0 && SCRIPT.length > 100, 'the early script is found');
  assert.deepEqual(run({ from: 'imported' }), { text: '', shown: false }, 'the login page\'s wallet: no "write your 24 words"');
  assert.deepEqual(run({ from: 'pocket' }), { text: '', shown: false }, 'the pocket\'s wallet: as before');
  const minted = run({ from: 'minted' });
  assert.equal(minted.shown, true); assert.match(minted.text, /write your 24 words down now/);
  assert.equal(run({}).shown, true, 'no wallet known yet: as before');
  assert.equal(run({ from: 'minted', quiet: '1' }).shown, false, 'the last paint found a backup: as before');
});

test('#5199 the client\'s paint and the early line agree: a brought-in wallet is backed up in both', () => {
  assert.match(HTML, /const seedBroughtIn = \(\) => \{ try \{ return sessionStorage\.getItem\('arena\.player\.seed\.from'\) === 'imported'; \}/);
  assert.match(HTML, /return \(st && seed\) \? \(seedBroughtIn\(\) \? '' : ARENACLIENT\.backupLine\(st, seed\)\)/);
  assert.match(SCRIPT, /sessionStorage\.getItem\('arena\.player\.seed\.from'\) !== 'imported'/);
});
