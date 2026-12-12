// kanban #4583 (audit wf1489 a20 d0-seat-settle 2): a seat outside S answering /send-commit under a member's seat byte must not hold the re-send.
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PROTOCOL-27 DONATION'S RE-SEND IS SIGNED BY S ALONE (kanban #1044 B1, ruling #1134 2): after the settlement, a held donation share's re-send and the
// re-send's auth are signed under KeyAgg(claim_keys[S]) - the key the share's refund names - by every member of the settlement's signer set S with
// BIP-327 MuSig2, at the send commit and share doors (as server.js serves them, here called in place). A seat outside S commits to nothing; a member of S
// gone leaves the share held; a member's nonce signs one list once. Before: the doors made a FROST share under the round's committee key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { WinningsSend, decodeNamedResendList } from '../src/winnings-send.js';
import { signerSetKey } from '../src/named-settlement.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const RID = b32(0x6e);
const seats = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = b32(0x40 + n); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
const seatKeys = seats.map((s) => s.pubkey);
const S = [0, 1, 2, 4, 5];
const contract = { protocolVersion: 27, networkId: NETWORK_ID_REGTEST, nodes: seatKeys, settlementSlots: 7 };
const KEY = signerSetKey(seatKeys, 5, S);
const AUTH_MSG = sha256(new TextEncoder().encode('the re-send invoice'));
const rows = [
  { entryId: b32(0x11), roundId: RID, attempt: 0, invoice: '', paymentHash: '', payoutMsat: 100n, owedMsat: 100n, gatewayUrl: 'http://gw0', gatewayPk: '03' + 'cd'.repeat(32), expiration: 500n, donation: true, state: 'HELD', txid: 'aa'.repeat(32) },
  { entryId: b32(0x11), roundId: RID, attempt: 1, invoice: 'lnbcrt-again', paymentHash: 'ab'.repeat(32), payoutMsat: 99n, owedMsat: 100n, gatewayUrl: 'http://gw1', gatewayPk: '03' + 'ce'.repeat(32), expiration: 700n, donation: true, state: 'PLANNED', txid: 'bb'.repeat(32) },
];
const built = { ok: true, named: true, contract, txid: 'aa'.repeat(32), claimPk: KEY, signers: S, plan: { payouts: [] }, batch: { slots: [], signatures: [] } };

function network({ gone = [], evil = null, posing = null } = {}) {
  const sends = seats.map((s, i) => {
    const round = { pubkey: s.pubkey, identity: { secret: s.secret }, sendPlansOf: () => rows, sendAttemptsOf: () => rows, markSend: () => {}, now: () => 0 };
    const port = { send: async () => ({ message: AUTH_MSG }) };
    let n = 0;
    return new WinningsSend({ round, port, random: (k) => sha256(Uint8Array.from([i, n++, k])), peersFor: () => seats.map((_, j) => `http://seat${j}`).filter((_, j) => j !== i),
      fetcher: async (url, opts = {}) => {
        const u = new URL(url);
        const j = Number(u.host.replace('seat', ''));
        if (gone.includes(j)) throw new Error('connection refused');
        const target = sends[j];
        // THE ONE MALICIOUS SEAT (outside S): its /send-commit forwards the ask to member `posing` and answers that member's own commit bytes
        // (seat byte and nonces) as its own; its /send-share refuses
        if (evil === j && u.pathname === '/send-commit') {
          const got = await sends[posing].commit(RID, u.searchParams.get('entry'), built, u.searchParams.get('kind'), Number(u.searchParams.get('attempt')));
          return new Response(got.wire, { status: 200 });
        }
        if (evil === j && u.pathname === '/send-share') return new Response('busy', { status: 503 });
        const kind = u.searchParams.get('kind'), attempt = Number(u.searchParams.get('attempt')), entry = u.searchParams.get('entry');
        const got = u.pathname === '/send-commit'
          ? await target.commit(RID, entry, built, kind, attempt)
          : await target.share(RID, entry, built, decodeNamedResendList(new Uint8Array(opts.body)), kind, attempt);
        return got.ok ? new Response(got.wire, { status: 200 }) : new Response(got.why, { status: 409 });
      } });
  });
  return sends;
}


test('one seat outside S that answers /send-commit as member 4 must not hold the winner\'s re-send that all five members of S are up to sign', async () => {
  const sends = network({ evil: 3, posing: 4 });
  const got = await sends[0].sign(RID, rows[1], built, 'auth');
  assert.equal(got.ok, true, `every member of S answered for itself, yet: ${got.why}`);
  assert.equal(schnorr.verify(got.signature, AUTH_MSG, KEY.subarray(1)), true);
});
