// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// EVERY NODE CHECKS EVERY OTHER'S PAGE AND THE LOGIN PAGE'S MAIN PLACE (kanban #3997, #3930 step 5; spec §24C.2, §24C.5): the PAGE_CHECK
// wire format (type 0x58), the node-list states, the check of a node (signed sums, the list a line of them, each file's size, hash and
// policy header), of a place (an older release: outdated, not mismatch), the plan (light in every 6 h, full every day), the book (census
// checkers only, a mismatch PROVEN by the subject's own serving header), and the seat's doors.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, generateKeyPairSync, sign as edSign } from 'node:crypto';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodePageCheck, decodePageCheck, pageStateOf, pageStateLine, pathHashOf, placeSubjectOf, RESULT, STATE, PAGE_CHECK_BYTES, TYPE_PAGE_CHECK, DAY_MS } from '../../arena-client/src/page-check.js';
import { checkNode, checkPlace, createCheckPlan, createPageCheckBook, signCheck, provenBy, pathsToCheck, entryOf, appServedSubject, BROWSER_HEADERS } from '../src/page-checks.js';
import { pageHashesText, parsePageHashes, policyHeaderOf } from '../src/app-bundle.js';
import { servedHeader, servedStands, SERVED_HEADER, SERVED_KIND } from '../../arena-protocol/src/served-sig.js';
import * as pubs from '../../arena-installer/src/release-publishers.js';
import { joinedWithLock } from './lock-fixture.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const hex = (b) => Buffer.from(b).toString('hex');
const secretOf = (i) => Uint8Array.from(Buffer.alloc(32, i));
const keyOf = (i) => schnorr.getPublicKey(secretOf(i));
const NOW = 1_800_000_000_000;

function check({ subject = keyOf(9), checker = 1, result = RESULT.MATCH, atMs = NOW - 3600e3, bundle = 'aa'.repeat(32), path = 'verify.html', body = 'bb'.repeat(32) } = {}) {
  return decodePageCheck(encodePageCheck({ subject, checker: keyOf(checker), bundle: Buffer.from(bundle, 'hex'), result, pathHash: pathHashOf(path), bodyHash: Buffer.from(body, 'hex'), atMs }, secretOf(checker)));
}

test('#3997 PAGE_CHECK 0x58: 236 bytes, every field read back, the checker\'s BIP-340 signature under tag ARENA/v1/PageCheck', () => {
  const c = check({ result: RESULT.MISMATCH });
  assert.equal(PAGE_CHECK_BYTES, 236); assert.equal(TYPE_PAGE_CHECK, 0x58);
  assert.equal(c.hex.length, 472); assert.equal(c.valid, true);
  assert.equal(c.subject, hex(keyOf(9))); assert.equal(c.checker, hex(keyOf(1))); assert.equal(c.result, 1); assert.equal(c.version, 1);
  assert.equal(c.pathHash, hex(pathHashOf('verify.html'))); assert.equal(c.atMs, NOW - 3600e3);
  const b = Buffer.from(c.hex, 'hex'); b[99] = 0;   // a mismatch turned into a match
  assert.equal(decodePageCheck(b).valid, false);
  assert.throws(() => decodePageCheck(b.subarray(1)));
  const t = Buffer.from(c.hex, 'hex'); t[0] = 0x57; assert.throws(() => decodePageCheck(t), /not a PAGE_CHECK/);
  assert.throws(() => encodePageCheck({ subject: keyOf(9), checker: keyOf(1), bundle: Buffer.alloc(32), result: 4, atMs: 1 }, secretOf(1)));
  assert.equal(hex(placeSubjectOf('https://arena-verify.github.io/')), sha(Buffer.from('https://arena-verify.github.io/')));
});

