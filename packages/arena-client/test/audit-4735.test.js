// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 run #4535 (d1 outsider/client): a stranger WITHOUT BOND sends a player a login-page link ?node=https://a.evil. Three unbonded hosts of
// the stranger answer GET /bootstrap naming three "operators" of their own; gatherHints stops at three operators (a self-declared count), so the
// bundle's compiled hints (the honest nodes) are never asked; the census check reads its chain only from the stranger's hosts, which list no
// round, so it fails; buildNodeList then keeps the stranger's unchecked hosts as arena.verify.nodes - and every later visit, with no link,
// starts from them again and stops at the same three "operators": the player's login page never sees an honest node again.
//
// SAFE BEHAVIOUR: the honest compiled hints are asked when nothing the stranger named passed the census check, and a node list the chain did
// not check is not kept as the next visit's starting point.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(k, String(v)); }, removeItem: (k) => { mem.delete(k); } };

const asked = [];
const EVIL = ['https://a.evil.example', 'https://b.evil.example', 'https://c.evil.example'];
const keyOf = (i) => new Uint8Array(32).fill(0x40 + i);
const hexOf = (b) => Buffer.from(b).toString('hex');
globalThis.fetch = async (u) => {
  const url = new URL(String(u));
  asked.push(url.origin + url.pathname);
  const i = EVIL.indexOf(url.origin);
  if (i < 0) throw new TypeError('fetch failed');   // an honest compiled hint: the test only records that it was asked
  const j = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
  switch (url.pathname) {
    case '/bootstrap': return j({ node: hexOf(keyOf(i)), operator: `stranger-op-${i}`, nodes: EVIL.map((e, k) => ({ endpoint: e, node: hexOf(keyOf(k)), operator: `stranger-op-${k}` })) });
    case '/identity': return new Response(keyOf(i), { status: 200 });
    case '/release/running': return j({ version: '2026.2.0', publisher: null, bundle: null });
    case '/app-config.json': return j({ operator_id: `stranger-op-${i}` });
    default: return new Response('no', { status: 404 });   // /rounds, /page-checks ...: nothing to check the census with
  }
};

const { buildNodeList } = await import('../src/verify-page.js');
const { BOOTSTRAP_HINTS } = await import('../src/bootstrap-hints-compiled.js');
const compiledRoots = BOOTSTRAP_HINTS.map((h) => new URL(typeof h === 'string' ? h : h.endpoint).origin);

test('a stranger link\'s three unbonded hosts do not stop the page from asking its own compiled hints, nor become the next visit\'s start', async () => {
  const r = await buildNodeList({ extra: [EVIL[0]] });
  assert.equal(r.chain.ok, false, 'the stranger hosts gave no census to check');
  const askedCompiled = asked.some((u) => compiledRoots.includes(new URL(u).origin));
  const kept = JSON.parse(mem.get('arena.verify.nodes.2') || '[]').map((n) => n.endpoint);
  console.log('compiled hints asked:', askedCompiled, '| kept for the next visit:', kept, '| listed:', [...r.listed, ...r.apart].map((n) => n.endpoint));
  assert.ok(askedCompiled, 'the bundle\'s compiled hints (honest nodes) were never asked: three self-declared stranger operators ended the hint search');
  assert.deepEqual(kept.filter((e) => EVIL.includes(e)), [], 'stranger hosts the chain never checked were kept as arena.verify.nodes for every later visit');
});

test('the next visit, with no link at all, asks an honest compiled hint again', async () => {
  asked.length = 0;
  const r = await buildNodeList({});
  const askedCompiled = asked.some((u) => compiledRoots.includes(new URL(u).origin));
  console.log('second visit, no link: compiled hints asked:', askedCompiled, '| listed:', [...r.listed, ...r.apart].map((n) => n.endpoint));
  assert.ok(askedCompiled, 'one click on the stranger link hid every honest node from this browser\'s login page for good');
});
