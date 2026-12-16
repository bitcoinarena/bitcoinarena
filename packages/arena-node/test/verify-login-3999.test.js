// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LOGIN PAGE (kanban #3999, #3930 step 7, spec §24C.3 (B), §24C.4, §24C.6), its logic outside a browser: the publisher string and id as
// the installer makes them, the threshold check, where no secret is taken (not the top document, a path-style gateway), the node list built
// by the page (an answer at the address under the key, page states from signed PAGE_CHECKs, a random order, a mismatching page apart), the
// check of a pick (signed release, the list a line of the sums, every file outside legacy/ by size and hash; a failure names the file and
// both hashes), and verify.html is the build of its source. The flow in Chrome is tools/release/verify-login-chrome.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as V from '../../arena-client/src/verify-page.js';
import { encodePageCheck, pathHashOf, RESULT, STATE } from '../../arena-client/src/page-check.js';
import { pageHashesText } from '../src/app-bundle.js';
import * as pubs from '../../arena-installer/src/release-publishers.js';
import { identityBoundDigest, identityHostKey } from '../../arena-protocol/src/identity-proof.js';   // kanban #4618
import { identityProofDigest } from '../../arena-client/src/seat-identity.js';
import { servedFileHeader, SERVED_FILE_HEADER } from '../../arena-protocol/src/served-file.js';   // kanban #4894

const ROOT = new URL('../../../', import.meta.url);
// THE PAGE ALWAYS ASKS ITS COMPILED BOOTSTRAP HINTS (kanban #4735): this test's network is its local nodes only - a public seat that answered
// would be listed beside them (19 nodes, not 4) - so any other address does not answer, as a dead hint does (arena-client test/audit-4735)
const realFetch = globalThis.fetch;
globalThis.fetch = (u, o) => (/^http:\/\/127\.0\.0\.1:/.test(String(u instanceof Request ? u.url : u)) ? realFetch(u, o) : Promise.reject(new TypeError('fetch failed')));
const sha = (b) => createHash('sha256').update(b).digest('hex');
const hex = (b) => Buffer.from(b).toString('hex');

function publisher(name = 'Test publisher 3999') {
  const keys = [0, 1, 2].map(() => generateKeyPairSync('ed25519'));
  const raw = keys.map((k) => hex(k.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)));
  const p = { name, genesis: { threshold: 2, keys: raw }, sources: ['https://pub.example/latest.json'] };
  return { p, id: pubs.publisherId(p.genesis), string: pubs.publisherString(p), sigs: (b, n = 2) => keys.slice(0, n).map((k, i) => `${raw[i]} ${sign(null, b, k.privateKey).toString('base64')}`).join('\n') + '\n' };
}

test('#3999 a publisher string pasted on the page reads as the installer wrote it; the id is the installer\'s; threshold signatures of ONE publisher', async () => {
  const P = publisher(), Q = publisher('Other');
  const r = await V.parsePublisherString(P.string);
  assert.equal(r.ok, true); assert.equal(r.publisher.id, P.id); assert.equal(r.publisher.name, 'Test publisher 3999');
  assert.equal(await V.publisherIdOf(V.BUILT_IN.genesis), pubs.BITCOIN_ARENA_ID);
  assert.equal((await V.parsePublisherString('arena-publisher:!!')).ok, false);
  assert.equal((await V.parsePublisherString('hello')).ok, false);
  const sums = Buffer.from('x  y\n');
  const list = [{ id: P.id, name: 'P', keys: P.p.genesis.keys, threshold: 2 }, { id: Q.id, name: 'Q', keys: Q.p.genesis.keys, threshold: 2 }];
  assert.equal((await V.signedBy(sums, P.sigs(sums), list)).id, P.id);
  assert.equal(await V.signedBy(sums, P.sigs(sums, 1), list), null, 'one of three is not the threshold');
  assert.equal(await V.signedBy(sums, P.sigs(sums, 1) + Q.sigs(sums, 1), list), null, 'signatures of two publishers never add up');
  assert.equal(await V.signedBy(Buffer.from('other'), P.sigs(sums), list), null);
});

