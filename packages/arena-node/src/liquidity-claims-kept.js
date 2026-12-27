// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PROVIDERS' SIGNED CLAIMS A GUARDIAN HOLDS, KEPT ACROSS A RESTART (kanban #6981, rulings 19284 and 19305 on #6983). A liquidity list may wait for a silent
// provider up to 36 blocks, and in the last 6 of them nobody asks a provider again: guardians that all restarted then - the machine that carries them, a
// roll - had lost every claim, signed nothing, and the epoch had no list. The table is store.js's liquidity_claims_held: (epoch, node) -> the claim's signed
// fields. What is read back is checked as a claim from the wire is: its form, its size and its provider's signature; a row that fails is as if not there.
import { bareLiquidityClaim, checkLiquidityClaim, LIQUIDITY_CLAIM_BYTES } from '../../arena-protocol/src/liquidity.js';

export function createLiquidityClaimsKept(db) {
  const put = db.prepare('INSERT INTO liquidity_claims_held (epoch, node, body) VALUES (?, ?, ?) ON CONFLICT (epoch, node) DO UPDATE SET body = excluded.body');
  return {
    /** One claim, as `hold` took it. Best effort: a store that cannot write leaves it in memory. */
    keep: (epoch, claim) => { try { const c = bareLiquidityClaim(claim); if (c) put.run(epoch, c.node, JSON.stringify(c)); } catch { /* in memory still */ } },
    /** The epochs before `from` go. */
    clean: (from) => { try { db.prepare('DELETE FROM liquidity_claims_held WHERE epoch < ?').run(from); } catch { /* the next pass */ } },
    /** Map(epoch -> Map(node -> claim)) of the rows that stand. `verify(sig, hash, key)` BIP-340. */
    load: (verify) => {
      const out = new Map(); let rows = [];
      try { rows = db.prepare('SELECT epoch, node, body FROM liquidity_claims_held WHERE length(body) <= ?').all(LIQUIDITY_CLAIM_BYTES); } catch { return out; }
      for (const r of rows) {
        let c = null; try { c = bareLiquidityClaim(JSON.parse(r.body)); if (!c || c.node !== r.node || !checkLiquidityClaim(c, verify).ok) c = null; } catch { c = null; }
        if (!c) continue;
        const e = Number(r.epoch); if (!out.has(e)) out.set(e, new Map()); out.get(e).set(c.node, c);
      }
      return out;
    },
  };
}
