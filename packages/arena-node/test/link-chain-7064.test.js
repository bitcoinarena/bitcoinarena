// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7064: two hosts only a link names must not make the page take a chain of their own - only a node the page already knows confirms one
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Roster, censusOfView } from '../src/roster.js';
import { bondSetFor } from '../src/curve.js';
import { keyFor, tweakPoint, combine } from './curve.js';
import { bondOutputKey, bondInternalKey } from '../../arena-protocol/src/bond-script.js';
import { genesisFor } from '../../arena-protocol/src/genesis.js';
import { HOSTED } from './plugins/hosted.js';
import { mine, EASY, publicationOf } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { advertId } from '../../arena-protocol/src/advert.js';
import { encodeRoundContract, decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { beaconFromChain } from '../../arena-protocol/src/beacon.js';
import { blockHashOf, TESTNET4_ANCHOR, blockTimeOf } from '../../arena-protocol/src/chain.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { unpackChain, preferHeaderSources, forgetAgreedChains, setKnownSources, isKnownSource, headerSources, agreedChain, httpProvider, setChainStore, storedAgreedChain, UNCONFIRMED } from '../../arena-client/src/headers.js';
import { discover } from '../../arena-client/src/directory.js';
import { pageCurve } from '../../arena-client/src/page-curve.js';
import { censusFromChain, knownNodeKeys } from '../../arena-client/src/verify-page.js';
import { BOOTSTRAP_HINTS } from '../../arena-client/src/bootstrap-hints-compiled.js';
import { chainAnchorsFor } from '../../arena-client/src/directory.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';

const b32 = (n) => new Uint8Array(32).fill(n), NO_AUX = new Uint8Array(32);
const BASE = unpackChain(new Uint8Array(readFileSync(new URL('../../../src/arena-ui/chain-4f60a1260dc7e18e3335ce549265880cbcfcda30e532de6113537e2b8fd405c8.bin', import.meta.url))));
const KEEP = 1950, UP = Number(process.env.UP || 30);     // the private branch leaves the real chain at 155949, below 156038 where a template-1 bond still counts
const FROM = 154000 + KEEP, HEIGHT = FROM + UP, TIP = HEIGHT + 20;
const T0 = Number(blockTimeOf(BASE[KEEP - 1])) + 600, timeOf = (i) => T0 + i * 600;
const COMMITTEE_TIME = BigInt(timeOf(UP + 5)) * 1000n;
const g = genesisFor('testnet4');
const outKey = (n) => bondOutputKey({ nodeKey: keyFor(n), arbitrationKeys: g.arbitrationKeys, arbitrationK: g.arbitrationK, bondMaturity: g.bondMaturity,
  internalKey: bondInternalKey({ nodeKey: keyFor(n), arbitrationKeys: g.arbitrationKeys }, { combine }).internalKey }, { tweakPoint, combine }).outputKey;
const contractFor = (censusRoot) => ({
  protocolVersion: 42, networkId: NETWORK_ID_TESTNET4, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 3, settlementSlots: 3,
  gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, startTimeMs: COMMITTEE_TIME + 60500n, entryCloseMs: COMMITTEE_TIME + 200000n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
  stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: HEIGHT, censusRoot, committeeTimeMs: COMMITTEE_TIME, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n,
  blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1,
  rankNumerator: 3, rankDenominator: 4, nodes: [b32(4)] });
const bondOfEvil = (n) => { const a = { nodePubkey: keyFor(n), operatorId: `op-${n}`, protocolVersions: [40, 42], roles: ['game', 'verify', 'settlement'], hostedGames: [NEXTBLOCK_GAME_ID],
  endpoint: `wss://evil${n}.example/`, region: 'eu-west', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0, bondTxid: new Uint8Array(32), bondVout: 0,
  bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], guardianCapable: false, guardianEndpoint: '', timestamp: 1788700000000n };
  return bondTransaction(a, { network: 'testnet4', previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: outKey(n), value: 60000000, signature: schnorr.sign(advertId(a), b32(n), NO_AUX) }); };

