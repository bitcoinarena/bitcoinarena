// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PLAIN READING of a witness, to compare tx.js witnessRunsOf with (kanban #6996; tests and tools only, never a seat): every item, then every run of
// consecutive items of one stack, joined - and of those, in their order and each once, the bytes that are a signed advertisement of either layout.
import { splitSignedAdvert, decodeAdvert, advertId } from '../src/advert.js';
import { decodeAncestorAdvert, ancestorAdvertId } from '../src/ancestor.js';
import { toHex } from '../src/hash.js';

export function* plainRuns(tx) {
  for (const stack of tx.witnesses) yield* stack;
  for (const stack of tx.witnesses) for (let i = 0; i < stack.length; i++) {
    let length = stack[i].length;
    for (let j = i + 1; j < stack.length; j++) {
      length += stack[j].length;
      const run = new Uint8Array(length); let at = 0;
      for (let k = i; k <= j; k++) { run.set(stack[k], at); at += stack[k].length; }
      yield run;
    }
  }
}
/** The bytes a plain reading joins in all: what a comparison would cost. */
export const plainBytes = (tx) => tx.witnesses.reduce((sum, stack) => sum + stack.reduce((s, x, i) => s + x.length * (i + 1) * (stack.length - i), 0), 0);
/** What the readers of a witness make of these runs: { own, ancestor }, each the signed bodies in order, once, as `id:signature:bytes` hex. */
export function readings(runs) {
  const own = new Set(), ancestor = new Set();
  for (const run of runs) {
    let s; try { s = splitSignedAdvert(run); } catch { continue; }
    try { own.add(`${toHex(advertId(decodeAdvert(s.body)))}:${toHex(s.signature)}:${toHex(s.body)}`); } catch { /* not of this layout */ }
    try { decodeAncestorAdvert(s.body); ancestor.add(`${toHex(ancestorAdvertId(s.body))}:${toHex(s.signature)}:${toHex(s.body)}`); } catch { /* not of that layout */ }
  }
  return { own: [...own], ancestor: [...ancestor] };
}
