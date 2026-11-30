// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE INSTALLER'S SETUP STEPS IN REACT (kanban #564, installer slice 2): the Bitcoin connection (Core, Electrum, Core installed here and
// its sync watched until the chain is saved), the reach (the direct test picking the default, the Cloudflare login waited for, each way's
// fields), the install (and the Nostr login after it) and the federation - against the installer's doors, their classes driven.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChainStep, ReachStep, ServiceStep, FederationStep, chainText, defaultMode, dur } from '../dist/test/setup.mjs';

function driven(Step, props) {
  const c = new Step(props);
  c.setState = (u, after) => { Object.assign(c.state, typeof u === 'function' ? u(c.state) : u); if (after) after(); };
  return c;
}
const electrum = [{ host: 'e1.example', port: 50002, tls: true, note: 'one' }, { host: 'e2.example', port: 50001, tls: false, note: 'two' }];
const tick = () => new Promise((ok) => setTimeout(ok, 5));

test('chain: Core by cookie or by user and password, Electrum from the list, the test said in words, Save moves on', async () => {
  const posts = []; let reloaded = 0;
  const answers = { '/api/chain/test': { ok: true, result: { ok: true, why: 'both agree', source: { ok: true, height: 157193, latencyMs: 4, software: 'Satoshi:29.0.0' }, second: { endpoint: 'e1', ok: true, height: 157193, latencyMs: 80 } } },
    '/api/chain/save': { ok: true } };
  const c = driven(ChainStep, { st: { electrum }, post: async (p, b) => { posts.push([p, b]); return answers[p]; }, reload: () => { reloaded++; } });
  c.setState({ cookie: ' ~/.bitcoin/testnet4/.cookie ' });
  assert.deepEqual(c.body(), { kind: 'core', url: 'http://127.0.0.1:48332/', cookiePath: '~/.bitcoin/testnet4/.cookie' });
  c.setState({ cookie: '', user: 'u', pass: 'p' });
  assert.deepEqual(c.body(), { kind: 'core', url: 'http://127.0.0.1:48332/', user: 'u', password: 'p' });
  await c.test();
  assert.equal(c.state.msg.text, 'Passed: both agree\nthis source: testnet4 (genesis checked), tip 157193, 4 ms, Satoshi:29.0.0\nsecond source e1: tip 157193, 80 ms');
  await c.kind('electrum'); c.pickServer('1');
  assert.deepEqual(c.body(), { kind: 'electrum', host: 'e2.example', port: 50001, tls: false });
  assert.match(renderToStaticMarkup(c.render()), /<option value="1" selected="">e2\.example:50001 - two<\/option><option value="own">another server<\/option>/);
  await c.save();
  assert.deepEqual(posts.at(-1), ['/api/chain/save', { kind: 'electrum', host: 'e2.example', port: 50001, tls: false }]); assert.equal(reloaded, 1);
  const bad = driven(ChainStep, { st: { electrum }, post: async () => ({ ok: false, result: { ok: false, why: 'another chain', source: { ok: false, why: 'genesis differs' } } }), reload() {} });
  await bad.save();
  assert.deepEqual(bad.state.msg, { ok: false, text: 'Failed: another chain\nthis source: genesis differs' });
});

test('chain: Core installed here - the disk said, pruned ticked when the full chain does not fit, the sync watched until the chain is saved', async () => {
  const plan = { disk: { freeBytes: 20 * 2 ** 30, warn: 'Not enough for a full testnet4 node: pruned is ticked.', networks: { testnet4: { full: false } } },
    needs: { testnet4: { fullBytes: 25 * 2 ** 30, prunedBytes: 6 * 2 ** 30 }, mainnet: { fullBytes: 800 * 2 ** 30, prunedBytes: 10 * 2 ** 30 } } };
  const posts = []; let reloaded = 0; let status = 0;
  const syncing = { ok: true, networks: { testnet4: { ok: true, blocks: 90000, headers: 157193, progress: 0.4, synced: false, etaMs: 7200000 } } };
  const c = driven(ChainStep, { st: { electrum }, pollMs: 1,
    post: async (p, b) => { posts.push([p, b]); return p === '/api/core/plan' ? plan : { ok: true }; },
    get: async () => (++status < 2 ? syncing : { ...syncing, chainSaved: true }), reload: () => { reloaded++; } });
  await c.kind('install');
  assert.equal(c.state.prune, true);
  let html = renderToStaticMarkup(c.render());
  assert.match(html, /Free in this folder: <b>20 GB<\/b>\. testnet4 needs 25 GB, or 6 GB pruned\. Mainnet needs 800 GB, or 10 GB pruned\./);
  assert.match(html, /Not enough for a full testnet4 node/);
  await c.install();
  assert.deepEqual(posts.at(-1), ['/api/core/install', { prune: true, mainnet: false, dir: '' }]);
  html = renderToStaticMarkup(c.render());
  assert.match(html, /<b>testnet4<\/b> - block 90,000 of 157,193 · 40\.00 % · about 2 h left/);
  assert.match(html, /<b>Bookmark this page<\/b> and keep the installer running/);
  for (let i = 0; i < 20 && !reloaded; i++) await tick();
  assert.equal(reloaded, 1, 'the chain saved by the installer once synced: the wizard moves on');
  c.componentWillUnmount();
  assert.equal(dur(null), 'working out how long (give it a few minutes)'); assert.equal(dur(3 * 86400000), 'about 3 days');
});

