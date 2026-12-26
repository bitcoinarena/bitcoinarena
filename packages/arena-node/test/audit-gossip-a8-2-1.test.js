// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// audit gossip r2-1 (kanban #3739): GAP IN THE #2422 FIX - FIRST COME HOLDS THE GATEWAY. #2422 made a gateway (its URL, its module key)
// "held by the first node this guardian saw name it". Nothing tied the gateway to the node that signed the claim, so which claim is
// "first" was only the order the probe walks the seated guardians in (the federation record's guardian order) - or who named it first
// in time. A seated guardian that comes before the honest operator in that order and names the honest gateway's URL owned it: the
// honest operator's own claim was probed as down, it lost its gateway seat and its routed volume, and the borrower took both.
// Safe behaviour (owner ruling 2026-11-25, the Lightning-key proof): the operator whose claim carries its gateway's Lightning-key proof
// keeps its seat and its volume whatever the order of the seated guardians; a claim that cannot prove the gateway gets nothing of it.
// ON 2.0 (kanban #5109, RULED 2026-12-14 comment 14897): a gateway-seating rule of protocol 42 - from the census height at which 42 is in
// force (the epoch's first block) a claim without its proof counts for nothing and a proving claim takes the gateway; before it the seating
// is today's (first come, #2422), a proof carried accepted and not required. `from42`: the first height 42 is in force in the test's chain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { createGatewayWatch } from '../src/gateway-watch.js';
import { signGatewayClaim, gatewayLnProofMessage, lightningMessageDigest, zbase32Encode } from '../../arena-protocol/src/gateway-claim.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';

setTagNetwork('testnet4');   // the tags its fixtures check are testnet4's: this process names its network (tag-switch.js, kanban #5012)

const fid = 'f0'.repeat(32);
const keys = [1, 2, 3].map((n) => { const secret = new Uint8Array(32).fill(n); return { secret, hex: toHex(schnorr.getPublicKey(secret)) }; });
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
// each gateway's LND node key; node 1 (the attacker) runs none
const ln = { 0: new Uint8Array(32).fill(40), 2: new Uint8Array(32).fill(42) };
const lnKey = (i) => toHex(secp256k1.getPublicKey(ln[i], true));
const lndSign = (secret, message) => { const r = secp256k1.sign(lightningMessageDigest(message), secret, { prehash: false, format: 'recovered' });
  return zbase32Encode(Uint8Array.from([31 + r[0], ...r.slice(1)])); };
const proofBy = (lnIndex, nodeIndex, url) => lndSign(ln[lnIndex], gatewayLnProofMessage(keys[nodeIndex].hex, fid, url));
const claimOf = (i, url, { lightningPubkey, lightningProof } = {}) => signGatewayClaim({ node: keys[i].hex, federationId: fid, gatewayUrl: url, lightningPubkey,
  capacitySats: 300000, pegInSats: 60000, atMs: 1, inboundSats: 150000, outboundSats: 150000, outsideInboundSats: 150000, ...(lightningProof ? { lightningProof } : {}) },
(h) => schnorr.sign(h, keys[i].secret));
const N0 = 'https://n0.example/gateway/', N2 = 'https://n2.example/gateway/';
const K0 = '02' + '11'.repeat(32), K2 = '03' + '22'.repeat(32);
const entries = keys.map((k, i) => ({ pubkey: Uint8Array.from(Buffer.from(k.hex, 'hex')), bondSats: 50000n, advert: { endpoint: `https://seat${i}.example`, operatorId: `op${i}` } }));