let made = null;
function forged() {
  if (made) return made;
  const t = Date.now(), bonds = [1, 2, 3, 4, 5].map(bondOfEvil);
  const view = (contract) => { const blocks = []; let prev = BASE[KEEP - 1];
    for (let h = FROM, i = 0; h <= TIP; h++, i++) { const transactions = h === FROM ? bonds : h === FROM + 1 && contract ? [publicationOf(contract)] : [];
      const header = mine(transactions, prev, EASY, i, timeOf); blocks.push({ header, transactions }); prev = header; }
    return { blocks, firstHeight: FROM }; };
  const seen = censusOfView(view(), decodeRoundContract(encodeRoundContract(contractFor(b32(2)))));
  assert.equal(seen.ok, true, seen.why);
  const round = new Round(openStore(), () => Number(COMMITTEE_TIME) + 100000, { plugins: HOSTED });
  const rid = round.open(contractFor(seen.root)), bytes = new Uint8Array(round.get(rid).contract), contract = decodeRoundContract(bytes);
  const chain = view(contract), own = chain.blocks.map((b) => b.header);
  const beacon = beaconFromChain(contract, { headers: own, firstHeight: FROM }); assert.equal(beacon.ok, true, beacon.why);
  const roster = new Roster(round, { chainFor: () => chain, randomnessFor: () => ({ hash: beacon.hash, height: beacon.height, timeMs: beacon.timeMs }) });
  const handed = roster.censusEvidenceFor(rid); assert.equal(handed.ok, true, handed.why);
  console.log('# seen', seen.entries && seen.entries.length, 'handed', handed.entries.length, plain(seen.excluded.slice(0,1)).slice(-420)); console.log(`# forged ${own.length} blocks and 5 bonds in ${Date.now() - t} ms; leaves the real chain at height ${FROM - 1}`);
  return made = { rid: toHex(rid instanceof Uint8Array ? rid : Uint8Array.from(Buffer.from(String(rid), 'hex'))), bytes, headers: [...BASE.slice(0, KEEP), ...own], handed };
}
const flat = (hs) => { const o = new Uint8Array(hs.length * 80); hs.forEach((h, i) => o.set(h, i * 80)); return o; };
const plain = (o) => JSON.stringify(o, (k, v) => (typeof v === 'bigint' ? String(v) : v instanceof Uint8Array ? toHex(v) : v));
// one case a process (--test-name-pattern): the client keeps chains in its modules
const HINT = BOOTSTRAP_HINTS[0].endpoint, HINT_HOSTS = new Set(BOOTSTRAP_HINTS.map((h) => new URL(h.endpoint).host));
// `hints`: the built-in nodes answer as honest ones; else they are silent here
// committee.js keeps the chain it read for minutes, and forgetAgreedChains does not reach it: each census case takes a module of its own,
// else it is answered from the chain an earlier case read
let copies = 0;
const ownCommittee = () => import(`../../arena-client/src/committee.js?case=${++copies}`);
const census = async (h) => { const c = await ownCommittee(); return censusFromChain(h, { check: c.clientCommittee, entriesOf: c.checkedCensusFor }); };
async function served(hosts, run = census, { hints = false } = {}) {
  const f = forged(), asked = [];
  const was = globalThis.fetch;
  globalThis.fetch = async (url, init) => { const u = new URL(String(url)); asked.push(u.host + u.pathname);
    const evil = u.host.startsWith('evil');
    if (u.host.startsWith('hang')) return new Promise((_, no) => { if (init && init.signal) init.signal.addEventListener('abort', () => no(new Error('aborted'))); });
    if (!evil && !u.host.startsWith('honest') && !(hints && HINT_HOSTS.has(u.host))) return new Response('no', { status: 404 });
    if (u.pathname === '/headers') return new Response(flat(evil ? f.headers : BASE), { status: 200 });
    if (evil && u.pathname === '/rounds') return new Response(JSON.stringify({ rounds: [{ id: f.rid }] }), { status: 200 });
    if (evil && u.pathname === '/round') return new Response(f.bytes, { status: 200 });
    if (evil && u.pathname === '/census') return new Response(plain({ entries: f.handed.entries, tooOld: [] }), { status: 200 });
    return new Response('no', { status: 404 }); };
  forgetAgreedChains();
  try { return { got: await run(hosts), asked }; } finally { globalThis.fetch = was; }
}
const EVIL = [1, 2, 3, 4, 5].map((n) => toHex(keyFor(n)));
const KNOWN = ['https://honest-k1.example', 'https://honest-k2.example'];
const LIARS = ['https://evil1.example', 'https://evil2.example'];
const evilIn = (got) => (got.keys ? EVIL.filter((k) => got.keys.has(k)).length : 0);
// as committee.js reads for a page, once every built-in node was asked
const pageRead = () => ({ builtInSaid: new Map(), builtInLeft: 0 });
const chainOf = (hosts, opts = {}) => agreedChain(hosts.map((u) => httpProvider(`${u}/headers`, { tag: u })), { anchor: TESTNET4_ANCHOR, ...pageRead(), ...opts });

