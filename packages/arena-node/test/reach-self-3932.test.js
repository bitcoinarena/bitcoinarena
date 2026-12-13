// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3932: an outside node in the census, serving, never drawn - its endpoint timed out from outside. The seat probes an address it is
// asked for (&url=, held to the address rules), the node asks census peers now and then whether they reach it and warns, the owner may step
// out (serving = false) - by itself only with auto_step_out and the ruling's thresholds - and the standing explains its two counts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReachProbe } from '../src/reach-probe.js';
import { outsideCheck, fixSteps } from '../src/address-check.js';
import { createReachSelf } from '../src/reach-self.js';
import { stepDecision, OUT_AFTER_MS, BACK_AFTER_MS, DAY_MS } from '../src/auto-step-out.js';
import { standingExplained } from '../src/node-standing.js';

const NODE = 'ab'.repeat(32), URL1 = 'https://vm-24-130-ubuntu.tail0000aa.ts.net';
const req = { socket: { remoteAddress: '198.51.100.7' }, headers: {} };

test('reach-probe &url=: dials only the address asked (a seat holding none for the key), refuses what no node may have', async () => {
  const dialed = [];
  const door = createReachProbe({ targetsOf: () => ({ census: [], announced: null }), probe: async (u) => { dialed.push(u); return { reached: false, kind: 'timeout', ms: 8000 }; } });
  assert.equal((await door(req, NODE)).status, 404, 'by key alone: nothing held');
  const r = await door(req, NODE, `${URL1}/`);
  assert.equal(r.status, 200); assert.deepEqual(dialed, [URL1]);
  assert.equal(r.body.results[0].url, URL1); assert.deepEqual(r.body.results[0].from, ['asked']); assert.equal(r.body.results[0].kind, 'timeout');
  for (const bad of ['http://node.example.org', 'https://203.0.113.9', 'https://node.example.org:8470', 'https://localhost', 'https://x.example.org/?a=1'])
    assert.equal((await door(req, NODE, bad)).status, 400, bad);
  assert.equal(dialed.length, 1, 'nothing refused was dialed');
});

test('outsideCheck names the address to the seat; a seat that dials it and times out is a failure, with the Funnel steps', async () => {
  const asked = [];
  const fetchFn = async (u) => { asked.push(u); return new Response(JSON.stringify({ ok: true, node: NODE, results: [{ url: URL1, from: ['asked'], reached: false, kind: 'timeout' }] }), { status: 200 }); };
  const c = await outsideCheck({ url: URL1, node: NODE, seats: ['https://s1.example', 'https://s2.example'], fetchFn });
  assert.equal(c.ok, false); assert.equal(c.failed, 2);
  assert.ok(asked.every((u) => u.includes(`&url=${encodeURIComponent(URL1)}`)), asked[0]);
  const f = fixSteps({ url: URL1 });
  assert.equal(f.kind, 'tailscale'); assert.match(f.steps.join(' '), /funnel status/); assert.match(f.steps.join(' '), /test from outside/i);
  assert.equal(fixSteps({ url: 'https://n.example.org', mode: 'permanent' }).kind, 'cloudflared');
  assert.equal(fixSteps({ url: 'https://n.example.org' }).kind, 'own');
});

const entries = ['01', '02', '03', '04'].map((k, i) => ({ pubkey: k.repeat(32), advert: { endpoint: `https://p${k}.example`, operatorId: `op-${i % 2}` } }));
function selfWith(answers) {
  const logs = []; let t = 0; const seen = [];
  const check = async ({ seats }) => {
    const a = answers.shift();
    const results = seats.map((seat, i) => ({ seat, reached: a === 'pass' ? true : a === 'fail' ? false : a === 'one' ? (i === 0 ? false : null) : null }));
    const reached = results.filter((r) => r.reached === true).length, failed = results.filter((r) => r.reached === false).length;
    return { ok: reached >= 2 && !failed, url: URL1, asked: seats.length, reached, failed, unknown: seats.length - reached - failed, results, why: failed ? `${failed} of ${seats.length} seats could not reach ${URL1}: nothing answered in time` : null };
  };
  const s = createReachSelf({ ownKey: NODE, endpointOf: () => URL1, entriesOf: async () => entries, check, log: (m) => logs.push(m), nowMs: () => t, onCheck: (v) => seen.push(v) });
  return { s, logs, seen, at: (ms) => { t = ms; } };
}

test('the node\'s own check: one failed check warns nothing, two in a row - the warning and one log line; unknown changes nothing; a pass clears it', async () => {
  const x = selfWith(['fail', 'unknown', 'fail', 'fail', 'pass']);
  let v = await x.s.runOnce(); assert.equal(v.warning, null); assert.equal(v.failsInARow, 1);
  v = await x.s.runOnce(); assert.equal(v.failsInARow, 1, 'no seat could check: nothing changes');
  v = await x.s.runOnce(); assert.equal(v.state, 'unreachable'); assert.equal(v.warning.kind, 'unreachable'); assert.equal(v.warning.urgent, true);
  assert.match(v.warning.says, /cannot reach this node at https:\/\/vm-24.*not drawn.*Fix \(Tailscale Funnel\)/);
  assert.equal(x.logs.filter((l) => /WARNING not reachable from outside/.test(l)).length, 1);
  await x.s.runOnce(); assert.equal(x.logs.filter((l) => /WARNING/.test(l)).length, 1, 'said once, not at every check');
  v = await x.s.runOnce(); assert.equal(v.state, 'reachable'); assert.equal(v.warning, null); assert.match(x.logs.at(-1), /reachable from outside again/);
  assert.equal(x.seen.length, 5, 'every check that a seat answered is handed on');
});

