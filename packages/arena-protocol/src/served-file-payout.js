// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE STAKES BACK FROM A SERVED_FOREIGN_FILE ESCROW (kanban #4894, owner decisions 2026-12-14, spec 14810 points 5-6). The fallback put the whole
// bond into the census-key escrow (its leaf: slash_fallback_blocks CSV, the census key). The census key's holders spend it by a list every one of
// them rebuilds from its own claims (served-file.js slashPayoutDue under SLASH_PAYOUT_RULE): each due claim to its payout script, and
//   - while the claims window is open, the rest to the PAYOUT ESCROW: the census key alone, no wait, so the next claim is paid at once;
//   - at the window's end, the rest to the RESERVES OUTPUT: a leaf under the census key behind a tag, which a holder signs a spend of only
//     when a passed and activated §27A.7 ballot proposal names that very spend (reservesSpendStands) - no operator, seat or owner key alone.
// Every spend opens with OP_RETURN 'ARN' 0x02 (PAYOUT) || the slash's proof id, so anyone reads which slash it pays.
import { taggedHash, toHex, fromHex } from './hash.js';
import { tapLeafHash, tapTweak, HOLD_INTERNAL_KEY, TAPLEAF_VERSION } from './bond-script.js';
import { compactSize, tapSighash } from './bond-spend.js';
import { Writer } from './encode.js';

export const PAYOUT_MARK = Object.freeze([0x41, 0x52, 0x4e, 0x02]);
export const PAYOUT_DUST_SATS = 330n;
/**
 * WHAT A PAYOUT MAY COST THE CLAIMANTS (spec ruling 21325, kanban #7706). Its rate is the slash start's own, read off the chain, so every holder has it alike,
 * and never above PAYOUT_RATE_MOST sat/vB: whoever files the start cannot hand the escrow to the miners. A batch whose fee is over a tenth of what it pays
 * is not sent; its claims wait for others, at the latest until the closing.
 */
export const PAYOUT_RATE_MOST = 100n;
export const payoutRate = (startRate) => (startRate > PAYOUT_RATE_MOST ? PAYOUT_RATE_MOST : startRate);
export const payoutTooDear = ({ feeSats, paidSats }) => feeSats * 10n > paidSats;
export const RESERVES_TAG = 'ARENA/v1/SlashReserves';
const is32Payout = (b) => b instanceof Uint8Array && b.length === 32;   // kanban #5392: its own name - the client bundle joins modules and contracts.js has an is32 at the top level
/**
 * Kanban #5392: a claim's payTo becomes an output of the escrow spend every census-key holder signs, so a script bitcoind does not relay (a bare
 * script, an OP_RETURN beside the spend's own mark) would stop the spend for good - the same shape as #4580 (pegin-script.js). Only a standard
 * template is paid, at its own dust floor (Bitcoin Core's relay policy at 3 sat/vB): P2PKH 546, P2SH 540, P2WPKH 294, P2WSH 330, P2TR 330.
 * -> the floor in sats (BigInt), or null when the script (Uint8Array or hex) is no standard payout output.
 */
export function payoutDustSats(script) {
  let s = script;
  if (typeof s === 'string') { if (!/^([0-9a-f]{2})+$/i.test(s)) return null; s = fromHex(s.toLowerCase()); }
  if (!(s instanceof Uint8Array)) return null;
  if (s.length === 34 && s[0] === 0x51 && s[1] === 0x20) return 330n;                                             // P2TR 5120<32>
  if (s.length === 34 && s[0] === 0x00 && s[1] === 0x20) return 330n;                                             // P2WSH 0020<32>
  if (s.length === 22 && s[0] === 0x00 && s[1] === 0x14) return 294n;                                             // P2WPKH 0014<20>
  if (s.length === 23 && s[0] === 0xa9 && s[1] === 0x14 && s[22] === 0x87) return 540n;                         // P2SH a914<20>87
  if (s.length === 25 && s[0] === 0x76 && s[1] === 0xa9 && s[2] === 0x14 && s[23] === 0x88 && s[24] === 0xac) return 546n;   // P2PKH
  return null;
}