test('fixture: the base is the page\'s own and holds the anchor', () => { assert.equal(toHex(blockHashOf(BASE[0])), toHex(TESTNET4_ANCHOR)); });
test('two hosts of the link alone: their private branch is no checked census', async () => {
  setKnownSources(KNOWN);
  const { got, asked } = await served(LIARS, undefined, { hints: true });
  assert.equal(got.ok, false, 'the page took the two hosts\' own census as checked against the Bitcoin chain');
  const own = new Set(asked.filter((a) => a.endsWith('/headers') && isKnownSource(`https://${a.slice(0, -'/headers'.length)}`)));
  assert.ok(own.size >= 2, `the known nodes are asked though the link names none: ${asked.join(' ')}`);
});
test('two hosts of the link beside one honest node', async () => {
  setKnownSources(KNOWN);
  const { got } = await served(['https://honest1.example', ...LIARS]);
  assert.equal(got.ok, false, `evil keys taken: ${evilIn(got)}`);
});
test('control: beside two honest nodes', async () => {
  setKnownSources(KNOWN);
  const { got } = await served(['https://honest1.example', 'https://honest2.example', ...LIARS]);
  assert.equal(got.ok, false);
});
test('a lobby whose nodes are the two liars: no committee from their chain', async () => {
  setKnownSources(KNOWN);
  const f = forged();
  const c = await ownCommittee();
  const { got } = await served(LIARS, (nodes) => c.clientCommittee(f.rid, decodeRoundContract(f.bytes), nodes, { curve: pageCurve, compare: false }));
  assert.equal(got.ok, false);
  assert.match(String(got.why), /do not agree|no node this page knows confirmed/);
});
test('one known node and one other that agree: taken', async () => {
  setKnownSources(['https://evil2.example']);
  const { got } = await served(['https://evil1.example', 'https://evil2.example']);
  assert.equal(got.ok, true, got.why);
  assert.equal(evilIn(got), 5);
});
test('no known node among those asked: refused with the words', async () => {
  setKnownSources([]);
  const { got } = await served(LIARS, (h) => chainOf(h));
  assert.equal(got.ok, false);
  assert.equal(got.why, UNCONFIRMED);
});
test('every known node silent: refused with the words, within the time limit', async () => {
  setKnownSources(['https://hang1.example', 'https://hang2.example']);
  const t = Date.now();
  const { got } = await served([...LIARS, 'https://hang1.example', 'https://hang2.example'], (h) => chainOf(h, { timeoutMs: 1500 }));
  assert.equal(got.ok, false);
  assert.ok(String(got.why).includes(UNCONFIRMED), got.why);
  assert.ok(Date.now() - t < 15000, `${Date.now() - t} ms`);
});
test('a known node slower than the others is waited for, and contradicts them', async () => {
  setKnownSources(['https://honest-k1.example']);
  const { got } = await served([...LIARS, 'https://honest-k1.example'], (hosts) => agreedChain(hosts.map((u) => {
    const read = httpProvider(`${u}/headers`, { tag: u });
    const p = u.includes('honest') ? async (...a) => { await new Promise((r) => setTimeout(r, 1500)); return read(...a); } : read;
    p.tag = u; return p; }), { anchor: TESTNET4_ANCHOR, ...pageRead() }));
  assert.equal(got.ok, false);
  assert.match(got.why, /do not agree/);
});
test('an address as a link spells it is the hint it names', () => {
  setKnownSources(['https://Honest-K1.example:443/', 'https://host.example/seat3', 'http://plain.example']);
  assert.ok(isKnownSource('wss://honest-k1.example') && isKnownSource('https://HOST.example/seat3/x?y=1'));
  assert.ok(!isKnownSource('https://host.example/seat4') && !isKnownSource('https://host.example') && !isKnownSource('http://plain.example'));
  const many = [1, 2, 3, 4, 5, 6].map((n) => `https://evil${n}.example`);
  const picked = headerSources(many);
  assert.equal(picked.length, 4);
  assert.equal(picked.filter(isKnownSource).length, 2);
});
test('no setKnownSources call at all: a built-in node holds the chain and it is taken', async () => {
  const { got } = await served([HINT, 'https://honest1.example'], (h) => chainOf(h), { hints: true });
  assert.equal(got.ok, true, got.why);
});
test('two known nodes for and one against: taken', async () => {
  setKnownSources([...LIARS, 'https://honest-k1.example']);
  const { got } = await served([...LIARS, 'https://honest-k1.example'], (h) => chainOf(h));
  assert.equal(got.ok, true, got.why);
  assert.equal(got.headers.length, forged().headers.length, 'cut at the fork');
});
test('one known node for and one against: refused', async () => {
  setKnownSources(['https://evil1.example', 'https://honest-k1.example']);
  const { got } = await served([...LIARS, 'https://honest-k1.example'], (h) => chainOf(h));
  assert.equal(got.ok, false);
  assert.match(got.why, /do not agree/);
});
test('a local page: the rule is off', async () => {
  setKnownSources([], { local: true });
  const { got } = await served(LIARS, (h) => chainOf(h));
  assert.equal(got.ok, true, got.why);
});
test('a chain stored under the old name is not read', async () => {
  const kv = new Map([['arena.agreed-chain.k', { at: Date.now(), bytes: flat(BASE.slice(0, 3)) }]]), asked = [];
  setChainStore({ get: async (k) => { asked.push(k); return kv.get(k) || null; }, put: async () => {} });
  assert.equal(await storedAgreedChain('k', { anchors: [TESTNET4_ANCHOR] }), null);
  assert.deepEqual(asked, ['arena.agreed-chain.2.k']);
});

// THE LOGIN PAGE AND THE WALLET PAGE (kanban #7064): the asking block of the login page's start, cut from the page and run as written,
// with its own clock and nodes that answer when the case says so
const PAGE = readFileSync(new URL('../../arena-client/src/verify-page.js', import.meta.url), 'utf8');
const WORDS = 'None of the nodes this page knows answers. Please try again in a minute.';
const BUILT_IN = BOOTSTRAP_HINTS[0].endpoint, LINK = ['https://evil1.example', 'https://evil2.example'];
const settle = () => new Promise((r) => setImmediate(r));
function login({ census = null, extra = LINK, home = false } = {}) {
  const timers = [], asked = new Map(), says = [], bars = [], checks = [], steps = [], els = {};
  let now = 0;
  const later = (fn, ms) => timers.push({ at: now + ms, fn });
  const at = (from, to) => PAGE.slice(PAGE.indexOf(from), PAGE.indexOf(to, PAGE.indexOf(from)));
  const start = PAGE.includes('    // THE CHECK WAITS FOR A NODE') ? '    // THE CHECK WAITS FOR A NODE' : '    const ask = (endpoint) => {';
  const body = `let keys = census ? new Set(census.keys) : null, censusKeys = keys, chainDone = !!census, picked = null, checkedCensus = null, listNetwork = null, auto = true, homeRun = home;
    const seen = new Set(), rows = new Map(), facts = new Map();
    ${at('    const shown = () =>', '\n    const statusOf').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n')}
    const render = (f) => { rows.set(f.node, { li: { remove() {} } }); shown(); };
    ${at(start, '\n  };\n  const autoPick')}
    return () => checkChain();`;
  const deps = { census, localOk: false, chosen: null, extra, kept: [], BOOTSTRAP_HINTS, isKnownSource, NODE_ASK_MS: 6000, TESTNET_DEV: { network: 'testnet' }, CENSUS_KEY: 'c', NODES_KEY: 'n',
    CHAIN_TRIES: 3, CHAIN_RETRY_MS: 2000, NO_KNOWN_WORDS: WORDS, setTimeout: later, store: { set() {}, get: () => null }, unusableHere: () => false, T() {}, verifiedAt: new Map(), lightOf() {}, decide() {},
    say: (id, t) => { if (id === 'nodes-state') says.push(t); }, progress: (p) => bars.push(p), hostName: String, el: () => ({}), $: (id) => (els[id] ||= { append() {}, className: '' }), arrange() {}, show: (s) => steps.push(s), crumb() {}, home,
    federationAhead() {}, listNodes() {}, gatherHints: () => new Promise(() => {}), knownFirst: (f) => f,
    nodeFacts: ({ endpoint }) => new Promise((r) => asked.set(endpoint, r)),
    censusFromChain: (urls) => { checks.push(urls); return checks.length === 1 && failFirst.on ? Promise.resolve({ ok: false, why: 'x' }) : new Promise(() => {}); } };
  const failFirst = { on: false };
  setKnownSources([]);
  const tap = new Function(...Object.keys(deps), body)(...Object.values(deps));
  return {
    asked, checks, bars, steps, failFirst, tap, line: () => els['nodes-state'] && els['nodes-state'].className, state: () => says.at(-1), said: () => says.includes(WORDS),
    async answer(endpoint, node = `n-${endpoint}`) { assert.ok(asked.has(endpoint), `asked ${endpoint}`); asked.get(endpoint)({ node, endpoint }); await settle(); },
    async silent(endpoint) { asked.get(endpoint)(null); await settle(); },
    async to(ms) { for (;;) { timers.sort((a, b) => a.at - b.at); if (!timers.length || timers[0].at > ms) break; const t = timers.shift(); now = t.at; t.fn(); await settle(); } now = ms; },
  };
}

