// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE RELEASE CARRIES ITS PAGE (kanban #3996, #3930 step 4, spec §24C.2, §24C.4, §24C.5): PAGE-SHA256SUMS with its csp line, the
// directory's IPFS CID, PAGE-POINTER, both as lines of SHA256SUMS; and every node answers GET /release/sums, /release/sums.sigs,
// /release/pointer?publisher=<id> and /app-config.json beside /release/running and /release/page-hashes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { joinedWithLock } from './lock-fixture.js';
import { pageHashesText, parsePageHashes, pagePointerText, parsePagePointer, sumsLine } from '../src/app-bundle.js';
import { inlineHashes, bundleCsp, sumsWith } from '../../../tools/release/page-bundle.mjs';
import { fileCid, directoryCid, CHUNK } from '../../../tools/release/unixfs-cid.mjs';
import { writePublisherMark, readReleaseSums, readPublisherMark } from '../../arena-installer/src/release-publishers.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const b64 = (s) => `'sha256-${createHash('sha256').update(s).digest('base64')}'`;
// deterministic bytes for the CID vectors: byte i is (i * 31 + 7) mod 251
const pattern = (n) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + 7) % 251; return b; };

test('#3996 PAGE-SHA256SUMS is written in the ruled form and reads back; the bundle id is the SHA-256 of its bytes', () => {
  const files = { 'index.html': Buffer.from('<p>x</p>'), 'Build/a.js': Buffer.from('1'), 'games/x/b.css': Buffer.alloc(0) };
  const t = pageHashesText({ csp: "default-src 'none'", files });
  const lines = t.toString().split('\n');
  assert.equal(lines[0], 'arena-page-hashes/1');
  assert.equal(lines[1], "csp default-src 'none'");
  assert.deepEqual(lines.slice(2, -1).map((l) => l.split('  ')[2]), ['Build/a.js', 'games/x/b.css', 'index.html'], 'sorted by path');
  assert.equal(lines[2], `${sha(files['Build/a.js'])}  1  Build/a.js`);
  assert.equal(lines.at(-1), '', 'ends with a newline, nothing else');
  const p = parsePageHashes(t);
  assert.equal(p.files.size, 3); assert.equal(p.files.get('games/x/b.css').size, 0);
  assert.throws(() => pageHashesText({ csp: 'a\nb', files }));
  assert.throws(() => pageHashesText({ csp: 'x', files: { '../a': Buffer.from('') } }));
});

test('#3996 PAGE-POINTER: publisher, version, seq, the places, cid, bundle - and nothing else is read as one', () => {
  const ok = { publisher: 'a'.repeat(64), version: '2026.2.0', seq: 4, places: ['https://bitcoinarena.github.io/', 'https://mirror.example/arena/'],
    cid: 'bafybeiczsscdsbs7ffqz55asqdf3smv6klcw3gofszvwlyarci47bgf354', bundle: 'b'.repeat(64) };
  const t = pagePointerText(ok);
  assert.equal(t.toString(), ['arena-page-pointer/1', `publisher ${'a'.repeat(64)}`, 'version 2026.2.0', 'seq 4', 'place https://bitcoinarena.github.io/',
    'place https://mirror.example/arena/', `cid ${ok.cid}`, `bundle ${'b'.repeat(64)}`, ''].join('\n'));
  assert.deepEqual(parsePagePointer(t), ok);
  const bad = (f) => assert.throws(() => parsePagePointer(Buffer.from(f(t.toString()))));
  bad((s) => s.replace('arena-page-pointer/1', 'arena-page-pointer/2'));
  bad((s) => s.replace(/place [^\n]*\n/g, ''));                        // no place
  bad((s) => s.replace('https://bitcoinarena.github.io/', 'http://bitcoinarena.github.io/'));
  bad((s) => s.replace('seq 4', 'seq -1'));
  bad((s) => s.replace('cid b', 'cid Q'));
  bad((s) => `${s}extra 1\n`);
  bad((s) => s.slice(0, -1));                                          // no last newline
  bad((s) => s.replace('version 2026.2.0\nseq 4', 'seq 4\nversion 2026.2.0'));
  assert.throws(() => pagePointerText({ ...ok, places: [] }));
});

