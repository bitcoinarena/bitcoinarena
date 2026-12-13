// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 run #4535 (d2-game-donate, angle: malicious game author): GAP IN THE #4234 FIX ON THE GIFT PATH. #4234 keyed the item
// purchase's write-ahead record by the developer key too, so a same-name game of another developer no longer shares the genuine game's
// record. giftDonation (the in-app Donate popup) still keys its paid record by `arena.gift.<donor16>.app:<gameName>.<sat>` - the game's
// NAME only. A hostile author signs a game named like a genuine one ("nextblock") under his own key; a player donates 500 sat in it and the
// hostile seats refuse the record (409), so it stays written ahead as paid. Every later 500 sat Donate in the GENUINE "nextblock" finds that
// record, pays nothing and hands on the hostile gift; once the hostile seats keep it, the page answers ok (earlier: true): the player is
// told his gift to the genuine developers went through, and they never get it.
// Safe: a gift to the genuine game is paid to the genuine game's set; a record of another developer's game is never resumed for it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '../../arena-node/node_modules/@noble/curves/secp256k1.js';
import { giftDonation } from '../src/donation-gift-page.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const pk33 = (n) => Uint8Array.from([0x02, ...schnorr.getPublicKey(b32(n))]);
const GENUINE_SET = [{ recipientPk: pk33(0x11), label: 'genuine dev', shareBps: 10000 }];
const HOSTILE_SET = [{ recipientPk: pk33(0x66), label: 'hostile dev', shareBps: 10000 }];
const SECRET = b32(0x77), donor = { pubkey: schnorr.getPublicKey(SECRET), sign: (m) => schnorr.sign(m, SECRET) };
const SEATS = ['https://s1.example', 'https://s2.example', 'https://s3.example', 'https://s4.example'];

test('audit-4790 (wf20-d2-game-donate-1): a gift to the genuine game is not resumed from a same-name hostile game\'s paid record', async () => {
  const paid = [];
  let n = 0;
  const wallet = {
    paySubmit: async (j) => { paid.push(JSON.parse(j)); n += 1; return JSON.stringify({ txid: String(n).padStart(2, '0').repeat(32), outputs: [] }); },
    lockAccepted: async () => JSON.stringify({ donations: paid[paid.length - 1].map((o, i) => ({ out_idx: i, recipient_pk: o.pk, amount_msat: o.msat, ids_match: true })) }),
  };
  const kept = new Map();
  const storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.set(k, ''),
    key: (i) => [...kept.keys()][i] ?? null, get length() { return kept.size; } };
  let seatsKeep = false;
  const handed = [];
  const fetch = async (u, o) => { handed.push(o && o.body); return seatsKeep ? new Response('{}', { status: 201 }) : new Response('this seat hosts no such game', { status: 409 }); };
  const base = { sat: 500, wallet, federationId: 'fe'.repeat(32), donor, seats: SEATS, fetch, storage, nowMs: () => 1792240000000 };

  // 1. the player donates in the hostile same-name app; its seats refuse the record: paid, kept ahead
  const hostile = await giftDonation({ ...base, game: { gameDevPubkey: b32(0xee), gameName: 'nextblock' }, recipients: HOSTILE_SET, origin: 'app:nextblock' });
  console.log('  hostile gift:', JSON.stringify({ ok: hostile.ok, step: hostile.step, paid: hostile.paid }));
  assert.equal(paid.length, 1, 'the hostile gift was paid');

  // 2. later, the same 500 sat Donate in the GENUINE nextblock (another developer key, its own set)
  seatsKeep = true;
  const genuine = await giftDonation({ ...base, game: { gameDevPubkey: b32(0xde), gameName: 'nextblock' }, recipients: GENUINE_SET, origin: 'app:nextblock' });
  console.log('  genuine gift:', JSON.stringify({ ok: genuine.ok, earlier: genuine.earlier, step: genuine.step, txid: genuine.txid }), 'payments:', paid.length);
  const lastPaid = paid[paid.length - 1].map((o) => o.pk);
  console.log('  last payment paid keys:', lastPaid.map((k) => k.slice(0, 16)).join(','));
  assert.equal(paid.length, 2, `the genuine gift paid nothing: the page resumed the hostile game's record (answer ok=${genuine.ok} earlier=${genuine.earlier})`);
  assert.deepEqual(lastPaid, [toHex(GENUINE_SET[0].recipientPk)], 'the genuine gift pays the genuine developer\'s key');
});

test('audit-4790: a gift kept before under app:<gameName> is resumed for its own developer only', async () => {
  const mk = () => {
    const paid = []; let n = 0;
    const wallet = {
      paySubmit: async (j) => { paid.push(JSON.parse(j)); n += 1; return JSON.stringify({ txid: String(n).padStart(2, '0').repeat(32), outputs: [] }); },
      lockAccepted: async () => JSON.stringify({ donations: paid[paid.length - 1].map((o, i) => ({ out_idx: i, recipient_pk: o.pk, amount_msat: o.msat, ids_match: true })) }),
    };
    const kept = new Map();
    const storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.set(k, ''),
      key: (i) => [...kept.keys()][i] ?? null, get length() { return kept.size; } };
    let keep = false;
    const fetch = async () => (keep ? new Response('{}', { status: 201 }) : new Response('no', { status: 409 }));
    return { paid, wallet, kept, storage, fetch, setKeep: (v) => { keep = v; } };
  };
  for (const [devByte, expectPaid] of [[0xde, 1], [0xee, 2]]) {
    const w = mk();
    const base = { sat: 500, wallet: w.wallet, federationId: 'fe'.repeat(32), donor, seats: SEATS, fetch: w.fetch, storage: w.storage, nowMs: () => 1792240000000 };
    // a paid record as the page before #4790 kept it: under app:nextblock, naming developer devByte
    const first = await giftDonation({ ...base, game: { gameDevPubkey: b32(devByte), gameName: 'nextblock' }, recipients: devByte === 0xde ? GENUINE_SET : HOSTILE_SET });
    assert.equal(first.ok, false);
    const donor16 = toHex(donor.pubkey).slice(0, 16);
    const nowKey = [...w.kept.keys()].find((k) => w.kept.get(k));
    w.kept.set(`arena.gift.${donor16}.app:nextblock.500`, w.kept.get(nowKey)); w.kept.set(nowKey, '');
    w.setKeep(true);
    const again = await giftDonation({ ...base, game: { gameDevPubkey: b32(0xde), gameName: 'nextblock' }, recipients: GENUINE_SET });
    assert.equal(again.ok, true);
    assert.equal(w.paid.length, expectPaid, devByte === 0xde ? 'own developer\'s legacy gift resumed, nothing paid again' : 'another developer\'s legacy gift never resumed');
  }
});
