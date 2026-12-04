// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// HOSTING HAS TO BE SIMPLE TO USE (multiplayer_p2p.md §25B.9, kanban #3984, #3925 step 10). The owner page has one line with one of three states:
//
//   ready         "Hosting: ready" - the address, the last test (speed and time)
//   test-tomorrow "Hosting: test tomorrow" - a new node: tested on its first day in the census, drawn the day after
//   not-ready     "Hosting: not ready - <the one reason> - <the one thing to do>", and what is at stake
//
// and, before a node loses standing (two of its last three daily tests failed), a warning. The reason is the first that holds, in the order a
// node can fix them: no public address, an address that is no origin of its own, the last "Test now" failing at its step (the line's own words:
// "your line reached 9 Mbit/s, 20 are needed"), yesterday's probers failing it. Nothing here asks anyone: the caller hands in what it read.
import { hostingOriginOf } from '../../arena-protocol/src/hosting-origin.js';
import { HOSTING_PASSES } from '../../arena-protocol/src/hosting-standing.js';

export const AT_STAKE = 'Without hosting your node is not drawn and earns no fees.';

/** The one thing to do for a failed step of the test (hosting-test.js steps 1-4). */
export function fixOf(step, why = '') {
  if (step === 1) return /not https/.test(why) ? 'serve the node over https: run bitcoinarena-install and choose a tunnel or your own domain' : 'check that the node answers at its public address: run bitcoinarena-install --reach';
  if (step === 2) return 'the node answered too slowly: move it to a faster line or a permanent tunnel';
  if (step === 3) return /Mbit/.test(why) ? 'a faster line or a permanent tunnel fixes this' : 'the probe bytes came back wrong: something between the node and the internet changes them - use a tunnel that passes bytes unchanged';
  if (step === 4) return 'reinstall the node\'s games: bitcoinarena-install --update';
  return 'press Test now';
}

/**
 * `address` the node's public address (or null); `inAnchorToday` whether today's anchor census holds the node; `days` [{ day, passes, fails, tested }]
 * of the last days, newest first (passes / fails: distinct drawn probers' last word; tested: any word); `lastTest` the newest "Test now" result
 * ({ atMs, results: [{ passed, step, why, mbps }] }) or null. -> { state, line, reason, fix, stake, address, last, warning }
 */
export function hostingStatusOf({ address, inAnchorToday, days = [], lastTest = null }) {
  const notReady = (reason, fix) => ({ state: 'not-ready', line: `Hosting: not ready - ${reason} - ${fix}`, reason, fix, stake: AT_STAKE, address: address || null, last: lastOf(lastTest), warning: null });
  if (!address) return notReady('this node has no public address', 'run bitcoinarena-install --reach to give it one');
  const o = hostingOriginOf(address);
  if (!o.origin) return notReady(/path/.test(o.why) ? 'this node shares its address with other nodes' : `its address cannot host: ${o.why}`, 'give it its own address');
  const fresh = lastTest && Array.isArray(lastTest.results) && lastTest.results.length ? lastTest : null;
  const failed = fresh ? fresh.results.filter((r) => r && r.passed === false) : [];
  if (fresh && failed.length * 2 > fresh.results.length) {
    const f = failed[0];
    return notReady(f.why || `the test failed at step ${f.step}`, fixOf(f.step, f.why || ''));
  }
  const tested = days.filter((d) => d.tested);
  const lost = tested.slice(0, 3).filter((d) => d.passes < HOSTING_PASSES).length;
  const warning = tested.length >= 2 && lost >= 2 ? `two of its last three daily tests failed: the node is about to be left out of the draw - press Test now to see why` : null;
  const y = days[0] || null;
  if (y && y.tested && y.passes < HOSTING_PASSES)
    return { ...notReady(`${y.fails} of its probers failed its test yesterday (${y.passes} passed, ${HOSTING_PASSES} are needed)`, 'press Test now to see why'), warning };
  if (!y || !y.tested) {
    if (!inAnchorToday) return { state: 'test-tomorrow', line: 'Hosting: test tomorrow', reason: 'a new node is tested on its first day in the census and drawn the day after', fix: null, stake: null, address: o.origin, last: lastOf(lastTest), warning };
  }
  const last = lastOf(lastTest);
  const said = last && last.mbps ? ` (last test: ${last.mbps} Mbit/s, ${new Date(last.atMs).toISOString().slice(0, 16).replace('T', ' ')} UTC)` : '';
  return { state: 'ready', line: `Hosting: ready - ${o.origin}${said}`, reason: null, fix: null, stake: null, address: o.origin, last, warning };
}

function lastOf(t) {
  if (!t || !Array.isArray(t.results)) return null;
  const ok = t.results.filter((r) => r && r.passed && Number(r.mbps) > 0);
  const mbps = ok.length ? Math.round(Math.min(...ok.map((r) => Number(r.mbps))) * 10) / 10 : null;
  return { atMs: t.atMs, passed: t.results.filter((r) => r && r.passed).length, of: t.results.length, mbps };
}