test('#3999 no secret field off the top document or on a path-style gateway (§24C.3, §24C.4); a random order, drawn anew', () => {
  assert.equal(V.secretRefusal(new URL('https://arena-verify.github.io/verify.html')), null);
  assert.equal(V.secretRefusal(new URL('file:///home/x/verify.html')), null);
  assert.equal(V.secretRefusal(new URL('https://bafybeigha7fyn7pfhofg6hkqnxsyifwwkhfahzc3oq7iroiohabw52tq3e.ipfs.dweb.link/verify.html')), null, 'origin per CID');
  assert.match(V.secretRefusal(new URL('https://ipfs.io/ipfs/bafybeigha7fyn7pfhofg6hkqnxsyifwwkhfahzc3oq7iroiohabw52tq3e/verify.html')), /one origin/);
  assert.match(V.secretRefusal(new URL('https://arena-verify.github.io/verify.html'), { top: false }), /inside another page/);
  const a = Array.from({ length: 20 }, (_, i) => i);
  const orders = new Set(Array.from({ length: 10 }, () => V.shuffled(a).join(',')));
  assert.ok(orders.size > 5, 'a new order at every visit');
  assert.deepEqual([...V.shuffled(a)].sort((x, y) => x - y), a);
  assert.equal(V.versionCmp('2026.2.10', '2026.2.9'), 1); assert.equal(V.versionCmp('2026.2.0', '2026.2.0'), 0);
});

// three nodes over HTTP on this machine (a local page may read http://127.0.0.1)
const FILES = { 'verify.html': '<!doctype html><title>v</title>', 'index.html': '<!doctype html><title>a</title>', 'assets/a.js': 'a()', 'legacy/core.js': 'old()' };
async function network(P, { tamper = {}, operators = ['A', 'B', 'C', 'D'], extraSums = '' } = {}) {
  const list = pageHashesText({ csp: "default-src 'none'", cspLegacy: "default-src 'none'", files: FILES });
  const bundle = sha(list);
  const sums = Buffer.from(`${bundle}  PAGE-SHA256SUMS\n${extraSums}`);
  const secrets = operators.map((_, i) => Uint8Array.from(Buffer.alloc(32, 61 + i)));
  const keys = secrets.map((s) => hex(schnorr.getPublicKey(s)));
  const servers = [], asked = [];
  const checksAbout = new Map();
  for (const [i, k] of keys.entries()) {
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://x');
      asked.push(`${i}:${u.pathname}`);
      const send = (b, t = 'text/plain') => { res.writeHead(200, { 'content-type': t, 'access-control-allow-origin': '*' }); res.end(b); };
      // kanban #4618: the page takes a key at an address only from a proof over its fresh nonce bound to the host asked (as server.js answers)
      if (u.pathname === '/identity' && /^[0-9a-f]{64}$/.test(u.searchParams.get('nonce') || '')) {
        const nonce = Buffer.from(u.searchParams.get('nonce'), 'hex'), at = identityHostKey(req.headers.host);
        return send(JSON.stringify({ node: k, nonce: hex(nonce), sig: hex(schnorr.sign(identityProofDigest(nonce), secrets[i])), at, atSig: hex(schnorr.sign(identityBoundDigest(nonce, at), secrets[i])) }), 'application/json');
      }
      if (u.pathname === '/identity') return send(Buffer.from(k, 'hex'), 'application/octet-stream');
      if (u.pathname === '/bootstrap') return send(JSON.stringify({ node: k, operator: operators[i], nodes: servers.map((s, j) => ({ node: keys[j], endpoint: s.base, operator: operators[j] })) }), 'application/json');
      if (u.pathname === '/release/running') return send(JSON.stringify({ version: '2026.2.0', bundle }), 'application/json');
      if (u.pathname === '/app-config.json') return send(JSON.stringify({ format: 'arena-app-config/1', node: k, operator_id: operators[i], frontend_pk: `02${k}` }), 'application/json');
      if (u.pathname === '/release/sums') return send(sums);
      if (u.pathname === '/release/sums.sigs') return send(P.sigs(sums));
      if (u.pathname === '/release/page-hashes') return send(list);
      if (u.pathname === '/page-checks') return send(JSON.stringify({ checks: (checksAbout.get(u.searchParams.get('node')) || []).map((c) => ({ check: c })) }), 'application/json');
      const m = /^\/app\/([0-9a-f]{64})\/(.+)$/.exec(u.pathname);
      if (m && m[1] === bundle && FILES[decodeURIComponent(m[2])] !== undefined) {
        // kanban #4894: each page file signed by the node's key, as server.js signs it
        const p = decodeURIComponent(m[2]), body = Buffer.from((tamper[i] && tamper[i][p]) ?? FILES[p]);
        res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*', [SERVED_FILE_HEADER]: servedFileHeader({ origin: `http://${req.headers.host}`, path: `/app/${bundle}/${p}`,
          bodyHash: Buffer.from(sha(body), 'hex'), releaseId: Buffer.from(sha(sums), 'hex'), timeMs: Date.now(), nodeKey: schnorr.getPublicKey(secrets[i]), sign: (d) => schnorr.sign(d, secrets[i]) }) });
        return res.end(body);
      }
      res.writeHead(404); res.end();
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    servers.push({ srv, base: `http://127.0.0.1:${srv.address().port}` });
  }
  // every node checked by the three others: a match, except the last node, whose page the others found changed
  const now = Date.now();
  for (const [i, k] of keys.entries()) {
    checksAbout.set(k, keys.map((c, j) => (j === i ? null : hex(encodePageCheck({ subject: Buffer.from(k, 'hex'), checker: Buffer.from(c, 'hex'), bundle: Buffer.from(bundle, 'hex'),
      result: i === keys.length - 1 ? RESULT.MISMATCH : RESULT.MATCH, pathHash: pathHashOf('assets/a.js'), bodyHash: Buffer.alloc(32, 7), atMs: now - 60e3 }, secrets[j])))).filter(Boolean));
  }
  return { servers, keys, bundle, asked, close: () => Promise.all(servers.map((s) => new Promise((r) => s.srv.close(r)))) };
}