function leafOutput(leaf, { tweakPoint }) {
  const leafHash = tapLeafHash(leaf);
  const q = tweakPoint(HOLD_INTERNAL_KEY, tapTweak(HOLD_INTERNAL_KEY, leafHash));
  return { script: Uint8Array.from([0x51, 0x20, ...q.outputKey]), leaf, leafHash, controlBlock: Uint8Array.from([TAPLEAF_VERSION | q.parity, ...HOLD_INTERNAL_KEY]) };
}
/** The payout escrow: `<census key> CHECKSIG`, no wait. */
export function payoutEscrowOutput({ censusKey }, curve) {
  if (!is32Payout(censusKey)) throw new Error('a payout escrow is under a 32-byte census key');
  return leafOutput(Uint8Array.from([0x20, ...censusKey, 0xac]), curve);
}
/** The reserves output: `<tag> DROP <census key> CHECKSIG` - a script of its own, so a holder knows it signs a reserves spend. */
export function reservesOutput({ censusKey }, curve) {
  if (!is32Payout(censusKey)) throw new Error('a reserves output is under a 32-byte census key');
  return leafOutput(Uint8Array.from([0x20, ...taggedHash(RESERVES_TAG, new Uint8Array(0)), 0x75, 0x20, ...censusKey, 0xac]), curve);
}

/** The bytes of an output: its value, its script's length and the script (every script here is under 253 bytes). */
const payoutOutBytes = (scriptBytes) => 8 + 1 + scriptBytes;
/**
 * THE SIZE OF A PAYOUT SPEND in vB, before it is built (kanban #7706): its input, its mark, `payees` outputs whose scripts take `scriptBytes` together, and
 * the output of the rest, counted also where nothing is left for it. `witness` its stack as it will be signed. So every holder knows the fee of a list while
 * it cuts it: this size at the slash start's own fee rate, which is read off the chain (slash-release.js startFeeRate).
 */
export function payoutVsize({ payees, scriptBytes, witness }) {
  const base = 4 + 1 + 41 + compactSize(payees + 2).length + payoutOutBytes(38) + 9 * payees + scriptBytes + payoutOutBytes(34) + 4;
  const signed = 2 + compactSize(witness.length).length + witness.reduce((n, item) => n + compactSize(item.length).length + item.length, 0);
  return Math.ceil((4 * base + signed) / 4);
}

/**
 * THE SPEND, as every holder builds it. `escrow` { txid (internal order), vout, value (sats), leafHash, sequence (the CSV its leaf waits, 0 for
 * none), script }; `due` [{ ticket, payTo (hex), msat }]; `reservesMsat` null while the window is open; `change`/`reserves` outputs; `feeSats` the fee, or what it is
 * for the outputs paid: ({ payees, scriptBytes }) -> sats. `leastRest` what a payout escrow must hold to be worth one: less could never be spent again.
 * A due claim under its script's dust floor stays in the escrow (paid with the next); one whose payTo is no standard output is never written
 * (kanban #5392: a claim kept before the door's check cannot freeze the escrow) and is named in `skipped`.
 * -> { ok, tx, prevouts, digest, paid: [ticket ids], skipped: [{ ticket, why }], outputsId } | { ok: false, why }
 */
export function servedFilePayoutSpend({ escrow, proofId, due, reservesMsat, change, reserves, feeSats: fee, leastRest = PAYOUT_DUST_SATS }) {
  if (typeof fee !== 'function' && (typeof fee !== 'bigint' || fee < 0n)) return { ok: false, why: 'the fee is BigInt satoshi' };
  const outputs = [{ value: 0n, script: Uint8Array.from([0x6a, 36, ...PAYOUT_MARK, ...(typeof proofId === 'string' ? fromHex(proofId) : proofId)]) }];
  const paid = [], skipped = [], ownScripts = [toHex(change.script), toHex(reserves.script)];
  let out = 0n, scriptBytes = 0;
  for (const d of due) {
    const sats = BigInt(d.msat) / 1000n;
    const floor = payoutDustSats(String(d.payTo));
    if (floor === null) { skipped.push({ ticket: String(d.ticket), why: 'its payTo is no standard output script' }); continue; }
    // an output of the escrow's own script would be taken for what is left of it, and the money there would stand still
    if (ownScripts.includes(String(d.payTo).toLowerCase())) { skipped.push({ ticket: String(d.ticket), why: 'its payTo is the escrow\'s own script' }); continue; }
    if (sats < floor) continue;
    outputs.push({ value: sats, script: fromHex(String(d.payTo)) }); paid.push(String(d.ticket)); out += sats; scriptBytes += outputs[outputs.length - 1].script.length;
  }
  const feeSats = typeof fee === 'function' ? fee({ payees: paid.length, scriptBytes }) : fee;
  const rest = escrow.value - out - feeSats;
  if (rest < 0n) return { ok: false, why: `${out} sat and a ${feeSats} sat fee out of an escrow of ${escrow.value}` };
  const closing = reservesMsat !== null && reservesMsat !== undefined;
  if (!paid.length && !closing) return { ok: false, due: false, skipped, why: 'no claim is due' };
  const kept = rest >= (closing ? PAYOUT_DUST_SATS : leastRest);
  if (kept) outputs.push({ value: rest, script: closing ? reserves.script : change.script });
  const tx = { version: 2, locktime: 0, inputs: [{ txid: escrow.txid, vout: escrow.vout, sequence: escrow.sequence || 0xfffffffd }], outputs };
  const prevouts = [{ value: escrow.value, script: escrow.script }];
  const digest = tapSighash({ ...tx, prevouts, inputIndex: 0, leafHash: escrow.leafHash });
  const w = new Writer();
  for (const o of outputs) { w.u64(o.value); w.u16(o.script.length); w.bytes(o.script, o.script.length); }
  return { ok: true, tx, prevouts, digest, paid, skipped, closing, changeVout: kept && !closing ? outputs.length - 1 : null, outputsId: toHex(taggedHash('ARENA/v1/SlashPayoutOutputs', w.finish())) };
}

/**
 * MAY THE RESERVES BE SPENT SO (spec 14810 point 6): only when a §27A.7 ballot proposal that names this spend has passed and activated on the
 * chain. `spend` the transaction's outputs [{ value, script }]; `proposals` [{ phase, spend: { sats, script (hex) } }] as GET /proposals reads them.
 */
export function reservesSpendStands({ outputs, proposals }) {
  const named = (proposals || []).filter((p) => p && p.phase === 'activated' && p.spend);
  const want = (outputs || []).filter((o) => o.value > 0n);
  if (!want.length) return { ok: false, why: 'a reserves spend pays something' };
  for (const o of want) {
    if (!named.some((p) => BigInt(p.spend.sats) === o.value && String(p.spend.script).toLowerCase() === toHex(o.script))) return { ok: false, why: `no passed and activated proposal names ${o.value} sat to that script` };
  }
  return { ok: true, why: null };
}

/**
 * THE KNOWN CLAIMS PAID BY THE FALLBACK ITSELF (owner decision 2026-12-14): the fallback out of the hold - signed by the same census-key
 * threshold - pays each claim the holders know as its own output (the payout table's player_carrier outputs, one per claim, the claim's
 * script as its "carrier", the ticket id as the entry id), first come while the hold lasts; the rest goes to the escrow, and later claims take
 * the escrow path (servedFilePayoutSpend). `due` [{ ticket (64 hex), payTo (hex), msat, player (64 hex) }] in claim order, at most the hold.
 * -> { carriers: [{ script, bondSats }], entriesFor(leftSats) -> [{ entryId, playerPubkey, lossMsat }] } for slashHoldSpend's table.
 */
export function fallbackClaims(due) {
  const paying = (due || []).filter((d) => /^[0-9a-f]{64}$/.test(String(d.ticket)) && payoutDustSats(String(d.payTo)) !== null && BigInt(d.msat) / 1000n >= payoutDustSats(String(d.payTo)))
    .map((d) => ({ sats: BigInt(d.msat) / 1000n, script: fromHex(String(d.payTo)), entryId: fromHex(String(d.ticket)), player: fromHex(String(d.player || d.ticket)) }));
  return {
    carriers: paying.map((p) => ({ script: p.script, bondSats: p.sats })),
    entriesFor: (left) => {
      const out = []; let room = BigInt(left);
      for (const p of paying) { if (p.sats > room) break; out.push({ entryId: p.entryId, playerPubkey: p.player, lossMsat: p.sats * 1000n }); room -= p.sats; }
      return out;
    },
  };
}
