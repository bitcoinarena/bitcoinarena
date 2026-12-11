// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HANDOFF TO THE ROUND'S HOSTER (kanban #3978, #3925 step 4, spec §25B.1, §25B.4, §25B.5): what the page hands over and to whom, what it
// says, the way back, and what the confirmation page takes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import {
  handoffHostedRound, handoffRankKey, handoffHosters, handoffPickHoster, handoffProveAt, handoffCheck, handoffMake, handoffEncode, handoffDecode,
  handoffPlayUrl, handoffBackOf, handoffReturnUrl, handoffReturned, handoffNotice, handoffResultLine, handoffLeaving, handoffRemember, handoffRecordOf,
  confirmUrl, confirmRoundOf, confirmCheck, confirmWords, confirmAnswer, HANDOFF_NOTICE_MS,
} from '../src/handoff.js';
import { forgetProofs } from '../src/seat-identity.js';
import { identityBoundDigest } from '../../arena-protocol/src/identity-proof.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const RID = 'ab'.repeat(32);
const keys = Array.from({ length: 7 }, (_, i) => { const sk = new Uint8Array(32).fill(i + 1); return { sk, pk: toHex(schnorr.getPublicKey(sk)) }; });
const committee = keys.map((k, i) => ({ node: k.pk, endpoint: `https://node${i}.example` }));
const session = '30'.repeat(48);
const base = () => ({ roundId: RID, entryId: 'cd'.repeat(32), gameId: 'ef'.repeat(32), clientHash: '12'.repeat(32), sessionKeyPkcs8: session, committee,
  name: 'player one', hoster: { node: keys[2].pk, rank: 1 }, expiresMs: 4102444800000, back: 'https://login.example/app/' });
// BIP-340 tagged hash, written out here apart from arena-protocol's
const tagged = (tag, msg) => { const t = createHash('sha256').update(tag).digest(); return createHash('sha256').update(t).update(t).update(msg).digest('hex'); };

test('#3978 a round is hosted from protocol 40 on, below it it is played in the page', () => {
  assert.equal(handoffHostedRound({ protocolVersion: 40 }), true);
  assert.equal(handoffHostedRound(41), true);
  assert.equal(handoffHostedRound({ protocolVersion: 39 }), false);
  assert.equal(handoffHostedRound({ protocolVersion: 36 }), false);
  assert.equal(handoffHostedRound(null), false);
});

