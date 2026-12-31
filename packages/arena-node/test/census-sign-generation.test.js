// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE FILER NAMES THE GENERATION IT ASKS (kanban #6184): a run that finished but never stood, a filer behind the chain and a holder that left stop no
// honest signature. Real signers, each on its own real CensusKeyStore with every generation it finished, as a run keeps them.
import { createClaimWords } from '../src/claim-words.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { createCensusSigner, gatherCensusSignature, signingGeneration } from '../src/census-sign.js';
import { censusKeyWork } from '../src/census-key-work.js';
import { CensusKeyStore } from '../src/census-key-store.js';
import { openStore } from '../src/store.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { encodeCensusKeyRecord } from '../../arena-protocol/src/census-key.js';

const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const sc = (b) => BigInt(`0x${toHex(b)}`) % N;
const sec = (n) => taggedHash('ARENA/test/Generation6184', Uint8Array.of(n));
let a0 = sc(sec(1)); if (secp256k1.getPublicKey(sec(1), true)[0] === 3) a0 = N - a0;
const publicKey = schnorr.getPublicKey(sec(1)), digest = sec(99);
/** A generation of ONE key: the same secret, its own polynomial. */
const gen = (epoch, totalShares = 7) => {
  const co = [a0, ...[1, 2, 3].map((i) => sc(sec(20 * epoch + i)))];
  return { epoch, share: (x) => co.reduce((s, c, i) => (s + c * BigInt(x) ** BigInt(i)) % N, 0n), commitments: co.map((c) => secp256k1.Point.BASE.multiply(c).toBytes(true)),
    record: encodeCensusKeyRecord({ networkId: new Uint8Array(32), epoch, publicKey, censusHeight: 100 * epoch, totalShares, threshold: 4, transcriptHash: new Uint8Array(32) }) };
};
const g1 = gen(1), g2 = gen(2);
const keyOf = (n) => schnorr.getPublicKey(sec(100 + n));
const urlOf = (hex) => { for (let n = 1; n <= 9; n += 1) if (toHex(keyOf(n)) === hex) return `http://h${n}`; return null; };
const storeOf = (gens) => {
  const store = new CensusKeyStore(openStore(':memory:'));
  for (const [g, xs] of gens) store.keepHeld({ publicKey, epoch: g.epoch, runId: new Uint8Array(32).fill(g.epoch), record: g.record, negated: false, shares: new Map(xs.map((x) => [x, g.share(x)])), commitments: g.commitments });
  return store;
};
/** A seat. `old`: a signer of before #6184, which reads no `signWith` and names no epoch. */
const S = (n, gens, old = false) => {
  const store = storeOf(gens);
  const now = createCensusSigner({ key: keyOf(n), work: censusKeyWork, held: (k, e) => store.held(k, e),
    check: async (r) => { assert.equal(r.signWith, undefined, 'the check reads the request without it'); return { ok: true, digest, publicKey }; } });
  if (!old) return { n, url: `http://h${n}`, signer: now };
  const takeCommit = async (request) => { const { signWith: _s, ...r } = request; const { epoch: _e, lacks: _l, ...a } = await now.takeCommit(r); return a; };
  return { n, url: `http://h${n}`, signer: { ...now, takeCommit } };
};
const wire = (seats, crook = {}) => async (url, init) => {
  const s = seats.find((x) => url.startsWith(x.url)), body = JSON.parse(init.body), door = url.endsWith('/commit') ? 'commit' : 'share';
  let a = door === 'commit' ? await s.signer.takeCommit(body) : await s.signer.takeShare(body);
  if (crook[s.url] && crook[s.url][door]) a = crook[s.url][door](a);
  return { json: async () => a };
};
const known = (rows) => rows.map(([n, ids]) => ({ key: toHex(keyOf(n)), shares: ids.length, ids }));
const nums = [1, 2, 3, 4, 5, 6];
const junk = { share: () => ({ ok: true, z: '11'.repeat(32) }) };
/** A holder that commits with the numbers `xs` and names no epoch, and gives a junk share. */
const lie = (xs) => ({ commit: (a) => { const { epoch: _e, ...c } = a; return { ...c, xs }; }, ...junk });
const moved = (n) => [[g1, [n]], [g2, [n + 1]]];
const chainGeneration = (chain, epoch, me = null) => signingGeneration({ keyHex: toHex(publicKey), generationAt: () => ({ epoch, height: 1 }), holdersOf: async () => known(chain), urlOf, me });
const gather = (args) => gatherCensusSignature({ request: {}, digest, publicKey, threshold: 4, total: 7, ...args });

