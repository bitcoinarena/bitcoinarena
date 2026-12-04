// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE NODE'S OWN ABSTAIN (kanban #4089 part 3, ruling #4402 3): from version 40 a bond has SEEN a bound proposal exactly when its keyed vote
// (any choice) is mined inside the voting phase (ballot-tally.js sightedOnChain). So that nobody pays for a sighting by hand, a node that holds
// such a proposal and has not voted on it casts, by itself, an ABSTAIN keyed vote with seq 0 as soon as the voting phase opens, paid from its
// own wallet as its departure anchor is (departure-anchor.js). The operator's own vote (POST /operator/vote, seq 1 and up) replaces it -
// highest seq wins. ARENA_AUTO_ABSTAIN=0 switches it off: that bond then counts as not having seen a proposal it does not vote on.
//
//   (none) --signed, built, written--> BUILT --sent--> SENT   (the same bytes sent again each pass while the phase is open; never a second vote)
//
// `proposals` the kept proposals (list, keyed); `tipHeight()`; `censusAt(networkIdHex, height)` -> census entries with protocolVersions;
// `bondKey` this node's bond key (33 or 32 bytes); `sign(message)` BIP-340 under it; `voted(idHex)` true once the operator signed a vote for it;
// `wallet` { buildData(bytes, kind) -> { ok, hex, txid?, sent? } | { ok: false, why }, send(hex) }; `store` { read(), write(v) }
import { CHOICE, encodeVote, voteMessage } from '../../arena-protocol/src/ballot.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { versionFortyInForce } from './ballot-tally.js';
import { stateOf, PROPOSAL_STATE as S } from './proposals.js';
import { ALREADY } from './departure-anchor.js';

export const AUTO_ABSTAIN_SEQ = 0;
/** The operator's switch: on unless ARENA_AUTO_ABSTAIN is '0', 'off' or 'false'. */
export const autoAbstainOn = (env = process.env) => !/^(0|off|false|no)$/i.test(String(env.ARENA_AUTO_ABSTAIN ?? '').trim());
const xOnly = (k) => toHex(k.length === 33 ? k.subarray(1) : k);

export function createAutoAbstain({ proposals, tipHeight, censusAt, bondKey, sign, voted = () => false, wallet = null, store = null, enabled = true, log = () => {} }) {
  let records = {};
  try { const was = store ? store.read() : null; if (was && typeof was === 'object' && was.votes) records = was.votes; } catch { records = {}; }
  const save = () => { if (store) store.write({ votes: records }); };
  const me = bondKey instanceof Uint8Array ? xOnly(bondKey) : null;
  let queue = Promise.resolve();
  const serial = (fn) => { const r = queue.then(fn, fn); queue = r.catch(() => {}); return r; };

  async function sendOnce(r) {
    try { await wallet.send(r.hex); r.phase = 'sent'; r.why = null; }
    catch (e) { if (ALREADY.test(`${e && e.message} ${e && e.stderr}`)) { r.phase = 'sent'; r.why = null; } else r.why = `refused: ${String(e && e.message).split('\n')[0].slice(0, 200)}`; }
  }

  /** One pass over the kept proposals: what this node cast or sent again, [{ id, phase, why }]. */
  async function pass() {
    if (!enabled || !wallet || !me || !proposals || typeof proposals.list !== 'function') return [];
    const tip = Number(await tipHeight());
    if (!Number.isInteger(tip)) return [];
    const out = [];
    for (const p of proposals.list()) {
      if (typeof proposals.keyed !== 'function' || !proposals.keyed(p) || stateOf(p) !== S.COUNTING) continue;
      // INSIDE ITS VOTING PHASE: the next block is at or past its first voting block and before its end (votes count at [votingFrom, votingUntil))
      if (!(tip + 1 >= p.votingFrom && tip + 1 < p.votingUntil)) continue;
      const had = records[p.id];
      // ONE VOTE PER PROPOSAL, EVER: a kept one is sent again (the same bytes) while the phase is open, until it is mined
      if (had) {
        if (had.hex && wallet.send) { await sendOnce(had); save(); }
        out.push({ id: p.id, phase: had.phase, why: had.why });
        continue;
      }
      // THE OPERATOR'S OWN VOTE REPLACES IT, and one the operator signed already makes it needless
      if (voted(p.id)) continue;
      // ONLY UNDER THE RULE (ruling #4402 VERSIONS): version 40 in force at its publication, and this node a bond of its census
      let census = null;
      try { census = await censusAt(p.networkId, p.publishedAt); } catch { census = null; }
      if (!census || !versionFortyInForce(census)) continue;
      if (!census.some((e) => e && e.pubkey && xOnly(e.pubkey instanceof Uint8Array ? e.pubkey : fromHex(String(e.pubkey))) === me)) continue;
      const pid = fromHex(p.id);
      const signature = sign(voteMessage(pid, CHOICE.ABSTAIN, AUTO_ABSTAIN_SEQ));
      const payload = encodeVote({ proposalId: pid, choice: CHOICE.ABSTAIN, signature, seq: AUTO_ABSTAIN_SEQ, bondKey });
      let built;
      try { built = await wallet.buildData(payload, `auto-abstain ${p.id.slice(0, 32)}`); } catch (e) { built = { ok: false, why: e.message }; }
      if (!built || !built.ok) { out.push({ id: p.id, phase: null, why: built ? built.why : 'no wallet' }); log(`[ballot] auto ABSTAIN on ${p.id.slice(0, 16)} not built: ${built ? built.why : 'no wallet'}`); continue; }
      // WRITTEN BEFORE THE FIRST BROADCAST: a restart sends the same bytes again, never a second transaction
      const r = { id: p.id, phase: built.sent ? 'sent' : 'built', hex: built.hex, txid: built.txid || null, payload: toHex(payload), why: null };
      records[p.id] = r; save();
      if (r.phase === 'built') { await sendOnce(r); save(); }
      log(`[ballot] auto ABSTAIN (seq 0) on proposal ${p.id.slice(0, 16)} from this node's bond key: ${r.phase}${r.why ? ` - ${r.why}` : ''} (kanban #4089, ruling #4402 3; ARENA_AUTO_ABSTAIN=0 switches it off)`);
      out.push({ id: p.id, phase: r.phase, why: r.why });
    }
    return out;
  }

  return { pass: () => serial(pass), list: () => Object.values(records).map(({ id, phase, txid, why }) => ({ id, phase, txid, why })) };
}
