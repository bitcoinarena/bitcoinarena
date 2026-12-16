// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4782 (audit wf20 c1-longrun-census-1)
// wf20 c1-longrun-census-1: auto_step_out (kanban #3932 ruling 3) steps a node out after ONE failed reach check followed by
// six hours in which no seat answered at all (the node's own outbound down, or the machine asleep / the VM paused). The ruling:
// serving = false only when peers "have failed to reach it without a break for 6 h, while its own outbound (the peers answered it)
// works". Safe behaviour: a streak with a single failing observation and only unanswered checks since is no 6-hour failure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReachSelf } from '../src/reach-self.js';
import { stepDecision, OUT_AFTER_MS } from '../src/auto-step-out.js';

const NODE = 'ab'.repeat(32), URL1 = 'https://node.example.org';
const entries = ['01', '02', '03', '04'].map((k, i) => ({ pubkey: k.repeat(32), advert: { endpoint: `https://p${k}.example`, operatorId: `op-${i % 2}` } }));

test('one failed check, then 6 h of checks no seat answered: no step out', async () => {
  const answers = ['fail', 'unknown', 'unknown'];
  let t = 0; const seen = [];
  const check = async ({ seats }) => {
    const a = answers.shift();
    const results = seats.map((seat) => ({ seat, reached: a === 'fail' ? false : null }));
    const reached = 0, failed = results.filter((r) => r.reached === false).length;
    return { ok: false, url: URL1, asked: seats.length, reached, failed, unknown: seats.length - failed, results, why: 'x' };
  };
  const s = createReachSelf({ ownKey: NODE, endpointOf: () => URL1, entriesOf: async () => entries, check, log: () => {}, nowMs: () => t, onCheck: (v) => seen.push(v) });
  t = 1000; await s.runOnce();                       // the one check at which seats failed to reach it (a blip just before the outage / sleep)
  t = 1000 + 10 * 60000; await s.runOnce();          // from here on: no seat answered (the node's own outbound is down / the machine sleeps)
  t = 1000 + OUT_AFTER_MS + 60000; const v = await s.runOnce();
  assert.equal(seen.length, 3, 'every check is handed to the auto step out (server.js onCheck)');
  const d = stepDecision({ reach: v, serving: true, chainOk: true, nowMs: t, haveSats: 100000n, feeSats: 500n, log: [] });
  assert.notEqual(d.act, 'out', `a single failed check and 6 h of silence stepped the node out: ${d.why}`);
});

// kanban #4782: the fix keeps the real case and breaks the streak at a silence
const failingCheck = async ({ seats }) => {
  const results = seats.map((seat) => ({ seat, reached: false }));
  return { ok: false, url: URL1, asked: seats.length, reached: 0, failed: seats.length, unknown: 0, results, why: 'x' };
};
const decide = (v, t) => stepDecision({ reach: v, serving: true, chainOk: true, nowMs: t, haveSats: 100000n, feeSats: 500n, log: [] });

test('failing checks every 10 min for 6 h: steps out', async () => {
  let t = 0;
  const s = createReachSelf({ ownKey: NODE, endpointOf: () => URL1, entriesOf: async () => entries, check: failingCheck, log: () => {}, nowMs: () => t });
  let v;
  for (t = 1000; t <= 1000 + OUT_AFTER_MS; t += 10 * 60000) v = await s.runOnce();
  t -= 10 * 60000;
  assert.equal(v.failingSinceMs, 1000);
  assert.equal(decide(v, t).act, 'out');
  assert.equal(decide(v, t + 2 * 3600000).act, null, 'the newest failure is hours old: not current');
});

test('a failure, 6 h of silence, a failure: the streak starts again', async () => {
  let t = 0;
  const s = createReachSelf({ ownKey: NODE, endpointOf: () => URL1, entriesOf: async () => entries, check: failingCheck, log: () => {}, nowMs: () => t });
  t = 1000; await s.runOnce();
  t = 1000 + OUT_AFTER_MS + 60000; const v = await s.runOnce();
  assert.equal(v.failingSinceMs, t, 'a failure after a long silence is a new streak');
  assert.notEqual(decide(v, t).act, 'out');
});