// n0 routes 5,000 sat once, seen by the second probe (the first takes the stream's index); `answers`: routing_info per gateway index;
// `from42` the height from which protocol 42 is in force (null: never)
function run({ claims, order, answers = { 0: { module_public_key: K0, lightning_public_key: lnKey(0) }, 2: { module_public_key: K2, lightning_public_key: lnKey(2) } }, from42 = 0, tipAt = () => 144 * 10 + 5, keep = null }) {
  const fetcher = async (url) => {
    const seat = /^https:\/\/seat(\d)\.example\/gateway-claim\?federation=[0-9a-f]{64}$/.exec(url);
    if (seat) return claims[seat[1]] ? { status: 200, json: async () => claims[seat[1]] } : { status: 404, json: async () => ({}) };
    const gw = /^https:\/\/n(\d)[a-z]?\.example\/gateway\/routing_info$/.exec(url);
    if (gw) return { status: 200, text: async () => JSON.stringify(answers[gw[1]] || null) };
    throw new Error(`unexpected ${url}`);
  };
  let calls = 0;
  const incoming = async () => { calls++; return { ok: true, next: calls, contracts: calls === 2 ? [{ refundPk: K0, amountMsat: '5000000' }] : [] }; };
  return createGatewayWatch({ federationId: async () => fid, seated: async () => order.map((i) => keys[i].hex), entries: async () => entries,
    tip: async () => tipAt(), beaconAt: async () => new Uint8Array(32).fill(7), verify, fetcher, incoming,
    lnProofRequiredAt: async (h) => from42 !== null && h >= from42, keep });
}
const probed = async (w) => { for (let i = 0; i < 3; i++) await w.probe(); return w.view(); };
const honest0 = () => claimOf(0, N0, { lightningPubkey: lnKey(0), lightningProof: proofBy(0, 0, N0) });
const honest2 = () => claimOf(2, N2, { lightningPubkey: lnKey(2), lightningProof: proofBy(2, 2, N2) });

test('42 in force: a guardian listed before the honest operator and naming its gateway URL does not take that operator\'s gateway seat or volume', async () => {
  // node 0: honest gateway at n0, its claim proved by n0's Lightning key; node 2: the same at n2; node 1 (the attacker) runs no gateway
  // and signs a claim naming n0's URL and Lightning key - it cannot make n0's LND sign for its node key
  const claims = { 0: honest0(), 1: claimOf(1, N0, { lightningPubkey: lnKey(0) }), 2: honest2() };
  // THE ONLY CHANGE AGAINST wf1489-r11-gossip-1: the record lists the attacker (node 1) before the honest operator (node 0)
  const v = await probed(run({ claims, order: [1, 0, 2] }));
  assert.equal(v.seated.length, 2);
  assert.ok(v.seated.includes(keys[0].hex), `the operator that runs gateway n0 lost its seat; seated ${v.seated.map((n) => n.slice(0, 8)).join(', ')} (${JSON.stringify(v.ineligible || [])})`);
  assert.ok(!v.seated.includes(keys[1].hex), 'the node that runs no gateway of its own holds a gateway seat');
  assert.equal(v.gateways[keys[1].hex], undefined, 'a claim without its proof stands under 42');
  assert.equal(v.gateways[keys[0].hex].volumeSats, '5000', 'the operator of gateway n0 is credited nothing of what it routed');
});

test('42 in force: an attacker that copies the operator\'s proof into its own claim does not stand - the proof names the operator\'s node key', async () => {
  const claims = { 0: honest0(), 1: claimOf(1, N0, { lightningPubkey: lnKey(0), lightningProof: proofBy(0, 0, N0) }), 2: honest2() };
  const v = await probed(run({ claims, order: [1, 0, 2] }));
  assert.equal(v.gateways[keys[1].hex], undefined, 'a claim whose proof is not its own stands');
  assert.deepEqual([...v.seated].sort(), [keys[0].hex, keys[2].hex].sort());
  assert.equal(v.gateways[keys[0].hex].volumeSats, '5000');
});