/** `chain`: what the chain says, [[n, ids]], of generation `epoch`; `urls`: whom the caller asked until now. The signature must come. */
async function go(t, { seats, chain = nums.map((n) => [n, [n]]), epoch = 1, crook = {}, own = null, me = null, read = true, urls = seats.map((s) => s.url) }) {
  const generation = read ? await chainGeneration(chain, epoch, me) : null;
  let asks = 0; const f = wire(seats, crook), fetchFn = (u, i) => { asks += 1; return f(u, i); };
  const got = await gather({ urls, generation, own, fetchFn });
  t.diagnostic(`asks=${asks} refused=${JSON.stringify(got.refused.map((r) => `${r.who.slice(-2)}: ${r.why}`.slice(0, 70)))}`);
  assert.equal(got.ok, true, got.why);
  return { got, asks };
}

for (const [mix, isOld] of [['new seats', () => false], ['old seats', () => true], ['half old', (n) => n % 2 === 0]]) {
  const seats = (gens, ns = nums) => ns.map((n) => S(n, gens(n), isOld(n)));
  test(`A ${mix}: a run finished, its record never stood, every number moved`, (t) => go(t, { seats: seats(moved) }));
  test(`A same numbers ${mix}: no number moved`, (t) => go(t, { seats: seats((n) => [[g1, [n]], [g2, [n]]]) }));
  test(`BEHIND ${mix}: the record stands, the filer has not read it, the old shares are gone`, (t) => go(t, { seats: seats((n) => [[g2, [n + 1]]]) }));
  test(`AHEAD ${mix}: the filer names a generation the holders do not hold`, (t) => go(t, { epoch: 2, seats: seats((n) => [[g1, [n]]]) }));
  test(`B ${mix}: a holder that left names 999999`, (t) => go(t, { epoch: 2, chain: nums.slice(1).map((n) => [n, [n]]), seats: [S(9, [[g1, [1]]], isOld(9)), ...seats((n) => [[g2, [n]]], nums.slice(1))], crook: { 'http://h9': lie([999999]) } }));
  test(`B2 ${mix}: a version 1 escrow after a reshare, a holder names 999999`, (t) => go(t, { epoch: 2, seats: seats((n) => [[g2, [n]]]), crook: { 'http://h1': lie([999999]) } }));
  test(`B3 ${mix}: a holder names the numbers of others`, (t) => go(t, { epoch: 2, seats: seats((n) => [[g2, [n]]]), crook: { 'http://h1': lie([2, 3, 4]) } }));
  test(`UNREAD ${mix}: no generation is read, a holder names 999999`, (t) => go(t, { read: false, seats: seats((n) => [[g1, [n]]]), crook: { 'http://h1': lie([999999]) } }));
  test(`E ${mix}: right numbers, a wrong share`, (t) => go(t, { seats: seats((n) => [[g1, [n]]]), crook: { 'http://h1': junk } }));
}
test('A with a crook, new seats: the chain generation is signed with, the crook is left', (t) => go(t, { seats: nums.map((n) => S(n, moved(n))), crook: { 'http://h1': lie([999999]) } }));
test('A with a crook, two of six old', (t) => go(t, { seats: nums.map((n) => S(n, moved(n), n > 5)), crook: { 'http://h1': lie([999999]) } }));
test('A with a crook, old seats only: a number past the total', (t) => go(t, { seats: nums.map((n) => S(n, moved(n), true)), crook: { 'http://h1': lie([999999]) } }));
test('NEW HOLDER: after a reshare to other nodes the new ones are asked, not the start\'s', (t) => go(t, { epoch: 2, chain: [3, 4, 5, 6, 7, 8].map((n, i) => [n, [i + 1]]),
  seats: [S(1, [[g1, [1]]]), S(2, [[g1, [2]]]), ...[3, 4, 5, 6, 7, 8].map((n, i) => S(n, [[g2, [i + 1]]]))], urls: nums.map((n) => `http://h${n}`) }));
