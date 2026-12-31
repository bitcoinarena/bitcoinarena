// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A BUILT-IN NODE CONFIRMS THE ROUND BEFORE A STAKE (kanban #8013). A round's census_root is checked against the evidence of the hosts that
// handed the round over. Where all of these are its author's, the root can name his own bonds alone. An honest node answers GET
// /census?round=<id> with 200 only where the root is the chain's own, so a few of the nodes this bundle was built with are asked as well.
// ONLY these count: kept nodes and lists handed over can hold a link's own nodes. Nothing here reads who named the round.
import { BOOTSTRAP_HINTS } from './bootstrap-hints-compiled.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { roundPays } from './join.js';

export const CENSUS_KNOWN_MS = 5000;   // the whole check
const KNOWN_FIRST = 5, KNOWN_NEEDED = 3;   // asked at once; the yeses a round needs
export const CENSUS_NOT_WHOLE = 'This round does not count all nodes of the network. Nothing was staked.';
export const CENSUS_UNCONFIRMED = 'No node this page knows confirms this round. Nothing was staked. Try again in a moment.';

const KNOWN_CONFIRMED = new Set(), KNOWN_ASKING = new Map();   // for the visit; a refusal or a silence is never kept
const knownHex = (x) => (x instanceof Uint8Array ? Array.from(x, (b) => b.toString(16).padStart(2, '0')).join('') : String(x || '')).toLowerCase();
const knownKeyOf = (roundId, root) => `${knownHex(roundId)}:${knownHex(root)}`;

/** Has a built-in node confirmed this round with this root in this visit? */
export const censusConfirmed = (roundId, root) => KNOWN_CONFIRMED.has(knownKeyOf(roundId, root));
export const forgetCensusConfirmed = () => { KNOWN_CONFIRMED.clear(); KNOWN_ASKING.clear(); };

// one node's word: 'yes' | 'no' (it names another root) | null (it says nothing about the root)
async function knownWordOf(endpoint, id, root, { fetcher, signal }) {
  try {
    const r = await fetcher(`${String(endpoint).replace(/\/+$/, '')}/census?round=${id}`, { cache: 'no-store', signal });
    const text = await r.text();
    if (r.status === 200) { const said = knownHex(JSON.parse(text).root); return /^[0-9a-f]{64}$/.test(said) ? (said === root ? 'yes' : 'no') : null; }
    return /names census root\b[\s\S]*\band the chain gives\b/.test(text) ? 'no' : null;
  } catch { return null; }
}

function knownShuffled(list, random) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/**
 * -> { ok: true } | { ok: false, why }. Five built-in nodes by chance at once; all the others too when the five have answered without
 * confirming, or after 1.5 of the 5 s. Confirmed: at least three yeses and more yeses than noes, once no open answer can turn that around
 * (all of them where the list holds fewer than three). One or two nodes alone confirm nothing, however fast they answer.
 */
export function censusKnown({ roundId, root, builtIn = BOOTSTRAP_HINTS, fetcher = (u, o) => fetch(u, o), ms = CENSUS_KNOWN_MS, random = Math.random }) {
  const id = knownHex(roundId), want = knownHex(root), key = knownKeyOf(id, want);
  if (KNOWN_CONFIRMED.has(key)) return Promise.resolve({ ok: true });
  if (KNOWN_ASKING.has(key)) return KNOWN_ASKING.get(key);
  const asked = new Promise((done) => {
    const pool = knownShuffled([...new Set((builtIn || []).map((h) => h && h.endpoint).filter(Boolean))], random);
    const need = Math.min(KNOWN_NEEDED, pool.length);
    const stop = new AbortController();
    let yes = 0, no = 0, open = 0, next = 0, over = false;
    const timers = [];
    const end = (ok) => { if (over) return; over = true; timers.forEach(clearTimeout);
      if (ok) KNOWN_CONFIRMED.add(key);
      done(ok ? { ok: true } : { ok: false, why: no ? CENSUS_NOT_WHOLE : CENSUS_UNCONFIRMED });
      stop.abort(); };
    const look = () => {
      if (over) return;
      if (yes >= need && yes > no + open) return end(true);   // a word still to come cannot turn this into a refusal
      const left = open + (pool.length - next);
      if (!left || (no && (yes + left < need || yes + left <= no))) return end(false);
      if (!open) more(pool.length);
    };
    const more = (upTo) => { while (next < Math.min(upTo, pool.length)) { const e = pool[next++]; open++;
      knownWordOf(e, id, want, { fetcher, signal: stop.signal }).then((w) => { open--; if (w === 'yes') yes++; else if (w === 'no') no++; look(); }); } };
    if (!pool.length) return end(false);
    timers.push(setTimeout(() => { if (!over) more(pool.length); }, ms * 0.3));
    timers.push(setTimeout(() => end(yes >= need && yes > no), ms));
    more(KNOWN_FIRST);
  }).finally(() => KNOWN_ASKING.delete(key));
  KNOWN_ASKING.set(key, asked);
  return asked;
}

// does the node this page was loaded from run on this network? 200 its package, 409 it names no federation invite there; any other network, or
// no node at all, is a 404 (a file server that answers every path with its page is no node). The page's own origin is never the link's choice
async function knownOwnNodeRuns(networkId, { own, fetcher, ms }) {
  try { const r = await fetcher(`${String(own).replace(/\/+$/, '')}/network?network=${networkId}`, { cache: 'no-store', signal: AbortSignal.timeout(ms) }); return (r.status === 200 && !/text\/html/i.test((r.headers && r.headers.get('content-type')) || '')) || r.status === 409; } catch { return false; }
}

/**
 * May this page stake in the round? A free round: yes, nothing asked. A regtest round (no money in it) goes on as before where the page's own
 * node runs regtest. Every other network, mainnet too, is censusKnown whatever the own node says: where no built-in node is of that network
 * the round is refused. -> { ok } | { ok: false, why }
 */
export async function roundKnown({ roundId, round, own, fetcher = (u, o) => fetch(u, o), ms = CENSUS_KNOWN_MS, ...rest }) {
  if (!roundPays(round) || censusConfirmed(roundId, round.censusRoot)) return { ok: true };
  if (knownHex(round.networkId) === knownHex(NETWORK_ID_REGTEST) && await knownOwnNodeRuns(knownHex(round.networkId), { own, fetcher, ms })) { KNOWN_CONFIRMED.add(knownKeyOf(roundId, round.censusRoot)); return { ok: true }; }
  return censusKnown({ roundId, root: round.censusRoot, fetcher, ms, ...rest });
}