test('#7064 the login page asks every built-in node at once', () => {
  const p = login();
  for (const h of BOOTSTRAP_HINTS) assert.ok(p.asked.has(h.endpoint), h.endpoint);
});

test('#7064 two nodes of a link alone do not start the check; a third, known one does', async () => {
  const p = login();
  await p.answer(LINK[0]); await p.answer(LINK[1]);
  assert.equal(p.checks.length, 0, 'not at two answers');
  await p.to(1500);
  assert.equal(p.checks.length, 0, 'not at 1.5 s');
  await p.answer(BUILT_IN);
  assert.equal(p.checks.length, 1);
  assert.ok(p.checks[0].includes(BUILT_IN));
});

test('#7064 with a known node among the answers the check starts when it did before: at the second answer, else at 1.5 s', async () => {
  const p = login();
  await p.answer(BUILT_IN); assert.equal(p.checks.length, 0);
  await p.answer(LINK[0]); assert.equal(p.checks.length, 1, 'the second answer');
  const q = login();
  await q.answer(BUILT_IN); await q.to(1499); assert.equal(q.checks.length, 0);
  await q.to(1500); assert.equal(q.checks.length, 1);
});

test('#7064 the words come when the asking time is over, stay over other answers, and go when a known node answers: then the check starts', async () => {
  const p = login();
  await p.answer(LINK[0]); await p.to(5999);
  assert.equal(p.said(), false, 'not before the end of the asking time');
  const ended = p.bars.filter((b) => b === null).length;
  await p.to(6000);
  assert.equal(p.state(), WORDS);
  assert.equal(p.line(), 'mute', 'the player reads them');
  assert.ok(p.bars.filter((b) => b === null).length > ended && p.bars.at(-1) === null, 'the bar ends');
  await p.answer(LINK[1]);
  assert.equal(p.state(), WORDS, 'a node of the link does not take the words away');
  assert.equal(p.checks.length, 0);
  await p.answer(BUILT_IN);
  assert.notEqual(p.state(), WORDS);
  assert.equal(p.line(), 'mute hidden');
  assert.equal(p.checks.length, 1);
});

test('#7064 on the way to the chosen node the words are shown too, on the list', async () => {
  const p = login({ home: true });
  await p.answer(LINK[0]); await p.to(6000);
  assert.equal(p.state(), WORDS);
  assert.ok(p.steps.includes('nodes-step'));
});

test('#7064 a check a tap started with a link\'s nodes alone is started again by a known node', async () => {
  const p = login();
  p.failFirst.on = true;
  await p.answer(LINK[0]);
  await p.tap();
  assert.equal(p.checks.length, 1);
  await p.to(1500); await p.answer(BUILT_IN);
  assert.equal(p.checks.length, 2);
});

test('#7064 a link host that names a built-in node\'s key does not hide the built-in node\'s answer', async () => {
  const p = login();
  await p.answer(LINK[0], 'same'); await p.answer(LINK[1]);
  await p.answer(BUILT_IN, 'same');
  assert.equal(p.checks.length, 1);
  assert.ok(p.checks[0].includes(BUILT_IN));
});

test('#7064 a census this browser keeps needs no words, and its check behind it waits for a known node too', async () => {
  const p = login({ census: { keys: ['k'], height: 1, network: 'testnet' } });
  await p.answer(LINK[0]); await p.answer(LINK[1]); await p.to(7000);
  assert.equal(p.said(), false);
  assert.equal(p.checks.length, 0);
  await p.answer(BUILT_IN);
  assert.equal(p.checks.length, 1);
});

test('#7064 the lists kept under the old names are not read', () => {
  const kept = new Map([['arena.verify.nodes', JSON.stringify([{ node: 'a'.repeat(64) }])], ['arena.verify.nodes.2', JSON.stringify([{ node: 'b'.repeat(64) }])]]);
  const before = globalThis.localStorage;
  globalThis.localStorage = { getItem: (k) => kept.get(k) ?? null, setItem() {} };
  try { const k = knownNodeKeys(); assert.equal(k.has('a'.repeat(64)), false); assert.equal(k.has('b'.repeat(64)), true); } finally { globalThis.localStorage = before; }
  assert.match(PAGE, /const CENSUS_KEY = 'arena\.verify\.census\.2';/);
});

