// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3971 (#3924 step 6, spec §25A.1 (3), §25A.6): every outside service of the node is a list with fall-through, never one address -
// the chain (the operator's own Bitcoin Core first, always a valid source), the release channel (taken on its signature, from wherever),
// and the public broadcast (to every base). Each list measured with its FIRST source down.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { bitcoindRpc, chainSources, SOURCE_BENCH_MS } from '../src/chain-rpc.js';
import { latestReleaseReader } from '../src/release-latest.js';
import { sumsSigned } from '../../arena-installer/src/release-verify.js';
import { CONF_KEYS } from '../src/arena-conf.js';

const answer = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });

test('#3971 chain: bitcoind_url names several sources; the own Core first, a source that does not answer is passed over for the next', async () => {
  assert.deepEqual(chainSources('http://own:8332/, http://bridge:8671/', '/a/.cookie'), [{ url: 'http://own:8332/', cookiePath: '/a/.cookie' }, { url: 'http://bridge:8671/', cookiePath: '/a/.cookie' }]);
  assert.deepEqual(chainSources('http://own/,http://bridge/', '/a,/b').map((s) => s.cookiePath), ['/a', '/b'], 'one cookie per source, in order');
  let t = 0, ownUp = false;
  const asked = [];
  const fetcher = async (url, o) => {
    const body = JSON.parse(o.body);
    asked.push(`${new URL(url).host}:${Array.isArray(body) ? 'batch' : body.method}`);
    if (url.startsWith('http://own') && !ownUp) throw new Error('connect ECONNREFUSED');
    if (Array.isArray(body)) return answer(200, body.map((x) => ({ id: x.id, result: `${new URL(url).host}-${x.params[0]}`, error: null })));
    return answer(200, { id: body.id, result: new URL(url).host, error: null });
  };
  const call = bitcoindRpc({ url: 'http://own:8332/,http://bridge:8671/', cookiePath: '/x', readCookie: () => 'u:p', fetcher, now: () => t });
  assert.equal(await call('getblockcount'), 'bridge:8671', 'the own Core down: the bridge answers');
  assert.equal(await call('getblockcount'), 'bridge:8671', 'and the own Core is passed over while benched');
  assert.deepEqual(await call.batch([['getblockhash', [1]], ['getblockhash', [2]]]), ['bridge:8671-1', 'bridge:8671-2'], 'a batch falls through too');
  assert.deepEqual(asked, ['own:8332:getblockcount', 'bridge:8671:getblockcount', 'bridge:8671:getblockcount', 'bridge:8671:batch']);
  ownUp = true; t += SOURCE_BENCH_MS + 1;
  assert.equal(await call('getblockcount'), 'own:8332', 'after the bench the own Core is asked first again');
});

test('#3971 chain: an answer of the chain (a refused call) is not asked of the next source; warming up, 5xx, 401/403 and all-down are', async () => {
  const asked = [];
  let ownSays = 'notfound';
  const fetcher = async (url, o) => {
    const host = new URL(url).host; const body = JSON.parse(o.body); asked.push(host);
    if (host === 'own') {
      if (ownSays === 'notfound') return answer(500, { result: null, error: { code: -5, message: 'Block not found' }, id: body.id });
      if (ownSays === 'warmup') return answer(500, { result: null, error: { code: -28, message: 'Loading block index...' }, id: body.id });
      if (ownSays === '403') return answer(403, '');
      if (ownSays === '502') return answer(502, 'bad gateway');
    }
    if (host === 'bridge' && ownSays === 'all') throw new Error('connect ECONNREFUSED');
    return answer(200, { result: host, error: null, id: body.id });
  };
  let t = 0;
  const call = bitcoindRpc({ url: 'http://own/,http://bridge/', cookiePath: '/x', readCookie: () => 'u:p', fetcher, now: () => (t += SOURCE_BENCH_MS + 1) });
  await assert.rejects(call('getblockheader', ['00']), /answered 500: .*Block not found/);
  assert.deepEqual(asked, ['own'], 'the chain\'s answer stands: not asked again elsewhere');
  for (const say of ['warmup', '403', '502']) {
    ownSays = say; asked.length = 0;
    assert.equal(await call('getblockcount'), 'bridge', `own Core ${say}: the next source answers`);
    assert.deepEqual(asked, ['own', 'bridge']);
  }
  ownSays = 'all';
  const single = bitcoindRpc({ url: 'http://own/', cookiePath: '/x', readCookie: () => 'u:p', fetcher: async () => { throw new Error('connect ECONNREFUSED'); } });
  await assert.rejects(single('getblockcount'), /bitcoind at http:\/\/own\/ did not answer getblockcount/, 'one source: the refusal as before');
  const both = bitcoindRpc({ url: 'http://own/,http://bridge/', cookiePath: '/x', readCookie: () => 'u:p', fetcher: async () => { throw new Error('connect ECONNREFUSED'); } });
  await assert.rejects(both('getblockcount'), /no chain source answered \(2: http:\/\/own\/, http:\/\/bridge\/\)/);
  assert.match(CONF_KEYS.find(([k]) => k === 'bitcoind_url')[1], /several comma-separated, the own Core first/);
});