// KANBAN #635 (2026-10-25): the folder for the blocks chosen and checked; with an interim Electrum server the wizard goes on at once
test('chain: the folder checked for space, and the install moves on at once while Bitcoin Core syncs in the background', async () => {
  const plan = (dir) => ({ ok: true, dir: dir || '/home/me/.arena', defaultDir: '/home/me/.arena', disk: { freeBytes: 900 * 2 ** 30, warn: null, networks: { testnet4: { full: true } } },
    needs: { testnet4: { fullBytes: 25 * 2 ** 30, prunedBytes: 6 * 2 ** 30 }, mainnet: { fullBytes: 800 * 2 ** 30, prunedBytes: 10 * 2 ** 30 } } });
  const posts = []; let reloaded = 0;
  const c = driven(ChainStep, { st: { electrum }, post: async (p, b) => { posts.push([p, b]); return p === '/api/core/plan' ? plan(b && b.dir) : { ok: true, interim: { host: 'e1', port: 50002 } }; },
    get: async () => ({ ok: false }), reload: () => { reloaded++; } });
  await c.kind('install');
  assert.equal(c.state.dir, '/home/me/.arena');
  c.setState({ dir: '/mnt/big' }); await c.checkDir();
  assert.deepEqual(posts.at(-1), ['/api/core/plan', { dir: '/mnt/big' }]);
  const html = renderToStaticMarkup(c.render());
  assert.match(html, /id="core-dir"[^>]*value="\/mnt\/big"/); assert.match(html, /Setup goes on while Bitcoin Core syncs/);
  await c.install();
  assert.deepEqual(posts.at(-1), ['/api/core/install', { prune: false, mainnet: false, dir: '/mnt/big' }]);
  assert.equal(reloaded, 1, 'no waiting for the sync');
});

test('reach: the direct test picks the default, Cloudflare\'s login waited for, the chosen way posted with its fields', async () => {
  assert.equal(defaultMode(null), null); assert.equal(defaultMode({ reached: true }), 'permanent'); assert.equal(defaultMode({ reached: true, tailnet: 'm.ts.net' }), 'tailscale'); assert.equal(defaultMode({ reached: false }), 'permanent'); assert.equal(defaultMode({ reached: false, tailnet: 'm.ts.net' }), 'tailscale');
  const posts = []; let reloaded = 0; let polls = 0;
  const answers = { '/api/reach/direct': { ok: true, result: { reached: false, address: '203.0.113.5', port: 9090, diagnosis: { advice: 'behind NAT: forward port 9090' } } },
    '/api/reach/login': { ok: true, url: 'https://dash.cloudflare.com/argotunnel?x=1' }, '/api/reach/save': { ok: true } };
  const c = driven(ReachStep, { st: { defaultPort: 9090 }, pollMs: 1, post: async (p, b) => { posts.push([p, b]); return answers[p]; },
    get: async () => (++polls < 2 ? { login: { url: 'https://dash.cloudflare.com/argotunnel?x=1', result: null } } : { login: { url: 'x', result: { ok: true } } }), reload: () => { reloaded++; } });
  assert.equal(c.state.mode, null);
  await c.save();
  assert.equal(c.state.msg.text, 'test the direct connection first, or choose a tunnel'); assert.equal(posts.length, 0);
  await c.test();
  assert.deepEqual(posts[0], ['/api/reach/direct', { port: 9090 }]);
  assert.equal(c.state.mode, 'permanent');
  let html = renderToStaticMarkup(c.render());
  assert.match(html, /Not reachable directly from the internet: behind NAT: forward port 9090\nThe permanent tunnel is the default\./);
  assert.match(html, /<b>Permanent Cloudflare tunnel<\/b><span class="tag">recommended<\/span>/);
  await c.login();
  assert.match(renderToStaticMarkup(c.render()), /Open <a href="https:\/\/dash\.cloudflare\.com\/argotunnel\?x=1"/);
  for (let i = 0; i < 20 && !(c.state.login.result); i++) await tick();
  assert.match(renderToStaticMarkup(c.render()), /Logged in to Cloudflare\./);
  c.setState({ host: 'node.example.com' });
  await c.save();
  assert.deepEqual(posts.at(-1), ['/api/reach/save', { mode: 'permanent', hostname: 'node.example.com', port: 9090, cfToken: '' }]); assert.equal(reloaded, 1);
  c.setState({ mode: 'workers' });
  html = renderToStaticMarkup(c.render());
  assert.match(html, /id="r-cftoken"/); assert.doesNotMatch(html, /id="r-host"/, 'each way shows only its own fields');
  c.componentWillUnmount();
});

