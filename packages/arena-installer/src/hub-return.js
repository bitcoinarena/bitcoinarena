// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A trial of the CI choice of tests (kanban #7569), never merged.
// THE HUB'S RETURN CHANNEL (2026-10-18: "On testnet4, LND C opens one channel back to each new gateway that has
// just opened its channel to LND C" - "Add a small watcher"): a gateway's outside channel to the hub gives it outbound only; the
// hub's channel back is its inbound from outside, the part a gateway seat's deposit minimum counts. Testnet bootstrap for the
// install rehearsal, not a mainnet policy. Once per peer, RETURN_SATS each, funded only from the hub's own wallet: when it cannot
// pay RETURN_SATS it says so and opens nothing smaller.
// kanban #4564: a return channel is the hub's coin lent to a peer that keeps its own channel to the hub. A stranger recycling one coin
// under fresh node keys (open, take the return channel, close its own, next key) drained the hub's wallet into channels to nodes that
// had left, and the honest gateway after it got 'short of funds'. Now a return channel whose peer holds no channel of its own any more
// is closed again (`close`, its sats come back to the hub; once per key still holds); while such orphans cannot be closed the hub opens
// nothing once they reach `maxOrphanSats` (fail closed, not drained); and an `isGateway(pubkey)` list, when given, is the door.
export const RETURN_SATS = 100000;

/**
 * One look: `channels()` the hub's open and pending channels, `funds()` its wallet, `openTo({ pubkey, sats })`, `state` { returned:
 * { pubkey: { fundingTxid, atMs } } }. A peer qualifies with an active channel it opened (not the hub) of at least `minSats`.
 * `close({ channelPoint })` takes back a return channel whose peer left; `isGateway(pubkey)` (optional) admits only listed gateways.
 * Answers { opened: [pubkey], short: [pubkey], closed: [pubkey], why }.
 */
export async function hubReturnTick({ channels, funds, openTo, close = null, isGateway = null, state, minSats = RETURN_SATS, sats = RETURN_SATS,
  maxOrphanSats = RETURN_SATS, nowMs = Date.now(), log = () => {} }) {
  const ch = await channels();
  if (!ch.ok) return { opened: [], short: [], closed: [], why: `the hub's channels did not answer: ${ch.why}` };
  const ours = new Set([...ch.open, ...ch.pending].filter((x) => x.initiator).map((x) => x.peer));   // a channel this hub opened
  const theirs = new Set([...ch.open, ...ch.pending].filter((x) => !x.initiator).map((x) => x.peer));   // a peer holding a channel of its own
  // kanban #4564: take back the return channels whose peer holds no channel to the hub any more; what cannot be taken back is counted
  const returned = state.returned || {}, closed = [];
  let orphanSats = ch.pending.filter((x) => x.initiator && returned[x.peer] && !theirs.has(x.peer)).reduce((a, x) => a + (Number(x.capacitySats) || 0), 0);
  for (const x of ch.open.filter((y) => y.initiator && returned[y.peer] && !theirs.has(y.peer))) {
    const c = close && x.channelPoint ? await close({ channelPoint: x.channelPoint }) : { ok: false, why: 'no way to close it here' };
    if (c.ok) { state.returned = { ...state.returned, [x.peer]: { ...returned[x.peer], closedAtMs: nowMs } }; closed.push(x.peer); log(`return channel to ${x.peer.slice(0, 16)}… closed: its peer holds no channel to the hub any more`); }
    else { orphanSats += Number(x.capacitySats) || 0; log(`return channel to ${x.peer.slice(0, 16)}… not closed (${c.why}): its peer holds no channel to the hub any more`); }
  }
  const due = [...new Set(ch.open.filter((x) => !x.initiator && x.active && x.capacitySats >= minSats).map((x) => x.peer))]
    .filter((pk) => !ours.has(pk) && !(state.returned || {})[pk] && (!isGateway || isGateway(pk) === true));
  const opened = [], short = [];
  if (due.length && orphanSats >= maxOrphanSats) return { opened, short, closed, why: `no return channel opened: ${orphanSats} sat sit in return channels to peers that left and could not be closed` };
  for (const pubkey of due) {
    const f = await funds();
    if (!f.ok) return { opened, short, closed, why: `the hub's wallet did not answer: ${f.why}` };
    if (f.onchainSats < sats + 1000) { short.push(pubkey); log(`no return channel to ${pubkey.slice(0, 16)}…: the hub holds ${f.onchainSats} sat, needs ${sats} + fees`); continue; }
    const o = await openTo({ pubkey, sats });
    if (!o.ok) { log(`return channel to ${pubkey.slice(0, 16)}… not opened: ${o.why}`); continue; }
    state.returned = { ...(state.returned || {}), [pubkey]: { fundingTxid: o.fundingTxid, sats, atMs: nowMs } };
    opened.push(pubkey);
    log(`return channel of ${sats} sat to ${pubkey.slice(0, 16)}…: ${o.fundingTxid}`);
  }
  return { opened, short, closed, why: due.length ? `${opened.length} opened, ${short.length} short of funds` : 'no new gateway' };
}
