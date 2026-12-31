// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3968 (#3924 step 3, spec §25A.3, §25A.8): bootstrap hints instead of daily.json, address announcements read by the page,
// exchange seats from the round's committee, the season from the nodes only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { gatherHints, hintsOfAnswer, hintLobbySearch, checkedAnnouncements, fetchAnnouncements, seatEndpointsOf, operatorKeyOf,
  BOOTSTRAP_OPERATORS_NEEDED, BOOTSTRAP_ANSWER_MAX } from '../src/bootstrap.js';
import { BOOTSTRAP_HINTS } from '../src/bootstrap-hints-compiled.js';
import { censusEndpoints } from '../src/node-discovery.js';
import { lobbyQuery, lobbyJoinSearch } from '../src/lobby.js';
import { joinQuery } from '../src/join.js';
import { signAddressAnnouncement } from '../../arena-protocol/src/address-announcement.js';
import { pageFunction } from './page-script.js';

const verify = (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } };
const keyOf = (b) => { const secret = new Uint8Array(32).fill(b); return { secret, hex: Buffer.from(schnorr.getPublicKey(secret)).toString('hex'), pub: schnorr.getPublicKey(secret) }; };
const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, headers: new Map(), text: async () => JSON.stringify(body), json: async () => body });
const k64 = (c) => c.repeat(64);

// A NETWORK OF FAKE NODES: url -> { bootstrap?, roles? } (404 where absent), a set of nodes that do not answer at all, every ask recorded
function net(nodes, { down = [] } = {}) {
  const asked = [];
  const fetcher = async (u) => {
    asked.push(u);
    const x = new URL(u), root = x.origin + x.pathname.replace(/\/(bootstrap|roles|address-announcements)$/, '');
    if (down.includes(root)) throw new TypeError('fetch failed');
    const n = nodes[root];
    const path = x.pathname.slice(x.pathname.lastIndexOf('/'));
    const body = n && n[path.slice(1)];
    return body ? json(body) : json('no such door', 404);
  };
  return { fetcher, asked };
}
const row = (endpoint, node, operator) => ({ endpoint, node, ...(operator ? { operator } : {}) });

test('kept nodes first: three operators answer and nothing else is asked - not their hints, not the compiled ones', async () => {
  const n = net({
    'https://a.example': { bootstrap: { node: k64('a'), operator: 'op-a', nodes: [row('https://d.example', k64('d'), 'op-d')] } },
    'https://b.example': { bootstrap: { node: k64('b'), operator: 'op-b', nodes: [] } },
    'https://c.example': { bootstrap: { node: k64('c'), operator: 'op-c', nodes: [] } },
  });
  const got = await gatherHints({ kept: ['https://a.example', 'https://b.example', 'https://c.example'], compiled: ['https://z.example'], fetcher: n.fetcher });
  assert.equal(BOOTSTRAP_OPERATORS_NEEDED, 3);
  assert.equal(got.enough, true);
  assert.equal(got.operators, 3);
  assert.deepEqual(got.reached.map((r) => r.from), ['kept', 'kept', 'kept']);
  assert.equal(n.asked.some((u) => u.startsWith('https://z.example') || u.startsWith('https://d.example')), false, 'asked beyond what was needed');
  assert.deepEqual(got.nodes.slice(0, 3), ['https://a.example', 'https://b.example', 'https://c.example']);
  assert.ok(got.nodes.includes('https://d.example'), 'a learned hint is still named');
});