test('#7064 the login page hands its kept list to the library, the wallet page hands nothing', () => {
  assert.match(PAGE, /function startLogin\(\) \{\n  const localOk = [^\n]*\n(  [^\n]*\n)*?  setKnownSources\(keptNodes, \{ local: localOk \}\);/);
  assert.match(PAGE, /let keptNodes = \[\]; try \{ keptNodes = JSON\.parse\(store\.get\(NODES_KEY\) \|\| '\[\]'\); \}/);
  assert.doesNotMatch(readFileSync(new URL('../../arena-client/src/wallet-page.js', import.meta.url), 'utf8'), /setKnownSources/);
});

// THE LOBBY (kanban #7064): the block of its page that hands the kept nodes to the library, run as written
const LOBBY = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
function lobbyStart(kept, hostname = 'arena.example') {
  setKnownSources([]);
  const block = LOBBY.match(/<script id="arena-known-nodes">([\s\S]*?)<\/script>/);
  assert.ok(block, 'the lobby hands its kept nodes to the library at its start');
  const window = { ARENA_BROWSER_STORE: () => ({ getItem: (k) => kept.get(k) ?? null }) };
  new Function('window', 'location', 'ARENACLIENT', block[1])(window, { hostname }, { setKnownSources, localHostName: (h) => h === 'localhost' });
  return window;
}

test('#7064 the lobby: a stranger\'s nodes in an old kept list or in the handed-over one do not count', async () => {
  const liars = JSON.stringify(LIARS), handed = JSON.stringify(LIARS.map((endpoint) => ({ endpoint })));
  lobbyStart(new Map([['arena.nodes.lobby', liars], ['arena.nodes.testnet', handed], ['arena.nodes.testnet.2', handed]]));
  assert.ok(!LIARS.some(isKnownSource));
  const { got } = await served(LIARS, (h) => chainOf(h));
  assert.equal(got.ok, false);
  assert.equal(got.why, UNCONFIRMED);
});

test('#7064 the lobby: a kept checked node with one other: the chain is taken', async () => {
  lobbyStart(new Map([['arena.nodes.lobby.2', JSON.stringify(['https://honest-k1.example'])]]));
  assert.ok(isKnownSource('https://honest-k1.example'));
  const { got } = await served(['https://honest1.example', 'https://honest-k1.example'], (h) => chainOf(h));
  assert.equal(got.ok, true, got.why);
});

test('#7064 the lobby: the nodes of a checked census are known from then on', () => {
  const window = lobbyStart(new Map());
  assert.ok(!isKnownSource('https://honest-k2.example'));
  window.ARENA_KNOW_NODES(['https://honest-k2.example']);
  assert.ok(isKnownSource('https://honest-k2.example'));
  assert.match(LOBBY, /setItem\(NODES_KEY, JSON\.stringify\(found\)\);[^\n]*\n\s*if \(window\.ARENA_KNOW_NODES\) window\.ARENA_KNOW_NODES\(found\);/);
});

// ONLY A ROUND OF A REAL NETWORK TEACHES A PUBLIC PAGE ITS NODES (kanban #7064): a regtest chain costs a stranger nothing, so its census names no known node
function learner({ pageLocal = false } = {}) {
  const window = { told: [], ARENA_KNOW_NODES: (l) => window.told.push(...l) }, list = [];
  const block = LOBBY.match(/window\.ARENA_LEARN_NODES = \([^)]*\) => \{[\s\S]*?\n        \};/)[0];
  const ARENACLIENT = { chainAnchorsFor, censusEndpoints: (entries) => entries.map((e) => e.endpoint), mergeNodes: (a, b) => [...new Set([...a, ...b])] };
  new Function('window', 'ARENACLIENT', 'list', 'pageLocal', 'viaAlt', 'NODES_KEY', 'console', block)(window, ARENACLIENT, () => list, pageLocal, (u) => u, 'arena.nodes.lobby.2', { log() {} });
  return { window, list };
}

test('#7064 a public page learns the nodes of a testnet4 or mainnet round only', () => {
  const entries = LIARS.map((endpoint) => ({ endpoint }));
  for (const [name, id] of [['regtest', NETWORK_ID_REGTEST], ['no network', undefined]]) {
    const p = learner(); p.window.ARENA_LEARN_NODES(entries, id);
    assert.deepEqual([p.window.told, p.list], [[], []], `${name}: nodes learnt`);
  }
  // testnet4 by its id; mainnet has none here: every other id is held to mainnet's genesis (chainAnchorFor)
  for (const id of [NETWORK_ID_TESTNET4, b32(9)]) {
    const p = learner(); p.window.ARENA_LEARN_NODES(entries, new Uint8Array(id));
    assert.deepEqual(p.window.told, LIARS);
  }
  const home = learner({ pageLocal: true }); home.window.ARENA_LEARN_NODES(entries, NETWORK_ID_REGTEST);
  assert.deepEqual(home.window.told, LIARS, 'a devnet page served locally');
  assert.deepEqual([...LOBBY.matchAll(/window\.ARENA_LEARN_NODES\(([^;]*)\);/g)].map((m) => m[1]).sort(), ['best.census, best.x.c.networkId', 'census, round.networkId'], 'both callers hand their round\'s network');
});

// WHO THE PAGE KEPT IS NO SUBSTITUTE FOR WHO IT WAS BUILT WITH (kanban #7064): a link naming two kept nodes must not leave the built-in ones unasked
const BUILT_IN_KEY = (u) => BOOTSTRAP_HINTS.some((h) => new URL(h.endpoint).host === new URL(u).host);
test('#7064 two strangers in the kept list, a link naming only them: the built-in nodes are asked and the false chain is refused', async () => {
  setKnownSources(LIARS.map((endpoint) => ({ endpoint })));
  for (let i = 0; i < 40; i++) assert.ok(headerSources(LIARS).filter(BUILT_IN_KEY).length >= 2, 'two built-in nodes among those asked');
  for (let i = 0; i < 40; i++) assert.ok(headerSources([...LIARS, 'https://evil3.example', 'https://evil4.example', HINT]).filter(BUILT_IN_KEY).length >= 2, 'beside the one the list names');
  const { got, asked } = await served(LIARS, census, { hints: true });
  assert.ok(asked.some((a) => HINT_HOSTS.has(a.split('/')[0])), `no built-in node asked: ${asked.join(' ')}`);
  assert.equal(evilIn(got), 0, 'false census taken');
});
test('#7064 a devnet of plain http addresses is asked as listed', () => {
  setKnownSources([]);
  assert.deepEqual(headerSources(['http://127.0.0.1:7001', 'http://127.0.0.1:7002']).sort(), ['http://127.0.0.1:7001', 'http://127.0.0.1:7002']);
});

