// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4531 (the owner 2026-12-12: "checking its software…" 5 s+ per node, "verifying files 23/52" too slow; measured on arena-verify.github.io
// in Chrome on a test machine at a phone's size: every card's verdict at 6.5 s first visit, 3.2 s repeat): this page's own files are checked once for
// all nodes; a node's last verdict for the bundle it runs is shown at once and checked again behind it; Choose waits for the fresh verdict;
// before the move to the node's /site/ no file of the node is downloaded here (its guard checks each one as it loads).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LIGHT_KEY, LIGHT_KEPT_MS, FED_PICK_MS } from '../src/verify-page.js';

const VP = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');

test('#4531 the own-directory check runs once per file set, not once per node', () => {
  assert.match(VP, /const ownOnce = \(files\) => \{ const k = \[\.\.\.files\]/);
  assert.match(VP, /const own = await ownOnce\(new Map\(ownFiles\(\)\.filter\(/);
  assert.match(VP, /const ownFiles = \(\) => .*'arena-client\.js'.*'index\.html'/);
  assert.doesNotMatch(VP.slice(VP.indexOf('const lightFresh'), VP.indexOf('const ask = (endpoint)')), /checkOwnDirectory\(/);
});

test('#4531 a node\'s kept verdict is shown at once, only for the bundle it runs, and never chooses by itself', () => {
  assert.equal(LIGHT_KEY, 'arena.verify.light');
  assert.equal(LIGHT_KEPT_MS, 86400000);
  const kl = VP.slice(VP.indexOf('const keptLight = '), VP.indexOf('\n', VP.indexOf('const keptLight = ')));
  const keptLight = new Function('lightKept', 'LIGHT_KEPT_MS', kl.replace('const keptLight = ', 'return ') + ';');
  const now = Date.now();
  const f = keptLight({ a: { bundle: 'b1', ok: true, line: 'ok', at: now } }, LIGHT_KEPT_MS);
  assert.deepEqual(f({ node: 'a', release: { bundle: 'b1' } }), { ok: true, line: 'ok', kept: true });
  assert.equal(f({ node: 'a', release: { bundle: 'b2' } }), null, 'another bundle: checked afresh');
  assert.equal(keptLight({ a: { bundle: 'b1', ok: true, line: 'ok', at: now - 2 * LIGHT_KEPT_MS } }, LIGHT_KEPT_MS)({ node: 'a', release: { bundle: 'b1' } }), null);
  assert.match(VP, /if \(!l \|\| !l\.ok \|\| !l\.c \|\| !keys \|\| !keys\.has\(n\.node\)\) return;/, 'a kept verdict suggests and auto-chooses nothing');
  assert.match(VP, /if \(!l \|\| l\.kept\) \{ sw\.textContent = '\\u2026'; l = await lightOf\(n\); \}/);
});

test('#4531 no node file is downloaded before the move to the node\'s guarded /site/', () => {
  const g = VP.slice(VP.indexOf('const goFast = async'), VP.indexOf('const fastStart = async'));
  assert.match(g, /if \(redirectMode\) \{ fullCheck = null; say\('bar-files'/);
  assert.ok(g.indexOf('if (redirectMode)') < g.indexOf('fullCheck = checkPick('));
});

test('#4531 the handover carries the federation the verified records name, read within FED_PICK_MS (and the wait for the guardians\' keys) from the checked census', () => {
  assert.equal(FED_PICK_MS, 5000);
  const f = VP.slice(VP.indexOf('const readFederation = async'), VP.indexOf('const goNodeSite = async'));
  assert.match(f, /federationStatuses\(\{ nodes, census: ch\.entries, verify: pageCurve\.verify, censusHeight: ch\.height, guardianKeysOf: fedKeys\.guardianKeysOf \}\)/);
  assert.match(f, /depositFederation\(\{ lobbyInvite: null, statuses, known: federationIsKnown \}\)/);
  assert.match(VP, /if \(ch && ch\.ok && ch\.entries\) checkedCensus = ch;/);
  assert.match(VP, /keys: new Set\(entries\.map\(\(e\) => hex\(e\.pubkey\)\)\), entries, round: id/);
});

test('#6928 the page reads its whole own directory only where the app runs from it; a player who goes on to the node\'s /site/ downloads none of it beside his sign-in', async () => {
  const src = VP.slice(VP.indexOf('  const goFast = async'), VP.indexOf('  const fastStart = async')), go = async (redirectMode) => {
    const read = [], picked = []; await new Function('redirectMode', 'checkOwnDirectory', 'applyPick', 'T', 'say', '$', 'checkPick', 'hostName', 'location', `let picked = null, fullCheck = null, localOk = false, listNetwork = null;\n${src}\nreturn goFast;`)(
      redirectMode, async (files) => { read.push(files); return { ok: true }; }, (n) => picked.push(n.node), () => {}, () => {}, () => ({}), async () => ({ ok: true, verified: 1 }), String, { href: 'https://login.example/login.html' })({ node: 'n', endpoint: 'https://n' }, { files: new Map([['a', {}]]) });
    return [read.length, picked.join()]; };
  assert.deepEqual(await go(true), [0, 'n']); assert.deepEqual(await go(false), [1, 'n'], 'the framed lobby, or a browser without service workers: read ahead as before');
  // what decides is where it was: the page's own arena-client.js against the node's release before every sign-in, and every file before the framed app gets its address
  assert.equal((VP.match(/await checkOwnDirectory\(new Map\(ownFiles\(\)\.filter/g) || []).length, 5);   // the fifth: a node looked at in place of one without rounds for a pocket (kanban #6586)
  assert.match(VP, /const own = await checkOwnDirectory\(checked\.files, location\.href\);\n    if \(seed !== who\) return;\n    if \(!own\.ok\) \{ launchError\(picked, own\); return; \}/);
  assert.match(VP, /if \(redirectMode && checked && checked\.listText\) goNodeSite\(\); else runApp\(\);/);
});
