// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6928: A HOSTED GAME'S CLIENT ASKS ITS LIBRARY ONLY FOR NAMES THAT ARE THERE. The bundle hands out a fixed list of names; a name a script calls and the list
// lacks is `undefined` in the page only. Here every name the game's scripts call is asked of the pinned library and of the game's own small build (its entry list in
// arena-client/tools). Rock Paper Scissors and Orange Pill Run, each with the shared part and the library client.mjs pins for it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scriptsOf } from '../../../tools/hosted-games/client.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname, req = createRequire(import.meta.url);
const build = (entry) => {
  const out = mkdtempSync(join(tmpdir(), 'arena-lib-'));
  execFileSync(process.execPath, [join(ROOT, 'packages/arena-client/tools/bundle.js')], { env: { ...process.env, ARENA_BUNDLE_OUT: out, ARENA_BUNDLE_ENTRY: entry }, stdio: ['ignore', 'ignore', 'inherit'] });
  return { lib: req(join(out, 'arena-client.js')), text: readFileSync(join(out, 'arena-client.js'), 'utf8') };
};
// one block per module, as the bundle marks them; the last one ends where the list of names begins
const blocks = (text) => new Map(text.slice(0, text.lastIndexOf('\nreturn {')).split('\n// ---- ').slice(1).map((b) => [b.slice(0, b.indexOf('\n')), b.trimEnd()]));

for (const [game, entryFile, own, atLeast] of [['rock-paper-scissors', 'entry-rps.json', ['rps.js', 'rps-stage.js'], 20], ['orange-pill-run', 'entry-opr.json', ['opr.js', 'opr-guard.js'], 15]]) {
const pinned = (key) => scriptsOf(game).find((s) => s.key === key).path;
const SCRIPTS = [pinned('hosted'), ...own.map((f) => `tools/hosted-games/${f}`)].map((f) => readFileSync(join(ROOT, f), 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, ''));
const ENTRY_AT = join(ROOT, 'packages/arena-client/tools', entryFile), ENTRY = JSON.parse(readFileSync(ENTRY_AT, 'utf8'));
const called = [...new Set(SCRIPTS.flatMap((s) => [...s.matchAll(/(?<![\w$.])C\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1])))].sort();
const listed = Object.values(ENTRY).flat().sort();

test(`#6928 ${game}: the scripts name the library in one way only, so that the names below are all of them`, () => {
  for (const s of SCRIPTS) { assert.doesNotMatch(s, /(?<![\w$.])C\s*\[/); assert.doesNotMatch(s, /\}\s*=\s*C\b/); assert.doesNotMatch(s, /ARENACLIENT\s*[.[]/); }
  assert.ok(called.length >= atLeast, `${called.length} names`);
});

test(`#6928 ${game}: every name the game calls is in its entry list, and nothing else is`, () => {
  assert.deepEqual(listed, called);
});

test(`#6928 ${game}: the pinned library hands out every name the game calls`, () => {
  const lib = req(join(ROOT, pinned('client')));
  assert.deepEqual(called.filter((n) => lib[n] === undefined), []);
});

test(`#6928 ${game}: the small build hands out every name the game calls, no other, and each of its modules is the full bundle\'s, byte for byte`, () => {
  const small = build(ENTRY_AT), full = build('');
  assert.deepEqual(Object.keys(small.lib).sort(), called);
  assert.deepEqual(called.filter((n) => small.lib[n] === undefined), []);
  const a = blocks(small.text), b = blocks(full.text);
  assert.ok(a.size > 50 && a.size < b.size, `${a.size} of ${b.size} modules`);
  assert.deepEqual([...a].filter(([name, body]) => b.get(name) !== body).map(([name]) => name), []);
  assert.ok(small.text.length < full.text.length * 0.75, `${small.text.length} of ${full.text.length}`);
});

test(`#6928 ${game}: a small build stops, with a clear line, when a module that stays hands on from one that does not`, () => {
  const entry = JSON.parse(readFileSync(ENTRY_AT, 'utf8'));
  delete entry['arena-protocol/src/donation-keys.js'];   // genesis.js hands on donationKeysForNetworkId from it
  const at = join(mkdtempSync(join(tmpdir(), 'arena-entry-')), 'entry.json'); writeFileSync(at, JSON.stringify(entry));
  assert.throws(() => execFileSync(process.execPath, [join(ROOT, 'packages/arena-client/tools/bundle.js')], { env: { ...process.env, ARENA_BUNDLE_OUT: mkdtempSync(join(tmpdir(), 'arena-lib-')), ARENA_BUNDLE_ENTRY: at }, stdio: 'pipe' }),
    (e) => /arena-protocol\/src\/genesis\.js hands on or imports from arena-protocol\/src\/donation-keys\.js/.test(String(e.stderr)));
});
}