// A KEPT NODE'S ANSWER DOES NOT END THE WAIT FOR A BUILT-IN ONE (kanban #7064)
// answers after `ms` with the page's own chain or the strangers'; ms null: never
function slow(url, hs, ms) {
  const p = (ask, { signal } = {}) => new Promise((done, no) => {
    signal?.addEventListener('abort', () => no(new Error('aborted')));
    if (ms !== null) setTimeout(() => done(hs), ms);
  });
  p.tag = url; return p;
}
const HINT2 = BOOTSTRAP_HINTS[1].endpoint;
test('#7064 a stranger kept, more of them in the link than built-in nodes, the built-in nodes answer after 1 s: the false chain is refused', async () => {
  setKnownSources([{ endpoint: LIARS[0] }]);
  const bad = forged().headers;
  const got = await agreedChain([slow(LIARS[0], bad, 0), slow(LIARS[1], bad, 0), slow('https://evil3.example', bad, 0), slow(HINT, BASE, 1000), slow(HINT2, BASE, 1000)], { anchor: TESTNET4_ANCHOR, ...pageRead() });
  assert.equal(got.ok, false, 'the strangers\' chain was taken');
  assert.match(got.why, /do not agree/);
});
test('#7064 every built-in node silent: a kept node\'s answer counts once they ran into their limit', async () => {
  setKnownSources([{ endpoint: KNOWN[0] }, { endpoint: KNOWN[1] }]);
  const got = await agreedChain([slow(HINT, BASE, null), slow(KNOWN[0], BASE, 0), slow(KNOWN[1], BASE, 0)], { anchor: TESTNET4_ANCHOR, timeoutMs: 1500, ...pageRead() });
  assert.equal(got.ok, true, got.why);
  assert.match(got.refused.join(' '), /provider 0: no answer in 1500 ms/);
});

// THE LATER TURNS CARRY WHAT A BUILT-IN NODE ANSWERED (kanban #7064): the first draw failed with a built-in node holding another chain, and a
// turn of others with one kept node among them must not confirm against it
test('#7064 a built-in node\'s answer to the first draw counts in the later turns, one that failed is not asked again: a kept node alone does not confirm', async () => {
  const f = forged(), dead = [1, 2, 3, 4].map((i) => `https://dead${i}.example`), asked = [];
  setKnownSources([{ endpoint: KNOWN[0] }]);
  preferHeaderSources(dead);   // drawn first: the kept node and the other stranger come in a later turn
  let answering = null;        // the built-in node asked first answers with the page's own chain, every other one fails
  const fetcher = async (url) => {
    const host = new URL(String(url)).host; asked.push(host);
    if (HINT_HOSTS.has(host)) { answering ??= host; return host === answering ? new Response(flat(BASE), { status: 200 }) : new Response('no', { status: 404 }); }
    if (host === new URL(KNOWN[0]).host || host === new URL(LIARS[0]).host) return new Response(flat(f.headers), { status: 200 });
    return new Response('no', { status: 404 });
  };
  forgetAgreedChains();
  try {
    const got = await (await ownCommittee()).agreedChainFor(decodeRoundContract(f.bytes), [...dead, KNOWN[0], LIARS[0]], { fetcher });
    assert.ok(asked.includes(new URL(KNOWN[0]).host), `the later turn did not ask the kept node: ${asked.join(' ')}`);
    assert.equal(got.ok, false, 'the chain of the kept node and a stranger was taken');
    assert.match(got.why, /do not agree/);
    // its first answer is carried into the later turns, not asked for again
    assert.ok(!asked.slice(asked.indexOf(new URL(KNOWN[0]).host)).includes(answering), `the built-in node that answered was asked again: ${asked.join(' ')}`);
    for (const h of HINT_HOSTS) if (h !== answering) assert.ok(asked.filter((x) => x === h).length <= Math.max(...dead.map((d) => asked.filter((x) => x === new URL(d).host).length)), `a built-in node that failed was asked again: ${h}`);
  } finally { preferHeaderSources([]); setKnownSources([]); }
});

