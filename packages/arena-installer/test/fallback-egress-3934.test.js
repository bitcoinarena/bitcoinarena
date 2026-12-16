// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3934: the installer offers a local fallback egress - WARP in proxy mode only (never the full tunnel) or Tor - after the relay nodes
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { warpState, warpPlan, setUpWarp } from '../src/fallback-egress.js';
import { main } from '../src/bitcoinarena.js';

const warpRun = (settings, status, log = []) => async (args) => { log.push(args.join(' ')); if (args[0] === 'settings') return { ok: true, out: settings }; if (args[0] === 'status') return { ok: true, out: status }; return { ok: true, out: 'Success' }; };

test('#3934 WARP: proxy mode only; a full tunnel is left alone; not installed says how', async () => {
  const none = await warpState({ run: async () => ({ ok: false, out: '', missing: true }) });
  assert.equal(none.installed, false); assert.equal(warpPlan(none).ok, false); assert.match(warpPlan(none).why, /proxy mode only/);
  const tunnel = await warpState({ run: warpRun('(user set)\tMode: Warp\n', 'Status update: Connected\n') });
  assert.equal(tunnel.mode, 'tunnel');
  const p = warpPlan(tunnel); assert.equal(p.ok, false); assert.match(p.why, /full-tunnel/);
  const proxy = await warpState({ run: warpRun('(user set)\tMode: WarpProxy on port 40123\n', 'Status update: Connected\n') });
  assert.deepEqual([proxy.mode, proxy.port, proxy.connected], ['proxy', 40123, true]);
  assert.deepEqual(warpPlan(proxy).commands, []);
  const fresh = await warpState({ run: warpRun('(default)\tMode: Warp\n', 'Status update: Disconnected\nReason: Registration Missing\n') });
  const plan = warpPlan(fresh);
  assert.deepEqual(plan.commands.map((c) => c.join(' ')), ['registration new', 'mode proxy', 'proxy port 40000', 'connect']);
  assert.ok(!plan.commands.some((c) => c[0] === 'mode' && c[1] !== 'proxy'), 'never a tunnel mode');
  const log = [];
  const r = await setUpWarp({ run: warpRun('(default)\tMode: Warp\n', 'Status update: Disconnected\n', log), answers: async (h, port) => port === 40000, waitMs: 2000 });
  assert.equal(r.ok, true); assert.equal(r.proxy, 'warp://127.0.0.1:40000');
  assert.ok(log.includes('mode proxy'));
});

test('#3934 bitcoinarena fallback: status, warp and tor write fallback_proxies after the relay nodes; off', async () => {
  const home = mkdtempSync(join(tmpdir(), 'fb3934-'));
  writeFileSync(join(home, 'arena.conf'), 'network=testnet4\nport=18777\n');
  const out = []; const io = { out: (l) => out.push(l), err: (l) => out.push(l) };
  assert.equal(await main(['fallback'], { home, io, deps: { fallbackStatus: async () => ({ set: 'relay', found: [] }) } }), 0);
  assert.match(out.join('\n'), /fallback_proxies=relay/);
  assert.equal(await main(['fallback', 'warp'], { home, io, deps: { setUpWarp: async () => ({ ok: true, proxy: 'warp://127.0.0.1:40000' }) } }), 0);
  assert.match(readFileSync(join(home, 'arena.conf'), 'utf8'), /^fallback_proxies=relay,warp:\/\/127\.0\.0\.1:40000$/m);
  assert.equal(await main(['fallback', 'tor'], { home, io, deps: { setUpTor: async () => ({ ok: true, proxy: 'tor://127.0.0.1:19050' }) } }), 0);
  assert.match(readFileSync(join(home, 'arena.conf'), 'utf8'), /^fallback_proxies=relay,tor:\/\/127\.0\.0\.1:19050$/m);
  assert.equal(await main(['fallback', 'warp'], { home, io, deps: { setUpWarp: async () => ({ ok: false, why: 'WARP runs in full-tunnel mode' }) } }), 1);
  assert.equal(await main(['fallback', 'off'], { home, io }), 0);
  assert.match(readFileSync(join(home, 'arena.conf'), 'utf8'), /^fallback_proxies=off$/m);
});