test('OWN: the filer holds both generations and signs with the one it names; a wrong share is named', (t) => {
  const seats = nums.map((n) => S(n, moved(n)));
  return go(t, { own: seats[5].signer, me: toHex(keyOf(6)), seats: seats.slice(0, 5), crook: { 'http://h1': junk } });
});
test('OWN, old seats around it: the second pass takes the newest it holds, as theirs', (t) => {
  const seats = nums.map((n) => S(n, moved(n), n < 6));
  return go(t, { own: seats[5].signer, me: toHex(keyOf(6)), seats: seats.slice(0, 5) });
});
// A RUN THAT NEVER STOOD DEALT MORE SHARES: the chain reads 7, the holders kept 9, so honest numbers lie past the chain's total
const g9 = gen(2, 9);
const wide = [1, 2, 3, 4, 5, 6].map((n) => [n, n < 6 ? [n] : [6, 7]]);
const unstood = (n) => [[g1, wide[n - 1][1]], [g9, [[1], [2], [3], [4], [8], [9]][n - 1]]];
const silent = { share: () => ({ ok: false, why: 'no' }) };
for (const [mix, isOld, total] of [['old seats, the caller gives no total', () => true, undefined], ['the caller gives its total and holders name the other epoch', (n) => n < 5, 7]]) {
  test(`UNSTOOD MORE, ${mix}: a holder gives no share and is the one left out`, async () => {
    const seats = nums.map((n) => S(n, unstood(n), isOld(n)));
    const generation = await chainGeneration(wide, 1);
    const got = await gatherCensusSignature({ request: {}, digest, publicKey, threshold: 4, urls: seats.map((s) => s.url), generation, ...(total && { total }), fetchFn: wire(seats, { 'http://h1': silent }) });
    assert.equal(got.ok, true, got.why);
    assert.deepEqual(got.refused.filter((r) => /past the/.test(r.why)), []);
  });
}
test('OLD FILER, new holders: as before', async () => {
  const seats = nums.map((n) => S(n, moved(n)));
  const got = await gatherCensusSignature({ request: {}, digest, publicKey, threshold: 4, urls: seats.map((s) => s.url), fetchFn: wire(seats) });
  assert.equal(got.ok, true, got.why);
});
test('TOO FEW, new seats: no second pass', async () => {
  const seats = nums.slice(0, 3).map((n) => S(n, [[g1, [n]]])); let asks = 0; const f = wire(seats);
  const generation = await chainGeneration(nums.slice(0, 3).map((n) => [n, [n]]), 1);
  const got = await gather({ urls: seats.map((s) => s.url), generation, fetchFn: (u, i) => { asks += 1; return f(u, i); } });
  assert.deepEqual([got.ok, asks], [false, 6]);   // three commits, three sessions handed back
});
test('THE HOLDER: it signs with the generation named, says which, and says which it lacks; the check\'s own wins; no number is as not named', async () => {
  const store = storeOf(moved(1));
  const signer = (epoch) => createCensusSigner({ key: keyOf(1), work: censusKeyWork, held: (k, e) => store.held(k, e), check: async () => ({ ok: true, digest, publicKey, ...(epoch !== undefined && { epoch }) }) });
  const commit = async (request, checked) => { const a = await signer(checked).takeCommit(request); return [a.ok, a.epoch, a.xs, a.lacks]; };
  assert.deepEqual(await commit({ signWith: 1 }), [true, 1, [1], undefined]);
  assert.deepEqual(await commit({}), [true, 2, [2], undefined]);
  for (const signWith of [-1, 1.5, '1', null, {}]) assert.deepEqual(await commit({ signWith }), [true, 2, [2], undefined], String(signWith));
  assert.deepEqual(await commit({ signWith: 1 }, 2), [true, 2, [2], undefined]);
  assert.deepEqual(await commit({ signWith: 7 }), [false, undefined, undefined, 7]);
  assert.deepEqual(await commit({}, 8), [false, undefined, undefined, 8]);
  assert.deepEqual(signer().publicShares(publicKey, 1), g1.commitments);
  assert.deepEqual(signer().publicShares(publicKey), g2.commitments);
});
test('THE GENERATION: its holders as the chain reads them at that height, without this node and those with no address; its total counts every share', async () => {
  const asked = [];
  const got = await signingGeneration({ keyHex: 'aa', height: 500, generationAt: (k, h) => { asked.push([k, h]); return { epoch: 3, height: 440 }; },
    holdersOf: async (k, h) => { asked.push([k, h]); return known([[1, [1, 2]], [2, [3]], [3, [4]]]); }, urlOf: (k) => (k === toHex(keyOf(3)) ? null : urlOf(k)), me: toHex(keyOf(2)) });
  assert.deepEqual(asked, [['aa', 500], ['aa', 440]]);
  assert.deepEqual(got, { epoch: 3, total: 4, holders: [{ key: toHex(keyOf(1)), ids: [1, 2], url: 'http://h1' }] });
});
test('THROW: a generation that cannot be read is none, not an error', async () => {
  const read = { keyHex: 'aa', generationAt: () => ({ epoch: 1, height: 1 }), holdersOf: async () => known([[1, [1]]]), urlOf };
  assert.equal(await signingGeneration({ ...read, holdersOf: async () => { throw new Error('the census cannot be read yet'); } }), null);
  assert.equal(await signingGeneration({ ...read, generationAt: () => { throw new Error('no record'); } }), null);
  assert.equal(await signingGeneration({ ...read, generationAt: () => null }), null);
  assert.equal(await signingGeneration({ ...read, holdersOf: async () => [] }), null);
});