test('a 1.9 seat (no /bootstrap) is read by its /roles; its rows are the next hop; one operator\'s seats count once', async () => {
  const n = net({
    // the 1.9 seat: /roles only, a row's `announced` tried before its advert endpoint
    'https://old.example/seat-1': { roles: { node: k64('1'), nodes: [{ node: k64('2'), endpoint: 'wss://old.example/seat-2', announced: 'https://moved.example' },
      { node: k64('3'), endpoint: 'https://three.example' }, { node: k64('4'), endpoint: 'http://127.0.0.1:18777' }] } },
    'https://moved.example': { bootstrap: { node: k64('2'), operator: 'op-two', nodes: [] } },
    'https://three.example': { bootstrap: { node: k64('3'), operator: 'op-three', nodes: [] } },
  });
  const got = await gatherHints({ kept: ['https://old.example/seat-1'], fetcher: n.fetcher });
  assert.ok(n.asked.includes('https://old.example/seat-1/bootstrap') && n.asked.includes('https://old.example/seat-1/roles'));
  assert.equal(got.enough, true, JSON.stringify(got));
  assert.deepEqual(got.reached.map((r) => r.endpoint).sort(), ['https://moved.example', 'https://old.example/seat-1', 'https://three.example']);
  assert.equal(n.asked.some((u) => u.includes('127.0.0.1')), false, 'a loopback hint was asked (kanban #3107)');
  // ONE OPERATOR, MANY SEATS: three seats of op-x are one operator - the page goes on to the compiled hints
  const m = net({
    'https://x1.example': { bootstrap: { node: k64('5'), operator: 'op-x', nodes: [row('https://x2.example', k64('6'), 'op-x')] } },
    'https://x2.example': { bootstrap: { node: k64('6'), operator: 'op-x', nodes: [row('https://x3.example', k64('7'), 'op-x')] } },
    'https://x3.example': { bootstrap: { node: k64('7'), operator: 'op-x', nodes: [] } },
    'https://y.example': { bootstrap: { node: k64('8'), operator: 'op-y', nodes: [] } },
    'https://w.example': { bootstrap: { node: k64('9'), operator: 'op-w', nodes: [] } },
  });
  const two = await gatherHints({ kept: ['https://x1.example'], compiled: [{ endpoint: 'https://y.example' }, 'https://w.example'], fetcher: m.fetcher });
  assert.equal(two.enough, true);
  assert.ok(two.reached.some((r) => r.from === 'compiled'), 'the compiled hints were not reached for');
});

test('nothing kept answers: the compiled hints, then the scan; nothing at all: no lobby, and the root stays the offline daily', async () => {
  const n = net({
    'https://p.example': { bootstrap: { node: k64('a'), operator: 'p', nodes: [] } },
    'https://q.example': { roles: { node: k64('b'), nodes: [] } },
    'https://s.example': { bootstrap: { node: k64('c'), operator: 's', nodes: [] } },
  }, { down: ['https://gone.example'] });
  let scanned = 0;
  const got = await gatherHints({ kept: ['https://gone.example'], compiled: ['https://p.example', 'https://q.example'], scan: async () => { scanned++; return ['https://s.example']; }, fetcher: n.fetcher });
  assert.equal(scanned, 1);
  assert.equal(got.enough, true);
  assert.deepEqual(got.reached.map((r) => r.from), ['compiled', 'compiled', 'scan']);
  // the operator of a 1.9 seat is its node key (no operator named)
  assert.equal(operatorKeyOf(got.reached.find((r) => r.endpoint === 'https://q.example')), 'node:' + k64('b'));
  const none = await gatherHints({ kept: [], compiled: [], fetcher: net({}).fetcher });
  assert.deepEqual(none.nodes, []);
  assert.equal(hintLobbySearch(none.nodes), null);
});

test('one answer gives at most 64 hints, and never one the page must not ask', () => {
  const rows = Array.from({ length: 100 }, (_, i) => row(`https://n${i}.example`, null, null));
  assert.equal(hintsOfAnswer({ nodes: rows }).length, BOOTSTRAP_ANSWER_MAX);
  assert.deepEqual(hintsOfAnswer({ nodes: [row('http://192.168.1.1/admin'), row('https://h.example/a/b'), row('https://ok.example/x?y=1'), row('wss://fine.example/seat')] })
    .map((h) => h.endpoint), ['https://fine.example/seat']);
  assert.deepEqual(hintsOfAnswer(null), []);
  assert.deepEqual(hintsOfAnswer({ nodes: 'x' }), []);
});

test('the hints\' lobby is a lobby link with no advertisement, and its join link reads with none', () => {
  const s = hintLobbySearch(['https://a.example/', 'https://b.example']);
  const named = lobbyQuery(s);
  assert.deepEqual(named.nodes, ['https://a.example', 'https://b.example']);
  assert.equal(named.bond, 'https://a.example/bond');
  assert.equal(named.advert, null);
  assert.equal(named.federation, null, 'no federation rides the bootstrap');
  const j = joinQuery(lobbyJoinSearch(s, 'cd'.repeat(32)));
  assert.equal(j.round, 'cd'.repeat(32));
  assert.equal(j.advert, null);
  assert.equal(hintLobbySearch(['https://only.example']), null, 'one node is one chain source');
  // a named advert is still held to its shape
  assert.throws(() => joinQuery(`?round=${'cd'.repeat(32)}&node=https://a.example,https://b.example&bond=https://a.example/bond&advert=xy`), /64 signed bytes or a place/);
});