test('#3999 the node list is built by the page: each node at its address under its key, its page state from signed checks, a mismatch apart', async () => {
  const P = publisher();
  const n = await network(P);
  try {
    const r = await V.buildNodeList({ extra: [n.servers[0].base], localOk: true });
    const all = [...r.listed, ...r.apart];
    assert.equal(all.length, 4);
    assert.deepEqual(all.map((x) => x.node).sort(), [...n.keys].sort());
    assert.deepEqual(r.apart.map((x) => x.node), [n.keys[3]], 'the node whose page 3 checkers of 3 operators found changed is listed apart');
    assert.equal(r.apart[0].page.state, STATE.MISMATCH);
    for (const x of r.listed) { assert.equal(x.page.state, STATE.MATCHES); assert.equal(x.page.checkers, 3); }
    const n0 = all.find((x) => x.node === n.keys[0]);
    assert.equal(n0.operatorId, 'A'); assert.equal(n0.release.version, '2026.2.0'); assert.equal(n0.config.frontend_pk, `02${n.keys[0]}`, 'the pick names this node\'s payout key');
  } finally { await n.close(); }
});

test('#3999 a pick is checked before any name or PIN: signed release, the list a line of the sums, every file outside legacy/; a failure names the file', async () => {
  const P = publisher(), Q = publisher('Not trusted');
  const n = await network(P, { tamper: { 1: { 'assets/a.js': 'evil()' } } });
  try {
    // the player's list holds P (the first-run answer); a page without storage checks against the built-in publisher: emulate the list
    const store = new Map();
    globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
    await V.trustPublishers([P.p]);
    const ok = await V.checkPick({ endpoint: n.servers[0].base, node: n.keys[0], release: { version: '2026.2.0' } }, { localOk: true });
    assert.equal(ok.ok, true, ok.why); assert.equal(ok.bundle, n.bundle); assert.equal(ok.verified, 3, 'verify.html, index.html, assets/a.js - legacy/ is not this page\'s');
    assert.equal(ok.release.publisherId, P.id);
    assert.ok(!n.asked.some((a) => a.includes('legacy/')), 'no legacy file fetched');
    const before = n.asked.filter((a) => a.startsWith('0:/app/')).length;
    await V.checkPick({ endpoint: n.servers[0].base, node: n.keys[0] }, { localOk: true });
    assert.equal(n.asked.filter((a) => a.startsWith('0:/app/')).length, before, 'a file verified under the same hash is not fetched again');
    store.delete('arena.verify.files');
    const bad = await V.checkPick({ endpoint: n.servers[1].base, node: n.keys[1] }, { localOk: true });
    assert.equal(bad.ok, false); assert.equal(bad.path, 'assets/a.js'); assert.equal(bad.expected, sha('a()')); assert.equal(bad.got, sha('evil()'));
    await V.trustPublishers([Q.p]);
    const foreign = await V.checkPick({ endpoint: n.servers[0].base, node: n.keys[0] }, { localOk: true });
    assert.equal(foreign.ok, false); assert.match(foreign.why, /no publisher in your list/);
    assert.throws(() => V.nodeBase('http://example.com'), /https/);
  } finally { Reflect.deleteProperty(globalThis, 'localStorage'); await n.close(); }
});

