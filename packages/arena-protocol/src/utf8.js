// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// UTF-8 in plain JavaScript.
//
// TextEncoder and TextDecoder are Web APIs, not ECMAScript. Node and browsers
// have them; the engine shells do not, and neither does every embedding a node
// operator might use. For a package whose output pins money, depending on a
// host API for the byte-level meaning of a string is the wrong trade - the
// encoding is part of the protocol, so it belongs in the protocol.
//
// Surrogate handling is strict on purpose. TextEncoder silently writes U+FFFD
// for an unpaired surrogate, and two implementations disagreeing about whether
// that substitution happened is a fork.

export function utf8Encode(str) {
  const out = [];
  for (let i = 0; i < str.length; i++) {
    let c = str.charCodeAt(i);

    if (c >= 0xd800 && c <= 0xdbff) {
      const next = str.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error('unpaired high surrogate');
      c = 0x10000 + ((c - 0xd800) << 10) + (next - 0xdc00);
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      throw new Error('unpaired low surrogate');
    }

    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63),
                  0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return new Uint8Array(out);
}

/**
 * Strict decode: overlong forms, truncated sequences and out-of-range code
 * points are errors rather than replacement characters. A decoder that repairs
 * bad input accepts messages a stricter peer rejects.
 */
export function utf8Decode(bytes) {
  // ONE FLAT STRING, NOT A CHAIN OF `s +=` (kanban #5215): appending a character at a time left a cons-string tree in V8 - a 40-character
  // relay URL held ~0.8 KB - and a seat keeps tens of thousands of decoded contracts (7 relays each): 6.8 M such pieces, ~360 MB of a
  // seat's heap. The code units are gathered and made into one string at the end; the string and every error are as before.
  const units = [];
  for (let i = 0; i < bytes.length;) {
    const b0 = bytes[i];
    let c, need;

    if (b0 < 0x80) { c = b0; need = 0; }
    else if ((b0 & 0xe0) === 0xc0) { c = b0 & 31; need = 1; }
    else if ((b0 & 0xf0) === 0xe0) { c = b0 & 15; need = 2; }
    else if ((b0 & 0xf8) === 0xf0) { c = b0 & 7; need = 3; }
    else throw new Error('bad UTF-8 lead byte at ' + i);

    if (i + need >= bytes.length + (need === 0 ? 1 : 0) && need > 0
        && i + need > bytes.length - 1) throw new Error('truncated UTF-8 at ' + i);

    for (let k = 1; k <= need; k++) {
      const b = bytes[i + k];
      if ((b & 0xc0) !== 0x80) throw new Error('bad UTF-8 continuation at ' + (i + k));
      c = (c << 6) | (b & 63);
    }

    const min = [0, 0x80, 0x800, 0x10000][need];
    if (need > 0 && c < min) throw new Error('overlong UTF-8 at ' + i);
    if (c > 0x10ffff) throw new Error('code point out of range at ' + i);
    if (c >= 0xd800 && c <= 0xdfff) throw new Error('surrogate encoded in UTF-8 at ' + i);

    if (c < 0x10000) units.push(c);
    else {
      c -= 0x10000;
      units.push(0xd800 + (c >> 10), 0xdc00 + (c & 1023));
    }
    i += need + 1;
  }
  if (units.length <= 4096) return String.fromCharCode.apply(null, units);
  const parts = [];
  for (let k = 0; k < units.length; k += 4096) parts.push(String.fromCharCode.apply(null, units.slice(k, k + 4096)));
  return parts.join('');
}