test('#3996 the csp line names every inline script, handler, style block and style attribute by hash, and nothing else', () => {
  const html = '<!doctype html><style>a{b:c}</style><script>let a = 1;</script><script src="x.js"></script><script type="application/json">{"a":1}</script>'
    + '<script type="module">import "./y.js";</script><!-- <script>gone()</script> --><button onclick="go(&quot;a&quot;)" style="color: red">x</button>'
    + "<div style='margin:0'></div><script>const s = '<b onclick=\"no()\">';</script><script>if (a <!-- b) c(); // -->\n</script>";
  const h = inlineHashes([html]);
  assert.deepEqual(h.scripts, [b64('let a = 1;'), b64('import "./y.js";'), b64('go("a")'), b64("const s = '<b onclick=\"no()\">';"), b64('if (a <!-- b) c(); // -->\n')].sort(),
    'a "<!--" inside a script is code, hashed with it');
  assert.deepEqual(h.styles, [b64('a{b:c}'), b64('color: red'), b64('margin:0')].sort());
  // kanban #3996 ruling 12080 Q2 (12084): handlers and style attributes only under the legacy policy, which the app document carries while legacy/ exists
  const { csp } = (() => { const c = bundleCsp({ 'index.html': Buffer.from(html), 'legacy/x.js': Buffer.from('1'), 'a.js': Buffer.from('<script>no()</script>; x.innerHTML = \'<i style="top:1px">\' + \'<i style="\' + v + \'">\';') }); return { csp: c.cspLegacy }; })();
  assert.match(csp, /^default-src 'none'; script-src 'self' blob: 'wasm-unsafe-eval'/);
  assert.ok(csp.includes(b64('top:1px')), 'a style attribute a script writes as a literal');
  for (const x of [...h.scripts, ...h.styles]) assert.ok(csp.includes(x));
  assert.ok(!csp.includes(b64('no()')), 'a .js file is not HTML');
  assert.match(csp, /form-action 'none'; base-uri 'none'$/, 'no frame-ancestors in a policy a <meta> carries: a place that sends headers adds it');
  assert.ok(!/[\r\n]/.test(csp));
});

test('#3996 SHA256SUMS gets the lines of PAGE-SHA256SUMS and PAGE-POINTER, an old one replaced, the archives kept', () => {
  const old = `${'1'.repeat(64)}  bitcoin-arena-node-2026.2.0-linux-x64.tar.gz\n${'2'.repeat(64)}  PAGE-SHA256SUMS\n`;
  const s = sumsWith(old, { 'PAGE-SHA256SUMS': Buffer.from('L'), 'PAGE-POINTER': Buffer.from('P') });
  assert.equal(s, `${'1'.repeat(64)}  bitcoin-arena-node-2026.2.0-linux-x64.tar.gz\n${sha('L')}  PAGE-SHA256SUMS\n${sha('P')}  PAGE-POINTER\n`);
  assert.equal(sumsLine(Buffer.from(s), 'PAGE-POINTER'), sha('P'));
  assert.equal(sumsLine(Buffer.from(s), 'PAGE'), null);
});

test('#3996 the directory CID is the one IPFS gives (CIDv1, raw leaves, 256 KiB chunks, balanced 174 links)', () => {
  // known values of the IPFS reference implementation
  assert.equal(fileCid(Buffer.from('hello world')), 'bafkreifzjut3te2nhyekklss27nh3k72ysco7y32koao5eei66wof36n5e');
  assert.equal(fileCid(Buffer.alloc(0)), 'bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku');
  assert.equal(directoryCid({}).cid, 'bafybeiczsscdsbs7ffqz55asqdf3smv6klcw3gofszvwlyarci47bgf354');
  // measured with kubo (ipfs add -r -Q --only-hash --cid-version=1) on the test machine, kanban #3996
  const KUBO = JSON.parse(readFileSync(new URL('./fixtures/unixfs-kubo-3996.json', import.meta.url), 'utf8'));
  assert.equal(fileCid(pattern(CHUNK)), KUBO.oneChunk);
  assert.equal(fileCid(pattern(CHUNK + 1)), KUBO.twoChunks);
  assert.equal(fileCid(pattern(CHUNK * 175 + 5)), KUBO.twoLayers);
  const dir = { 'index.html': Buffer.from('<p>x</p>\n'), 'Build/a.js': pattern(3 * CHUNK + 17), 'Build/b/c.txt': Buffer.from('c'), 'e.txt': Buffer.alloc(0), 'a-b.css': Buffer.from('a{}') };
  assert.equal(directoryCid(dir).cid, KUBO.dir);
});