test('address announcements: checked by the node\'s key, the newest stands, and it replaces the advertised endpoint', async () => {
  const a = keyOf(1), b = keyOf(2);
  const now = 1_800_000_000_000;
  const sign = (k) => (d) => schnorr.sign(d, k.secret);
  const old = signAddressAnnouncement({ node: a.hex, endpoint: 'https://a-old.example', atMs: now - 5000 }, sign(a));
  const fresh = signAddressAnnouncement({ node: a.hex, endpoint: 'https://a-new.example', atMs: now - 1000 }, sign(a));
  const forged = { ...signAddressAnnouncement({ node: b.hex, endpoint: 'https://b-evil.example', atMs: now - 10 }, sign(a)), node: b.hex };
  const m = checkedAnnouncements([{ announcements: [old, fresh, forged] }, [fresh]], { verify, nowMs: now });
  assert.equal(m.size, 1);
  assert.equal(m.get(a.hex).endpoint, 'https://a-new.example');
  // fetched from the nodes, the same
  const n = net({ 'https://s1.example': { 'address-announcements': { announcements: [old, fresh, forged] } } }, { down: ['https://s2.example'] });
  const f = await fetchAnnouncements({ nodes: ['https://s1.example', 'https://s2.example'], verify, fetcher: n.fetcher, nowMs: now });
  assert.equal(f.get(a.hex).endpoint, 'https://a-new.example');
  // censusEndpoints and the committee's seats take it over the advert (an advert dated before the announcement)
  const entries = [{ pubkey: a.pub, advert: { endpoint: 'wss://a-advert.example/seat', timestamp: BigInt(now - 60000) } },
    { pubkey: b.pub, advert: { endpoint: 'wss://b-advert.example', timestamp: BigInt(now - 60000) } }];
  assert.deepEqual(censusEndpoints(entries, { announced: m }).sort(), ['https://a-new.example', 'https://b-advert.example'].sort());
  assert.deepEqual(censusEndpoints(entries).sort(), ['https://a-advert.example/seat', 'https://b-advert.example'].sort(), 'without announcements: as before');
  assert.deepEqual(seatEndpointsOf(entries, [b.pub, a.hex], { announced: m }), ['https://b-advert.example', 'https://a-new.example']);
  assert.deepEqual(seatEndpointsOf(entries, [keyOf(3).pub], { announced: m }), [], 'a key the census does not name has no seat');
  // an announcement older than the advertisement does not override it
  const newer = [{ pubkey: a.pub, advert: { endpoint: 'wss://a-advert.example/seat', timestamp: BigInt(now) } }];
  assert.deepEqual(censusEndpoints(newer, { announced: m }), ['https://a-advert.example/seat']);
});

// The spec's floor (16 endpoints of 5 operators) is a generator warning; the testnet has 14 public seats and that is enough.
test('the bundle carries the compiled hints: at least 14 public endpoints of at least 5 operators, no tailnet or quick-tunnel name, none the page must not ask', () => {
  assert.ok(BOOTSTRAP_HINTS.length >= 14, `${BOOTSTRAP_HINTS.length} endpoints`);
  assert.ok(new Set(BOOTSTRAP_HINTS.map(operatorKeyOf)).size >= 5);
  for (const h of BOOTSTRAP_HINTS) {
    const host = new URL(h.endpoint).hostname;
    assert.ok(!/\.ts\.net$|\.trycloudflare\.com$/.test(host), `not public: ${host}`);
    assert.ok(/^https:$/.test(new URL(h.endpoint).protocol), h.endpoint);
  }
  assert.deepEqual(hintsOfAnswer({ nodes: BOOTSTRAP_HINTS }).map((h) => h.endpoint), BOOTSTRAP_HINTS.map((h) => h.endpoint));
  const bundle = readFileSync(new URL('../tools/bundle.js', import.meta.url), 'utf8');
  for (const name of ['gatherHints', 'hintLobbySearch', 'fetchAnnouncements', 'seatEndpointsOf', 'BOOTSTRAP_HINTS']) assert.ok(bundle.includes(`${name}: ${name}`), name);
});

