// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// What the tests of the way back of a refused lock share: the seats' doors, a stand-in federation whose answers can be held back, and the ask for a return.
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockPort } from './lock-fixture.js';
import { secretScalar } from './window-fixture.js';
import { lockFieldsToJson, lockFieldsFromJson } from '../../arena-protocol/src/stake-lock.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { decodeRoundContract, encodeRoundContract, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { ENTRY_PROOF_HEADER, entryProofDigest } from '../../arena-protocol/src/entry-proof.js';
import { arenaLockContractId, namedClaimKeys, fallbackAfterFor, LOCK_STALL_BLOCKS } from '../../arena-protocol/src/arena-lock.js';
import { returnAskDigest } from '../../arena-protocol/src/return-ask.js';
import { pageCurve } from '../../arena-client/src/page-curve.js';

export const at = (o) => (typeof o === 'string' ? o : `${toHex(o.txid)}:${o.outIdx}`);

// `hold(what, n)` holds the next n answers ('fees' or 'lock'); `asked` resolves once all n were asked, `open()` lets them go. Arena locks are put in `arenaLocks`.
export function heldBackPort() {
  const port = lockPort(), arenaLocks = new Map(), held = {}, { status, fees } = port;
  const hold = (what, n = 1) => {
    let open, came;
    const opened = new Promise((ok) => { open = ok; }), asked = new Promise((ok) => { came = ok; });
    held[what] = async () => { if (--n === 0) { held[what] = null; came(); } await opened; };
    return { open, asked };
  };
  const wait = async (what) => { if (held[what]) await held[what](); };
  port.fees = async () => { await wait('fees'); return fees(); };
  port.status = async (o) => { const st = await status(o); await wait('lock'); return st; };
  port.moduleVersion = async () => ({ major: 1, minor: 100 });
  port.arenaStatus = async (o) => {
    const f = arenaLocks.get(at(o)); await wait('lock');
    return { blockCount: port.height, stored: f ? { contractId: toHex(arenaLockContractId(f)), blocksLeft: f.expiration - port.height, expiration: f.expiration, fallbackAfter: f.fallbackAfter } : null };
  };
  return { port, arenaLocks, hold };
}
export const arenaFields = (w, { claimPk, ...fields }) => {
  const { seatKeys, threshold } = namedClaimKeys(decodeRoundContract(encodeRoundContract(w.c)));
  return { ...fields, arena: true, fallbackAfter: fallbackAfterFor(fields.expiration, LOCK_STALL_BLOCKS.regtest), roundId: w.rid, claimKeys: seatKeys, threshold };
};
export const say = async (d, path, init) => { const r = await fetch(`http://127.0.0.1:${d.port}${path}`, init); return [r.status, await r.text()]; };
export const post = (d, path, body, headers = {}) => say(d, path, { method: 'POST', body, headers });
export const enter = (d, entry, session) => post(d, '/entry', encodeEntryContract(entry), { [ENTRY_PROOF_HEADER]: toHex(ed25519.sign(entryProofDigest(entryId(entry)), session)) });
export const handBack = (d, w, outpoint, fields) => post(d, `/refused-lock?round=${toHex(w.rid)}`, JSON.stringify({ outpoint: at(outpoint), fields: lockFieldsToJson(fields) }));

/** A player's round key with its secret: { key, secret }. */
export const keyPair = () => { const secret = secretScalar(); return { secret, key: pageCurve.pointX(secret) }; };

/** The ask for the return of the lock { outpoint, fields } under `id` in round `w`, signed by `secret` (hex): what the page sends as `sig`. */
export function returnSig(w, id, { outpoint, fields }, secret) {
  const [txid, outIdx] = at(outpoint).split(':'), f = fields.refundPk instanceof Uint8Array ? fields : lockFieldsFromJson(fields);
  return toHex(pageCurve.signSchnorr(returnAskDigest({ networkId: w.c.networkId, roundId: w.rid, lockId: typeof id === 'string' ? fromHex(id) : id, outpoint: { txid: fromHex(txid), outIdx: BigInt(outIdx) }, fields: f }), secret));
}
/** GET /forfeit for that id, with a signature or without: [status, what the seat said]. */
export const askBack = (d, w, id, sig = null, kind = 'stake') => say(d, `/forfeit?round=${toHex(w.rid)}&entry=${typeof id === 'string' ? id : toHex(id)}${kind === 'fee' ? '&lock=fee' : ''}${sig ? `&sig=${sig}` : ''}`);
/** The id a seat keeps a lock under, out of its answer at the return door. */
export const keptId = ([status, text]) => (status === 201 ? text.match(/entry=([0-9a-f]{64})/)[1] : null);
/** A browser's storage. */
export const tabStorage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };
