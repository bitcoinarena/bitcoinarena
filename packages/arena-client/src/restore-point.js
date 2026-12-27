// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHERE A WALLET'S NEXT RESTORE STARTS (kanban #6019). A restore reads the federation's whole issuance history (1.64 million items, 183 MB, 2026-12-22). Fedimint's mintv2
// recovery writes its state after every slice: the item it has come to and the notes it holds open there. That state is a function of the seed and the items before it alone, so a
// read that starts there with those notes ends with what a read from the first item ends with, whatever was spent since. A POINT is that state: the item, and of each open note its
// denomination and tweak (17 bytes; its keys come from the seed again).
//   n     the item; 0: no point - of this generation, so an older one stands no more
//   open  the open notes, 34 hex a note
//   g     the generation: when the player last asked for a full read (seconds), 0 for never. A later one stands before any earlier one, whatever its item
//   rules what learned it, a bit each: its own rule, and those of the point its read had started from. A fault found in how points are learned voids them all, and every point learned from
//         one: its bit goes into POINT_RULES_BAD, and the next rule takes the next bit
export const POINT_RULE = 1, POINT_RULES_BAD = 0;
export const rulesGood = (rules, bad = POINT_RULES_BAD) => !(rules & bad);
/** The most open notes a point carries (17 KB; a wallet of ours stocks up to 3 of each of 42 denominations): with more, no point is kept and the one before stands. */
export const POINT_NOTES_MAX = 1000;
/** A point's bytes come in steps of this many: its size says little of how many notes it holds. */
export const POINT_STEP = 2048;
const POINT_FORMAT = 1, POINT_HEAD = 17;   // format u8, rules u16, g u32, n u64, notes u16

/** A checkpoint row of the recovery, whole: { n, total, open } - or null for a row that is not exactly that. The key: ff, the module's instance (a BigSize), 21. */
export function checkpointRow(keyHex, valueHex) {
  const v = String(valueHex || '').toLowerCase(); let at = 0;
  if (!/^ff(?:[0-9a-f]{2}|fd[0-9a-f]{4})21$/i.test(String(keyHex || '')) || !/^(?:[0-9a-f]{2})+$/.test(v)) return null;
  const number = () => { const f = parseInt(v.slice(at, at + 2), 16), l = f < 0xfd ? 0 : f === 0xfd ? 4 : f === 0xfe ? 8 : 16, x = l ? v.slice(at + 2, at + 2 + l) : v.slice(at, at + 2); if (x.length < (l || 2)) throw new Error('short'); at += 2 + l; return Number(BigInt('0x' + x)); };
  try {
    const n = number(), total = number(), count = number(), open = [], held = [];
    if (!Number.isSafeInteger(total) || n > total || count > 1e6) return null;
    // a note: its nonce's hash (20), denomination (1), tweak (16), key (32), blinding key (32)
    for (let i = 0; i < count; i++, at += 202) { held.push(v.slice(at, at + 40)); open.push(v.slice(at + 40, at + 74)); }
    // then the nonces it holds: the same notes, in the same order
    if (number() !== count) return null;
    for (const h of held) { if (v.slice(at, at + 40) !== h || h.length !== 40) return null; at += 40; }
    return at === v.length && open.every((o) => parseInt(o.slice(0, 2), 16) < 42) ? { n, total, open } : null;
  } catch { return null; }
}
export function pointBytes({ n, open = [], g = 0, rules = POINT_RULE }) {
  if (!Number.isSafeInteger(n) || n < 0 || !Number.isInteger(g) || g < 0 || g > 0xffffffff || open.length > POINT_NOTES_MAX || (n === 0 && open.length) || !(rules > 0 && rules <= 0xffff) || !open.every((o) => /^[0-9a-f]{34}$/.test(o))) throw new Error('no point');
  const b = new Uint8Array(Math.ceil((POINT_HEAD + 17 * open.length) / POINT_STEP) * POINT_STEP), d = new DataView(b.buffer);
  d.setUint8(0, POINT_FORMAT); d.setUint16(1, rules); d.setUint32(3, g); d.setBigUint64(7, BigInt(n)); d.setUint16(15, open.length);
  open.forEach((o, i) => { for (let j = 0; j < 17; j++) b[POINT_HEAD + 17 * i + j] = parseInt(o.slice(2 * j, 2 * j + 2), 16); });
  return b;
}
/** The point in those bytes, or null: another format, a rule that is voided, a size or a filling that is not what pointBytes makes. */
export function pointOf(b, bad = POINT_RULES_BAD) {
  if (!(b instanceof Uint8Array) || b.length < POINT_STEP) return null;
  const d = new DataView(b.buffer, b.byteOffset, b.length), rules = d.getUint16(1), n = d.getBigUint64(7), count = d.getUint16(15), end = POINT_HEAD + 17 * count;
  if (d.getUint8(0) !== POINT_FORMAT || !rules || !rulesGood(rules, bad) || n > BigInt(Number.MAX_SAFE_INTEGER) || count > POINT_NOTES_MAX || (n === 0n && count) || b.length !== Math.ceil(end / POINT_STEP) * POINT_STEP || b.subarray(end).some((x) => x)) return null;
  const open = Array.from({ length: count }, (_, i) => Array.from(b.subarray(POINT_HEAD + 17 * i, POINT_HEAD + 17 * i + 17), (x) => x.toString(16).padStart(2, '0')).join(''));
  return new Set(open).size === count && open.every((o) => parseInt(o.slice(0, 2), 16) < 42) ? { n: Number(n), open, g: d.getUint32(3), rules } : null;
}
/** The one that stands: the later generation, then the further item. Of two devices' points of one generation either is right. */
export const furtherPoint = (a, b) => (!a ? b || null : !b ? a : b.g > a.g || (b.g === a.g && b.n > a.n) ? b : a);
export const pointText = (p) => btoa(String.fromCharCode(...pointBytes(p)));
export const pointOfText = (t, bad = POINT_RULES_BAD) => { try { return t ? pointOf(Uint8Array.from(atob(String(t)), (c) => c.charCodeAt(0)), bad) : null; } catch { return null; } };
