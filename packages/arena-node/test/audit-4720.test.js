// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4720 (wf20 d1-update-donate-1) (update path x donations): AFTER AN APP UPDATE THAT CHANGES ITS DONATION SPLIT, POST /donation-gift still checks
// a game gift against the OLD version's set. gameSetOf() in server.js takes the FIRST hosted entry with the developer key and game name
// ([...hosted.values()].find(...)), and an update keeps the replaced version in `hosted` (only superseded.set(old, new)), inserted first.
// The page reads the game set from a paid round of the game (its newest version) and pays that split; every updated seat refuses the
// record (422, "not the split"), so the paid outputs are never indexed for GET /donations?key= and the developer's client never redeems
// them - while a split over the set the developer replaced (e.g. a removed co-developer) is still taken.
// SAFE: a game gift is checked against the newest hosted version's donation set.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { splitAsSet, nextVersionWithSplit } from '../src/app-version.js';
import { ownerSecretFromSeed, signOwnerRequest } from '../src/owner.js';
import { testAttestedGame } from './plugins/sign.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { encodeDonationGift, donationGiftId, giftOutputs, GIFT_TO_GAME } from '../../arena-protocol/src/donation-gift.js';
import { pointKey } from '../../arena-protocol/test/point-key-fixture.js';

const seedOf = (word) => createHash('sha256').update(`test game developer: ${word}`).digest();
const K = (n) => toHex(pointKey(2, n * 0x11));
const SPLIT = [{ key: K(1), label: 'dev a', shareBps: 5000 }, { key: K(2), label: 'dev b', shareBps: 3000 }, { key: K(3), label: 'dev c', shareBps: 2000 }];
const DONOR_SECRET = new Uint8Array(32).fill(0x77), DONOR = schnorr.getPublicKey(DONOR_SECRET);

function giftOver(set, manifest, txidByte) {
  const totalMsat = 1000000n;
  const outputs = giftOutputs({ totalMsat, recipients: set }).map((o, i) => ({ outIdx: i, pk: o.pk, msat: o.msat }));
  const g = { target: GIFT_TO_GAME, gameDevPubkey: manifest.gameDevPubkey, gameName: manifest.gameName, donor: DONOR, federationId: new Uint8Array(32).fill(0xfe),
    txid: new Uint8Array(32).fill(txidByte), totalMsat, outputs, atMs: BigInt(Date.now()) };
  return { gift: toHex(encodeDonationGift(g)), signature: toHex(schnorr.sign(donationGiftId(g), DONOR_SECRET)) };
}

test('after the developer\'s split update, a gift over the newest version\'s set is not refused as "not the split"; one over the replaced set is', async () => {
  const { registration: g } = testAttestedGame({ name: 'split-market', outcomes: ['UP', 'DOWN'] });
  const secret = ownerSecretFromSeed(new Uint8Array(32).fill(7));
  const rec = { pubkey: toHex(schnorr.getPublicKey(secret)), claimedAtMs: 1 };
  const b = await serve(openStore(), { plugins: [g], port: 0, pluginsDir: mkdtempSync(join(tmpdir(), 'arena-plugins-')),
    owner: { store: { read: () => rec, write: () => {}, writeCode: () => {} } } });
  try {
    const B = `http://127.0.0.1:${b.port}`;
    const node = (await (await fetch(`${B}/owner`)).json()).node;
    const newSet = splitAsSet(SPLIT).set;
    const n = nextVersionWithSplit(g, newSet, seedOf('split-market'));
    const body = signOwnerRequest({ node, action: 'apps/split', args: { game: toHex(g.gameId), manifest: n.hex, donationSet: n.donationSet, info: n.info }, secret,
      sign: (m, k) => schnorr.sign(m, k), pubkeyOf: (k) => schnorr.getPublicKey(k) });
    const up = await fetch(`${B}/owner/apps/split`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const upBody = await up.json();
    assert.equal(up.status, 200, upBody.why);
    const listed = (await (await fetch(`${B}/owner/plugins`)).json()).hosted;
    assert.deepEqual(listed.filter((x) => x.name === 'split-market').map((x) => [x.version, x.newest]).sort(), [[1, false], [2, true]]);

    const post = async (b2) => { const r = await fetch(`${B}/donation-gift`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b2) }); return { status: r.status, said: await r.text() }; };
    const toNew = await post(giftOver(newSet, n.manifest, 0x71));
    const toOld = await post(giftOver(g.donationSet, g.manifest, 0x72));
    console.log('  FACTS:', JSON.stringify({ giftOverNewestSet: toNew, giftOverReplacedSet: toOld }));
    // past the split check, this seat (no federation here) answers 503 for the outputs; refused at the split it answers 422
    assert.notEqual(toNew.status, 422, `a gift split over v2's set (the version in force) was refused: ${toNew.said}`);
    assert.equal(toOld.status, 422, `a gift split over the replaced v1 set passed the split check: ${toOld.said}`);
  } finally { await b.close(); }
});
