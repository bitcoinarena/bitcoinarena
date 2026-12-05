// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT ON ANOTHER RUNTIME SAYS SO ON THE OWNER PAGE (kanban #4221, ruling #4446 (a)): GET /roles carries `runtime`; off the release's Node/V8 the
// seat signs no core answer, and the roles panel says why and what to do. On the pinned runtime nothing is said.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { RolesPanel } from '../dist/test/roles.mjs';

async function rendered(runtime) {
  const api = { get: async (p) => (p === '/roles' ? { nodes: [{ node: 'me', roles: ['game', 'relay', 'verify'] }], ...(runtime ? { runtime } : {}) } : null),
    signed: async (action, args) => ({ action, args }), post: async () => ({ ok: true, pending: null }) };
  const c = new RolesPanel({ api, node: 'me' });
  c.setState = (u) => { Object.assign(c.state, typeof u === 'function' ? u(c.state) : u); };
  await c.componentDidMount();
  return renderToStaticMarkup(c.render());
}

test('kanban #4221: a seat on Node 25 is told it signs no game results until it runs the bundled Node', async () => {
  const html = await rendered({ node: '25.9.0', v8: '14.1.146.11', pinned: { node: '24.22.3', v8: '13.6' }, coreAnswers: 'not signed', why: 'x' });
  assert.match(html, /id="roles-runtime"[^>]*>This node runs Node 25\.9\.0, not the release&#x27;s 24\.22\.3\. It signs no game results or replays/);
});

test('kanban #4221: on the pinned runtime, or a seat that says no runtime, nothing is said', async () => {
  assert.doesNotMatch(await rendered({ node: '24.22.3', v8: '13.6.233.10', pinned: { node: '24.22.3', v8: '13.6' }, coreAnswers: 'signed' }), /roles-runtime/);
  assert.doesNotMatch(await rendered(null), /roles-runtime/);
});