test('#3978 the hosters are the committee in ascending order of taggedHash("ARENA/v1/Hoster", round || key), each at an origin of its own', () => {
  const rows = [...committee.slice(0, 5), { node: keys[5].pk, endpoint: 'wss://shared.example/guardian-6' }, { node: keys[6].pk, endpoint: 'https://node0.example' }];
  const h = handoffHosters({ roundId: RID, committee: [...rows, rows[0]] });
  assert.equal(h.length, 7, 'one key named twice is one node');
  const want = keys.map((k) => ({ pk: k.pk, r: tagged('ARENA/v1/Hoster', Buffer.from(RID + k.pk, 'hex')) })).sort((a, b) => (a.r < b.r ? -1 : 1)).map((x) => x.pk);
  assert.deepEqual(h.map((x) => x.node), want, 'rank order computed apart');
  assert.deepEqual(h.map((x) => x.rank), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(handoffRankKey(RID, keys[0].pk), tagged('ARENA/v1/Hoster', Buffer.from(RID + keys[0].pk, 'hex')));
  const byNode = new Map(h.map((x) => [x.node, x]));
  assert.equal(byNode.get(keys[5].pk).origin, null);
  assert.match(byNode.get(keys[5].pk).why, /path under a host shared/);
  // a claim alone shares nothing (kanban #3977 ruling): both keep the claimed origin until its proofs are asked
  assert.equal(byNode.get(keys[0].pk).origin, 'https://node0.example');
  assert.equal(byNode.get(keys[6].pk).origin, 'https://node0.example');
  assert.equal(byNode.get(keys[1].pk).origin, 'https://node1.example');
});

test('#3978 the hoster is the first rank whose address proves its node key at /identity, bound to that host', async () => {
  forgetProofs();
  const h = handoffHosters({ roundId: RID, committee });
  const skOf = new Map(keys.map((k) => [k.pk, k.sk]));
  const first = h[0], second = h[1];
  // rank 1's address answers with another node's key; rank 2's proves its own; the real check (provenKeyAt) over a fetcher that signs
  const fetcher = async (url) => {
    const u = new URL(url), nonce = Buffer.from(u.searchParams.get('nonce'), 'hex');
    const at = u.host;
    const node = u.origin === first.origin ? keys.find((k) => k.pk !== first.node).pk : h.find((x) => x.origin === u.origin).node;
    const sk = skOf.get(node);
    const body = { node, sig: toHex(schnorr.sign(new Uint8Array(32), sk)), at, atSig: toHex(schnorr.sign(identityBoundDigest(new Uint8Array(nonce), at), sk)) };
    return { ok: true, text: async () => JSON.stringify(body) };
  };
  const verify = (sig, m, k) => schnorr.verify(sig, m, k);
  const got = await handoffPickHoster({ hosters: h, prove: (o) => handoffProveAt(o, { verify, fetcher }) });
  assert.equal(got.ok, true, got.why);
  assert.deepEqual(got.hoster, { node: second.node, origin: second.origin, rank: 2 });
  assert.equal(got.passed.length, 1);
  assert.match(got.passed[0].why, /proves another node key/);
  // TWO KEYS, ONE ORIGIN (kanban #3977 ruling): the key that only claims it is passed over, the one it proves hosts; an origin proving two hosts neither
  forgetProofs();
  const shared = handoffHosters({ roundId: RID, committee: [{ node: keys[0].pk, endpoint: 'https://one.example' }, { node: keys[1].pk, endpoint: 'https://one.example' }] });
  const real = await handoffPickHoster({ hosters: shared, prove: async () => keys[1].pk });
  assert.equal(real.ok, true); assert.equal(real.hoster.node, keys[1].pk);
  let turn = 0;
  const twice = await handoffPickHoster({ hosters: shared, prove: async () => (turn++ % 2 ? keys[1].pk : keys[0].pk) });
  assert.equal(twice.ok, false);
  assert.ok(twice.passed.every((p) => /proves 2 node keys/.test(p.why)));
  // nobody proves: no hoster, and the round is not played through anyone else
  forgetProofs();
  const none = await handoffPickHoster({ hosters: h, prove: async () => null });
  assert.equal(none.ok, false);
  assert.match(none.why, /not played through anyone else/);
  assert.equal(none.passed.length, 7);
});

test('#3978 a handoff carries exactly the fields of §25B.4: a seed, a wallet key or a note is refused by name, never dropped', () => {
  const h = handoffMake(base());
  assert.deepEqual(Object.keys(h).sort(), ['back', 'client', 'committee', 'entry', 'expires', 'game', 'hoster', 'name', 'rank', 'round', 'session', 'v']);
  for (const bad of ['seed', 'mnemonic', 'walletKey', 'identityKey', 'notes'])
    assert.match(handoffCheck({ ...h, [bad]: 'x' }).why, new RegExp(`not ${bad}`));
  assert.match(handoffCheck({ ...h, committee: [{ ...h.committee[0], seed: '00' }] }).why, /committee/);
  assert.match(handoffCheck({ ...h, hoster: 'aa'.repeat(32) }).why, /hoster is not of its committee/);
  assert.throws(() => handoffMake({ ...base(), sessionKeyPkcs8: 'zz' }), /session/);
  assert.throws(() => handoffMake({ ...base(), back: 'https://login.example/#x' }), /back/);
  // round trip through the fragment
  const frag = handoffEncode(h);
  assert.match(frag, /^arena-handoff=[A-Za-z0-9_-]+$/);
  assert.deepEqual(handoffDecode('#' + frag).handoff, h);
  assert.match(handoffDecode('#' + frag, { nowMs: h.expires + 1 }).why, /expired/);
  assert.match(handoffDecode('#nothing').why, /no handoff/);
  assert.match(handoffDecode('#arena-handoff=e30').why, /missing|malformed/);
});

test('#3978 the page navigates to <hoster origin>/play/<round>#<handoff>; the way back is the login page with the round', () => {
  const h = handoffMake(base());
  const url = handoffPlayUrl('https://Node2.Example:443', h);
  assert.equal(url, `https://node2.example/play/${RID}#${handoffEncode(h)}`);
  assert.throws(() => handoffPlayUrl('wss://shared.example/guardian-3', h), /cannot host/);
  assert.equal(handoffBackOf({ href: 'https://login.example/app/index.html?game=rps&x=1#f' }), 'https://login.example/app/index.html');
  assert.equal(handoffBackOf('file:///Users/p/arena/index.html?x=1'), 'file:///Users/p/arena/index.html');
  assert.equal(handoffReturnUrl(h), `https://login.example/app/?returned=${RID}&via=${h.hoster}`);   // #3979 ruling 12096 (3): the hoster it comes back from
  assert.equal(handoffReturned(`?returned=${RID.toUpperCase()}&x=1`), RID);
  assert.equal(handoffReturned('?returned=12'), null);
  assert.equal(confirmUrl(h), `https://login.example/app/?confirm=${RID}`);
  assert.equal(confirmRoundOf(`?confirm=${RID}`), RID);
});

test('#3978 the notice names all seven drawn nodes and the hoster at its address, as §25B.1 writes it; the result line names signers and hosters', () => {
  const drawn = ['3f2a91bc', '91bc07d2', 'a07e5512', 'c4d1e9a0', '5e88b3f1', '0b9f6c44', 'd612aa08'].map((p) => p + '0'.repeat(56));
  assert.equal(handoffNotice({ drawn, threshold: 5, hoster: { node: drawn[1], origin: 'https://quiet-river-4821.trycloudflare.com' } }),
    'You play this round at quiet-river-4821.trycloudflare.com (game node 91bc07d2).\n'
    + '7 game nodes run it together and 5 of them must sign every result: 3f2a91bc, 91bc07d2, a07e5512, c4d1e9a0, 5e88b3f1, 0b9f6c44, d612aa08.');
  assert.equal(handoffResultLine({ signers: drawn.slice(0, 5), hosters: [{ node: drawn[1], origin: 'https://a.example' }, { node: drawn[3], origin: 'http://127.0.0.1:9000' }] }),
    'Signed by game nodes 3f2a91bc, 91bc07d2, a07e5512, c4d1e9a0, 5e88b3f1. You played at node 91bc07d2 at a.example, then at node c4d1e9a0 at 127.0.0.1:9000.');
  assert.equal(handoffLeaving('the Arena login page'), 'You are leaving the Arena login page for the game node of this round. A node never asks for your recovery words, name or PIN.');
  assert.equal(HANDOFF_NOTICE_MS, 2000);
});

const memStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };

test('#3978 the page keeps a record of each handoff, never a secret in it', () => {
  const s = memStore();
  const rec = { round: RID, game: 'ef'.repeat(32), drawn: keys.map((k) => k.pk), threshold: 5, hosters: [], sent: [{ node: keys[2].pk, origin: 'https://node2.example', rank: 1, atMs: 1 }], expires: 4102444800000 };
  handoffRemember(s, rec);
  assert.deepEqual(handoffRecordOf(s, RID.toUpperCase()), rec);
  // #3978 ruling 12083 (3): the record keeps the session's PUBLIC key (a stake request must name it), never its secret
  assert.throws(() => handoffRemember(s, { ...rec, session: session }), /keeps the session's public key/);
  assert.throws(() => handoffRemember(s, { ...rec, seed: '00' }), /keeps no seed/);
  for (let i = 0; i < 20; i++) handoffRemember(s, { ...rec, round: i.toString(16).padStart(64, '0') });
  assert.equal(JSON.parse(s.getItem('arena.handoff.v1')).length, 16, 'the newest 16 are kept');
});

test('#3978 the confirmation page takes a request only from its opener, from a hoster it sent the player to, in time, of a known kind', () => {
  const opener = { name: 'the hoster window' };
  const record = { round: RID, sent: [{ node: keys[2].pk, origin: 'https://node2.example', rank: 1 }], expires: 2000 };
  // the order's fields as #3978 ruling 12083 (3) writes them: side, price, size, expiry
  const req = { type: 'arena-confirm-request', v: 1, id: 'q1', round: RID, kind: 'order', side: 1, price: 52000, size: 100, expiry: 0 };
  const ev = (over = {}) => ({ data: req, origin: 'https://node2.example', source: opener, ...over });
  const ok = confirmCheck({ event: ev(), opener, record, round: RID, nowMs: 1000 });
  assert.equal(ok.ok, true, ok.why);
  assert.deepEqual(ok.request, { id: 'q1', kind: 'order', round: RID, side: 1, price: 52000, size: 100, expiry: 0 });
  assert.match(confirmCheck({ event: ev({ source: {} }), opener, record, round: RID, nowMs: 1000 }).why, /only from the window that opened/);
  assert.match(confirmCheck({ event: ev({ origin: 'https://node3.example' }), opener, record, round: RID, nowMs: 1000 }).why, /not a hoster this page sent/);
  assert.match(confirmCheck({ event: ev(), opener, record, round: RID, nowMs: 3000 }).why, /round is over/);
  assert.match(confirmCheck({ event: ev(), opener, record: null, round: RID }).why, /no hoster/);
  assert.match(confirmCheck({ event: ev({ data: { ...req, kind: 'withdraw' } }), opener, record, round: RID, nowMs: 1000 }).why, /only order, stake, topup/);
  assert.match(confirmCheck({ event: ev({ data: { ...req, invoice: 'lnbc1' } }), opener, record, round: RID, nowMs: 1000 }).why, /carries no invoice/);
  assert.match(confirmCheck({ event: ev({ data: { ...req, size: -5 } }), opener, record, round: RID, nowMs: 1000 }).why, /size/);
  assert.match(confirmCheck({ event: ev({ data: { ...req, round: 'cd'.repeat(32) } }), opener, record, round: RID, nowMs: 1000 }).why, /this page's round/);
  assert.equal(confirmWords(ok.request, { title: 'Bitcoin Up or Down', outcomes: ['Down', 'Up'] }),
    `Bitcoin Up or Down asks to place an order in round ${RID.slice(0, 8)}: buy Up, 100 shares at a price of at most 0.52, until it fills or you cancel it.\nThe most you can lose: 53 sat.`);
  assert.deepEqual(confirmAnswer({ id: 'q1', ok: false, why: 'the player said no' }), { type: 'arena-confirm-answer', v: 1, id: 'q1', ok: false, why: 'the player said no' });
});