// A BUILT-IN NODE'S CONTRADICTION HOLDS THROUGH THE WHOLE READ (kanban #7064): every turn of agreedChainFor, six hosts in the link, `kept` of them known
// from a census. `builtIn(at, k, init)`: the answer of the built-in node asked as the at-th one, to its k-th request; `other(host)`: that of the link's
const STRANGERS = [1, 2, 3, 4, 5, 6].map((n) => `https://evil${n}.example`);
const chainAnswer = (hs = BASE) => new Response(flat(hs), { status: 200 });
const busy = () => new Response('busy', { status: 503 });
async function wholeRead({ kept = [], first = null, builtIn = () => chainAnswer(), other = () => chainAnswer(forged().headers), link = STRANGERS }) {
  const f = forged(), n = new Map();
  setKnownSources(kept.map((endpoint) => ({ endpoint })));
  if (first) preferHeaderSources(first);   // drawn first: the others come in a later turn
  const fetcher = async (url, init) => {
    const host = new URL(String(url)).host;
    if (!HINT_HOSTS.has(host)) return other(host);
    n.set(host, (n.get(host) || 0) + 1);
    return builtIn([...n.keys()].indexOf(host), n.get(host), init);
  };
  forgetAgreedChains();
  try {
    const got = await (await ownCommittee()).agreedChainFor(decodeRoundContract(f.bytes), link, { fetcher });
    const own = new Set(f.headers.slice(KEEP).map((h) => toHex(blockHashOf(h))));
    return { got, falseTip: got.ok && own.has(toHex(blockHashOf(got.chain.headers[got.chain.headers.length - 1]))) };
  } finally { setKnownSources([]); preferHeaderSources([]); }
}
test('#7064 whole read, control: no stranger kept, the built-in nodes honest', async () => {
  assert.equal((await wholeRead({})).falseTip, false);
});
test('#7064 whole read: every stranger of the link kept, they outnumber the honest built-in nodes: not taken', async () => {
  assert.equal((await wholeRead({ kept: STRANGERS })).falseTip, false);
});
test('#7064 whole read: two strangers kept, one built-in node quick and the other 1.5 s late: not taken', async () => {
  const { falseTip } = await wholeRead({ kept: STRANGERS.slice(4), first: STRANGERS.slice(0, 4), builtIn: async (at) => { if (at % 2) await new Promise((r) => setTimeout(r, 1500)); return chainAnswer(); } });
  assert.equal(falseTip, false);
});
test('#7064 whole read: one stranger kept, the built-in nodes answer the first turn and fail afterwards: not taken', async () => {
  const { falseTip } = await wholeRead({ kept: [STRANGERS[4]], first: STRANGERS.slice(0, 4), builtIn: (at, k) => (k === 1 ? chainAnswer() : busy()) });
  assert.equal(falseTip, false);
});
test('#7064 whole read: one built-in node down, the other honest: it decides against every kept stranger', async () => {
  const { got } = await wholeRead({ kept: STRANGERS, builtIn: (at) => (at ? busy() : chainAnswer()) });
  assert.equal(got.ok, false, 'a chain of the kept strangers was taken');
  assert.match(got.why, /do not agree/);
});
test('#7064 whole read: one built-in node on the strangers\' chain, one honest: said so, the kept ones\' word is not taken', async () => {
  const { got } = await wholeRead({ kept: STRANGERS, builtIn: (at) => (at > 1 ? busy() : chainAnswer(at ? forged().headers : BASE)) });   // the later turns ask further built-in nodes: down
  assert.equal(got.ok, false);
  assert.match(got.why, /do not agree/);
});
test('#7064 whole read: every built-in node down: the kept ones decide', async () => {
  const { got } = await wholeRead({ kept: KNOWN, link: [...KNOWN, 'https://honest1.example'], builtIn: busy, other: () => chainAnswer() });
  assert.equal(got.ok, true, got.why);
  assert.equal(got.chain.headers.length, BASE.length);
});
test('#7064 whole read: the last two blocks replaced between the built-in node\'s answer and the later turn: no contradiction', async () => {
  const at = BASE.length - 2, next = BASE.slice(0, at), dead = [1, 2, 3, 4].map((i) => `https://dead${i}.example`), honest = [1, 2, 3].map((i) => `https://honest${i}.example`);
  for (let i = 0; i < 3; i++) next.push(mine([], next[next.length - 1], EASY, 900 + i, () => blockTimeOf(BASE[at]) + 7 + i));
  const { got } = await wholeRead({ link: [...dead, ...honest], first: dead, builtIn: (n) => (n ? busy() : chainAnswer()), other: (host) => (host.startsWith('honest') ? chainAnswer(next) : busy()) });
  assert.equal(got.ok, true, got.why);
  assert.equal(got.chain.headers.length, at, 'the chain ends at the last block both hold');
});
test('#7064 a built-in node one block behind confirms, and the wait for a silent one ends', async () => {
  setKnownSources([]);
  const t = Date.now();
  const got = await agreedChain([slow(HINT, BASE.slice(0, -1), 0), slow('https://honest1.example', BASE, 0), slow('https://honest2.example', BASE, 0), slow(HINT2, BASE, null)], { anchor: TESTNET4_ANCHOR, timeoutMs: 20000, ...pageRead() });
  assert.equal(got.ok, true, got.why);
  assert.equal(got.headers.length, BASE.length);
  assert.match(got.refused.join(' '), /provider 3: not waited for any longer/, `${Date.now() - t} ms`);
});
test('#7064 a built-in node that contradicts the chain most of them hold does not end the wait for the other one', async () => {
  setKnownSources(STRANGERS.slice(0, 3).map((endpoint) => ({ endpoint })));
  const bad = forged().headers, late = slow(HINT2, BASE, 1000);
  let cut = false;
  const watched = Object.assign((ask, o) => { o.signal.addEventListener('abort', () => { cut = true; }); return late(ask, o); }, { tag: HINT2 });
  const got = await agreedChain([...STRANGERS.slice(0, 3).map((u) => slow(u, bad, 0)), slow(HINT, BASE, 0), watched], { anchor: TESTNET4_ANCHOR, ...pageRead() });
  assert.equal(got.ok, false, 'the kept strangers\' chain was taken');
  assert.equal(cut, false, 'the second built-in node was cut off');
});
test('#7064 a built-in node that showed headers of another chain and then failed: a kept node does not confirm', async () => {
  setKnownSources([{ endpoint: STRANGERS[0] }]);
  const bad = forged().headers;
  const delta = (tag, read) => Object.assign(async (ask, { from } = {}) => read(from), { tag, delta: true });
  const part = (hs, from) => Object.assign(hs.slice(), { fromHeight: from });
  const evil = (u) => delta(u, (from) => (from === undefined ? bad : part(bad.slice(from), from)));
  let shown = 0;
  const got = await agreedChain([evil(STRANGERS[0]), evil(STRANGERS[1]), delta(HINT, (from) => { if (from === undefined || shown) throw new Error('gone'); shown++; return part(BASE.slice(-5), from); })], { anchor: TESTNET4_ANCHOR, timeoutMs: 1500, ...pageRead() });
  assert.equal(shown, 1, 'the built-in node was not asked for its newest headers');
  assert.equal(got.ok, false, 'the kept stranger\'s chain was taken');
});

