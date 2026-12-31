// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// DO THE HOLDERS OF THE CENSUS KEY NAME ONE EPOCH FOR THEIR PROOFS (kanban #7945, spec 23134 point 2, 23141)? Each shows its number on GET /census-key. A holder with another number, or with
// none, costs a key in that epoch, so it is a warning days before. ONLY A WARNING: what others show never moves what this node signs, because a dishonest one can show anything.
import { censusHeightOfEpoch, censusKeyDrawHeight, censusKeyEpochOf, censusKeyShares } from '../../arena-protocol/src/census-key.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { capAnswer } from './peer-read.js';

const ANSWER_BYTES = 256 * 1024;

/** What a GET /census-key body says: a number, 'none', or null for one that does not answer as a census key's holder. A holder on older code shows no field: it has no number. */
export function shownNumber(body) {
  if (!body || typeof body !== 'object') return null;
  const said = body.dealProof && body.dealProof.from;
  return Number.isInteger(said) && said > 0 ? said : 'none';
}

/** `mine` a number or 'none', `others` [{ name, shown }], a null left out: the holders that differ from this one, in an owner's words, or null when all agree. */
export function numbersWarning(mine, others) {
  const off = others.filter((o) => o.shown !== null && o.shown !== mine);
  if (!off.length) return null;
  const words = (n) => (n === 'none' ? 'NO number' : `number ${n}`);
  return { kind: 'census key numbers', urgent: true, says: `The holders of the census key do not all have the same ARENA_REQUIRE_CENSUS_DEAL_PROOF. This node has ${words(mine)}; ${off.slice(0, 20)
    .map((o) => `${o.name} shows ${words(o.shown)}`).join(', ')}${off.length > 20 ? ` and ${off.length - 20} more` : ''}. If it stays so, an epoch can end with no key. Set the same number at every holder.` };
}

/** `form()` this node's own (census-key-form.js). `pass()` asks every other holder of the tip's epoch once. A holder that does not answer is neither right nor wrong. */
export function createCensusKeyNumberWatch({ form, key, network, censusConfirmations, tipHeight, blockHashAt, censusEntriesAt, fetchFn = fetch, timeoutMs = 10000, atOnce = 4 }) {
  let warning = null, running = false;
  async function pass() {
    if (running) return;
    running = true;
    try {
      const epoch = censusKeyEpochOf(Number(await tipHeight()), network), height = censusHeightOfEpoch(epoch, network, censusConfirmations), entries = height === null ? null : await censusEntriesAt(height);
      const hash = entries && await blockHashAt(censusKeyDrawHeight(epoch, network));
      if (!hash) return;
      const { holders } = censusKeyShares({ entries, network, blockHash: fromHex(String(hash)) });
      const urls = new Map(entries.filter((e) => e.advert && e.advert.endpoint).map((e) => [toHex(e.pubkey), String(e.advert.endpoint).replace(/^ws(s?):/, 'http$1:').replace(/(?<!\/)\/+$/, '')]));
      const asked = holders.filter((h) => h.key !== toHex(key) && urls.has(h.key)), others = [];
      for (let i = 0; i < asked.length; i += atOnce) {
        await Promise.all(asked.slice(i, i + atOnce).map(async (h) => {
          let shown = null;
          try { const r = capAnswer(await fetchFn(`${urls.get(h.key)}/census-key`, { signal: AbortSignal.timeout(timeoutMs) }), ANSWER_BYTES); if (r.ok) shown = shownNumber(await r.json()); } catch { /* it did not answer */ }
          others.push({ name: h.key.slice(0, 16), shown });
        }));
      }
      warning = numbersWarning(form().from ?? 'none', others.sort((a, b) => (a.name < b.name ? -1 : 1)));
    } finally { running = false; }
  }
  return { pass, warnings: () => (warning ? [warning] : []) };
}