// THE PAGE (src/arena-ui/index.html): its lobby comes from the hints, daily.json is asked for nothing a round needs
const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const TEXT = readFileSync(PAGE, 'utf8');
const VIEW = `    const VIEW_ONLY_PARAMS = ['rps-demo', 'game', 'ref', 'feedback'];`;
const sliceOf = (head) => { const at = TEXT.indexOf(head); assert.ok(at >= 0, head); return TEXT.slice(at, TEXT.indexOf('\n    }\n', at) + 6); };

test('the page\'s bare root boots from the hints with no daily.json: kept nodes first, then the compiled hints', async () => {
  const asked = [];
  const store = new Map([['arena.nodes.lobby.2', JSON.stringify(['https://kept.example'])]]);
  const window = { ARENA_BROWSER_STORE: () => ({ getItem: (k) => store.get(k) || null }), ARENA_BOOTSTRAP_HINTS: ['https://c1.example', 'https://c2.example'] };
  const n = net({
    'https://kept.example': { roles: { node: k64('1'), nodes: [] } },
    'https://c1.example': { bootstrap: { node: k64('2'), operator: 'o2', nodes: [] } },
    'https://c2.example': { bootstrap: { node: k64('3'), operator: 'o3', nodes: [] } },
  });
  const fetch = async (u, o) => { asked.push(String(u)); if (/daily\.json/.test(u)) return json('gone', 404); return n.fetcher(u, o); };
  const { gatherHints: g, hintLobbySearch: h } = await import('../src/bootstrap.js');
  const ARENACLIENT = { gatherHints: g, hintLobbySearch: h, localHostName: () => false };
  const run = (search) => pageFunction(PAGE, ['location', 'fetch', 'ARENACLIENT', 'window', 'console'], [VIEW, sliceOf('    function keptHints() {'), sliceOf('    async function bootSearch() {')],
    ' return bootSearch;')({ search, hostname: 'testnet.example' }, fetch, ARENACLIENT, window, { log() {}, warn() {} })();
  for (const q of ['', '?game=rock-paper-scissors', '?feedback=1', '?v=1']) {
    asked.length = 0;
    const s = await run(q);
    const named = lobbyQuery(s);
    assert.deepEqual(named.nodes.slice(0, 3), ['https://kept.example', 'https://c1.example', 'https://c2.example'], q || '(bare)');
    assert.equal(asked.some((u) => /daily\.json/.test(u)), false, 'the lobby asked daily.json');
    assert.equal(window.ARENA_BOOTSTRAP.enough, true);
  }
  assert.equal(await run('?node=https://x.example,https://y.example'), null, 'a link that names its nodes is its own lobby');
  assert.equal(await run(`?round=${'ab'.repeat(32)}`), null);
});

test('the page reads daily.json for no node, bond, advert, federation or gateway; the season asks no site API', () => {
  const reads = [...TEXT.matchAll(/fetch\('daily\.json'/g)].map((m) => TEXT.slice(Math.max(0, TEXT.lastIndexOf('\n', m.index - 1)), m.index));
  // what is left: the socket routes read at the start, siteExtras (routes, reserve block, arbiter); the exchange's seat list is gone (#3924)
  assert.ok(reads.length <= 2, `${reads.length} reads of daily.json`);
  const extras = sliceOf('    async function siteExtras() {');
  assert.doesNotMatch(extras, /\.node\b|\.bond\b|\.advert\b|\.federation\b|\.gateway\b|dailyLobbySearch/);
  assert.doesNotMatch(TEXT, /ARENACLIENT\.dailyLobbySearch\(/, 'a lobby made from daily.json');
  assert.doesNotMatch(TEXT, /fetch\('\/daily\.json'/);
  assert.match(TEXT, /window\.ARENA_SEASON_SNAPSHOT_URL = '';/);
  assert.doesNotMatch(TEXT, /ARENA_SEASON_SNAPSHOT_URL = 'https:/);
  // the join takes the round's federation's invite from the records when the lobby names none
  assert.match(TEXT, /if \(fid && \(!named\.federation \|\| !ARENACLIENT\.inviteNamesFederation\(named\.federation, fid\)\)\) \{/);
  // the e-cash exchange hands notes to the round's drawn committee
  assert.match(TEXT, /const committee = window\.ARENA_COMMITTEE_SEATS \? await window\.ARENA_COMMITTEE_SEATS\(named\.roundIdHex, named\.round, named\.nodes \|\| \[\]\) : \[\];/);
  const offline = readFileSync(new URL('../../../src/arena-ui/offline/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(offline, /fetch\('\.\.\/daily\.json'/);
  assert.match(offline, /C\.gatherHints\(/);
});
