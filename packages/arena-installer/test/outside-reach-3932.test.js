// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3932: the installer does not finish while live seats cannot reach the new address from outside (a Tailscale name passes from the
// machine itself, inside its tailnet), and says the fix steps for the kind of address; and the node steps out (serving = false) and back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { outsideReachTest } from '../src/reach.js';
import { nodeState } from '../src/state.js';
import { setServing } from '../src/change-roles.js';

const ID = 'cd'.repeat(32), URL1 = 'https://vm-24-130-ubuntu.tail5d1215.ts.net';
const seats = ['https://s1.example', 'https://s2.example', 'https://s3.example'];
const answering = (hit) => async (u) => {
  if (hit === 'down') throw new TypeError('fetch failed');
  const results = hit === 'old' ? [] : [{ url: URL1, from: ['asked'], ...hit }];
  return new Response(JSON.stringify({ ok: true, node: ID, results }), { status: 200 });
};

test('outside: every seat times out at the address - not ok, with the Tailscale Funnel steps and "run the installer again"', async () => {
  const logs = [];
  const r = await outsideReachTest({ url: URL1, identity: ID, mode: 'tailscale', seats, fetcher: answering({ reached: false, kind: 'timeout' }), tries: 2, waitMs: 0, log: (m) => logs.push(m) });
  assert.equal(r.ok, false); assert.equal(r.fix.kind, 'tailscale');
  assert.match(r.why, /3 of 3 seats could not reach .*nothing answered in time.*Fix \(Tailscale Funnel\): .*funnel status.*Then run the installer again/);
  assert.equal(logs.length, 2);
});

test('outside: reached by the seats - ok; seats that cannot check (down, too old for &url=) - ok, said unchecked', async () => {
  assert.equal((await outsideReachTest({ url: URL1, identity: ID, seats, fetcher: answering({ reached: true, ms: 90 }), tries: 1, waitMs: 0 })).ok, true);
  const u = await outsideReachTest({ url: URL1, identity: ID, seats, fetcher: answering('old'), tries: 2, waitMs: 0 });
  assert.equal(u.ok, true); assert.equal(u.unchecked, true);
  const d = await outsideReachTest({ url: URL1, identity: ID, seats, fetcher: answering('down'), tries: 1, waitMs: 0 });
  assert.equal(d.ok, true); assert.equal(d.unchecked, true);
});

function node(sats) {
  const home = mkdtempSync(join(tmpdir(), 'serving3932-'));
  const state = nodeState(home);
  writeFileSync(join(home, 'seed.hex'), '11'.repeat(32));
  const db = new DatabaseSync(join(home, 'node.db'));
  db.exec('CREATE TABLE identity (one INTEGER PRIMARY KEY, secret BLOB)'); db.prepare('INSERT INTO identity VALUES (0, ?)').run(new Uint8Array(32).fill(6)); db.close();
  state.save({ roles: ['verify'], chain: { kind: 'core' }, owner: { pubkey: 'ab'.repeat(32) }, reach: { mode: 'tailscale', url: URL1 }, bond: { txid: '77'.repeat(32), vout: 0, maturity: 1 } });
  const sent = [];
  const chainKit = { coinsOf: async () => ({ tip: 100, coins: [{ txid: '5a'.repeat(32), vout: 1, sats }] }), broadcast: async (_c, hex) => { sent.push(hex); return { ok: true }; }, seen: async () => true };
  return { home, state, chainKit, sent };
}

test('setServing: the plan with its fee; posted - one update, state serving = false by owner; again - unchanged, nothing sent', async () => {
  const n = node(20000);
  const p = await setServing({ home: n.home, release: n.home, state: n.state, chainKit: n.chainKit, serving: false });
  assert.equal(p.ok, true, p.why); assert.ok(Number(p.plan.feeSats) > 0); assert.equal(p.plan.haveSats, '20000'); assert.equal(n.sent.length, 0);
  const r = await setServing({ home: n.home, release: n.home, state: n.state, chainKit: n.chainKit, serving: false, post: true, nowMs: 5 });
  assert.equal(r.ok, true, r.why); assert.ok(r.update.txid);
  const s = n.state.read();
  assert.equal(s.serving, false); assert.equal(s.servingBy, 'owner'); assert.equal(s.servingLog.length, 1); assert.equal(s.servingLog[0].serving, false);
  const before = n.sent.length;
  assert.equal((await setServing({ home: n.home, release: n.home, state: n.state, chainKit: n.chainKit, serving: false, post: true })).unchanged, true);
  assert.equal(n.sent.length, before);
  assert.equal((await setServing({ home: n.home, release: n.home, state: n.state, chainKit: n.chainKit, serving: 'no' })).ok, false);
});
