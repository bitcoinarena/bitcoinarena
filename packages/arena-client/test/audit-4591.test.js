// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4591 (audit wf20 d0-pat-h2h-1) (P4 / P8, gap in the #4249 fix 6bff23e58): revealWhenCertified keeps waiting past its own giveUpAt only while
// `seatsCertifying` = required && !got.void - and got.void is true as soon as ONE host's unsigned /lock-set answer says void (voids > 0).
// So past giveUpAt (a device clock ~30 s fast, or seats certifying slowly under load) a single hostile seat answering { void: true }
// makes the page return VOID at once (the `at > giveUpAt && !seatsCertifying` branch skips the voidsNeeded / windowOver rule of #2798 /
// #2984), while the six honest seats are still certifying. They certify, take the opponent's reveal and sign the honest entry FORFEIT.
// Safe behaviour: one seat's unsigned void does not end the wait the honest seats' "certifying" keeps open - the page reveals once
// they certify (as it does with no hostile seat, wf1489-q92-longrun-h2h-1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { revealWhenCertified } from '../src/head-to-head.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { lockSetOf, lockSetId, lockSetSignatureId, encodeLockSetCertificate } from '../../arena-protocol/src/lock-set.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const secrets = Array.from({ length: 7 }, (_, i) => b32(0x51 + i));
const committee = secrets.map((s) => toHex(schnorr.getPublicKey(s)));
const CLOSE = 1_800_000_000_000;
const ROUND = b32(0x61), MINE = b32(0x62), THEIRS = b32(0x63);
const verify = (sig, msg, key) => schnorr.verify(sig, msg, key);
const CERT_AT = CLOSE + 2900;
const cert = (() => {
  const set = lockSetOf({ roundId: ROUND, entries: [MINE, THEIRS] });
  const at = BigInt(CERT_AT);
  const sigs = secrets.slice(1, 6).map((sec) => ({ key: schnorr.getPublicKey(sec), atMs: at, sig: schnorr.sign(lockSetSignatureId({ setId: lockSetId(set), atMs: at }), sec) }))
    .sort((a, b) => (toHex(a.key) < toHex(b.key) ? -1 : 1));
  return toHex(encodeLockSetCertificate({ set, sigs }));
})();
const nodes = Array.from({ length: 7 }, (_, i) => `http://s${i}`);

test('one seat\'s unsigned void does not end the page\'s wait while six honest seats still certify (fast device clock)', async () => {
  const SKEW = 30_000;
  let seat = CLOSE + 120 - SKEW;
  const reveals = [];
  const fetcher = async (u, o = {}) => {
    const node = u.slice(0, u.indexOf('/', 7));
    if ((o.method || 'GET') === 'POST') { reveals.push(node); return { ok: true, status: 201, body: null, text: async () => '' }; }
    // s0 (the attacker's ONE seat): always an unsigned VOID; the six others honest: pending until they certify at close + 2.9 s
    const j = node === 'http://s0' ? { required: true, certificate: null, void: true }
      : seat < CERT_AT ? { required: true, certificate: null, void: false } : { required: true, certificate: cert, entries: [toHex(MINE), toHex(THEIRS)].sort(), void: false };
    return { ok: true, status: 200, body: null, text: async () => JSON.stringify(j) };
  };
  const got = await revealWhenCertified({ roundIdHex: toHex(ROUND), entryIdHex: toHex(MINE), move: 1, salt: b32(9), nodes, committee, verify, entryCloseMs: CLOSE,
    fetcher, now: () => seat + SKEW, sleep: async (ms) => { seat += ms; } });
  assert.notEqual(got.void, true, `one seat's unsigned void made the page give up as VOID at seat time close ${seat - CLOSE} ms, before the six honest seats certified at close + ${CERT_AT - CLOSE} ms: "${got.why}" - never revealed, FORFEIT`);
  assert.ok(reveals.length >= 6, `the move was revealed to ${reveals.length} seats`);
});

test('control: the same round without the hostile seat reveals (the #4249 wait holds)', async () => {
  const SKEW = 30_000;
  let seat = CLOSE + 120 - SKEW;
  const reveals = [];
  const fetcher = async (u, o = {}) => {
    const node = u.slice(0, u.indexOf('/', 7));
    if ((o.method || 'GET') === 'POST') { reveals.push(node); return { ok: true, status: 201, body: null, text: async () => '' }; }
    const j = seat < CERT_AT ? { required: true, certificate: null, void: false } : { required: true, certificate: cert, entries: [toHex(MINE), toHex(THEIRS)].sort(), void: false };
    return { ok: true, status: 200, body: null, text: async () => JSON.stringify(j) };
  };
  const got = await revealWhenCertified({ roundIdHex: toHex(ROUND), entryIdHex: toHex(MINE), move: 1, salt: b32(9), nodes, committee, verify, entryCloseMs: CLOSE,
    fetcher, now: () => seat + SKEW, sleep: async (ms) => { seat += ms; } });
  assert.notEqual(got.void, true);
  assert.ok(reveals.length >= 6);
});