test('the streaks: failing peers and their operators gathered while no seat reaches it; one pass ends the failing streak', async () => {
  const x = selfWith(['fail', 'fail', 'pass']);
  x.at(1000); let v = await x.s.runOnce(); assert.equal(v.failingSinceMs, 1000);
  x.at(2000); v = await x.s.runOnce(); assert.equal(v.failingSinceMs, 1000); assert.ok(v.failedPeers.length >= 3); assert.equal(new Set(v.failedPeers.map((p) => p.operator)).size, 2);
  x.at(3000); v = await x.s.runOnce(); assert.equal(v.failingSinceMs, null); assert.equal(v.passingSinceMs, 3000); assert.deepEqual(v.failedPeers, []);
});

const H = 3600000;
const failing = (since, peers = 3, ops = 2) => ({ failingSinceMs: since, lastFailedMs: 100 * H, passingSinceMs: null, failedPeers: Array.from({ length: peers }, (_, i) => ({ seat: `s${i}`, operator: `op-${i % ops}` })) });
test('auto_step_out (ruling 3): serving = false only after 6 h of failures from 3 peers of 2 operators, chain up, coins for both fees', () => {
  const base = { serving: true, chainOk: true, haveSats: 10000n, feeSats: 1000n, nowMs: 100 * H };
  assert.equal(stepDecision({ ...base, reach: failing(100 * H - OUT_AFTER_MS) }).act, 'out');
  assert.equal(stepDecision({ ...base, reach: failing(100 * H - OUT_AFTER_MS + 60000) }).act, null, 'under 6 h');
  assert.equal(stepDecision({ ...base, reach: failing(0, 1, 1) }).act, null, 'a single peer changes nothing');
  assert.equal(stepDecision({ ...base, reach: failing(0, 3, 1) }).act, null, 'one operator');
  assert.equal(stepDecision({ ...base, reach: failing(0), chainOk: false }).act, null, 'its own chain access down');
  assert.equal(stepDecision({ ...base, reach: failing(0), haveSats: 1500n }).act, null, 'coins for one fee only');
  assert.equal(stepDecision({ ...base, reach: failing(0), log: [{ serving: false, atMs: 100 * H - DAY_MS + 1 }] }).act, null, 'a step out within 24 h');
  assert.equal(stepDecision({ ...base, reach: failing(0), log: [{ serving: false, atMs: 100 * H - DAY_MS - 1 }] }).act, 'out');
  assert.equal(stepDecision({ ...base, reach: { failingSinceMs: null, passingSinceMs: 0, failedPeers: [] } }).act, null, 'reached');
});

test('auto_step_out: serving = true after 1 h of passes, once in 24 h, only after its own step out', () => {
  const base = { serving: false, by: 'auto', chainOk: true, haveSats: 2000n, feeSats: 1000n, nowMs: 100 * H };
  const passing = (since) => ({ failingSinceMs: null, passingSinceMs: since, failedPeers: [] });
  assert.equal(stepDecision({ ...base, reach: passing(100 * H - BACK_AFTER_MS) }).act, 'back');
  assert.equal(stepDecision({ ...base, reach: passing(100 * H - BACK_AFTER_MS + 60000) }).act, null, 'under 1 h');
  assert.equal(stepDecision({ ...base, reach: passing(0), log: [{ serving: true, atMs: 100 * H - H }] }).act, null, 'a return within 24 h');
  assert.equal(stepDecision({ ...base, reach: passing(0), by: 'owner' }).act, null, 'the owner stepped it out: the owner brings it back');
  assert.equal(stepDecision({ ...base, reach: passing(0), haveSats: 10n }).act, null, 'no coins for the fee');
});

test('the standing explains both counts; never drawn while qualified points at reachability', () => {
  const e = standingExplained({ bracketsServed: { eligible: 60, of: 60 }, draws: { drawn: 0, of: 60 } });
  assert.match(e.brackets, /Of the 60 newest rounds .* 60 had it in their census/); assert.match(e.brackets, /qualified for every one/);
  assert.match(e.draws, /picked this node for 0/); assert.match(e.draws, /Never drawn while qualified: check that the network reaches it/);
  const u = standingExplained({ bracketsServed: { eligible: 60, of: 60 }, draws: { drawn: 0, of: 60 }, reach: { state: 'unreachable' } });
  assert.match(u.draws, /not reachable from outside right now/);
  assert.match(standingExplained({ bracketsServed: { eligible: 0, of: 0 } }).brackets, /No round read yet/);
});