test('#3997 node-list states (§24C.2): 3 checkers of 2 operators match; a quorum or a proven mismatch lists it apart; 24 h of matches heal it', () => {
  const ops = { [hex(keyOf(1))]: 'A', [hex(keyOf(2))]: 'A', [hex(keyOf(3))]: 'B', [hex(keyOf(4))]: 'A' };
  const operatorOf = (k) => ops[k] || null;
  const st = (cs, o = {}) => pageStateOf(cs, { nowMs: NOW, operatorOf, ...o });
  assert.equal(st([]).state, STATE.NOT_CHECKED);
  assert.equal(st([check({ checker: 1 }), check({ checker: 2 })]).state, STATE.NOT_CHECKED, 'two checkers are not enough');
  assert.equal(st([check({ checker: 1 }), check({ checker: 2 }), check({ checker: 4 })]).state, STATE.NOT_CHECKED, 'three checkers of ONE operator are not enough');
  const m = st([check({ checker: 1 }), check({ checker: 2 }), check({ checker: 3 })]);
  assert.equal(m.state, STATE.MATCHES); assert.equal(m.checkers, 3); assert.equal(m.operators, 2);
  assert.equal(pageStateLine(m, { release: { version: '2026.2.0', publisherName: 'Bitcoin Arena' } }), 'page matches release 2026.2.0 of Bitcoin Arena');
  assert.equal(st([check({ checker: 1, atMs: NOW - DAY_MS - 1 }), check({ checker: 2 }), check({ checker: 3 })]).state, STATE.NOT_CHECKED, 'a match older than 24 h does not count');
  // one checker's word against the others: not a quorum, but no "matches" while it stands after the matches
  const one = st([check({ checker: 1, atMs: NOW - 7200e3 }), check({ checker: 2, atMs: NOW - 7200e3 }), check({ checker: 3, atMs: NOW - 7200e3 }), check({ checker: 4, result: RESULT.MISMATCH })]);
  assert.notEqual(one.state, STATE.MATCHES); assert.equal(one.mismatches.length, 1);
  // a quorum of mismatches: listed apart, under that heading
  const mis = [1, 2, 3].map((i) => check({ checker: i, result: RESULT.MISMATCH, atMs: NOW - 3 * 3600e3 }));
  const s1 = st(mis);
  assert.equal(s1.state, STATE.MISMATCH); assert.equal(pageStateLine(s1), 'page does not match its release'); assert.equal(s1.proven, false);
  // matches after it, but not yet for 24 h: still apart
  const after = [1, 2, 3].map((i) => check({ checker: i, atMs: NOW - 3600e3 }));
  assert.equal(st([...mis, ...after]).state, STATE.MISMATCH);
  // 24 h later, 3 checkers of 2 operators matched since: back to "matches", the mismatch kept in its history (30 days)
  const later = NOW + DAY_MS;
  const healed = pageStateOf([...mis, ...after, ...[1, 2, 3].map((i) => check({ checker: i, atMs: later - 3600e3 }))], { nowMs: later, operatorOf });
  assert.equal(healed.state, STATE.MATCHES); assert.equal(healed.mismatches.length, 3);
  assert.equal(pageStateOf(mis, { nowMs: NOW + 31 * DAY_MS, operatorOf }).mismatches.length, 0, 'gone after 30 days');
  // a single PROVEN mismatch: at once
  const p = st([...[1, 2, 3].map((i) => check({ checker: i, atMs: NOW - 7200e3 })), check({ checker: 4, result: RESULT.MISMATCH })], { proven: (c) => c.checker === hex(keyOf(4)) });
  assert.equal(p.state, STATE.MISMATCH); assert.equal(p.proven, true);
  // no answer / a publisher not in the list
  assert.equal(st([check({ checker: 1, result: RESULT.NO_ANSWER }), check({ checker: 2, result: RESULT.NO_ANSWER })]).state, STATE.NO_ANSWER);
  assert.equal(st([check({ checker: 1, result: RESULT.UNTRUSTED })]).state, STATE.FOREIGN);
  assert.equal(pageStateLine({ state: STATE.FOREIGN }), 'release of a publisher not in your list');
  // the subject's own word about itself never counts
  assert.equal(st([check({ checker: 1 }), check({ checker: 2 }), check({ checker: 3 })], { selfOf: hex(keyOf(3)) }).state, STATE.NOT_CHECKED);
  // a place serving an older signed release: "outdated", not "mismatch" (§24C.5)
  const place = placeSubjectOf('https://arena-verify.github.io/');
  const old = [1, 2, 3].map((i) => check({ subject: place, checker: i, bundle: 'cc'.repeat(32) }));
  const o = st(old, { newestBundle: 'aa'.repeat(32) });
  assert.equal(o.state, STATE.OUTDATED);
  assert.match(pageStateLine(o, { place: 'https://arena-verify.github.io/', release: { version: '2026.2.1', publisherName: 'P' } }), /serves an older release/);
  assert.equal(st([1, 2, 3].map((i) => check({ subject: place, checker: i })), { newestBundle: 'aa'.repeat(32) }).state, STATE.MATCHES);
});

