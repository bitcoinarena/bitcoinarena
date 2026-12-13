// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4869 (prepub K-12, found on 649d8d55): a PUT, unlock or forget whose signature did not verify counted as one try on the id, so
// anyone who knew a sync sign-in name (the lookup id is public) locked that player's record with ten forged requests from any address,
// with no evaluation and no per-address limit - and kept it locked after every owner unlock. A forged signature tests no PIN (the auth
// key comes from K, which takes counted evaluations), so it is no longer a try: it is refused 400 and limited per address instead (429).
// SAFE: forged doors never move the try counter, the player still signs in, and one address cannot hammer them without end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as S from '../../arena-client/src/sync-crypto.js';
import { createSyncService } from '../src/sync-service.js';
import { openStore } from '../src/store.js';

const toHex = (b) => Buffer.from(b).toString('hex');
const fromHex = (h) => new Uint8Array(Buffer.from(h, 'hex'));
const fill = (n, v) => new Uint8Array(n).fill(v);
const PIN = '482913';

function server(limits = {}) {
  const nowRef = { t: 1_800_000_000_000 };
  const secret = fill(32, 47);
  const node = { pubkey: schnorr.getPublicKey(secret), secret };
  const oprf = S.oprfKeyPair({ seed: fill(32, 7) });
  const db = openStore(':memory:');
  return { svc: createSyncService({ db, oprf, node, nowMs: () => nowRef.t, ...limits }), db, oprf, node, nowRef };
}

async function create(s) {
  const id = S.lookupId(s.node.pubkey, 'victim.w'), owner = S.ownerKeyOf(fill(32, 9));
  const out = S.evaluateDirect(s.oprf.secretKey, id, PIN), auth = S.authKeyOf(out, id);
  const [share] = S.shamirSplit(fill(32, 5), 2, 3);
  const blob = await S.sealBlob(fill(32, 5), { seed: toHex(fill(32, 9)), set: [toHex(s.node.pubkey)], created: 1 }, 1);
  const rev2 = S.encodeSyncRecord({ id, rev: 2, threshold: 2, count: 3, index: 1, authPub: auth.pub, ownerPub: owner.pub,
    encShare: await S.sealShare(S.shareKeyOf(out, id), share.y, id, 2), blob }, { signer: S.SIGNER_OWNER, secret: owner.secret });
  assert.equal(s.svc.put({ record: toHex(rev2) }, '203.0.113.5').status, 201);
  return { id, owner, rev2 };
}

test('prepub K-12 (kanban #4869): forged PUT, unlock and forget never count as tries; the record is not locked by a stranger', async () => {
  const s = server();
  const c = await create(s);
  const tries = () => s.db.prepare('SELECT tries FROM sync_records WHERE id = ?').get(toHex(c.id)).tries;
  const stranger = S.ownerKeyOf(fill(32, 77)), strangerAuth = S.authKeyOf(fill(64, 3), c.id);
  const forged = S.encodeSyncRecord({ ...S.decodeSyncRecord(c.rev2), rev: 3 }, { signer: S.SIGNER_AUTH, secret: strangerAuth.secret });
  const badForget = S.encodeSyncForget({ id: c.id, atMs: s.nowRef.t }, { signer: S.SIGNER_OWNER, secret: stranger.secret });
  const badUnlock = S.encodeSyncUnlock({ id: c.id, atMs: s.nowRef.t }, stranger.secret);
  // the attack: ten forged requests, each from another address, spaced past every try wait
  for (let i = 0; i < 12; i++) {
    const from = `198.51.100.${i + 1}`;
    const r = [s.svc.put({ record: toHex(forged) }, from), s.svc.unlock({ unlock: toHex(badUnlock) }, from), s.svc.forget({ forget: toHex(badForget) }, from)][i % 3];
    assert.equal(r.status, 400, `forged request ${i + 1} refused as a bad signature`);
    s.nowRef.t += 13 * 3600e3;
  }
  assert.equal(tries(), 0, 'no forged signature counted as a try');
  assert.equal(s.svc.record(toHex(c.id)).body.locked, false, 'the record is not locked');
  const b = S.blindPin(PIN, c.id, s.oprf.publicKey);
  const e = s.svc.evaluate({ id: toHex(c.id), blinded: toHex(b.blinded) }, '203.0.113.5');
  assert.equal(e.status, 200, 'the player still evaluates');
  assert.equal(e.body.tries_left, 9, 'with all tries left but this one');
});

test('prepub K-12 (kanban #4869): forged signatures are limited per address (429 with retry-after)', async () => {
  const s = server({ badSignaturesPerAddressHour: 4 });
  const c = await create(s);
  const stranger = S.ownerKeyOf(fill(32, 77));
  const badUnlock = S.encodeSyncUnlock({ id: c.id, atMs: s.nowRef.t }, stranger.secret);
  for (let i = 0; i < 4; i++) assert.equal(s.svc.unlock({ unlock: toHex(badUnlock) }, '198.51.100.7').status, 400);
  const w = s.svc.unlock({ unlock: toHex(badUnlock) }, '198.51.100.7');
  assert.equal(w.status, 429); assert.ok(Number(w.headers['retry-after']) > 0);
  assert.equal(s.svc.unlock({ unlock: toHex(badUnlock) }, '198.51.100.8').status, 400, 'another address is not held back');
  // the owner's real unlock still passes from the limited address
  assert.equal(s.svc.unlock({ unlock: toHex(S.encodeSyncUnlock({ id: c.id, atMs: s.nowRef.t + 1 }, c.owner.secret)) }, '198.51.100.7').status, 200);
});