test('#3971 release channel: a list - the first source down, the next one that verifies is taken; the newest signed copy wins; census nodes asked on every check (ruling 12044)', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const keyHex = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('hex');
  const offer = (version) => { const body = Buffer.from(JSON.stringify({ version, tag: `v${version}` })); return { body, sig: sign(null, body, privateKey).toString('base64') }; };
  const at = { 'https://site/latest.json': null, 'https://repo/latest.json': offer('2026.2.0'), 'https://mirror/latest.json': offer('2026.2.1'),
    'https://node1/release/latest.json': offer('2026.2.2') };
  const asked = [];
  const fetcher = async (u) => {
    asked.push(u);
    const base = u.replace(/\.sig$/, ''); const o = at[base];
    if (!o) throw new Error('connect ECONNREFUSED');
    return { status: 200, arrayBuffer: async () => (u.endsWith('.sig') ? Buffer.from(o.sig) : o.body) };
  };
  const verify = (b, s) => sumsSigned(b, s, keyHex);
  const r = await latestReleaseReader({ url: 'https://site/latest.json', urls: ['https://repo/latest.json', 'https://mirror/latest.json'], more: async () => ['https://node1/release/latest.json'], fetcher, verify }).read('2026.1.9');
  assert.deepEqual([r.latest && r.latest.version, r.newer, r.from], ['2026.2.2', true, 'https://node1/release/latest.json'], 'the site down: the newest verified of the sources and the nodes - a node\'s newer copy beats a source\'s older one');
  assert.ok(asked.some((u) => u.includes('node1')), 'a census node is asked though a listed source verified (ruling 12044)');
  at['https://repo/latest.json'] = null; at['https://mirror/latest.json'] = { body: Buffer.from('{"version":"9.9.9"}'), sig: offer('x').sig };
  const n = await latestReleaseReader({ url: 'https://site/latest.json', urls: ['https://repo/latest.json', 'https://mirror/latest.json'], more: async () => ['https://node1/release/latest.json'], fetcher, verify }).read('2026.1.9');
  assert.deepEqual([n.latest && n.latest.version, n.from], ['2026.2.2', 'https://node1/release/latest.json'], 'no listed source verified (one forged): another node\'s signed copy is taken on its signature');
  at['https://node1/release/latest.json'] = { body: Buffer.from('{"version":"9.9.9"}'), sig: offer('x').sig };
  const none = await latestReleaseReader({ url: 'https://site/latest.json', urls: ['https://mirror/latest.json'], more: async () => ['https://node1/release/latest.json'], fetcher, verify }).read('2026.1.9');
  assert.equal(none.latest, null, 'a copy that is not signed is never taken, wherever it came from');
  assert.match(none.why, /could not be read: .*ECONNREFUSED.*\(and 1 other source: the published newest release is not signed/);
});

// RULED 2026-11-29 on kanban #3971 (comment 12044): "Every check asks the followed publisher's sources AND two census nodes chosen at random ...,
// and the newest release that verifies under that publisher's current key set wins (highest seq, never lower than the one held)."
test('#3971 ruling 12044: a site withholding the new release is beaten by two random census nodes; a later check never goes below the one held', async () => {
  const { MORE_ASKED } = await import('../src/release-latest.js');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const keyHex = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('hex');
  const offer = (version) => { const body = Buffer.from(JSON.stringify({ version, tag: `v${version}` })); return { body, sig: sign(null, body, privateKey).toString('base64') }; };
  const nodes = Array.from({ length: 6 }, (_, i) => `https://n${i}/release/latest.json`);
  const at = { 'https://site/latest.json': offer('2026.2.0'), ...Object.fromEntries(nodes.map((u) => [u, offer('2026.2.3')])) };
  const asked = new Set();
  const fetcher = async (u) => {
    const base = u.replace(/\.sig$/, ''); asked.add(base); const o = at[base];
    if (!o) throw new Error('connect ECONNREFUSED');
    return { status: 200, arrayBuffer: async () => (u.endsWith('.sig') ? Buffer.from(o.sig) : o.body) };
  };
  const verify = (b, s) => sumsSigned(b, s, keyHex);
  let t = 0;
  const reader = latestReleaseReader({ url: 'https://site/latest.json', more: async () => nodes, fetcher, verify, now: () => t, ttlMs: 10 });
  const r = await reader.read('2026.1.9');
  assert.equal(MORE_ASKED, 2);
  assert.equal(r.latest.version, '2026.2.3', 'the site answers an OLD signed release: the nodes\' newer one wins');
  assert.equal([...asked].filter((u) => nodes.includes(u)).length, 2, 'two census nodes, not all of them');
  // later every node and the site answer the old one (or nothing): the node keeps the newest it took
  for (const u of nodes) at[u] = offer('2026.2.0');
  t = 100;
  const again = await reader.read('2026.1.9');
  assert.equal(again.latest.version, '2026.2.3', 'never lower than the one held');
  for (const u of nodes) at[u] = null; at['https://site/latest.json'] = null;
  t = 200;
  assert.equal((await reader.read('2026.1.9')).latest.version, '2026.2.3', 'nothing answers: still the one held');
  // a test channel passes no `more`: its own source only
  asked.clear();
  at['https://site/latest.json'] = offer('2026.2.0');
  await latestReleaseReader({ url: 'https://site/latest.json', fetcher, verify }).read('2026.1.9');
  assert.deepEqual([...asked], ['https://site/latest.json']);
});