// NO ANSWER OF ONE HOLDER STOPS A SIGNATURE (kanban #6184): every field the filer prints or compares, in a form that cannot be printed.
const bad = { toString: 1 };
const at1 = (door, f) => ({ 'http://h1': { [door]: f } });
const ODD = {
  'no share with an unprintable why': at1('share', () => ({ ok: false, why: bad })),
  'no share with no answer at all': at1('share', () => null),
  'a commit refused with an unprintable why': at1('commit', () => ({ ok: false, why: bad })),
  'a commit with an unprintable epoch': at1('commit', (a) => ({ ...a, epoch: bad })),
  'a commit with an unprintable node': at1('commit', (a) => ({ ...a, node: bad })),
  'a commit with an unprintable bind': at1('commit', (a) => ({ ...a, bind: bad })),
  'an unprintable missed txid': at1('commit', () => ({ ok: false, why: 'x', missed: { txid: bad, lacks: [] } })),
  // a field whose reading throws: that holder alone is refused
  'a commit that throws while it is taken': at1('commit', (a) => Object.defineProperty({ ...a }, 'xs', { enumerable: true, get() { throw new Error('boom'); } })),
};
for (const [name, crook] of Object.entries(ODD)) {
  for (const named of [false, true]) {
    test(`one holder's answer stops nothing: ${name}${named ? ', a generation named' : ''}`, async () => {
      const seats = nums.map((n) => S(n, [[g1, [n]]]));
      const got = await gather({ urls: seats.map((s) => s.url), ...(named && { generation: await chainGeneration(nums.map((n) => [n, [n]]), 1) }), fetchFn: wire(seats, crook) });
      assert.ok(got.ok, got.why);
      assert.ok(schnorr.verify(got.signature, digest, publicKey));
    });
  }
}
test('one holder\'s answer stops nothing: the own signer answers with an unprintable why and epoch', async () => {
  const seats = nums.map((n) => S(n, [[g1, [n]]]));
  for (const answer of [{ ok: false, why: bad }, { ok: true, epoch: bad, bind: 1, xs: [], node: bad }]) {
    const own = { takeCommit: async () => answer, takeShare: async () => ({ ok: false, why: bad }) };
    const got = await gather({ own, urls: seats.map((s) => s.url), generation: await chainGeneration(nums.map((n) => [n, [n]]), 1), fetchFn: wire(seats) });
    assert.ok(got.ok, got.why);
  }
});

