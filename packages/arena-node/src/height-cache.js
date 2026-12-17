// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A BLOCK AT A HEIGHT HOLDS, KEPT ONCE READ - AND HELD TO ITS BLOCK (kanban #5238). GET /pending and POST /expected keep the
// transaction ids and the median time of the blocks they read, by height. Kept by height alone, a reorganisation left the old
// branch's block in the cache: after a same-height reorg (A mined at h, then B at h on the new tip) POST /expected still found a
// transaction in A, and a reorg deeper than the 13 blocks GET /pending dropped on a new tip kept the old branch below them.
//
// Each entry now carries the hash of the block it was read from (read before and after the value: a block replaced in between is
// not kept). A reader calls sync(tip) once per pass: when the tip's hash is the one last checked nothing is asked; otherwise the
// kept heights are walked down from the top, each asked for its hash on the active chain, and every entry whose block is no longer
// there is dropped - down to the first one that still is (the blocks below it are its ancestors). A node that reads no block
// hashes (hashAt null) keeps by height as before.

export function createHeightCache({ hashAt = null, keepBack = 310 } = {}) {
  const entries = new Map();   // height -> { hash, values: Map(kind -> value) }
  let checked = null;          // { tip, hash } the cache was last held to
  const hashOf = async (h) => { try { const x = await hashAt(h); return x ? String(x) : null; } catch { return null; } };

  async function sync(tip) {
    if (typeof hashAt !== 'function') return;
    tip = Number(tip);
    const tipHash = await hashOf(tip);
    if (tipHash !== null && checked && checked.tip === tip && checked.hash === tipHash) return;
    const heights = [...entries.keys()].sort((a, b) => b - a);
    for (const h of heights) {
      if (h > tip) { entries.delete(h); continue; }
      const now = h === tip ? tipHash : await hashOf(h);
      if (now !== null && now === entries.get(h).hash) break;
      entries.delete(h);
    }
    checked = tipHash === null ? null : { tip, hash: tipHash };
  }

  // the value of `kind` at height h: kept, or read now with the hash of its block
  async function get(kind, h, read) {
    const e = entries.get(h);
    if (e && e.values.has(kind)) return e.values.get(kind);
    const before = typeof hashAt === 'function' ? await hashOf(h) : null;
    const value = await read(h);
    if (typeof hashAt === 'function') {
      const after = await hashOf(h);
      if (before === null || after !== before) return value;   // not kept: the block at h changed while it was read
    }
    let k = entries.get(h);
    if (!k || k.hash !== before) { k = { hash: before, values: new Map() }; entries.set(h, k); }
    k.values.set(kind, value);
    for (const x of entries.keys()) if (x < h - keepBack) entries.delete(x);
    return value;
  }

  // drop the kept heights above `h` (the caller saw another branch taken and reads no hashes)
  function dropAbove(h) { for (const x of [...entries.keys()]) if (x > h) entries.delete(x); }

  return { sync, get, dropAbove, size: () => entries.size };
}
