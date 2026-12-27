// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Canonical byte utilities shared across arena-protocol (kanban #5003, #5011).
// Strictest behaviour everywhere: exact Uint8Array checks, exact lengths, strict hex.

// ONE FLAT STRING, NOT A ROPE (2026-10-15: "Do everything you can to lower the load"). `s +=` two characters a byte
// built a V8 cons string - a tree of up to 79 string objects for a 32-byte id - and every id kept as a Map key, a Set entry or
// in a list kept the whole tree. The pieces joined once make one sequential string of the same characters.
const HEX_PAIRS = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

const HEX_NIBBLE = new Int8Array(128).fill(-1);
for (let i = 0; i < 10; i++) HEX_NIBBLE[48 + i] = i;
for (let i = 0; i < 6; i++) { HEX_NIBBLE[65 + i] = 10 + i; HEX_NIBBLE[97 + i] = 10 + i; }

// THE ENGINE WRITES THE HEX WHERE IT CAN (kanban #5003; compute wins): toHex was 34 % of one profiled test file's CPU. Node
// has Buffer's hexSlice (32 bytes on Node 24: about 110 ns, the pairs about 570), a newer browser Uint8Array.prototype.toHex.
// hexSlice's string is what the join made: one sequential one-byte string of the same size that keeps nothing of the source
// (measured on Node 24). Chosen once, as this module loads. A game core's sandbox has no Buffer and its lockdown takes
// Uint8Array.prototype.toHex out (core-host.js), so a core that carries this file runs the pairs.
const engineHex = (() => {
  const slice = globalThis.Buffer?.prototype?.hexSlice;
  if (slice) return (bytes, n) => slice.call(bytes, 0, n);
  const own = Uint8Array.prototype.toHex;
  return own ? (bytes) => own.call(bytes) : null;
})();

// The pairs read `bytes.length` and `bytes[i]` of whatever they are given. So the engine takes only a real Uint8Array (the
// kind getter answers undefined, and does not throw, for null, a plain array or a Proxy) whose `length` is its true one;
// everything else answers, and throws, as it did.
const TYPED_PROTOTYPE = Object.getPrototypeOf(Uint8Array.prototype);
const typedKind = Object.getOwnPropertyDescriptor(TYPED_PROTOTYPE, Symbol.toStringTag).get;
const typedLength = Object.getOwnPropertyDescriptor(TYPED_PROTOTYPE, 'length').get;

/** Lowercase hex string for `bytes` (Uint8Array). */
export function toHex(bytes) {
  if (engineHex !== null && typedKind.call(bytes) === 'Uint8Array') {
    const n = bytes.length;
    // nothing to write for a detached or out-of-bounds array, which the browser's toHex would refuse
    if (n === typedLength.call(bytes)) return n === 0 ? '' : engineHex(bytes, n);
  }
  const out = new Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = HEX_PAIRS[bytes[i]];
  return out.join('');
}

/** Strict hex decoder: even-length [0-9a-fA-F]* string -> Uint8Array; throws on any non-hex or non-string input. */
export function fromHex(hex) {
  if (typeof hex !== 'string') throw new Error('hex must be a string');
  const len = hex.length;
  if (len & 1) throw new Error('odd-length hex');
  const out = new Uint8Array(len >> 1);
  for (let i = 0, j = 0; i < len; i += 2, j++) {
    const c1 = hex.charCodeAt(i);
    const c2 = hex.charCodeAt(i + 1);
    const hi = c1 < 128 ? HEX_NIBBLE[c1] : -1;
    const lo = c2 < 128 ? HEX_NIBBLE[c2] : -1;
    if ((hi | lo) < 0) throw new Error('invalid hex');
    out[j] = (hi << 4) | lo;
  }
  return out;
}

/** Whether `v` is a Uint8Array (and, if `len` is given, of exact length `len`). */
export const isBytes = (v, len) => v instanceof Uint8Array && (len === undefined || v.length === len);

/** Whether `v` is a 32-byte Uint8Array. */
export const isBytes32 = (v) => v instanceof Uint8Array && v.length === 32;

/** Strict byte equality: both must be Uint8Array of identical length and content. */
export function bytesEqual(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Lexicographical unsigned byte comparison over two Uint8Arrays, with length tie-break. */
export function compareBytes(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) throw new TypeError('compareBytes expects Uint8Array');
  const n = a.length < b.length ? a.length : b.length;
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

/** Concatenate zero or more Uint8Arrays into a single new Uint8Array. */
export function joinBytes(...parts) {
  let len = 0;
  for (const p of parts) {
    if (!(p instanceof Uint8Array)) throw new TypeError('joinBytes expects Uint8Array');
    len += p.length;
  }
  const out = new Uint8Array(len);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