// what a refusal hands on is printed by the filer (claims.learn): a claim or a ticket id nothing can print stays behind, the others go on
test('one holder\'s answer stops nothing: a refusal hands on only claims and ids that can be printed', async () => {
  const seats = nums.map((n) => S(n, [[g1, [n]]]));
  let deep = []; for (let i = 0; i < 100_000; i += 1) deep = [deep];
  const good = { id: 'aa', stamp: {}, locked: { hash: 'bb', amountMsat: '1' } };
  const claims = [good, { id: bad, stamp: {} }, { id: 'cc', stamp: {}, locked: { hash: bad } }, { id: 'dd', stamp: {}, locked: { amountMsat: bad } }, { id: 'ee', stamp: {}, more: deep }, null];
  const got = await gather({ urls: seats.map((s) => s.url), fetchFn: wire(seats, at1('commit', () => ({ ok: false, why: 'x', claims, unjudged: ['ff', bad, deep] }))) });
  assert.ok(got.ok, got.why);
  const [said] = got.refused.filter((r) => r.who === 'http://h1');
  assert.deepEqual(said.claims, [good]);
  assert.deepEqual(said.unjudged, ['ff']);
});

const strangeNumbers = async (xs, read) => {
  const seats = nums.map((n) => S(n, [[g1, [n]]]));
  const crook = { 'http://h1': { commit: (a) => { const { epoch: _e, ...c } = a; return { ...c, xs }; }, share: () => ({ ok: true, z: '11'.repeat(32) }) } };
  const own = seats[1].signer, t0 = Date.now();
  let got; try { got = await gather({ total: undefined, own, urls: seats.filter((s) => s.n !== 2).map((s) => s.url), generation: read ? await chainGeneration(nums.map((n) => [n, [n]]), 1, toHex(keyOf(2))) : null, fetchFn: wire(seats, crook) }); } catch (e) { got = { threw: e.message }; }
  return { ms: Date.now() - t0, ok: got.ok, why: got.why, threw: got.threw, refused: got.refused };
};
const from = (a, n) => Array.from({ length: n }, (_, i) => a + i);
test('#6184 control: a generation read, numbers past 2^32', async (t) => { const r = await strangeNumbers(from(2 ** 32, 4), true); t.diagnostic(JSON.stringify(r)); assert.equal(r.ok, true); });
test('#6184 no generation read, numbers past 2^32: no throw', async (t) => { const r = await strangeNumbers(from(2 ** 32, 4), false); t.diagnostic(JSON.stringify(r)); assert.equal(r.threw, undefined); });
test('#6184 no generation read, 2000 shares named by one holder: refused by the length, the others sign', async () => { const r = await strangeNumbers(from(1000, 2000), false); assert.equal(r.ok, true, r.why || r.threw); assert.match(JSON.stringify(r.refused), /1024 at most/); });
for (const [name, first] of [['bad signature', { seat: toHex(keyOf(1)), sig: '11'.repeat(64) }], ['seat unprintable', { seat: { toString: 1 }, sig: '' }]])
  test(`#6184 attests of several refusals, the first ${name}: the honest ones count`, async () => {
    const L = { amountMsat: '5', hash: 'ab'.repeat(32) }, P = 'cd'.repeat(32), I = 'ef'.repeat(32), shares = new Map(nums.map((n) => [toHex(keyOf(n)), 1]));
    const words = (n) => createClaimWords({ me: toHex(keyOf(n)), sign: (d) => schnorr.sign(d, sec(100 + n)), verify: (s, d, k) => schnorr.verify(s, d, k), bearersOf: async () => [{ shares, need: 4 }], basesOf: async () => new Map(), post: async () => null });
    const honest = [2, 3, 4, 5].map((n) => { const a = words(n).attest(P, I, L); return { seat: a.seat, sig: a.sig }; });
    const seats = nums.map((n) => S(n, [[g1, [n]]]));
    const refuse = (a) => ({ commit: () => ({ ok: false, why: 'x', claims: [{ id: I, stamp: {}, locked: { ...L, attests: [a] } }] }) });
    const got = await gather({ urls: seats.map((s) => s.url), fetchFn: wire(seats, Object.fromEntries([first, ...honest].map((a, i) => [`http://h${i + 1}`, refuse(a)]))) });
    const attests = got.refused.flatMap((r) => r.claims || []).flatMap((c) => c.locked.attests.slice(0, 1));   // as server.js learnRefusedClaims merges them
    assert.equal(attests.length, 5);
    const said = await words(6).attested(P, I, { ...L, attests }, { every: true }).catch((e) => e.message);   // the caller turns the throw into null
    assert.equal(said?.attests?.length, 3, String(said));
  });
