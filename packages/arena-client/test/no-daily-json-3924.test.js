// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3924 (spec §25A.3, "Bootstrap hints replace daily.json"; "exchange seats from the round's committee"): the parts of the page that
// still read the site's daily.json for something the network already gives. Each case runs with daily.json answering 404:
//   - the e-cash exchange hands notes only to the round's drawn committee - the page reads no seat list from daily.json for it;
//   - the network health page finds its seats from the bootstrap hints (kept nodes, a node's /bootstrap, the compiled hints) and draws
//     the census, the nodes and the network cards with no daily.json at all.
// What still rides daily.json, as a fallback until the network gives it (on the card, not built here): the second routes to the
// seats named by a tailnet path (testnet.alt - ends with every seat at its own address, #3973), the block a reserve key is expected
// from (testnet.reserveExpected) and the arbitration service's address (testnet.arbiter).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeHealth, recorder, replay, keepable, live } from '../../../src/arena-ui/health/network.js';
import { exchangeRig, payingSeat, refusingSeat, B } from './ecash-1149-rig.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const HEALTH = readFileSync(new URL('../../../src/arena-ui/health/index.html', import.meta.url), 'utf8');

test('#3924 the e-cash exchange reads no seat list from daily.json: the round\'s committee is its only seat list', async () => {
  const at = PAGE.indexOf('    window.ARENA_EXCHANGE_INTO = async');
  const block = PAGE.slice(PAGE.indexOf('THE SEATS THE E-CASH EXCHANGE MAY HAND NOTES TO'), at);
  assert.ok(block.length > 0 && at > 0, 'the exchange block was not found');
  assert.doesNotMatch(block, /fetch\('daily\.json'/, 'the exchange still asks daily.json for seats');
  assert.doesNotMatch(PAGE, /window\.ARENA_EXCHANGE_SEATS\s*=/, 'the page still defines a site seat list for the exchange');
  // the page's own exchange, daily.json answering 404: the committee seat that pays is handed the notes, an outsider the round lists is not
  const thief = { holds: { [B]: '5000000' }, post: async () => { throw new Error('the outsider must not be handed notes'); } };
  const r = exchangeRig({ seats: { 'http://seat-a': refusingSeat({}), 'http://outsider': thief, 'http://seat-b': payingSeat({ [B]: '500000' }), 'https://site.example': { post: async () => ({ status: 404, body: 'not found' }) } } });
  const said = await r.exchange({ to: B, needMsat: 100000n, nodes: ['http://seat-a', 'http://outsider'], committee: ['http://seat-a', 'http://seat-b'] });
  assert.equal(said.ok, true, said.why);
  assert.equal(said.seat, 'http://seat-b');
  assert.ok(![...r.seen.values()].flat().includes('http://outsider'));
});

test('#3924 the page reads daily.json only for what the network does not give yet: the socket routes and siteExtras', () => {
  const reads = [...PAGE.matchAll(/fetch\('daily\.json'/g)];
  assert.equal(reads.length, 2, `${reads.length} reads of daily.json in the page`);
});

// two seats the hints name, two census nodes; the same doors as the health copy test
const K = (i) => String(i).padStart(2, '0').repeat(32);
const NODES = [{ node: K(1), endpoint: 'https://n1.example', roles: ['signer'] }, { node: K(2), endpoint: 'https://n2.example', roles: [] }];
const DOORS = {
  'https://s1.example/roles': { censusHeight: 100, nodes: NODES.slice(0, 1) },
  'https://s2.example/roles': { censusHeight: 120, nodes: NODES },
  'https://s1.example/fees': { tip: 157000, inForce: { roundNodeBps: 100 } },
  'https://s2.example/fees': { tip: 157001, inForce: { roundNodeBps: 100 } },
  'https://n1.example/owner/version': { version: '2026.2.0', protocols: [42], machine: { id: 'm1' } },
};
function network(seen) {
  return async (url) => {
    const u = String(url), path = u.replace(/\?.*/, '');
    seen.push(u);
    if (/daily\.json/.test(u)) return new Response('<html>404</html>', { status: 404 });
    if (/n2\.example/.test(u)) throw new TypeError('fetch failed');
    const body = DOORS[path];
    return body ? new Response(JSON.stringify(body)) : new Response(JSON.stringify({ why: 'no such door here' }), { status: 404 });
  };
}
function cards() {
  const last = {};
  const H = new Proxy({}, { get: (_, k) => (k === 'draw' ? (el, kind, props) => { last[el] = JSON.stringify(props); }
    : k === 'nodeView' ? (n) => ({ node: n.node, answered: !!(n.version && n.version.ok) }) : () => []) });
  return { last, health: makeHealth({ H, $: (id) => id, window: {} }) };
}

test('#3924 the health page reads the network from the bootstrap hints with daily.json answering 404', async () => {
  const seen = [];
  const net = network(seen);
  const rec = recorder((b, p) => live(b, p, net));
  const a = cards();
  const daily = async () => { const r = await net('https://site.example/daily.json'); return r.ok ? r.json() : null; };
  assert.equal(await a.health.read({ transport: rec.transport, daily, seats: async () => ['https://s1.example', 'https://s2.example/'] }), true);
  assert.match(a.last.nodes, new RegExp(K(2)), 'the newer census (seat 2) names node 2');
  assert.ok(seen.includes('https://s2.example/roles'), 'the hinted seat was not asked');
  // the kept copy carries the seats it was read from, and its replay draws the same cards without a daily.json
  const copy = { daily: {}, seats: ['https://s1.example', 'https://s2.example'], answers: keepable(rec.answers, a.health.spare()) };
  const b = cards();
  assert.equal(await b.health.read({ transport: replay(copy), daily: async () => copy.daily, seats: async () => copy.seats }), true);
  assert.equal(b.last.nodes, a.last.nodes);
});

test('#3924 the health page itself: the bundle loaded, its seats from gatherHints, a missing daily.json is no failed read', () => {
  assert.match(HEALTH, /<script src="\.\.\/arena-client\.js"><\/script>/);
  assert.match(HEALTH, /const C = window\.ARENACLIENT;[\s\S]{0,800}C\.gatherHints\(/);
  assert.match(HEALTH, /seats: /);
  assert.doesNotMatch(HEALTH, /\(await \(await fetch\('\.\.\/daily\.json'[^)]*\)\)\.json\(\)\)/, 'a 404 daily.json still throws the read');
});
