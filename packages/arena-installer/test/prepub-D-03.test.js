// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// PREPUB D-03 (kanban #4848, pre-release audit 2026-12-11): LND was pinned to the pre-release v0.21.5-beta.rc1, older than 0.21.6, which
// mitigates a remotely exploitable Linux kernel use-after-free reachable through Go's default MPTCP listeners - and the installer let LND
// listen for peers on 0.0.0.0 without GODEBUG=multipathtcp=0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { LND_VERSION, LND_FILES } from '../src/lnd.js';
import { setUpOwnLnd } from '../src/lnd-setup.js';
import { nodeState } from '../src/state.js';

test('LND is pinned to a final release at or after 0.21.8, every file of that release', () => {
  const m = /^v(\d+)\.(\d+)\.(\d+)-beta$/.exec(LND_VERSION);
  assert.ok(m, `${LND_VERSION} is a final release (no rc)`);
  const [a, b, c] = m.slice(1).map(Number);
  assert.ok(a > 0 || b > 21 || (b === 21 && c >= 8), `${LND_VERSION} is 0.21.8 or later`);
  for (const [k, f] of Object.entries(LND_FILES)) {
    assert.ok(f.file.includes(`-${LND_VERSION}.`), `${k}: ${f.file} is of ${LND_VERSION}`);
    assert.match(f.sha256, /^[0-9a-f]{64}$/);
  }
});

test('the LND service runs with GODEBUG=multipathtcp=0 (no MPTCP listener on its 0.0.0.0 peer port)', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'arena-d03-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const state = nodeState(home);
  state.save({ chain: { kind: 'core', url: 'http://127.0.0.1:48332', cookiePath: '/c/cookie' } });
  const installed = [];
  const r = await setUpOwnLnd({ state, release: '/r', fetcher: async () => ({}),
    reach: { checkDirect: async () => ({ ok: true, reached: true, address: '203.0.113.7' }) },
    lndKit: { installLnd: async () => ({ ok: true, lnd: '/fake/lnd' }), lndArgs: () => ['/fake/lnd'],
      configureLnd: () => ({ lnddir: join(home, 'lnd'), restUrl: 'https://127.0.0.1:8080', tlsCert: 'c', macaroon: 'm', passwordFile: 'p' }),
      installProgram: async (o) => { installed.push(o); return { ok: true }; } },
    tor: { torBin: async () => null },
    router: async () => ({ answered: false, by: null, why: 'none' }) });
  assert.equal(r.ok, true);
  const lnd = installed.find((o) => o.id === 'lnd');
  assert.ok(lnd, 'LND installed as a service');
  assert.equal(lnd.vars && lnd.vars.GODEBUG, 'multipathtcp=0');
});
