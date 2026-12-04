// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q90 seat-client #1 (P4, the #1523 class reopened by the #3351 host bar): the round's committee is 7 seats; 6 of them sit behind one
// public host (as the live seats do: https://tn4.../guardian-N) and ONE bonded seat runs on its own host. countRandomness's host bar (kanban
// #3351) needs the beacon from MORE THAN HALF OF THE VOTING HOSTS: 1 of 2 hosts. So that one seat - answering its own 32 bytes, a 409 or
// nothing at all - makes worldSeedFor's read (committee known, after the stake is locked) a refusal for every round it sits on.
// SAFE: six of seven committee seats naming one beacon is the round's randomness; one seat of seven cannot stop the world seed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchRandomness } from '../src/join.js';

const GOOD = new Uint8Array(32).fill(0x42);
const BAD = new Uint8Array(32).fill(0x66);
const HONEST = [1, 2, 3, 4, 5, 6].map((n) => `https://tn4.example/guardian-${n}`);
const LONE = 'https://lone-seat.example';
const ok = (b) => ({ ok: true, status: 200, headers: { get: () => '1000' }, arrayBuffer: async () => b.buffer.slice(0), text: async () => '' });
const conflict = () => ({ ok: false, status: 409, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0), text: async () => 'no beacon read yet' });

// WITHOUT THE COMMITTEE'S KEYS (a caller that cannot verify) there is no host bar any more (ruling #4395 3): six of seven seats naming one beacon
// is the round's randomness, a lone seat answering its own 32 bytes is outvoted and named, never its world and never a refusal of the six.
test('wf1489 q90 seat-client #1: without keys a lone seat answering its own 32 bytes is outvoted - the six seats\' beacon stands (#4395 3)', async () => {
  const fetcher = async (url) => (String(url).startsWith(LONE) ? ok(BAD) : ok(GOOD));
  const got = await fetchRandomness('ab'.repeat(32), [...HONEST, LONE], { fetcher, committee: 7 });
  assert.ok(Buffer.from(got.randomness).equals(Buffer.from(GOOD)));
  assert.equal(got.agreed, 6);
  assert.ok(got.refused.some((r) => r.startsWith(LONE)), 'the lone seat is named');
});
for (const [name, lone] of [['answers 409', async () => conflict()],
  ['does not answer', async () => { throw new Error('connect timeout'); }]]) {
  test(`wf1489 q90 seat-client #1: one committee seat on its own host that ${name} does not stop the world seed six seats agree on`, async () => {
    const fetcher = async (url) => (String(url).startsWith(LONE) ? lone() : ok(GOOD));
    let got = null, why = null;
    try { got = await fetchRandomness('ab'.repeat(32), [...HONEST, LONE], { fetcher, committee: 7 }); } catch (e) { why = e.message; }
    console.log('  FACTS q90 seat-client #1:', JSON.stringify({ name, took: got ? Buffer.from(got.randomness).toString('hex').slice(0, 8) : null, agreed: got && got.agreed, refused: why && why.slice(0, 140) }));
    assert.ok(got && Buffer.from(got.randomness).equals(Buffer.from(GOOD)),
      `6 of 7 committee seats name the beacon, yet the read was refused: ${why}`);
  });
}

// ruling #4395 2 (kanban #4174): WITH THE COMMITTEE'S KEYS AND A VERIFY, THE VOTE COUNTS MEMBERS BY PROVEN KEY - no host bar.
import { schnorr } from '@noble/curves/secp256k1.js';
import { taggedHash } from '../../arena-protocol/src/hash.js';
const sk = (n) => new Uint8Array(32).fill(n);
const SEATS = [...HONEST, LONE].map((url, i) => ({ url, sk: sk(i + 1), pk: Buffer.from(schnorr.getPublicKey(sk(i + 1))).toString('hex') }));
const KEYS = SEATS.map((s) => s.pk);
const verify = (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } };
const identityOf = (seat, url) => {
  const nonce = Uint8Array.from(Buffer.from(new URL(url).searchParams.get('nonce'), 'hex'));
  const sig = schnorr.sign(taggedHash('ARENA/v1/NodeIdentityProof', nonce), seat.sk);
  return { ok: true, status: 200, text: async () => JSON.stringify({ node: seat.pk, sig: Buffer.from(sig).toString('hex') }) };
};
const seatAt = (url) => SEATS.find((s) => String(url).startsWith(s.url + '/'));
for (const [name, lone] of [['answers its own 32 bytes', async () => ok(BAD)], ['answers 409', async () => conflict()]]) {
  test(`#4395 2: by proven key, a lone committee seat that ${name} is 1 of 7 and the six seats' beacon stands`, async () => {
    const fetcher = async (url) => {
      const s = seatAt(url);
      if (String(url).includes('/identity?')) return identityOf(s, url);
      return s.url === LONE ? lone() : ok(GOOD);
    };
    const got = await fetchRandomness('cd'.repeat(32), SEATS.map((s) => s.url), { fetcher, committee: 7, keys: KEYS, verify });
    assert.ok(Buffer.from(got.randomness).equals(Buffer.from(GOOD)));
    assert.equal(got.agreed, 6);
  });
}
test('#4395 2: eight paths of one box that prove no committee key are no voters; the committee\'s value stands', async () => {
  const BOX = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `https://box.example/p${n}`);
  const fetcher = async (url) => {
    if (String(url).startsWith('https://box.example')) return String(url).includes('/identity?') ? { ok: false, status: 404, text: async () => '' } : ok(BAD);
    const s = seatAt(url);
    if (String(url).includes('/identity?')) return identityOf(s, url);
    return ok(GOOD);
  };
  const got = await fetchRandomness('ef'.repeat(32), [...SEATS.map((s) => s.url), ...BOX], { fetcher, committee: 7, keys: KEYS, verify });
  assert.ok(Buffer.from(got.randomness).equals(Buffer.from(GOOD)));
  assert.equal(got.agreed, 7);
});
test('#4395 2: four of seven members naming another value - no majority, refused by name', async () => {
  const fetcher = async (url) => {
    const s = seatAt(url);
    if (String(url).includes('/identity?')) return identityOf(s, url);
    return SEATS.indexOf(s) < 3 ? ok(GOOD) : SEATS.indexOf(s) < 5 ? ok(BAD) : conflict();
  };
  await assert.rejects(fetchRandomness('aa'.repeat(32), SEATS.map((s) => s.url), { fetcher, committee: 7, keys: KEYS, verify }), /committee members \(by proven key\)/);
});
