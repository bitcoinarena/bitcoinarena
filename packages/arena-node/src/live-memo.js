// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.

/**
 * ANSWERS KEPT WHILE THEIR KEY IS LIVE (kanban #4890): a sweep that walks all its live keys each pass keeps each key's answer until the key
 * leaves the live set (`keep`). A FIFO cap smaller than the set read every answer again on every pass: walked in the same order, the cap
 * dropped each answer just before it was asked again.
 */
export class LiveMemo {
  #m = new Map();
  /** The answer for `k`, made by `make()` the first time. */
  of(k, make) {
    if (this.#m.has(k)) return this.#m.get(k);
    const v = make();
    this.#m.set(k, v);
    return v;
  }
  /** Forgets every key not in `live` (a Set). */
  keep(live) { for (const k of this.#m.keys()) if (!live.has(k)) this.#m.delete(k); }
  get size() { return this.#m.size; }
}