// ---- a node and a place, served over HTTP ----
function publisher() {
  const keys = [0, 1, 2].map(() => generateKeyPairSync('ed25519'));
  const raw = keys.map((k) => hex(k.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)));
  const entry = pubs.entryOf({ name: 'Test publisher', genesis: { threshold: 2, keys: raw }, sources: ['https://pub.example/latest.json'] });
  const trust = { format: pubs.PUBLISHERS_FORMAT, follow: entry.id, auto_update: false, publishers: [entry] };
  const signSums = (sums, n = 2) => keys.slice(0, n).map((k, i) => `${raw[i]} ${edSign(null, sums, k.privateKey).toString('base64')}`).join('\n') + '\n';
  return { entry, trust, signSums, verify: ({ sums, sigs }) => pubs.verifyRelease({ sums, sigs, trust }) };
}
function release(files, { csp = "default-src 'none'; script-src 'sha256-x'" } = {}) {
  const list = pageHashesText({ csp, files });
  const bundle = sha(list);
  const sums = Buffer.from(`${bundle}  PAGE-SHA256SUMS\n${sha(Buffer.from('x'))}  arena-node.tar.gz\n`);
  return { list, bundle, sums, parsed: parsePageHashes(list), files };
}
async function fakeNode({ rel, sigs, nodeSecret = secretOf(9), tamper = {}, cspOverride = null, down = false }) {
  const node = schnorr.getPublicKey(nodeSecret);
  const seen = [];
  const srv = http.createServer((req, res) => {
    seen.push({ url: req.url, ua: req.headers['user-agent'] });
    if (down) { res.writeHead(503); return res.end(); }
    const u = new URL(req.url, 'http://x');
    const send = (b, h = {}) => { res.writeHead(200, h); res.end(b); };
    if (u.pathname === '/release/running') return send(JSON.stringify({ node: hex(node), version: '2026.2.0', bundle: rel.bundle }));
    if (u.pathname === '/release/sums') return send(rel.sums);
    if (u.pathname === '/release/sums.sigs') return send(sigs);
    if (u.pathname === '/release/page-hashes') return send(rel.list);
    const m = /^\/app\/([0-9a-f]{64})\/(.+)$/.exec(u.pathname);
    if (m && m[1] === rel.bundle && rel.files[decodeURIComponent(m[2])]) {
      const path = decodeURIComponent(m[2]);
      const body = Buffer.from(tamper[path] ?? rel.files[path]);
      const served = servedHeader({ kind: SERVED_KIND.APP, subject: appServedSubject(rel.bundle, path), bodyHash: Buffer.from(sha(body), 'hex'), time: 1, nodeKey: node, sign: (d) => schnorr.sign(d, nodeSecret) });
      return send(body, { 'content-security-policy': cspOverride ?? policyHeaderOf(rel.parsed, path), [SERVED_HEADER]: served });
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${srv.address().port}`, node, seen, close: () => new Promise((r) => srv.close(r)) };
}
const FILES = { 'verify.html': '<!doctype html><title>v</title>', 'index.html': '<!doctype html><title>a</title>', 'a.js': 'console.log(1)', 'b.css': 'a{}', 'c/d.js': 'x()', 'e.wasm': 'wasm' };

test('#3997 checkNode: an honest node matches; a changed file is a mismatch PROVEN by its own serving header; unsigned sums are result 3', async () => {
  const P = publisher();
  const rel = release(FILES);
  let n = await fakeNode({ rel, sigs: P.signSums(rel.sums) });
  try {
    const light = await checkNode({ base: n.base, verify: P.verify, random: () => 0.5 });
    assert.equal(light.result, RESULT.MATCH, light.why); assert.equal(light.bundle, rel.bundle); assert.equal(light.path, 'verify.html');
    assert.equal(light.release.publisher.id, P.entry.id);
    const appAsks = n.seen.filter((s) => s.url.startsWith('/app/'));
    assert.equal(appAsks.length, 4, 'a light check reads the entry document and three files');
    assert.ok(n.seen.every((s) => s.ua === BROWSER_HEADERS['user-agent']), 'fetched as a browser would');
    const full = await checkNode({ base: n.base, verify: P.verify, full: true });
    assert.equal(full.result, RESULT.MATCH);
    assert.equal(n.seen.filter((s) => s.url.startsWith('/app/')).length, 4 + Object.keys(FILES).length, 'a full check reads every file');
  } finally { await n.close(); }
  // one byte of one file changed (a rewriting proxy, a tampered node)
  n = await fakeNode({ rel, sigs: P.signSums(rel.sums), tamper: { 'c/d.js': 'y()' } });
  try {
    const o = await checkNode({ base: n.base, verify: P.verify, full: true });
    assert.equal(o.result, RESULT.MISMATCH); assert.equal(o.path, 'c/d.js'); assert.equal(o.got, sha(Buffer.from('y()'))); assert.equal(o.expected, sha(Buffer.from('x()')));
    const c = decodePageCheck(signCheck({ subject: n.node, checker: keyOf(1), outcome: o, atMs: NOW, secret: secretOf(1) }));
    assert.equal(c.result, RESULT.MISMATCH); assert.equal(c.pathHash, hex(pathHashOf('c/d.js'))); assert.equal(c.bodyHash, o.got); assert.equal(c.bundle, rel.bundle);
    const verify = (sig, msg, key) => schnorr.verify(sig, msg, key);
    assert.equal(provenBy(c, { path: 'c/d.js', served: o.served, listOf: () => rel.parsed, verify }), true, 'the node signed the wrong body itself');
    assert.equal(provenBy(c, { path: 'a.js', served: o.served, listOf: () => rel.parsed, verify }), false, 'another path');
    assert.equal(provenBy(c, { path: 'c/d.js', served: null, listOf: () => rel.parsed, verify }), false, 'no header: the checker\'s word');
    const other = { ...c, subject: hex(keyOf(8)) };
    assert.equal(provenBy(other, { path: 'c/d.js', served: o.served, listOf: () => rel.parsed, verify }), false, 'signed by another key');
  } finally { await n.close(); }
  // a policy header that is not the list's
  n = await fakeNode({ rel, sigs: P.signSums(rel.sums), cspOverride: "default-src *" });
  try { const o = await checkNode({ base: n.base, verify: P.verify }); assert.equal(o.result, RESULT.MISMATCH); assert.match(o.why, /content-security-policy/); } finally { await n.close(); }
  // one signature of three where two are needed: not a release of a trusted publisher
  n = await fakeNode({ rel, sigs: P.signSums(rel.sums, 1) });
  try { const o = await checkNode({ base: n.base, verify: P.verify }); assert.equal(o.result, RESULT.UNTRUSTED); assert.equal(o.bundle, rel.bundle); } finally { await n.close(); }
  // page hashes that are not the ones the signed sums name
  const forged = release({ ...FILES, 'a.js': 'evil()' });
  n = await fakeNode({ rel: { ...forged, sums: rel.sums }, sigs: P.signSums(rel.sums) });
  try { const o = await checkNode({ base: n.base, verify: P.verify }); assert.equal(o.result, RESULT.MISMATCH); assert.equal(o.path, 'PAGE-SHA256SUMS'); } finally { await n.close(); }
  // down
  n = await fakeNode({ rel, sigs: P.signSums(rel.sums), down: true });
  try { assert.equal((await checkNode({ base: n.base, verify: P.verify })).result, RESULT.NO_ANSWER); } finally { await n.close(); }
});

test('#3997 checkPlace: the main place is compared with the newest signed pointer\'s list; an older release is outdated, other bytes a mismatch', async () => {
  const oldRel = release(FILES);
  const newRel = release({ ...FILES, 'a.js': 'console.log(2)' });
  let serve = newRel.files;
  const srv = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname.slice(1));
    if (serve[p] === undefined) { res.writeHead(404); return res.end(); }
    res.writeHead(200); res.end(serve[p]);   // a static host sends no policy header: bytes only
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const place = `http://127.0.0.1:${srv.address().port}/`;
  const known = [{ bundle: newRel.bundle, list: newRel.parsed, seq: 2 }, { bundle: oldRel.bundle, list: oldRel.parsed, seq: 1 }];
  try {
    let o = await checkPlace({ place, known, full: true });
    assert.equal(o.result, RESULT.MATCH); assert.equal(o.bundle, newRel.bundle);
    serve = oldRel.files;
    o = await checkPlace({ place, known, full: true });
    assert.equal(o.result, RESULT.MATCH); assert.equal(o.outdated, true); assert.equal(o.bundle, oldRel.bundle, 'signed as a match of the older bundle');
    serve = { ...newRel.files, 'b.css': 'body{display:none}' };
    o = await checkPlace({ place, known, full: true });
    assert.equal(o.result, RESULT.MISMATCH); assert.equal(o.path, 'b.css'); assert.equal(o.bundle, newRel.bundle);
  } finally { await new Promise((r) => srv.close(r)); }
});

test('#3997 the plan: a light check at a random moment in every 6 h window, the whole bundle once a day, a request first', () => {
  let now = Date.UTC(2026, 11, 4, 0, 0, 0);
  const plan = createCheckPlan({ nowMs: () => now, random: () => 0.5 });
  const seen = { light: 0, full: 0 };
  for (let t = 0; t < 2 * 24 * 60; t++) {   // two days, a minute apart
    for (const d of plan.due(['s1'])) seen[d.full ? 'full' : 'light']++;
    now += 60e3;
  }
  assert.equal(seen.full, 2, 'once a day');
  assert.ok(seen.light >= 5 && seen.light <= 8, `about four light checks a day besides the full ones, got ${seen.light}`);
  plan.soon('s1');
  assert.deepEqual(plan.due(['s1']), [{ subject: 's1', full: false, asked: true }]);   // kanban #4394 Q4: marked asked
  assert.deepEqual(plan.due(['s1']), [], 'once');
  const files = parsePageHashes(pageHashesText({ csp: 'x', files: FILES })).files;
  assert.equal(entryOf(files), 'verify.html');
  const p = pathsToCheck(files, { random: Math.random });
  assert.equal(p.length, 4); assert.equal(p[0], 'verify.html'); assert.equal(new Set(p).size, 4);
  assert.equal(pathsToCheck(files, { full: true }).length, 6);
});

test('#3997 the book: census checkers only, at_ms bounded, kept once; a mismatch carried with its evidence is PROVEN', () => {
  const db = new DatabaseSync(':memory:');
  let now = NOW;
  const census = new Set([1, 2, 3, 9].map((i) => hex(keyOf(i))));
  const book = createPageCheckBook({ db, nowMs: () => now, isCensusNode: (k) => census.has(k), verifyServed: (s, m, k) => schnorr.verify(s, m, k) });
  assert.equal(book.take(check({ checker: 5 }).hex).status, 409, 'not a census checker');
  assert.equal(book.take(check({ checker: 1, atMs: NOW + 3600e3 }).hex).status, 400, 'ahead of the clock');
  assert.equal(book.take(check({ checker: 1, atMs: NOW - 31 * DAY_MS }).hex).status, 400, 'older than 30 days');
  assert.equal(book.take(check({ checker: 9 }).hex).status, 400, 'a node about itself');
  assert.equal(book.take('00'.repeat(236)).status, 400);
  const c1 = check({ checker: 1 });
  assert.equal(book.take(c1.hex).kept, true); assert.equal(book.take(c1.hex).kept, false, 'kept once');
  // the evidence: the subject (key 9) signed the wrong body of c/d.js
  const rel = release(FILES);
  book.keepList(rel.bundle, rel.parsed);
  const wrong = sha(Buffer.from('y()'));
  const served = servedHeader({ kind: SERVED_KIND.APP, subject: appServedSubject(rel.bundle, 'c/d.js'), bodyHash: Buffer.from(wrong, 'hex'), time: 5, nodeKey: keyOf(9), sign: (d) => schnorr.sign(d, secretOf(9)) });
  const m = check({ checker: 2, result: RESULT.MISMATCH, bundle: rel.bundle, path: 'c/d.js', body: wrong });
  assert.equal(book.take(m.hex, { path: 'c/d.js', served }).kept, true);
  const s = book.stateOf(hex(keyOf(9)));
  assert.equal(s.state, STATE.MISMATCH); assert.equal(s.proven, true, 'one proven mismatch lists it apart at once');
  // the same mismatch with a path that does not hash to its path hash drops the evidence
  const m2 = check({ checker: 3, result: RESULT.MISMATCH, bundle: rel.bundle, path: 'c/d.js', body: wrong, atMs: NOW - 60e3 });
  book.take(m2.hex, { path: 'a.js', served });
  assert.equal(book.about(hex(keyOf(9))).find((c) => c.checker === hex(keyOf(3))).path, null);
  assert.equal(book.since(0).length, 3);
  assert.deepEqual(Object.keys(book.wire(book.since(0)[0])).sort(), ['check']);
  now = NOW + 3 * DAY_MS; book.prune();
  assert.equal(book.since(0).length, 2, 'a match goes after 2 days, a mismatch stays 30');
});

test('#3997 the seat: /app/ answers carry its signed serving header (kind 3); the page-check doors answer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'app-3997-'));
  mkdirSync(join(dir, 'c'));
  for (const [p, b] of Object.entries(FILES)) writeFileSync(join(dir, p), b);
  const rel = release(FILES);
  writeFileSync(join(dir, 'PAGE-SHA256SUMS'), rel.list);
  const was = process.env.ARENA_APP_DIR, wasPc = process.env.ARENA_PAGE_CHECK;
  process.env.ARENA_APP_DIR = dir; process.env.ARENA_PAGE_CHECK = '0';
  const s = await joinedWithLock({});
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const r = await fetch(`${base}/app/${rel.bundle}/c/d.js`);
    assert.equal(r.status, 200);
    const body = Buffer.from(await r.arrayBuffer());
    const st = servedStands(r.headers.get(SERVED_HEADER), { kind: SERVED_KIND.APP, subject: appServedSubject(rel.bundle, 'c/d.js'), bodyHash: Buffer.from(sha(body), 'hex'),
      node: s.d.round.pubkey, verify: (sg, m, k) => schnorr.verify(sg, m, k) });
    assert.equal(st.ok, true, st.why);
    // a check by a key outside the census is refused; the lists answer
    const c = check({ subject: keyOf(9), checker: 7, atMs: Date.now() - 60e3 });
    const post = await fetch(`${base}/page-check`, { method: 'POST', body: JSON.stringify({ check: c.hex }) });
    assert.equal(post.status, 409);
    assert.equal((await fetch(`${base}/page-check`, { method: 'POST', body: JSON.stringify({ check: 'zz' }) })).status, 400);
    const about = await (await fetch(`${base}/page-checks?node=${hex(keyOf(9))}`)).json();
    assert.equal(about.state.state, STATE.NOT_CHECKED); assert.deepEqual(about.checks, []);
    assert.equal((await fetch(`${base}/page-checks`)).status, 400);
    assert.deepEqual((await (await fetch(`${base}/page-checks?since=0`)).json()).checks, []);
    const states = await (await fetch(`${base}/page-states`)).json();
    assert.equal(states.format, 'arena-page-states/1'); assert.equal(states.self.node, hex(s.d.round.pubkey)); assert.ok(Array.isArray(states.nodes) && Array.isArray(states.places));
    assert.equal((await fetch(`${base}/page-check-request`, { method: 'POST', body: JSON.stringify({ node: hex(keyOf(9)) }) })).status, 409, 'not a census node');
  } finally {
    if (was === undefined) Reflect.deleteProperty(process.env, 'ARENA_APP_DIR'); else process.env.ARENA_APP_DIR = was;
    if (wasPc === undefined) Reflect.deleteProperty(process.env, 'ARENA_PAGE_CHECK'); else process.env.ARENA_PAGE_CHECK = wasPc;
    await s.d.close(); rmSync(dir, { recursive: true, force: true });
  }
});
