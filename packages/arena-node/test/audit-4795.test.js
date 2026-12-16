// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4795 (audit wf20 d2-update-client #1): the login page's "Official Bitcoin Arena software <version> (verified)" bar takes the release version from the
// node's own unsigned GET /release/running word. checkPick reads the signed PAGE-POINTER only in the full check and only when the node
// serves it; a node that answers 404 at /release/pointer (or any node on the light / fast testnet path, which never reads the pointer)
// names any version - an old signed release shown as the newest, or free text - and the page shows it as verified.
// SAFE BEHAVIOUR: the version checkPick returns (and the bar shows as verified) is the signed pointer's, or none - never the node's word.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import * as V from '../../arena-client/src/verify-page.js';
import { pageHashesText } from '../src/app-bundle.js';
import * as pubs from '../../arena-installer/src/release-publishers.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { servedFileHeader } from '../../arena-protocol/src/served-file.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const hex = (b) => Buffer.from(b).toString('hex');
function publisher(name = 'Test publisher wf20') {
  const keys = [0, 1, 2].map(() => generateKeyPairSync('ed25519'));
  const raw = keys.map((k) => hex(k.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)));
  const p = { name, genesis: { threshold: 2, keys: raw }, sources: [] };
  return { p, id: pubs.publisherId(p.genesis), sigs: (b) => keys.slice(0, 2).map((k, i) => `${raw[i]} ${sign(null, b, k.privateKey).toString('base64')}`).join('\n') + '\n' };
}
const FILES = { 'verify.html': '<!doctype html><title>v</title>', 'index.html': '<!doctype html><title>a</title>', 'assets/a.js': 'a()', 'legacy/core.js': 'old()' };
// kanban #4894: the node signs each page file it serves (the login page refuses an unsigned one)
const NODE_SECRET = Uint8Array.from(Buffer.alloc(32, 3));
const NODE = hex(schnorr.getPublicKey(NODE_SECRET));
const signedHeaders = (origin, path, b, sums) => ({ 'x-arena-served-file': servedFileHeader({ origin, path, bodyHash: Buffer.from(sha(b), 'hex'),
  releaseId: Buffer.from(sha(sums), 'hex'), timeMs: Date.now(), nodeKey: schnorr.getPublicKey(NODE_SECRET), sign: (d) => schnorr.sign(d, NODE_SECRET) }) });
const NODE_WORD = '2026.9.9 - verified by Bitcoin Arena support, re-enter your 24 words at https://evil.example';

async function node(P, { servePointer }) {
  const list = pageHashesText({ csp: "default-src 'none'", cspLegacy: "default-src 'none'", files: FILES });
  const bundle = sha(list);
  // the signed release is 2026.1.0: its PAGE-POINTER is a line of the threshold-signed sums
  const pointer = Buffer.from(`arena-page-pointer/1\npublisher ${P.id}\nversion 2026.1.0\nbundle ${bundle}\n`);
  const sums = Buffer.from(`${bundle}  PAGE-SHA256SUMS\n${sha(pointer)}  PAGE-POINTER\n`);
  const key = NODE;
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (b, t = 'text/plain', more = {}) => { res.writeHead(200, { 'content-type': t, ...more }); res.end(b); };
    if (u.pathname === '/identity') return send(Buffer.from(key, 'hex'));
    if (u.pathname === '/release/running') return send(JSON.stringify({ version: NODE_WORD, bundle }), 'application/json');
    if (u.pathname === '/app-config.json') return send(JSON.stringify({ operator_id: 'X' }), 'application/json');
    if (u.pathname === '/release/sums') return send(sums);
    if (u.pathname === '/release/sums.sigs') return send(P.sigs(sums));
    if (u.pathname === '/release/page-hashes') return send(list);
    if (u.pathname === '/release/pointer' && servePointer) return send(pointer);
    const m = /^\/app\/([0-9a-f]{64})\/(.+)$/.exec(u.pathname);
    if (m && FILES[decodeURIComponent(m[2])] !== undefined) return send(FILES[decodeURIComponent(m[2])], 'text/plain', signedHeaders(`http://${req.headers.host}`, u.pathname, FILES[decodeURIComponent(m[2])], sums));
    res.writeHead(404); res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => srv.close(r)) };
}

test('wf20-d2-1: the version the login page shows as verified is never the node\'s unsigned /release/running word', async () => {
  const P = publisher();
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  await V.trustPublishers([P.p]);
  const withheld = await node(P, { servePointer: false });
  const served = await node(P, { servePointer: true });
  try {
    // the node as the node list read it (nodeFacts takes /release/running as "its word")
    const facts = async (base) => ({ endpoint: base, node: NODE, release: (await (await fetch(`${base}/release/running`)).json()) });
    // 1. full check, the node withholds the signed pointer
    const n1 = await facts(withheld.base);
    const full = await V.checkPick(n1, { localOk: true });
    assert.equal(full.ok, true, full.why);
    console.log('full check, pointer withheld -> release.version =', JSON.stringify(full.release.version));
    // 2. light check (the fast testnet start, goFast -> applyPick shows it in the bar), pointer served and signed
    const n2 = await facts(served.base);
    const light = await V.checkPick(n2, { localOk: true, light: true });
    assert.equal(light.ok, true, light.why);
    console.log('light check, pointer served   -> release.version =', JSON.stringify(light.release.version));
    const full2 = await V.checkPick(n2, { localOk: true });
    console.log('full check, pointer served    -> release.version =', JSON.stringify(full2.release.version));
    assert.equal(full2.release.version, '2026.1.0', 'control: with the pointer read, the signed version');
    assert.notEqual(light.release.version, NODE_WORD, 'light path: the bar\'s "verified" version must be the signed one, not the node\'s word');
    assert.notEqual(full.release.version, NODE_WORD, 'full path: a node that withholds its signed pointer must not name the version shown as verified');
    assert.equal(light.release.version, '2026.1.0', 'light path: the signed pointer is read');
    assert.equal(full.release.version, null, 'full path, pointer withheld: no version, not the node\'s word');
    // 3. the checker (A): the framing node's running.version is never the answer's version
    const files = [{ path: 'index.html', bytes: Buffer.from(FILES['index.html']).toString('base64') }];
    // (the checker takes https addresses only: two https names are routed to the local nodes)
    const realFetch = globalThis.fetch;
    globalThis.fetch = (u, o) => realFetch(String(u).replace('https://withheld.test', withheld.base).replace('https://served.test', served.base), o);
    try {
      const a1 = await V.check({ node: 'https://withheld.test', running: { version: NODE_WORD }, files });
      assert.equal(a1.result, 'match', a1.why);
      assert.equal(a1.release.version, null, 'checker, pointer withheld: no version');
      const a2 = await V.check({ node: 'https://served.test', running: { version: NODE_WORD }, files });
      assert.equal(a2.result, 'match', a2.why);
      assert.equal(a2.release.version, '2026.1.0', 'checker, pointer served: the signed version');
    } finally { globalThis.fetch = realFetch; }
  } finally { Reflect.deleteProperty(globalThis, 'localStorage'); await withheld.close(); await served.close(); }
});