test('#3996 an update keeps the checked SHA256SUMS and its signatures beside its mark', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mark-3996-'));
  try {
    const sums = Buffer.from(`${'1'.repeat(64)}  x.tar.gz\n`);
    assert.ok(writePublisherMark(dir, 'r1', { publisher: 'c'.repeat(64), sums, sigs: 'k s\n' }));
    assert.deepEqual(readReleaseSums(dir, 'r1'), { sums, sigs: 'k s\n', publisher: 'c'.repeat(64) });
    assert.equal(readPublisherMark(dir, 'r1').sums, sha(sums));
    writeFileSync(join(dir, '.sums-r1'), 'changed');
    assert.equal(readReleaseSums(dir, 'r1').sums, null, 'sums that are not the marked ones are not served');
    assert.deepEqual(readReleaseSums(dir, 'none'), { sums: null, sigs: null, publisher: null });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('#3996 the seat answers /release/sums, /release/sums.sigs, /release/pointer and /app-config.json for the bundle it holds', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'app-3996-'));
  mkdirSync(join(dir, 'Build'));
  const files = { 'index.html': Buffer.from('<!doctype html><script>1</script>'), 'Build/app.js': Buffer.from('console.log(1)') };
  for (const [p, b] of Object.entries(files)) writeFileSync(join(dir, p), b);
  const { csp } = bundleCsp(files);
  const list = pageHashesText({ csp, files });
  writeFileSync(join(dir, 'PAGE-SHA256SUMS'), list);
  const bundle = sha(list);
  const publisher = 'd'.repeat(64);
  const pointer = pagePointerText({ publisher, version: '2026.2.0', seq: 1, places: ['https://place.example/'], cid: directoryCid(files).cid, bundle });
  writeFileSync(join(dir, 'PAGE-POINTER'), pointer);
  const sums = Buffer.from(sumsWith(`${'1'.repeat(64)}  bitcoin-arena-node-2026.2.0-linux-x64.tar.gz\n`, { 'PAGE-SHA256SUMS': list, 'PAGE-POINTER': pointer }));
  writeFileSync(join(dir, 'SHA256SUMS'), sums);
  writeFileSync(join(dir, 'SHA256SUMS.sigs'), `${'e'.repeat(64)} c2ln\n`);
  const was = { app: process.env.ARENA_APP_DIR, name: process.env.ARENA_OPERATOR_NAME, checker: process.env.ARENA_CHECKER_URL };
  process.env.ARENA_APP_DIR = dir; process.env.ARENA_OPERATOR_NAME = ' Node Nine '; process.env.ARENA_CHECKER_URL = 'https://checker.example/verify.html#check';
  const ownerRec = { pubkey: 'ab'.repeat(32), claimedAtMs: 1 };
  const s = await joinedWithLock({ owner: { store: { read: () => ownerRec, write: (o) => Object.assign(ownerRec, o), writeCode: () => {} } } });
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const running = await (await fetch(`${base}/release/running`)).json();
    assert.equal(running.bundle, bundle);
    assert.equal(running.sums, sha(sums), 'the sums it serves, by their hash');
    const rs = await fetch(`${base}/release/sums`);
    assert.equal(rs.status, 200); assert.deepEqual(Buffer.from(await rs.arrayBuffer()), sums);
    assert.equal(sumsLine(sums, 'PAGE-SHA256SUMS'), bundle, 'the check: PAGE-SHA256SUMS is a line of the sums');
    assert.equal(await (await fetch(`${base}/release/sums.sigs`)).text(), `${'e'.repeat(64)} c2ln\n`);
    const ph = await fetch(`${base}/release/page-hashes`);
    assert.equal(sha(Buffer.from(await ph.arrayBuffer())), bundle);
    const p = await fetch(`${base}/release/pointer?publisher=${publisher}`);
    assert.equal(p.status, 200); assert.deepEqual(Buffer.from(await p.arrayBuffer()), pointer);
    assert.equal((await fetch(`${base}/release/pointer?publisher=${'f'.repeat(64)}`)).status, 404, 'another publisher has no pointer here');
    assert.equal((await fetch(`${base}/release/pointer`)).status, 400);
    const js = await fetch(`${base}/app/${bundle}/Build/app.js`);
    assert.equal(js.status, 200); assert.equal(js.headers.get('content-security-policy'), `${csp}; frame-ancestors 'none'`);
    const cfg = await fetch(`${base}/app-config.json`);
    assert.equal(cfg.status, 200);
    const c = await cfg.json();
    assert.equal(c.format, 'arena-app-config/1'); assert.equal(c.bundle, bundle); assert.equal(c.operator_name, 'Node Nine');
    assert.equal(c.checker, 'https://checker.example/verify.html#check'); assert.match(c.node, /^[0-9a-f]{64}$/);
    assert.ok(!parsePageHashes(list).files.has('app-config.json'), 'the node\'s own data is in no listed file');
    // a pointer that is not a line of the sums is not served
    writeFileSync(join(dir, 'SHA256SUMS'), sumsWith(sums.toString(), { 'PAGE-POINTER': Buffer.from('other') }));
    assert.equal((await fetch(`${base}/release/pointer?publisher=${publisher}`)).status, 503);
    // nothing placed: nothing served
    rmSync(join(dir, 'SHA256SUMS')); rmSync(join(dir, 'SHA256SUMS.sigs'));
    assert.equal((await fetch(`${base}/release/sums`)).status, 404);
    assert.equal((await fetch(`${base}/release/sums.sigs`)).status, 404);
  } finally {
    for (const [k, v] of [['ARENA_APP_DIR', was.app], ['ARENA_OPERATOR_NAME', was.name], ['ARENA_CHECKER_URL', was.checker]]) {
      if (v === undefined) Reflect.deleteProperty(process.env, k); else process.env[k] = v;
    }
    await s.d.close(); rmSync(dir, { recursive: true, force: true });
  }
});