test('42 in force: an attacker at its own URL whose routing_info answers the operator\'s module key does not stand: it cannot prove that gateway', async () => {
  // node 1 names its own URL (n1), forwarded to n0: same module key, same Lightning key; listed first
  const claims = { 0: honest0(), 1: claimOf(1, 'https://n1.example/gateway/', { lightningPubkey: lnKey(0) }), 2: honest2() };
  const fwd = { module_public_key: K0, lightning_public_key: lnKey(0) };
  const v = await probed(run({ claims, order: [1, 0, 2], answers: { 0: fwd, 1: fwd, 2: { module_public_key: K2, lightning_public_key: lnKey(2) } } }));
  assert.deepEqual([...v.seated].sort(), [keys[0].hex, keys[2].hex].sort());
  assert.equal(v.gateways[keys[1].hex], undefined);
  assert.equal(v.gateways[keys[0].hex].volumeSats, '5000');
});

test('42 in force: a gateway whose routing_info answers another Lightning key than the claim\'s, or none, is down', async () => {
  // node 0's proof is good, but the gateway at its URL answers n2's Lightning key: it is not the claim's gateway
  const claims = { 0: honest0(), 2: honest2() };
  const v = await probed(run({ claims, order: [0, 2], answers: { 0: { module_public_key: K0, lightning_public_key: lnKey(2) }, 2: { module_public_key: K2, lightning_public_key: lnKey(2) } } }));
  assert.equal(v.gateways[keys[0].hex].availabilityPct, 0, 'probed as up although its gateway answers another Lightning key');
  assert.ok(!v.seated.includes(keys[0].hex) || (v.belowMinimums || []).includes(keys[0].hex));
  assert.ok((v.ineligible || []).some((x) => x.node === keys[0].hex), JSON.stringify(v.ineligible));
  // and a proving claim whose gateway names no Lightning key is not bound to it either
  const none = await probed(run({ claims, order: [0, 2], answers: { 0: { module_public_key: K0 }, 2: { module_public_key: K2, lightning_public_key: lnKey(2) } } }));
  assert.equal(none.gateways[keys[0].hex].availabilityPct, 0);
});

test('two claims naming one gateway, neither proving it: first come before 42 (today\'s rule), neither counts once 42 is in force; judged per epoch', async () => {
  // nodes 0 and 1 both name n0 with no proof; node 2 proves n2
  const claims = { 0: claimOf(0, N0, { lightningPubkey: lnKey(0) }), 1: claimOf(1, N0, { lightningPubkey: lnKey(0) }), 2: honest2() };
  const before = await probed(run({ claims, order: [1, 0, 2], from42: null }));
  assert.ok(before.seated.includes(keys[1].hex), 'before 42 the first claim read holds the unproved gateway (#2422), as today');
  assert.ok(!before.seated.includes(keys[0].hex));
  assert.equal(before.gateways[keys[0].hex].volumeSats, '0');
  const after = await probed(run({ claims, order: [1, 0, 2] }));
  assert.deepEqual(after.seated, [keys[2].hex], 'under 42 a claim without a proof counts for nothing');
  assert.equal(after.gateways[keys[0].hex], undefined);
  assert.equal(after.gateways[keys[1].hex], undefined);
  // 42 in force only from the next epoch's first block: this epoch is still judged as today
  const edge = await probed(run({ claims, order: [1, 0, 2], from42: 144 * 11 }));
  assert.ok(edge.seated.includes(keys[1].hex));
});

test('before 42 (40 or 41 in force) the seating is today\'s: a claim carrying a proof is accepted, and the proof changes nothing', async () => {
  const proved = { 0: honest0(), 1: claimOf(1, N0, { lightningPubkey: lnKey(0) }), 2: honest2() };
  const bare = { 0: claimOf(0, N0, { lightningPubkey: lnKey(0) }), 1: claimOf(1, N0, { lightningPubkey: lnKey(0) }), 2: claimOf(2, N2, { lightningPubkey: lnKey(2) }) };
  const a = await probed(run({ claims: proved, order: [1, 0, 2], from42: null }));
  const b = await probed(run({ claims: bare, order: [1, 0, 2], from42: null }));
  assert.ok(a.gateways[keys[0].hex] && a.gateways[keys[2].hex], 'the claims that carry a proof stand');
  assert.deepEqual(a.seated, b.seated, 'a proof carried before 42 moves the seating');
  for (const n of [0, 1, 2]) assert.equal(a.gateways[keys[n].hex].volumeSats, b.gateways[keys[n].hex].volumeSats);
  // and a gateway answering another Lightning key is not asked about it before 42
  const other = await probed(run({ claims: { 0: honest0(), 2: honest2() }, order: [0, 2], from42: null, answers: { 0: { module_public_key: K0, lightning_public_key: lnKey(2) }, 2: { module_public_key: K2, lightning_public_key: lnKey(2) } } }));
  assert.equal(other.gateways[keys[0].hex].availabilityPct, 100);
});

