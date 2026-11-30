// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ROLES SWITCHES SAY WHAT THE CENSUS SAYS, AND AN UPDATE SENT IS PENDING (kanban #4043, node report #630, 2026-11-30: "Pay out winners"
// showed on while the census had settlement off, and switching it changed nothing). Of several census rows of the node (one per bond
// output) the newest advertisement counts; an update sent and not carried yet shows Pending on its tile and holds the switches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { RolesPanel } from '../dist/test/roles.mjs';

function driven(api) {
  const c = new RolesPanel({ api, node: 'me' });
  c.setState = (u) => { Object.assign(c.state, typeof u === 'function' ? u(c.state) : u); };
  return c;
}
const tileOf = (html, k) => html.split('id="tile-').find((x) => x.startsWith(`${k}"`)) || '';

test('two census rows of the node: the newest advertisement says settlement off, so the switch and the tile say off', async () => {
  const rows = [{ node: 'me', roles: ['game', 'relay', 'settlement', 'verify'], advertAt: 1000 }, { node: 'me', roles: ['game', 'relay', 'verify'], advertAt: 2000 }];
  const api = { get: async (p) => (p === '/roles' ? { nodes: rows } : null), signed: async (action, args) => ({ action, args }), post: async () => ({ ok: true, pending: null }) };
  const c = driven(api);
  await c.componentDidMount();
  assert.equal(c.state.was.settlement, false, 'the newest row');
  assert.equal(c.state.now.settlement, false);
  const html = renderToStaticMarkup(c.render());
  assert.doesNotMatch(html, /id="rl-settlement"[^>]*checked/);
});

test('an update sent and not in the census yet: Pending on its tile, the switch shows the change asked, the switches held, no save bar', async () => {
  const posts = [];
  const pending = { txid: 'cd'.repeat(32), after: { roles: ['game', 'relay', 'verify'], custody: false }, atMs: 1 };
  const api = { get: async (p) => (p === '/roles' ? { nodes: [{ node: 'me', roles: ['game', 'relay', 'settlement', 'verify'] }] } : null),
    signed: async (action, args) => ({ action, args }), post: async (path, body) => { posts.push(body.args); return body.args.pending ? { ok: true, pending } : { ok: true }; } };
  const c = driven(api);
  await c.componentDidMount();
  assert.ok(posts.some((a) => a && a.pending === true), 'the seat is asked what is pending');
  assert.deepEqual([c.state.was.settlement, c.state.now.settlement], [true, false]);
  const html = renderToStaticMarkup(c.render());
  assert.match(tileOf(html, 'settlement'), /On · pending/);
  assert.match(tileOf(html, 'settlement'), /Turning off…/);
  assert.match(html, /id="rl-settlement"[^>]*disabled/);
  assert.match(html, /id="roles-pending"[^>]*>Update sent \(cdcdcdcdcdcd…\): Pay out winners off\./);
  assert.doesNotMatch(html, /not saved/);
  assert.doesNotMatch(tileOf(html, 'play'), /pending/);
});

test('Confirm: the update sent is pending at once, until the census carries it', async () => {
  const api = { get: async (p) => (p === '/roles' ? { nodes: [{ node: 'me', roles: ['game', 'relay', 'verify'] }] } : null), signed: async (action, args) => ({ action, args }),
    post: async (path, body) => (body.args.pending ? { ok: true, pending: null } : body.args.post ? { ok: true, update: { txid: 'ef'.repeat(32) } } : { ok: true, plan: { feeSats: 600 } }) };
  const c = driven(api);
  await c.componentDidMount();
  c.toggle('settlement', true); await c.review(); await c.confirm();
  assert.equal(c.state.pending.txid, 'ef'.repeat(32));
  const html = renderToStaticMarkup(c.render());
  assert.match(tileOf(html, 'settlement'), /Off · pending/);
  assert.match(html, /Pay out winners on\./);
});
