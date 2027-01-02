// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/**
 * A ROUND ENTERED AND NEVER PLAYED (kanban #8603): its stake row in the wallet's history offered a replay, and the replay page answered "no committee node holds that run".
 * The round's nodes say both halves: /standing that the entry's outcome is FORFEIT, /replay/transcript (404) that they hold no run of it. Words only - no money follows from it.
 */
const UNPLAYED_STORE = 'arena.round.unplayed', UNPLAYED_KEEP = 200, UNPLAYED_AFTER_MS = 300000;
const unplayedHex = (x) => /^[0-9a-f]{64}$/i.test(String(x || ''));

/** The round's nodes as https origins: the lobby's nodes are asked at /replay/nodes, the first list with an entry is taken. */
export async function replayEndpoints({ round, nodes = [], fetcher = fetch, ms = 6000 }) {
  const asks = [...new Set(nodes.map((n) => String(n || '').replace(/^ws/i, 'http').replace(/\/+$/, '')).filter((n) => /^https?:\/\//i.test(n)))].slice(0, 5).map(async (n) => {
    const r = await fetcher(n + '/replay/nodes?round=' + round, { cache: 'no-store', signal: AbortSignal.timeout(ms) });
    const j = r.ok ? await r.json() : null, list = [...((j && j.stable) || []), ...((j && j.endpoints) || [])].filter((e) => typeof e === 'string');
    if (!list.length) throw new Error('no list');
    return [...new Set(list)];
  });
  try { return await Promise.any(asks); } catch { return []; }
}

/** answers: [{ outcome, run: true|false|null }] of `asked` nodes -> 'never' | 'played' | null (not known yet). */
export function unplayedJudge(answers, asked) {
  if (answers.some((a) => a.run === true)) return 'played';
  if (answers.filter((a) => a.outcome && a.outcome !== 'FORFEIT').length * 2 > asked) return 'played';
  return answers.filter((a) => a.run === false && a.outcome === 'FORFEIT').length * 2 > asked ? 'never' : null;
}

export async function askUnplayed({ round, entry, endpoints = [], fetcher = fetch, ms = 6000 }) {
  const q = '?round=' + round + '&entry=' + entry, opts = () => ({ cache: 'no-store', signal: AbortSignal.timeout(ms) });
  const answers = await Promise.all(endpoints.map(async (e) => {
    const at = String(e).replace(/\/+$/, ''), a = { outcome: null, run: null };
    try { const r = await fetcher(at + '/standing' + q, opts()); if (r.ok) a.outcome = (await r.json()).outcome || null; } catch { /* silent */ }
    if (a.outcome !== 'FORFEIT') return a;
    try { const r = await fetcher(at + '/replay/transcript' + q, opts()); a.run = r.ok ? true : r.status === 404 ? false : null; if (r.body && r.body.cancel) r.body.cancel().catch(() => {}); } catch { /* silent */ }
    return a;
  }));
  return unplayedJudge(answers, endpoints.length);
}

const unplayedRead = (store) => { try { const j = JSON.parse(store.getItem(UNPLAYED_STORE) || '{}'); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch { return {}; } };

/** Was this entry never played, as its nodes said? Read from the browser's store only. */
export function neverPlayed(store, entry) { const j = unplayedRead(store); return !!entry && Object.hasOwn(j, entry) && j[entry] === 'never'; }

/** Asks for the newest stake rows not known yet, one after the other; calls onFound once when one of them was never played. */
export async function lookUnplayed({ rows, store, nodes, tried = new Map(), now = Date.now, fetcher = fetch, onFound = () => {}, most = 6 }) {
  const known = unplayedRead(store); let found = false, n = 0;
  for (const r of rows) {
    if (r.kind !== 'stake' || !unplayedHex(r.round) || !unplayedHex(r.entry) || Object.hasOwn(known, r.entry)) continue;
    if (!r.atMs || now() - r.atMs < UNPLAYED_AFTER_MS || now() - (tried.get(r.entry) || 0) < 120000) continue;
    if (++n > most) break;
    tried.set(r.entry, now());
    const said = await askUnplayed({ round: r.round, entry: r.entry, endpoints: await replayEndpoints({ round: r.round, nodes, fetcher }), fetcher }).catch(() => null);
    if (!said) continue;
    found = found || said === 'never';
    try { store.setItem(UNPLAYED_STORE, JSON.stringify(Object.fromEntries([...Object.entries(unplayedRead(store)), [r.entry, said]].slice(-UNPLAYED_KEEP)))); } catch { return false; }
  }
  if (found) onFound();
  return found;
}
