// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// "SEND THE UPDATE NOW" (kanban #4081, follow-up of #3798): the owner page's "Check my node" says whether the advertisement update naming the
// node's address was sent, failed or never sent - and the node tries again only every 10 min (reach-follow.js UPDATE_RETRY_MS). After fixing
// a tunnel or an address the operator had to wait for that clock. POST /owner/reach-update-now runs the same pass at once (followReach, with
// the 10-min wait after a failed try skipped) and says what came of it. At most one press a minute.

/** Presses closer than this are refused with the wait. */
export const PRESS_GAP_MS = 60000;

/**
 * The outcome of one followReach pass `f` ({ did, view }) for the owner page: { sent, txid?, already?, why }. `sent` true when an update
 * naming the address is on chain or was posted now; otherwise `why` says why nothing was sent.
 */
export function outcomeOf(f) {
  if (!f || !f.view) return { sent: false, why: 'the node could not run the update now: try again in a minute' };
  const v = f.view, u = v.update;
  const posted = (f.did || []).find((d) => /^advertisement update /.test(d));
  if (posted && u && u.txid) return { sent: true, txid: u.txid, why: `update ${u.txid} sent; the network takes it about ${v.takesBlocks || 12} blocks later` };
  if (v.censusNamesNew) return { sent: false, already: true, why: 'the network has your current address already: no update needed' };
  if (u && u.txid) return { sent: true, txid: u.txid, already: true, why: `update ${u.txid} was sent already and is on its way` };
  if (u && u.why) return { sent: false, why: u.why, ...(u.fee ? { fee: u.fee } : {}) };
  if (!v.bonded) return { sent: false, why: 'your node has no bond yet: the network learns its address from the bond\'s advertisement' };
  if (v.censusRead === false) return { sent: false, why: 'the node has not read the census yet: try again in a minute' };
  const m = v.mismatch;
  if (m && m.quick) return { sent: false, why: 'a quick tunnel is never put on chain (its name changes at every restart): choose a stable address under Services' };
  if (m && m.adoptable) return { sent: false, why: `public_url ${m.conf} is not this node's address yet: take it under Services, Address` };
  return { sent: false, why: 'nothing to send: the node does not run on the address it was set up with yet (a switch may still be running)' };
}

/**
 * The press: `run()` one followReach pass (answers { did, view } or null). press(nowMs) answers { status, body }: 429 with waitS within
 * PRESS_GAP_MS of the last press, else 200 with the outcome.
 */
export function createUpdateNow({ run, gapMs = PRESS_GAP_MS }) {
  let lastMs = null;
  const press = async (nowMs = Date.now()) => {
    if (lastMs !== null && nowMs - lastMs < gapMs) {
      const waitS = Math.ceil((gapMs - (nowMs - lastMs)) / 1000);
      return { status: 429, body: { ok: false, why: `pressed ${Math.round((nowMs - lastMs) / 1000)} s ago: try again in ${waitS} s`, waitS } };
    }
    lastMs = nowMs;
    let f = null;
    try { f = await run(); } catch { f = null; }
    return { status: 200, body: { ok: true, ...outcomeOf(f), follow: f ? f.view : null } };
  };
  return { press };
}
