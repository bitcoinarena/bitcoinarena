// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3891: the installer wizard must not recommend or default to reach mode "direct" (http://<ip>:<port>), which #3887 refuses to
// advertise on public networks (browsers on the https Arena page block mixed content). Direct is clearly marked local-only and the step
// points directly to the https-on-443 how-to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReachStep, REACH_MODES, defaultMode, directText } from '../dist/test/setup.mjs';
import { DoneStep, reachLine } from '../dist/test/finish.mjs';
import { AddressPanel } from '../dist/test/address.mjs';
import { ADDRESS_HOW_TO } from '../../arena-node/src/address-rules.js';

const OPEN = { reached: true, address: '203.0.113.9', port: 8470, diagnosis: { cause: 'reachable', advice: 'reachable from outside at 203.0.113.9:8470' } };

test('defaultMode never selects direct, and REACH_MODES puts the https options before direct', () => {
  assert.equal(defaultMode(null), null);
  assert.equal(defaultMode({ reached: true }), 'permanent');
  assert.equal(defaultMode({ reached: true, tailnet: 'box.tail1234.ts.net' }), 'tailscale');
  assert.equal(defaultMode({ reached: false }), 'permanent');
  assert.equal(defaultMode({ reached: false, tailnet: 'box.tail1234.ts.net' }), 'tailscale');
  assert.deepEqual([...REACH_MODES], ['permanent', 'tailscale', 'workers', 'quick', 'direct']);
});

test('ReachStep: an open port does not default to or recommend direct, marks direct local-only, and points to the https-on-443 how-to', () => {
  const html = renderToStaticMarkup(React.createElement(ReachStep, {
    st: { direct: OPEN, defaultPort: 8470 },
    post: async () => ({ ok: true }),
    get: async () => ({}),
  }));
  assert.match(directText(OPEN), /local-only.*mixed content/i);
  assert.doesNotMatch(directText(OPEN), /A direct connection is the default/);
  assert.match(html, /<b>Permanent Cloudflare tunnel<\/b><span class="tag">recommended<\/span>/);
  assert.match(html, /<input type="radio" name="rm" checked="" value="permanent"\/>/);
  assert.match(html, /<b>Direct connection \(local only\)<\/b><span class="tag">local only<\/span>/);
  assert.doesNotMatch(html, /Direct connection[^<]*<\/b><span class="tag">recommended<\/span>/);
  assert.match(html, /data-check="https-how-to"/);
  assert.ok(html.includes(ADDRESS_HOW_TO.replace(/'/g, '&#x27;')) || html.includes(ADDRESS_HOW_TO), 'points to the https-on-443 how-to');
  assert.ok(html.indexOf('value="permanent"') < html.indexOf('value="direct"'), 'https modes appear before direct');
});

test('ReachStep: choosing direct (or reopening a saved direct install) warns local-only / not advertised and shows the https-on-443 how-to', () => {
  const html = renderToStaticMarkup(React.createElement(ReachStep, {
    st: { direct: OPEN, reach: { mode: 'direct', port: 8470, url: 'http://203.0.113.9:8470' }, defaultPort: 8470 },
    post: async () => ({ ok: true }),
    get: async () => ({}),
  }));
  assert.match(html, /<input type="radio" name="rm" checked="" value="direct"\/>/, 'keeps existing saved direct mode selected when reopened');
  assert.match(html, /data-check="direct-warning"[\s\S]*Local only[\s\S]*not advertised on public networks[\s\S]*mixed content[\s\S]*Caddy or nginx/);
});

test('DoneStep, reachLine and AddressPanel mark direct as local-only with the https-on-443 how-to', () => {
  const line = renderToStaticMarkup(reachLine({ mode: 'direct', url: 'http://203.0.113.9:8470', port: 8470 }));
  assert.match(line, /local only.*not advertised on public networks.*https on port 443/i);
  const done = renderToStaticMarkup(React.createElement(DoneStep, {
    st: { seatPort: 8470, reach: { mode: 'direct', url: 'http://203.0.113.9:8470', port: 8470 }, service: { boot: true } },
    post: async () => ({ ok: true }),
  }));
  assert.match(done, /id="done-address"[\s\S]*Local only[\s\S]*not advertised on public networks[\s\S]*Caddy or nginx/);
  const addr = renderToStaticMarkup(React.createElement(AddressPanel, {
    initial: {
      loaded: true,
      mode: 'direct',
      answer: { ok: true, mode: 'tailscale', url: 'https://op.tail1234.ts.net', stable: true, modes: { tailscale: 'Funnel', direct: 'direct' }, follow: null },
    },
  }));
  assert.match(addr, /<b>Direct \(local only\)<\/b>/);
  assert.match(addr, /data-check="direct-warning"/);
});
