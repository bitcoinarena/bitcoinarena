// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3891: the installer must not default to or recommend reach mode "direct" (http://<ip>:<port>), which #3887 refuses to advertise
// on public networks because browsers on the https Arena page block mixed content. Direct stays available only as explicitly local-only
// with a warning and the https-on-443 how-to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWizard } from '../src/wizard.js';
import { nodeState } from '../src/state.js';
import * as reachKit from '../src/reach.js';
import { ADDRESS_HOW_TO } from '../../arena-node/src/address-rules.js';

const OPEN = { ok: true, reached: true, address: '203.0.113.9', port: 8470, answers: [], diagnosis: { cause: 'reachable', advice: 'reachable from outside at 203.0.113.9:8470' } };
const tailnetRunning = { BackendState: 'Running', Self: { DNSName: 'node.tail1234.ts.net.' } };

const tailscaleOf = (st) => {
  const calls = [];
  return {
    calls,
    sh: async (_bin, args) => {
      calls.push(args.join(' '));
      return args[0] === 'status' ? { ok: Boolean(st), out: st ? JSON.stringify(st) : '', err: st ? '' : 'not found' } : { ok: true, out: '{}', err: '' };
    },
  };
};

async function startWizard(t, { direct = OPEN, tailscaleState = null } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'reach-3891-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const ts = tailscaleOf(tailscaleState);
  const state = nodeState(home);
  const w = createWizard({
    state,
    release: home,
    seatPort: 8470,
    tailscale: 'tailscale',
    tailscaleSh: ts.sh,
    reach: { ...reachKit, checkDirect: async () => ({ ...direct }) },
  });
  const server = http.createServer((q, s) => w.handle(q, s));
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => server.close());
  let cookie = '';
  const go = (method, path, body) => new Promise((ok, no) => {
    const q = http.request({
      host: '127.0.0.1',
      port: server.address().port,
      method,
      path,
      headers: { cookie, 'x-arena-wizard': '1', 'content-type': 'application/json' },
    }, (r) => {
      const set = r.headers['set-cookie'];
      if (set) cookie = set[0].split(';')[0];
      let b = '';
      r.on('data', (d) => { b += d; });
      r.on('end', () => { let j = null; try { j = JSON.parse(b); } catch { /* html */ } ok(j); });
    });
    q.on('error', no);
    if (body) q.write(JSON.stringify(body));
    q.end();
  });
  await go('GET', `/?t=${w.token}`);
  return { go, ts, state };
}

test('defaultReach never chooses direct, even when the port is reachable from outside', () => {
  assert.equal(reachKit.defaultReach({ reached: true }), 'permanent');
  assert.equal(reachKit.defaultReach({ reached: true, tailnet: 'node.tail1234.ts.net' }), 'tailscale');
  assert.equal(reachKit.defaultReach({ reached: false }), 'permanent');
  assert.equal(reachKit.defaultReach({ reached: false, tailnet: 'node.tail1234.ts.net' }), 'tailscale');
  assert.equal(reachKit.REACH_MODES.at(-1), 'direct', 'direct is placed last after the public https modes');
});

test('POST /api/reach/direct on a machine with an open port defaults to permanent (or tailscale on a tailnet) and includes the https-on-443 how-to', async (t) => {
  const noTs = await startWizard(t, { direct: OPEN, tailscaleState: null });
  const d1 = await noTs.go('POST', '/api/reach/direct', { port: 8470 });
  assert.equal(d1.ok, true);
  assert.equal(d1.result.reached, true);
  assert.equal(d1.default, 'permanent', 'never recommends direct http://IP:port');
  assert.equal(d1.howTo, ADDRESS_HOW_TO);

  const withTs = await startWizard(t, { direct: OPEN, tailscaleState: tailnetRunning });
  const d2 = await withTs.go('POST', '/api/reach/direct', { port: 8470 });
  assert.equal(d2.ok, true);
  assert.equal(d2.result.reached, true);
  assert.equal(d2.result.tailnet, 'node.tail1234.ts.net');
  assert.equal(d2.default, 'tailscale', 'prefers Tailscale Funnel over direct http://IP:port');
  assert.deepEqual(withTs.ts.calls, ['status --json']);
  assert.equal(d2.howTo, ADDRESS_HOW_TO);
});

test('POST /api/reach/save { mode: "direct" } stays usable for local-only installs, marked localOnly with mixed-content warning and https-on-443 how-to', async (t) => {
  const { go, state } = await startWizard(t, { direct: OPEN, tailscaleState: null });
  await go('POST', '/api/reach/direct', { port: 8470 });
  const saved = await go('POST', '/api/reach/save', { mode: 'direct' });
  assert.equal(saved.ok, true);
  assert.equal(saved.localOnly, true);
  assert.equal(saved.reach.mode, 'direct');
  assert.equal(saved.reach.url, 'http://203.0.113.9:8470');
  assert.equal(saved.reach.localOnly, true);
  assert.equal(state.read().reach.localOnly, true);
  assert.match(saved.warning, /not https.*mixed content/);
  assert.equal(saved.howTo, ADDRESS_HOW_TO);
});
