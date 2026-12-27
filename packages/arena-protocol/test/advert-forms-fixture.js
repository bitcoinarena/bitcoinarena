// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// EVERY FORM OF A SIGNED ADVERTISEMENT (advert.js encodeAdvert, ancestor.js) and a transaction that carries witness stacks, for kanban #6996.
import { encodeAdvert, joinSignedAdvert } from '../src/advert.js';

const b = (n, x) => new Uint8Array(n).fill(x), SIG = Uint8Array.from({ length: 64 }, (_, i) => (i * 5 + 1) & 255);
const BASE = { nodePubkey: b(32, 2), operatorId: 'op', protocolVersions: [41, 42], roles: [], endpoint: 'wss://seat.example', region: 'eu', capacityClass: 1, softwareHash: b(32, 4), settlementCapabilities: 1,
  lightningCapabilities: 2, bondTxid: b(32, 5), bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b(32, 6), guardianOf: [], hostedGames: [], timestamp: 1793000000n };
const TEMPLATES = { one: {}, two: { bondScriptTemplateVersion: 2, bondMaturityHeight: 170000 }, three: { bondScriptTemplateVersion: 3, bondMaturityHeight: 170000, censusKey: b(32, 7), ownerPubkey: b(32, 8) } };
const BODIES = { bare: {}, games: { hostedGames: [b(32, 1), b(32, 3), b(32, 9)] }, guardian: { guardianCapable: true, guardianEndpoint: 'wss://guard.example', guardianOf: [{ federationId: b(32, 1), guardianKey: b(33, 2) }, { federationId: b(32, 3), guardianKey: b(33, 2) }] } };
const TAILS = [['operatorSig', b(64, 0x5b)], ['hostGroup', b(32, 0x5d)], ['declares', { bondMinSats: 50000n, proposalDepositSats: 0x5e5e5en }], ['emergencyPubkey', b(32, 8)], ['slashPresig', b(65, 0x5f)], ['serving', false]];

/** Every form: 3 templates x 3 bodies x the 64 sets of trailing fields, signed: { name, bytes }. */
export function ownForms() {
  const out = [];
  for (const [t, tv] of Object.entries(TEMPLATES)) for (const [n, nv] of Object.entries(BODIES)) for (let m = 0; m < 64; m++) {
    const tail = Object.fromEntries(TAILS.filter((_, i) => m & (1 << i)));
    out.push({ name: `${t} ${n} ${m}`, bytes: joinSignedAdvert(encodeAdvert({ ...BASE, ...tv, ...nv, ...tail }), SIG) });
  }
  return out;
}
/** The ancestor's layout of the same: hosted_games' empty count taken out, where it stands 10 bytes before the end of a body with nothing behind the timestamp. */
export function ancestorForms() {
  const out = [];
  for (const [t, tv] of Object.entries(TEMPLATES)) for (const n of ['bare', 'guardian']) {
    const own = encodeAdvert({ ...BASE, ...tv, ...BODIES[n] }), at = own.length - 10;
    out.push({ name: `ancestor ${t} ${n}`, bytes: joinSignedAdvert(Uint8Array.from([...own.subarray(0, at), ...own.subarray(at + 2)]), SIG) });
  }
  return out;
}
export const pieces = (bytes, size) => { const out = []; for (let at = 0; at < bytes.length; at += size) out.push(bytes.subarray(at, at + size)); return out; };

const SMALL = Array.from({ length: 253 }, (_, n) => [n]);
const varint = (n) => (n < 253 ? SMALL[n] : n < 65536 ? [253, n & 255, n >> 8] : [254, n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255]);
/** The raw bytes of a transaction with these witness stacks, one input each, and these OP_RETURN pushes. */
export function rawWith(stacks, pushes = [b(32, 9)]) {
  const parts = [[2, 0, 0, 0, 0, 1], varint(stacks.length)];
  stacks.forEach((_, i) => parts.push(b(32, i & 255), [0, 0, 0, 0], [0], [255, 255, 255, 255]));
  parts.push(varint(pushes.length)); for (const p of pushes) parts.push([0, 0, 0, 0, 0, 0, 0, 0], varint(p.length + 2), [0x6a, p.length], p);
  for (const s of stacks) { parts.push(varint(s.length)); for (const item of s) parts.push(varint(item.length), item); }
  parts.push([0, 0, 0, 0]);
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
