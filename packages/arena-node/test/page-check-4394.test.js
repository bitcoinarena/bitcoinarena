// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE RULING ON THE PAGE CHECKS (kanban #4394, comment 12711, for #3997): Q2 the entry document is named on its own line of PAGE-SHA256SUMS;
// Q3 a listed file answered 404/410 is a mismatch (unproven), no answer / 5xx stays "no answer"; Q4 a check the subject asked for is
// marked so (and pushed); Q5 a place is "outdated" only 24 h after the newest pointer was first held, "matches release <older>" before;
// Q6 a mismatch carried with its proof outlives 30 days.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { pageHashesText, parsePageHashes } from '../src/app-bundle.js';
import { entryOf, pathsToCheck, compareFiles, createCheckPlan, createPageCheckBook } from '../src/page-checks.js';
import { encodePageCheck, decodePageCheck, pageStateOf, pathHashOf, RESULT, STATE, DAY_MS } from '../../arena-client/src/page-check.js';

const FILES = { 'index.html': 'a', 'verify.html': 'v', 'start.html': 's', 'x.js': 'x()' };
const secretOf = (i) => Uint8Array.from(Buffer.alloc(32, i));
const keyOf = (i) => schnorr.getPublicKey(secretOf(i));
const NOW = 1_800_000_000_000;
const check = ({ checker, result = RESULT.MATCH, atMs = NOW - 3600e3, bundle = 'aa'.repeat(32), subject = keyOf(9) }) =>
  decodePageCheck(encodePageCheck({ subject, checker: keyOf(checker), bundle: Buffer.from(bundle, 'hex'), result, pathHash: pathHashOf('x.js'), atMs }, secretOf(checker)));

test('#4394 Q2: "entry <path>" after the csp lines names the entry document; one that is not a listed file does not stand', () => {
  const named = parsePageHashes(pageHashesText({ csp: 'x', entry: 'start.html', files: FILES }));
  assert.equal(named.entry, 'start.html');
  assert.equal(entryOf(named.files, named.entry), 'start.html');
  const p = pathsToCheck(named.files, { entry: named.entry, random: Math.random });
  assert.equal(p[0], 'start.html'); assert.equal(p.length, 4);
  assert.equal(pathsToCheck(named.files, { full: true, entry: named.entry })[0], 'start.html', 'the full check reads the entry first too');
  const plain = parsePageHashes(pageHashesText({ csp: 'x', files: FILES }));
  assert.equal(plain.entry, null); assert.equal(entryOf(plain.files, plain.entry), 'verify.html', 'without the line: verify.html');
  assert.throws(() => pageHashesText({ csp: 'x', entry: 'nope.html', files: FILES }));
  const bad = Buffer.from(pageHashesText({ csp: 'x', entry: 'start.html', files: FILES }).toString().replace('entry start.html', 'entry nope.html'));
  assert.throws(() => parsePageHashes(bad), /not one of its files/);
});

test('#4394 Q3: 404 or 410 for a listed file is a mismatch (unproven); no answer, a timeout or a 5xx is "no answer"', async () => {
  const list = parsePageHashes(pageHashesText({ csp: 'x', files: FILES }));
  const at = (status) => async () => ({ status, bytes: null, headers: {} });
  for (const s of [404, 410]) { const r = await compareFiles({ list, paths: ['x.js'], get: at(s), headers: false }); assert.equal(r.result, RESULT.MISMATCH, String(s)); assert.equal(r.served, null); }
  for (const s of [0, 500, 503]) assert.equal((await compareFiles({ list, paths: ['x.js'], get: at(s), headers: false })).result, RESULT.NO_ANSWER, String(s));
});

test('#4394 Q4: a check the subject asked for is due at once and marked asked', () => {
  let now = NOW;
  const plan = createCheckPlan({ nowMs: () => now, random: () => 0.99 });
  plan.due(['s']);
  plan.soon('s');
  assert.deepEqual(plan.due(['s']), [{ subject: 's', full: false, asked: true }]);
});

test('#4394 Q5: a place on an older release is "matches release <older>" until 24 h after the newest pointer was first held, then "outdated"', () => {
  const older = [1, 2, 3].map((i) => check({ checker: i, bundle: 'cc'.repeat(32) }));
  const ops = (k) => k;
  const fresh = pageStateOf(older, { nowMs: NOW, operatorOf: ops, newestBundle: 'aa'.repeat(32), newestSinceMs: NOW - 5 * 3600e3 });
  assert.equal(fresh.state, STATE.MATCHES); assert.equal(fresh.bundle, 'cc'.repeat(32)); assert.equal(fresh.older, true);
  const late = pageStateOf(older, { nowMs: NOW, operatorOf: ops, newestBundle: 'aa'.repeat(32), newestSinceMs: NOW - 2 * DAY_MS });
  assert.equal(late.state, STATE.OUTDATED);
});

test('#4394 Q6: a mismatch carried with the subject\'s serving header outlives 30 days; one without it does not', () => {
  const db = new DatabaseSync(':memory:');
  let now = NOW;
  const book = createPageCheckBook({ db, nowMs: () => now, isCensusNode: () => true });
  const withProof = check({ checker: 1, result: RESULT.MISMATCH, atMs: NOW - 60e3 });
  const without = check({ checker: 2, result: RESULT.MISMATCH, atMs: NOW - 60e3 });
  book.take(withProof.hex, { path: 'x.js', served: `v1 ${'ab'.repeat(32)} 5 ${'cd'.repeat(64)}` });
  book.take(without.hex);
  now = NOW + 31 * DAY_MS; book.prune();
  const left = book.since(0);
  assert.equal(left.length, 1); assert.equal(left[0].checker, withProof.checker);
});

test('#4396 Q5: POST /served-proof takes a signed serving header only, of a census node - the page\'s word alone is refused', async () => {
  const { joinedWithLock } = await import('./lock-fixture.js');
  const was = process.env.ARENA_PAGE_CHECK; process.env.ARENA_PAGE_CHECK = '0';
  const s = await joinedWithLock({});
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const post = (b) => fetch(`${base}/served-proof`, { method: 'POST', body: JSON.stringify(b) });
    const body = { path: 'x.js', bodyHash: 'ab'.repeat(32), sums: 's', sigs: 'g', pageHashes: 'p' };
    const none = await post(body);
    assert.equal(none.status, 400); assert.match(await none.text(), /proves nothing/);
    const r = await post({ ...body, header: `v1 ${'ab'.repeat(32)} 5 ${'cd'.repeat(64)}` });
    assert.equal(r.status, 409, 'not a node of this seat\'s census');
    assert.equal((await post({ header: 'x' })).status, 400);
  } finally {
    if (was === undefined) Reflect.deleteProperty(process.env, 'ARENA_PAGE_CHECK'); else process.env.ARENA_PAGE_CHECK = was;
    await s.d.close();
  }
});