test('#3999 verify.html is the build of packages/arena-client/src/verify-page.js and verify-page.html', { skip: !existsSync(new URL('packages/arena-client/node_modules/esbuild/bin/esbuild', ROOT)) && 'esbuild is not installed (npm ci in packages/arena-client)' }, () => {
  const out = mkdtempSync(join(tmpdir(), 'verify-fresh-'));
  const r = spawnSync(process.execPath, [new URL('packages/arena-client/tools/bundle-verify.js', ROOT).pathname], { env: { ...process.env, ARENA_BUNDLE_OUT: out }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(sha(readFileSync(join(out, 'verify.html'))), sha(readFileSync(new URL('src/arena-ui/verify.html', ROOT))), 'src/arena-ui/verify.html is rebuilt from its source');
});

test('#4405 the census checked against the chain decides the list; without one the list says it is not checked', async () => {
  const P = publisher();
  const n = await network(P);
  try {
    // a checked census naming three of the four nodes: the fourth is not listed, whatever /bootstrap said
    const keep = new Set(n.keys.slice(0, 3));
    const r = await V.buildNodeList({ extra: [n.servers[0].base], localOk: true, censusCheck: async () => ({ ok: true, height: 900, keys: keep, round: 'ab'.repeat(32) }) });
    const all = [...r.listed, ...r.apart].map((x) => x.node);
    assert.deepEqual(all.sort(), [...keep].sort());
    assert.deepEqual(r.chain, { ok: true, height: 900, round: 'ab'.repeat(32) });
    // no census checked (these nodes list no round): every answering node, and the list says what it is
    const u = await V.buildNodeList({ extra: [n.servers[0].base], localOk: true });
    assert.equal([...u.listed, ...u.apart].length, 4);
    assert.equal(u.chain.ok, false); assert.match(u.chain.why, /no node listed a round/);
    assert.match(V.NOT_CHAIN_CHECKED, /not yet checked against the chain/);
  } finally { await n.close(); }
});

test('#4405 censusFromChain: a listed round read by id (its bytes hash to it), its census from the page\'s own round check', async () => {
  const { contractFor } = await import('./window-fixture.js');
  const { encodeRoundContract, roundId } = await import('../../arena-protocol/src/contracts.js');
  const c = contractFor([Buffer.alloc(32, 1), Buffer.alloc(32, 2)], 0n);
  const bytes = encodeRoundContract(c), id = Buffer.from(roundId(c)).toString('hex');
  let served = bytes;
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/rounds') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ rounds: [{ id }] })); }
    if (u.pathname === '/round' && u.searchParams.get('id') === id) { res.writeHead(200); return res.end(Buffer.from(served)); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    let asked = null;
    // the fixture's round is a regtest round, which only a local page reads (kanban #4527): these nodes are local
    const ok = await V.censusFromChain([base], { localOk: true, check: async (rid, contract, nodes, o) => { asked = { rid, nodes, least: o.least, curve: !!o.curve }; return { ok: true }; },
      entriesOf: () => [{ pubkey: Buffer.alloc(32, 7) }, { pubkey: Buffer.alloc(32, 8) }] });
    assert.equal(ok.ok, true); assert.equal(ok.round, id); assert.deepEqual([...ok.keys], ['07'.repeat(32), '08'.repeat(32)]);
    assert.deepEqual(asked, { rid: id, nodes: [base], least: 2, curve: true }, 'the page\'s own check, two chain sources');
    const refused = await V.censusFromChain([base], { localOk: true, check: async () => ({ ok: false, why: 'the chain sources do not agree' }), entriesOf: () => null });
    assert.equal(refused.ok, false);
    served = Buffer.concat([Buffer.from(bytes), Buffer.from([0])]);   // bytes that do not hash to the id: not taken
    let called = false;
    const other = await V.censusFromChain([base], { localOk: true, check: async () => { called = true; return { ok: true }; }, entriesOf: () => [{ pubkey: Buffer.alloc(32, 7) }] });
    assert.equal(other.ok, false); assert.equal(called, false);
  } finally { await new Promise((r) => srv.close(r)); }
});

// OWNER DECISION 2026-12-10 (kanban #4507 follow-up, test mode): a testnet test build - a git build on our seats, not a release - is accepted ONLY
// when the chain-checked census is testnet4's, its sums carry the TESTNET-DEV-BUILD line and ONE named key (key 2) signed them; the page says
// so. Anywhere else (no checked census, another network, no marker) the 2-of-3 rule stands unchanged.
test('#4507 testnet test build: one key\'s signature over sums marked TESTNET-DEV-BUILD, only on a testnet4 census, named as not a release', async () => {
  const { NETWORK_ID_TESTNET4, NETWORK_ID_REGTEST } = await import('../../arena-protocol/src/genesis-ids.js');
  const T4 = hex(NETWORK_ID_TESTNET4);
  assert.deepEqual([...V.TESTNET_DEV.keys], [V.BUILT_IN.genesis.keys[1]], 'the test build key is not key 2 of the release set');
  assert.equal(V.TESTNET_DEV.network, T4);
  assert.equal(V.BUILT_IN.genesis.threshold, 2, 'the release rule changed');
  const D = publisher('dev'), mark = `${V.TESTNET_DEV.mark}  TESTNET-DEV-BUILD\n`;
  const devKeys = [D.p.genesis.keys[0]];
  const one = (b) => D.sigs(b, 1);
  const n = await network({ sigs: one }, { extraSums: mark });
  const plain = await network({ sigs: one });
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  try {
    const ok = await V.checkPick({ endpoint: n.servers[0].base, node: n.keys[0] }, { localOk: true, network: T4, devKeys });
    assert.equal(ok.ok, true, ok.why);
    assert.equal(ok.release.testBuild, true);
    assert.match(ok.release.publisherName, /testnet test build, not a release/);
    assert.equal(ok.verified, 3);
    for (const [why, o, node] of [['no checked census', { network: null }, n], ['regtest', { network: hex(NETWORK_ID_REGTEST) }, n], ['no TESTNET-DEV-BUILD line', { network: T4 }, plain]]) {
      const r = await V.checkPick({ endpoint: node.servers[0].base, node: node.keys[0] }, { localOk: true, devKeys, ...o });
      assert.equal(r.ok, false, why); assert.match(r.why, /no publisher in your list/, why);
    }
    // a key other than the named one: not taken
    const E = publisher('other');
    const r = await V.checkPick({ endpoint: n.servers[0].base, node: n.keys[0] }, { localOk: true, network: T4, devKeys: [E.p.genesis.keys[0]] });
    assert.equal(r.ok, false);
  } finally { Reflect.deleteProperty(globalThis, 'localStorage'); await n.close(); await plain.close(); }
});

test('#4507 the node list hands on the checked census\'s network', async () => {
  const P = publisher();
  const n = await network(P);
  try {
    const r = await V.buildNodeList({ extra: [n.servers[0].base], localOk: true, censusCheck: async () => ({ ok: true, height: 900, keys: new Set(n.keys), round: 'ab'.repeat(32), network: 'cd'.repeat(32) }) });
    assert.equal(r.chain.network, 'cd'.repeat(32));
  } finally { await n.close(); }
});