test('42 coming into force at the next epoch: the proving claim takes the gateway the unproved holder held first-come', async () => {
  const claims = { 0: claimOf(0, N0, { lightningPubkey: lnKey(0) }), 1: claimOf(1, N0, { lightningPubkey: lnKey(0) }), 2: honest2() };
  let tip = 144 * 10 + 5;
  const w = run({ claims, order: [1, 0, 2], from42: 144 * 11, tipAt: () => tip });
  for (let i = 0; i < 3; i++) await w.probe();
  const before = await w.view();
  assert.ok(before.seated.includes(keys[1].hex), 'epoch 10, before 42: first come');
  tip = 144 * 11 + 5; claims[0] = honest0();
  for (let i = 0; i < 25; i++) await w.probe();
  const v = await w.view();
  assert.ok(v.next, 'the running epoch is ranked');
  assert.ok(v.next.seated.includes(keys[0].hex), JSON.stringify(v.next));
  assert.ok(!v.next.seated.includes(keys[1].hex));
  assert.equal(v.next.gateways[keys[1].hex], undefined);
});

// THE CLAIMS AS THE REAL CODE BUILDS THEM, ATTACKED BY A GUARDIAN THAT RUNS ITS OWN LND (kanban #3739 re-check, 2026-12-17): the custody
// agent (arena-installer custody-agent.js) signs the claim with lightningPubkey = its own LND's node key and lightningProof = that LND's
// signmessage over gatewayLnProofMessage(node, federation, gatewayUrl); a guardian counts the gateway "registered" when its routing_info
// answers (gateway-watch.js `registered: r.up > 0`). An LND costs the attacker nothing it does not already run as a seated guardian, so
// it can prove ITS OWN Lightning key for any URL - the proof ties the URL to a Lightning key, not the gateway (module key) to the claim.
const attLn = new Uint8Array(32).fill(41);
const attLnKey = toHex(secp256k1.getPublicKey(attLn, true));
const attackerProving = (url) => claimOf(1, url, { lightningPubkey: attLnKey, lightningProof: lndSign(attLn, gatewayLnProofMessage(keys[1].hex, fid, url)) });

