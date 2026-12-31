// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// FEES READ BEFORE A CENSUS IS CHECKED ARE NOT KEPT FOR A JOIN (kanban #7614). A fresh page read a round's fees beside its first committee check:
// no census was checked, the seats of one host could not be told apart, and "1 of 1" agreed. Kept per census height, those fees sized the
// stake's locks; where one seat had named others while the rest were silent, every seat refused the entry after the lock was made.
// The preparation is the page's own (index.html prepRound, prefetchOrderReads).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { fetchFees } from '../src/fee-proposal-page.js';
import { identityProofDigest, forgetProofs, forgetAdverts } from '../src/seat-identity.js';
import { COMPARE_GRACE_MS } from '../src/committee.js';
import { identityBoundDigest, identityHostKey } from '../../arena-protocol/src/identity-proof.js';
import { FEES_TODAY } from '../../arena-protocol/src/fee-proposal.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const from = PAGE.indexOf('    function prefetchOrderReads('), to = PAGE.indexOf('    function warmTheSession(named) {', from);
assert.ok(from > 0 && to > from, 'index.html has no prepRound before warmTheSession');
const stepFrom = PAGE.indexOf('const feesKey = String(named.round.censusHeight);'), stepTo = PAGE.indexOf('named.round.feeSet = fs.fees;', stepFrom);
assert.ok(stepFrom > 0 && stepTo > stepFrom, 'index.html has no fee step in the join');

const secrets = Array.from({ length: 7 }, (_, i) => new Uint8Array(32).fill(0x41 + i)), keys = secrets.map((s) => toHex(schnorr.getPublicKey(s)));
const verify = (sig, msg, key) => schnorr.verify(sig, msg, key);
const nodes = secrets.map((_, i) => `https://seats.example/guardian-${i + 1}`);
const WRONG = { ...FEES_TODAY, roundNodeBps: 300 };
/** Seat i's proof of its key for the nonce asked, also bound to the seats' host. */
const proof = (i, url) => { const nonce = fromHex(new URL(url).searchParams.get('nonce')), at = identityHostKey('seats.example'), sign = (m) => toHex(schnorr.sign(m, secrets[i]));
  return Response.json({ node: keys[i], sig: sign(identityProofDigest(nonce)), at, atSig: sign(identityBoundDigest(nonce, at)) }); };
const settled = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
/** Seven seats of one host: `fees(i)` what seat i names (null: 503); each proves its key, unless it `hangs`. `answered`: every seat gave its fees. */
const seats = (fees, hangs = -1) => {
  let left = nodes.length, all; const answered = new Promise((r) => { all = r; });
  const f = async (url, { signal } = {}) => {
    const i = nodes.findIndex((n) => url.startsWith(`${n}/`));
    if (i === hangs) return new Promise((_, no) => signal.addEventListener('abort', () => { f.ended = true; no(signal.reason); }));
    if (url.includes('/identity')) return proof(i, url);
    if (--left === 0) all();
    const set = fees(i); return set ? Response.json({ tip: 1, atHeight: set }) : new Response('', { status: 503 });
  };
  return Object.assign(f, { answered: answered.then(settled), ended: false });
};
/** The page prepares a round: `census` settles when its committee check does. Answers { window, asked, join } - `asked` the fee read under way. */
const prepare = ({ census, fetcher, bound = false }) => {
  const window = {}, bounds = []; let known = []; census.then(() => { known = keys; }, () => {});
  const client = { clientSettlementSignerNodes: () => census.then(() => ({ signerNodes: [], agreed: 7, refused: [], derived: { ms: {}, headers: 1, census: { entries: 7 }, beacon: { height: 1 }, seats: [] } })),
    checkedCensusFor: () => null, namedClaims: () => true, bindsIdentity: () => bound, roundPays: () => false, fetchDonationSet: async () => ({ ok: true }),
    // the page's own call; `keys` stands for the newest checked census at the moment the answers are grouped
    fetchFees: (o) => bounds.push(o.bound) && fetchFees({ ...o, fetcher, verify, keys: { get length() { return known.length; }, map: (f) => known.map(f) } }) };
  const prep = new Function('window', 'ARENACLIENT', 'ROUND_PREP', 'pageEd25519Verify', 'console', 'setInterval', `${PAGE.slice(from, to)} return prepRound;`)(window, client, new Map(), () => true, { log() {}, warn() {} }, () => 0);
  const named = { roundIdHex: 'ab'.repeat(32), round: { censusHeight: 900 }, nodes };
  prep(named.roundIdHex, named.round, nodes).signer.catch(() => {});
  // the fee step of the page's join, for this round
  const join = () => new Function('window', 'ARENACLIENT', 'named', 'joinStep', 'console', 'prepRound', 'thisJoin', 'refuse', 'givenUp', `return (async () => { ${PAGE.slice(stepFrom, stepTo)} return fs; })();`)(
    window, client, named, (_, f) => f(), { log() {}, error() {} }, prep, {}, (why) => { window.ARENA_JOIN_REFUSED = why; }, () => false);
  return { window, asked: window.ARENA_FEES_FLY.get('900'), join, bounds };
};
const pending = () => { let done, fail; const p = new Promise((a, b) => { done = a; fail = b; }); return { p, done, fail }; };

beforeEach(() => { forgetProofs(); forgetAdverts(); });

test('one seat\'s fees while the others are silent are not kept, neither before the census is checked nor after', async () => {
  const fetcher = seats((i) => (i === 0 ? WRONG : null)), census = pending(), { window, asked } = prepare({ census: census.p, fetcher });
  await fetcher.answered;
  assert.equal(window.ARENA_FEES_KEPT.has('900'), false, 'kept before a census was checked');
  census.done();
  assert.equal((await asked).ok, false);
  assert.equal(window.ARENA_FEES_KEPT.has('900'), false);
});

test('the fees the seats agree on are kept once the census is checked, by the seats that proved their keys', async () => {
  const fetcher = seats((i) => (i === 0 ? WRONG : FEES_TODAY)), census = pending(), { window, asked } = prepare({ census: census.p, fetcher });
  await fetcher.answered;
  assert.equal(window.ARENA_FEES_KEPT.size, 0);
  census.done(); await asked;
  const kept = window.ARENA_FEES_KEPT.get('900');
  assert.deepEqual([kept.ok, kept.checked, kept.agreeing, kept.asked, kept.fees], [true, true, 6, 7, FEES_TODAY]);
});

test('a tap while the page still reads the fees takes that read: each seat is asked once', async () => {
  let asks = 0; const answers = seats(() => FEES_TODAY), census = pending();
  const { join } = prepare({ census: census.p, fetcher: (url, o) => { if (url.includes('/fees')) asks += 1; return answers(url, o); } });
  const joined = join(); census.done();
  assert.deepEqual([(await joined).fees, asks], [FEES_TODAY, nodes.length]);
});

test('a round whose proofs are bound to the host reads its fees with bound ones', async () => {
  const { window, asked, bounds } = prepare({ census: Promise.resolve(), fetcher: seats(() => FEES_TODAY), bound: true });
  await asked;
  assert.deepEqual([bounds, window.ARENA_FEES_KEPT.get('900').agreeing], [[true], 7]);
});

test('a committee check that fails keeps no fees', async () => {
  const census = pending(), { window, asked } = prepare({ census: census.p, fetcher: seats(() => FEES_TODAY) });
  census.fail(new Error('no certificate'));
  assert.deepEqual([(await asked).ok, window.ARENA_FEES_KEPT.size], [false, 0]);
});

test('a box that passes the seats\' proofs on before they arrive does not name the fees', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const box = keys.map((_, i) => `https://box.example/r${i}`).concat('https://box.example/x0', 'https://box.example/x1'), late = pending();
  const fetcher = async (url) => {
    const { host, pathname } = new URL(url), i = Number(pathname.match(/\d/)[0]) - (host === 'seats.example' ? 1 : 0);
    if (!pathname.endsWith('/identity')) return Response.json({ tip: 1, atHeight: host === 'box.example' ? WRONG : FEES_TODAY });
    if (pathname.startsWith('/x')) return new Response('', { status: 404 });
    if (host === 'seats.example') await late.p;
    return proof(i, url);
  };
  const read = fetchFees({ nodes: [...box, ...nodes], height: 900, keys, verify, fetcher });
  await settled(); t.mock.timers.tick(COMPARE_GRACE_MS); await settled();
  late.done(); await settled(); t.mock.timers.tick(COMPARE_GRACE_MS);
  const r = await read;
  assert.notDeepEqual(r.fees, WRONG, 'the box named the fees');
});

test('without a census the answer says so', async () => {
  const r = await fetchFees({ nodes, height: 900, keys: [], verify, fetcher: seats(() => FEES_TODAY) });
  assert.deepEqual([r.ok, r.checked], [true, false]);
});
