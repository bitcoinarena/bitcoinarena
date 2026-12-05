// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q92 (long-running state / clock skew): revealWhenCertified gives up by the PAGE's clock (giveUpAt = close + LOCK_SET_WINDOW_MS +
// H2H_REVEAL_WAIT_MS on now() = Date.now() in src/arena-ui/index.html, which passes no seat-corrected clock), while the seats certify the lock set
// on THEIR clock. A player's device that runs ~30 s fast (a laptop up for weeks without NTP) starts the reveal at its own close + 120 ms, i.e.
// ~30 s before the seats' close, polls "pending" until its own giveUpAt - still ~2 s before the seats' close - and returns VOID without
// ever revealing. The seats certify at close + 2.9 s and play the round: the honest entry FORFEITs, its stake goes to the opponent.
// Safe behaviour: a page whose clock is off from the seats' still reveals once the seats certify its entry (the wait is measured on the
// seats' clock - their certificate time / their own VOID - not the device's).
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
const CERT_AT = CLOSE + 2900;   // the seats' certificate, on the seats' clock, inside their window
const cert = (() => {
  const set = lockSetOf({ roundId: ROUND, entries: [MINE, THEIRS] });
  const at = BigInt(CERT_AT);
  const sigs = secrets.slice(1, 6).map((sec) => ({ key: schnorr.getPublicKey(sec), atMs: at, sig: schnorr.sign(lockSetSignatureId({ setId: lockSetId(set), atMs: at }), sec) }))
    .sort((a, b) => (toHex(a.key) < toHex(b.key) ? -1 : 1));
  return toHex(encodeLockSetCertificate({ set, sigs }));
})();
const nodes = Array.from({ length: 7 }, (_, i) => `http://s${i}`);

test('a page whose clock runs 30 s fast still reveals once the seats certify its entry (no FORFEIT by device clock skew)', async () => {
  const SKEW = 30_000;                    // the device runs 30 s ahead of the seats
  let seat = CLOSE + 120 - SKEW;          // the page fires at its own close + 120 ms (index.html setTimeout left + 120)
  const reveals = [];
  const fetcher = async (u, o = {}) => {
    const node = u.slice(0, u.indexOf('/', 7));
    if ((o.method || 'GET') === 'POST') { reveals.push(node); return { ok: true, status: 201, body: null, text: async () => '' }; }
    // every seat honest: pending (no void) until it certifies at close + 2.9 s on its own clock
    const j = seat < CERT_AT ? { required: true, certificate: null, void: false } : { required: true, certificate: cert, entries: [toHex(MINE), toHex(THEIRS)].sort(), void: false };
    return { ok: true, status: 200, body: null, text: async () => JSON.stringify(j) };
  };
  const got = await revealWhenCertified({ roundIdHex: toHex(ROUND), entryIdHex: toHex(MINE), move: 1, salt: b32(9), nodes, committee, verify, entryCloseMs: CLOSE,
    fetcher, now: () => seat + SKEW, sleep: async (ms) => { seat += ms; } });
  assert.notEqual(got.void, true, `the page gave up as VOID at seat time close ${seat - CLOSE >= 0 ? '+' : ''}${seat - CLOSE} ms (its own clock: close + ${seat + SKEW - CLOSE} ms) `
    + `before the honest seats certified at close + ${CERT_AT - CLOSE} ms: "${got.why}" - the move was never revealed, the entry FORFEITs`);
  assert.ok(reveals.length >= 6, `the move was revealed to ${reveals.length} seats`);
});