test('42 in force, the honest case alone: both operators that run a gateway and prove it are seated and credited, whatever the order', async () => {
  for (const order of [[0, 2], [2, 0], [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    const v = await probed(run({ claims: { 0: honest0(), 2: honest2() }, order }));   // node 1, when listed, serves no claim (404)
    assert.deepEqual([...v.seated].sort(), [keys[0].hex, keys[2].hex].sort(), `order ${order}: ${JSON.stringify(v.ineligible || [])}`);
    assert.equal(v.gateways[keys[0].hex].volumeSats, '5000');
    assert.equal(v.gateways[keys[0].hex].availabilityPct, 100);
  }
});

test('42 in force: a guardian that proves ITS OWN Lightning key for the operator\'s gateway URL does not hold it or unseat the operator, in either order', async () => {
  // node 1 runs an LND (no gateway), proves attLn for n0's URL; n0's routing_info answers n0's keys. Ruling 16034 case A (kanban #3739): a
  // claim holds a URL only if the URL answers the Lightning key it proves, and one it does not answer does not count against the one it does
  for (const order of [[1, 0, 2], [0, 1, 2]]) {
    const claims = { 0: honest0(), 1: attackerProving(N0), 2: honest2() };
    const v = await probed(run({ claims, order }));
    assert.ok(!v.seated.includes(keys[1].hex), `order ${order}: the node that runs no gateway of its own holds a gateway seat`);
    assert.ok(v.seated.includes(keys[0].hex), `order ${order}: the operator that runs gateway n0 lost its seat; seated ${v.seated.map((n) => n.slice(0, 8)).join(', ')} (${JSON.stringify(v.ineligible || [])})`);
    assert.equal(v.gateways[keys[0].hex].availabilityPct, 100, `order ${order}: the operator's gateway was probed down`);
    assert.equal(v.gateways[keys[0].hex].volumeSats, '5000', `order ${order}: the operator of gateway n0 is credited nothing of what it routed`);
    assert.equal(v.gateways[keys[1].hex].availabilityPct, 0, `order ${order}: a URL that does not answer the claim's Lightning key was probed up`);
    assert.equal(v.gateways[keys[1].hex].volumeSats, '0');
  }
});

// CASE B IS A RESIDUAL OF 42 (ruling 16034, kanban #3739): an attacker at its own URL whose routing_info answers the operator's module key
// and the attacker's own Lightning key proves its claim, so between it and the operator - two proving claims naming one module key - the
// record's guardian order decides, as today. The fix is protocol 43 (kanban #5372); until then this case pins today's result
test('42 in force (residual until 43, #5372): a guardian at its own URL, proving its own Lightning key, whose routing_info answers the operator\'s module key, takes the seat and the volume only when listed first', async () => {
  // node 1 serves n1 itself: routing_info { module_public_key: n0's K0, lightning_public_key: its own attLn } - the claim's Lightning key,
  // so 42's sameLn check holds; the routed volume is credited by module key (the contracts' refundPk), which is n0's
  const claims = { 0: honest0(), 1: attackerProving('https://n1.example/gateway/'), 2: honest2() };
  const answers = { 0: { module_public_key: K0, lightning_public_key: lnKey(0) }, 1: { module_public_key: K0, lightning_public_key: attLnKey }, 2: { module_public_key: K2, lightning_public_key: lnKey(2) } };
  const first = await probed(run({ claims, order: [1, 0, 2], answers }));
  assert.deepEqual([...first.seated].sort(), [keys[1].hex, keys[2].hex].sort(), 'attacker listed first: it takes the module key, the seat and the volume (today)');
  assert.equal(first.gateways[keys[1].hex].volumeSats, '5000');
  assert.equal(first.gateways[keys[0].hex].volumeSats, '0');
  const after = await probed(run({ claims, order: [0, 1, 2], answers }));
  assert.deepEqual([...after.seated].sort(), [keys[0].hex, keys[2].hex].sort(), 'operator listed first: it keeps the seat (today)');
  assert.equal(after.gateways[keys[0].hex].volumeSats, '5000');
  assert.equal(after.gateways[keys[1].hex].volumeSats, '0');
});

// ONE GATEWAY, ONE SEAT (kanban #3739 review of case A): one Lightning node can sign a proof for two guardians at one URL - a guardian
// handover, or one LND serving two seats. Both claims match the URL. Under 42 the first matching claim in record order holds the URL and
// its module key, as before 42; the second is probed down and takes neither the module key nor the routed volume
test('42 in force: two claims the same Lightning node proves for one URL seat one gateway, the first in record order', async () => {
  for (const order of [[0, 1, 2], [1, 0, 2]]) {
    const claims = { 0: honest0(), 1: claimOf(1, N0, { lightningPubkey: lnKey(0), lightningProof: proofBy(0, 1, N0) }), 2: honest2() };
    const v = await probed(run({ claims, order }));
    const [first, second] = order.slice(0, 2).map((i) => keys[i].hex);
    assert.deepEqual([...v.seated].sort(), [first, keys[2].hex].sort(), `order ${order}: seated ${v.seated.map((n) => n.slice(0, 8)).join(', ')}`);
    assert.equal(v.gateways[first].availabilityPct, 100, `order ${order}: the first matching claim was probed down`);
    assert.equal(v.gateways[second].availabilityPct, 0, `order ${order}: the second matching claim was probed up`);
    assert.equal(v.gateways[first].volumeSats, '5000', `order ${order}: the first matching claim is credited ${v.gateways[first].volumeSats}`);
    assert.equal(v.gateways[second].volumeSats, '0', `order ${order}: the second matching claim is credited ${v.gateways[second].volumeSats}`);
  }
});

// A ROW'S COUNTS BELONG TO ITS URL (kanban #3739 re-review, ruling 16034 case A): a guardian at its own gateway whose claim then names
// another operator's URL, with a proof that operator's Lightning node signs for it, brings none of its old successes to that URL. The URL
// goes to the first matching claim in record order this probe; one guardian is up there, and the routed volume is credited once
test('42 in force: a guardian whose claim moves to another operator\'s URL starts its counts again there, and that URL seats one guardian', async () => {
  for (const order of [[0, 2], [2, 0]]) {
    const claims = { 0: honest0(), 2: honest2() };
    const w = run({ claims, order });
    for (let i = 0; i < 30; i++) await w.probe();
    const before = await w.view();
    assert.deepEqual([...before.seated].sort(), [keys[0].hex, keys[2].hex].sort(), `order ${order}: both gateways seated before the move`);
    claims[2] = claimOf(2, N0, { lightningPubkey: lnKey(0), lightningProof: proofBy(0, 2, N0) });
    await w.probe();
    const v = await w.view();
    const first = keys[order[0]].hex;
    const upAtN0 = Object.entries(v.gateways).filter(([, g]) => g.url === N0 && g.availabilityPct > 0).map(([n]) => n);
    assert.deepEqual(upAtN0, [first], `order ${order}: up at n0: ${upAtN0.map((n) => n.slice(0, 8)).join(', ')}`);
    assert.deepEqual(v.seated, [first], `order ${order}: seated ${v.seated.map((n) => n.slice(0, 8)).join(', ')}`);
    assert.equal(v.gateways[keys[2].hex].probes, 1, `order ${order}: the moved claim kept its counts from n2`);
    assert.equal(v.gateways[keys[2].hex].availabilityPct, first === keys[2].hex ? 100 : 0);
    const volume = Object.values(v.gateways).reduce((s, g) => s + BigInt(g.volumeSats), 0n);
    assert.equal(volume, 5000n, `order ${order}: n0's 5,000 sat credited ${volume} in all`);
    assert.equal(v.gateways[first].volumeSats, '5000');
  }
});

// A HANDOVER (kanban #3739 re-review): one Lightning node proves for two guardians at one URL; the first in record order holds it. When
// that first guardian withdraws its claim (its seat answers 404), its row of the epoch holds no one out: the successor takes the URL and
// the module key at the next probe, and is seated in that same epoch
test('42 in force: the first of two claims one Lightning node proves for a URL withdrawn, the successor takes that URL in the same epoch', async () => {
  const claims = { 0: honest0(), 1: claimOf(1, N0, { lightningPubkey: lnKey(0), lightningProof: proofBy(0, 1, N0) }), 2: honest2() };
  const w = run({ claims, order: [0, 1, 2] });
  const before = await probed(w);
  assert.deepEqual([...before.seated].sort(), [keys[0].hex, keys[2].hex].sort());
  delete claims[0];
  await w.probe();
  const one = await w.view();
  assert.equal(one.epoch, 10);
  assert.equal(one.gateways[keys[1].hex].availabilityPct, 25, 'the successor was probed down after the first withdrew');
  assert.equal(one.gateways[keys[1].hex].volumeSats, '5000', 'the successor holds no module key after the first withdrew');
  assert.equal(one.gateways[keys[0].hex].availabilityPct, 0, 'the withdrawn claim\'s row is still up at the successor\'s URL');
  assert.equal(one.gateways[keys[0].hex].volumeSats, '0', 'the withdrawn claim\'s row is still credited the volume');
  for (let i = 0; i < 56; i++) await w.probe();
  const v = await w.view();
  assert.equal(v.epoch, 10);
  assert.deepEqual([...v.seated].sort(), [keys[1].hex, keys[2].hex].sort(), `seated ${v.seated.map((n) => n.slice(0, 8)).join(', ')} (${JSON.stringify(v.ineligible || [])})`);
});

// THE VIEW'S URL IS THE RANKED LIGHTNING NODE'S (kanban #3739 re-review, ruling 16034 case A): the view ranks the last whole epoch and
// shows each gateway's newest signed URL. A guardian seated at its own gateway whose new claim, in the running epoch, names another
// operator's URL (proved by that operator's Lightning node) is still ranked at its old Lightning key, so showing the new URL put two
// seated routes at one node. Under 42 the newer URL is shown only while the newer claim keeps the ranked Lightning key; a restart
// that reads the kept rows back shows the same
const keptStore = () => {
  const rows = new Map(), state = new Map();
  return { load: async (f) => Object.fromEntries([...rows].filter(([k]) => k.startsWith(f)).map(([k, v]) => [k.split(':')[1], v])),
    save: async (f, e, r) => { rows.set(`${f}:${e}`, JSON.parse(JSON.stringify(r))); },
    state: { load: async (f) => state.get(f) || null, save: async (f, st) => { state.set(f, JSON.parse(JSON.stringify(st))); } } };
};
const seatedUrls = (v) => v.seated.map((n) => v.gateways[n].url).sort();
test('42 in force: a seated guardian whose next-epoch claim names another Lightning node\'s URL keeps its ranked URL in the view, also after a restart', async () => {
  for (const order of [[0, 2], [2, 0]]) {
    const claims = { 0: honest0(), 2: honest2() };
    let tip = 144 * 10 + 5;
    const keep = keptStore();
    const w = run({ claims, order, keep, tipAt: () => tip });
    const before = await probed(w);
    assert.deepEqual(seatedUrls(before), [N0, N2], `order ${order}: seated at ${seatedUrls(before).join(' ')} before the move`);
    tip = 144 * 11 + 5;
    claims[2] = claimOf(2, N0, { lightningPubkey: lnKey(0), lightningProof: proofBy(0, 2, N0) });
    await w.probe();
    const after = await w.view();
    assert.deepEqual([after.epoch, after.measuredEpoch], [10, 'whole'], `order ${order}: the view ranks the whole epoch 10`);
    assert.deepEqual(seatedUrls(after), [N0, N2], `order ${order}: seated at ${seatedUrls(after).join(' ')} after the move`);
    const again = await run({ claims, order, keep, tipAt: () => tip }).view();
    assert.deepEqual(seatedUrls(again), [N0, N2], `order ${order}: seated at ${seatedUrls(again).join(' ')} after a restart`);
  }
});

// A TUNNEL RENAMED (the 2026-10-30 reason the view shows the newest URL): the same Lightning node at a new URL is shown at the new one
test('42 in force: a seated gateway whose next-epoch claim keeps its Lightning key at a new URL is shown at the new URL', async () => {
  const N2b = 'https://n2b.example/gateway/';
  const claims = { 0: honest0(), 2: honest2() };
  let tip = 144 * 10 + 5;
  const w = run({ claims, order: [0, 2], tipAt: () => tip });
  await probed(w);
  tip = 144 * 11 + 5;
  claims[2] = claimOf(2, N2b, { lightningPubkey: lnKey(2), lightningProof: proofBy(2, 2, N2b) });
  await w.probe();
  const v = await w.view();
  assert.deepEqual(seatedUrls(v), [N0, N2b].sort(), `seated at ${seatedUrls(v).join(' ')}`);
});