// A KEPT NODE DECIDES ONLY WHEN EVERY BUILT-IN NODE WAS ASKED AND FAILED (kanban #7064): the two drawn first fail, the others are honest
const hangs = (init) => new Promise((_, no) => init?.signal?.addEventListener('abort', () => no(new Error('aborted'))));
const breaksOff = () => { let n = 0; return new Response(new ReadableStream({ pull(c) { if (n++) c.error(new Error('broke off')); else c.enqueue(flat(BASE.slice(0, 1000))); } }), { status: 200 }); };
for (const [how, fail] of [['answer 503', busy], ['are silent', hangs], ['break off half way', breaksOff]])
  test(`#7064 whole read: the two built-in nodes drawn ${how}, every stranger kept: the other built-in nodes are asked and decide`, async () => {
    const { got, falseTip } = await wholeRead({ kept: STRANGERS, builtIn: (at, k, init) => (at < 2 ? fail(init) : chainAnswer()) });
    assert.equal(falseTip, false, 'the strangers\' chain was taken');
    assert.equal(got.ok, true, got.why);
    assert.equal(got.chain.headers.length, BASE.length);
  });
test('#7064 whole read: one built-in node of all is left, the last one asked: every kept stranger is refused', async () => {
  const { got } = await wholeRead({ kept: STRANGERS, builtIn: (at) => (at === BOOTSTRAP_HINTS.length - 1 ? chainAnswer() : busy()) });
  assert.equal(got.ok, false, 'the strangers\' chain was taken');
});
test('#7064 a list read by itself (a hosted game\'s seats, a tool\'s), with a built-in node that is down or none: taken as its nodes agree; the page\'s join list, whose built-in nodes are down, is not', async () => {
  setKnownSources([]);
  const four = [1, 2, 3, 4].map((n) => slow(`https://honest${n}.example`, BASE, 0));
  const got = await agreedChain(four, { anchor: TESTNET4_ANCHOR });
  assert.equal(got.ok, true, got.why);
  setKnownSources(LIARS.map((endpoint) => ({ endpoint })));
  const gone = (u) => Object.assign(async () => { throw new Error('gone'); }, { tag: u }), bad = forged().headers;
  const join = await agreedChain([slow(LIARS[0], bad, 0), slow(LIARS[1], bad, 0), gone(HINT), gone(HINT2)], { anchor: TESTNET4_ANCHOR, builtInSaid: new Map() });   // as directory.js asks
  assert.equal(join.ok, false, 'the strangers\' chain was taken');
  // a hosted game's four seats, one of them a built-in node that is down: weighed as before
  const seats = await agreedChain([...four.slice(0, 3), gone(HINT)], { anchor: TESTNET4_ANCHOR });
  assert.equal(seats.ok, true, seats.why);
});
test('#7064 the door: a page\'s join says that it is one, wherever the client is built, and only then a built-in node has to confirm', async () => {
  setKnownSources(LIARS.map((endpoint) => ({ endpoint })));
  const gone = (u) => Object.assign(async () => { throw new Error('gone'); }, { tag: u }), bad = forged().headers;
  const door = (more) => discover({ headers: [slow(LIARS[0], bad, 0), slow(LIARS[1], bad, 0), gone(HINT), gone(HINT2)], bonds: [], networkId: NETWORK_ID_TESTNET4, ...more });
  const no = await door({ pageRead: true });
  assert.equal(no.ok, false); assert.match(no.why, /no node this page knows confirmed the chain/);
  assert.doesNotMatch(String((await door({})).why), /no node this page knows confirmed the chain/, 'any other list as before');
  const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8'), page = read('../../../src/arena-ui/index.html'), seated = read('../../arena-client/src/seated-list.js');
  assert.match(read('../../arena-client/src/join.js'), /headers: headerSources\(named\.chainFrom\)[^\n]+\n\s+pageRead: true,/);
  assert.equal((page.match(/headers: c\.headers,/g) || []).length, 2);
  assert.equal((page.match(/headers: c\.headers, pageRead: c\.pageRead,/g) || []).length, 2);
  assert.equal((seated.match(/headers: chain\.headers,/g) || []).length, (seated.match(/headers: chain\.headers, pageRead: chain\.pageRead,/g) || []).length);
});
test('#7064 whole read: one built-in node ten blocks behind, the other down: the others are asked and the whole chain is taken', async () => {
  const { got } = await wholeRead({ kept: KNOWN, link: [...KNOWN, 'https://honest1.example'], builtIn: (at) => (at === 0 ? chainAnswer(BASE.slice(0, -10)) : at === 1 ? busy() : chainAnswer()), other: () => chainAnswer() });
  assert.equal(got.ok, true, got.why);
  assert.equal(got.chain.headers.length, BASE.length);
});
test('#7064 whole read: strangers add blocks of their own at the honest tip, free to mine: no further than the one built-in node that answers', async () => {
  const more = BASE.slice(); for (let i = 0; i < 9; i++) more.push(mine([], more[more.length - 1], EASY, 700 + i, () => Number(blockTimeOf(BASE[BASE.length - 1])) + 600 * (i + 1)));
  const { got } = await wholeRead({ kept: STRANGERS, builtIn: (at) => (at ? busy() : chainAnswer(BASE.slice(0, -2))), other: () => chainAnswer(more) });
  assert.ok(!got.ok || got.chain.headers.length <= BASE.length - 1, `${got.ok && got.chain.headers.length - BASE.length} blocks past the honest tip`);
});
test('#7064 one node is one source, however its address is written', async () => {
  setKnownSources([]);
  for (const as of [HINT.replace('https:', 'wss:'), `${HINT}./`, `${HINT.toUpperCase().replace('HTTPS:', 'wss:')}:443/`]) for (let i = 0; i < 200; i++) {
    const hosts = headerSources([as, HINT, 'https://honest1.example']).map((u) => new URL(u).host.replace(/\.$/, ''));
    assert.equal(new Set(hosts).size, hosts.length, `${as}: ${hosts.join(' ')}`);
  }
  assert.ok(headerSources([HINT.replace('https:', 'wss:')]).every((u) => u.startsWith('https:')), 'asked over https');
});
