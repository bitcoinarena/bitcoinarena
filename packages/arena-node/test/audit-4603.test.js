// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4603 (audit wf20 d0-outsider-gossip-1)
// wf20 d0-outsider-gossip-1: a stranger's GET /reach-probe?node=<any key>&url=<address of his choice> (kanban #3932) makes the seat's own
// process fetch (fetch-routes.js cappedFetch, installed as globalThis.fetch) dial that address. cappedFetch keeps one `lanes` row per
// origin + first path segment and one `unresolved` row per host that failed DNS, and never lets either go (a lane is never deleted; an
// unresolved host is deleted only when that same host is asked again). The stranger names a fresh https://<random>.example/<random> each
// time: every probe adds a row to both maps, for good. Safe behaviour: what a stranger can add to the seat's fetch state is bounded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cappedFetch } from '../src/fetch-routes.js';
import { createReachProbe, probeOne } from '../src/reach-probe.js';
import { peerEndpointRefusal } from '../src/address-book.js';

const NODE = 'ab'.repeat(32);

test('stranger-named reach-probe addresses do not grow the seat fetch lanes and unresolved-host maps without bound', async () => {
  // the network: every stranger-named host fails DNS (a random name under a domain with no records)
  const inner = async (u) => {
    const host = new URL(String(u)).hostname;
    throw new TypeError('fetch failed', { cause: Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND', hostname: host }) });
  };
  const f = cappedFetch(inner, { timeoutMs: 30000, reportMs: 0 });
  let t = 1_000_000;
  const probe = createReachProbe({ refusal: (u) => peerEndpointRefusal(u), targetsOf: () => ({}), nowMs: () => t,
    probe: (url, node) => probeOne(url, node, { fetchFn: f, pathOf: () => 'direct', nowMs: () => t }) });
  const N = 6000;
  for (let i = 0; i < N; i++) {
    t += 2001;   // 30 a minute: within PROBE_ALL_PER_MINUTE, one asking address per 6 a minute is not even needed at this pace
    const ip = `198.51.${(i >> 8) & 255}.${i & 255}`;
    const r = await probe({ socket: { remoteAddress: ip }, headers: {} }, NODE, `https://h${i}.no-such-zone.example/p${i}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.results[0].kind, 'dns');
  }
  const lanes = Object.keys(f.inFlight()).length, unresolved = Object.keys(f.unresolved()).length;
  console.log(`after ${N} stranger probes: ${lanes} lane rows, ${unresolved} unresolved-host rows kept`);
  assert.ok(lanes <= 4096, `cappedFetch keeps ${lanes} lane rows, one per stranger-named address, never released`);
  assert.ok(unresolved <= 4096, `cappedFetch keeps ${unresolved} unresolved-host rows, one per stranger-named host, never released`);
});