test('install: the user service started (after a reboot too by default); a Nostr owner logs in once after it', async () => {
  const posts = []; let reloaded = 0;
  const c = driven(ServiceStep, { post: async (p, b) => { posts.push([p, b]); return p === '/api/service' ? { ok: true, ms: 840, template: { kind: 27235, content: 'login', tags: [] } } : { ok: true }; },
    get: async () => ({ ok: true, running: false, stages: [] }),   // the progress door (kanban #651)
    reload: () => { reloaded++; }, nostr: { signEvent: async (t) => ({ ...t, sig: 'ab' }) } });
  assert.match(renderToStaticMarkup(c.render()), /<input type="checkbox" id="boot" checked=""\/>/);
  await c.start();
  assert.deepEqual(posts[0], ['/api/service', { boot: true }]);
  const after = renderToStaticMarkup(c.render());
  assert.match(after, /<button type="button" id="svc-nostr">Log in with Nostr<\/button>/); assert.doesNotMatch(after, /id="svc"/, 'the install button gives way to the login');
  assert.match(after, /<input id="svc-nsec" type="password"/, 'or the nsec typed once (kanban #653)');
  assert.match(after, /Your node is running \(started in 840 ms\)\. Now log in once with your Nostr key\./);
  await c.nostrLogin();
  assert.equal(posts[1][0], '/api/owner/login'); assert.equal(posts[1][1].nostr.sig, 'ab'); assert.equal(typeof posts[1][1].nostr.created_at, 'number');
  assert.equal(reloaded, 1);
  const s = driven(ServiceStep, { post: async () => ({ ok: false, why: 'the seat did not answer at its public address' }), get: async () => ({ ok: true, stages: [] }), reload() {} });
  await s.start();
  assert.match(renderToStaticMarkup(s.render()), /class="msg bad"[^>]*>the seat did not answer at its public address/);
});

test('federation: ten guardians, seven lit; Continue posts and moves on', async () => {
  const posts = []; let reloaded = 0;
  const c = driven(FederationStep, { post: async (p) => { posts.push(p); return { ok: true }; }, reload: () => { reloaded++; } });
  const html = renderToStaticMarkup(c.render());
  assert.equal((html.match(/<circle[^>]*r="11" fill="#f7931a"/g) || []).length, 7);
  assert.equal((html.match(/<circle[^>]*r="11" fill="#57606a"/g) || []).length, 3);
  assert.match(html, /Moving any of it takes <b>7 of the 10<\/b>/);
  await c.go();
  assert.deepEqual(posts, ['/api/federation']); assert.equal(reloaded, 1);
  assert.equal(chainText({ ok: false, why: 'x', source: { ok: false, why: 'y' } }), 'Failed: x\nthis source: y');
});

test('reach on a tailnet (kanban #734): not reached directly, Funnel is the default and the limit is said; nothing claims direct reach', () => {
  const d = { reached: false, address: '46.22.17.30', port: 6221, tailnet: 'laptop.example.com', diagnosis: { advice: 'a router in front of this machine does not forward port 6221' } };
  const html = renderToStaticMarkup(React.createElement(ReachStep, { st: { direct: d, defaultPort: 6221 }, post: async () => ({ ok: true }), get: async () => ({}) }));
  assert.match(html, /Not reachable directly from the internet: a router in front of this machine does not forward port 6221\nThis machine is on your tailnet as laptop\.example\.com\. Tailscale Funnel is the default: it needs no port opened on your router\./);
  assert.match(html, /<input type="radio" name="rm" checked="" value="tailscale"\/>/, 'Funnel is chosen');
  assert.doesNotMatch(html, /Reachable from the internet/);
});

// kanban #814, the owner: "bitcoin core is synced and running. the message in the screenshot is confusing"
test('chain: at 100 % the step says synced, and neither "syncing" nor the wait of hours', () => {
  const c = driven(ChainStep, { st: { electrum }, post: async () => ({ ok: true }), get: async () => ({ ok: true }), reload: () => {} });
  const rows = (synced) => ({ ok: true, networks: { testnet4: { ok: true, blocks: 158220, headers: 158220, progress: synced ? 1 : 0.4, synced, etaMs: 0 } } });
  c.setState({ sync: rows(false) });
  const during = renderToStaticMarkup(c.installForm());
  assert.match(during, /installed and syncing/);
  assert.match(during, /takes hours on testnet4/);
  c.setState({ sync: rows(true) });
  const done = renderToStaticMarkup(c.installForm());
  assert.match(done, /installed and synced\./);
  assert.match(done, /connecting to it and goes on by itself/);
  assert.doesNotMatch(done, /syncing|takes hours|Bookmark this page|every few seconds/);
  c.setState({ sync: { ...rows(true), chainSaved: false, chainWhy: 'no wallet' } });
  assert.match(renderToStaticMarkup(c.installForm()), /could not use it yet: no wallet/);
});
