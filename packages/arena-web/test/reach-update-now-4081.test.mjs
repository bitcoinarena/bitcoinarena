// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4081: "Send the update now" next to Check my node's line on the address the network has - the node posts the update at once
// (POST /owner/reach-update-now), the panel shows sent or the reason, then runs the check again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { diagnose, ReachCheckPanel } from '../dist/test/reach-check.mjs';

const NOW = Date.parse('2026-12-07T12:00:00Z');
const NEW = 'https://node7.tail1234.ts.net', OLD = 'https://dead-quick-tunnel.trycloudflare.com';
const reachOf = (follow = {}) => ({ ok: true, mode: 'tailscale', url: NEW, stable: true, follow: { censusRead: true, bonded: true, advertised: [OLD], takesBlocks: 12, takesMinutes: 120, ...follow } });
const probes = [1, 2, 3].map((i) => ({ seat: `https://seat${i}.example`, body: { ok: true, census: [OLD], results: [{ url: NEW, from: ['announced'], reached: true, ms: 500 }] } }));
const census = (lines) => lines.find((l) => l.id === 'census');

test('the button stands on the census line while no update is on its way; not when one is, nor when the network has the address', () => {
  const failed = diagnose({ reach: reachOf({ update: { endpoint: NEW, why: 'checked from outside first: not reached' } }), probes, nowMs: NOW });
  assert.equal(census(failed).send, true);
  assert.equal(census(diagnose({ reach: reachOf(), probes, nowMs: NOW })).send, true, 'never sent');
  assert.notEqual(census(diagnose({ reach: reachOf({ update: { endpoint: NEW, txid: 'f'.repeat(64) } }), probes, nowMs: NOW })).send, true, 'on its way');
  assert.notEqual(census(diagnose({ reach: reachOf({ advertised: [NEW] }), probes: [], nowMs: NOW })).send, true, 'the network has it');
  assert.notEqual(census(diagnose({ reach: reachOf({ bonded: false, advertised: [] }), probes: [], nowMs: NOW })).send, true, 'no bond: nothing to update');
  const html = renderToStaticMarkup(React.createElement(ReachCheckPanel, { initial: { lines: failed, atMs: NOW } }));
  assert.match(html, /data-check="census">[\s\S]*>Send the update now</);
});

function panel(answer) {
  const posted = [];
  const api = { signed: async (action) => ({ action }), post: async (path, body) => { posted.push([path, body.action]); return answer(); } };
  const p = new ReachCheckPanel({ api });
  p.setState = (u) => { Object.assign(p.state, typeof u === 'function' ? u(p.state) : u); };
  let runs = 0; p.run = async () => { runs++; };
  return { p, posted, runs: () => runs };
}

test('pressed: posts once, shows sent and runs the check again; a refusal shows its reason; a press too soon the wait', async () => {
  const ok = panel(() => ({ ok: true, sent: true, txid: 'ab'.repeat(32), why: 'sent' }));
  await ok.p.sendNow();
  assert.deepEqual(ok.posted, [['/owner/reach-update-now', 'reach-update-now']]);
  assert.equal(ok.runs(), 1, 'the check runs again');
  assert.equal(ok.p.state.sent.ok, true); assert.match(ok.p.state.sent.says, /^Sent \(abababababab…\)/);
  const lines = diagnose({ reach: reachOf(), probes, nowMs: NOW });
  const html = renderToStaticMarkup(React.createElement(ReachCheckPanel, { initial: { lines, atMs: NOW, sent: ok.p.state.sent } }));
  assert.match(html, /data-sent="ok">Sent \(abababababab…\)/);
  const no = panel(() => ({ ok: true, sent: false, why: 'the node wallet has 0 sat, the update needs 1800' }));
  await no.p.sendNow();
  assert.equal(no.p.state.sent.ok, false); assert.equal(no.p.state.sent.says, 'Not sent: the node wallet has 0 sat, the update needs 1800.');
  assert.equal(no.runs(), 1);
  const soon = panel(() => ({ ok: false, why: 'pressed 20 s ago: try again in 40 s', waitS: 40 }));
  await soon.p.sendNow();
  assert.equal(soon.p.state.sent.says, 'Pressed a moment ago: try again in 40 s.');
  const down = panel(() => { throw new Error('Failed to fetch'); });
  await down.p.sendNow();
  assert.equal(down.p.state.sent.says, 'Not sent: Failed to fetch.');
});
