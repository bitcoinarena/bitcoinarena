// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE FIRST POINT OF A NEW WALLET (kanban #6019). A wallet opened at a second place - another node, Safari after a restart, another device - is read back from the federation's whole
// issuance history (some 190 MB) unless a point was kept (restore-point.js), and only a read that ended wrote one: a wallet opened as new was never read. So the history's length is taken
// down when the wallet is made: nothing before it can be its own.
//
// TOO LOW ONLY COSTS TIME, TOO HIGH WOULD HIDE MONEY - every rule here leans to the low side, and in doubt there is no point (null):
//   - asked of every guardian the invite names; the SMALLEST answer counts, and only once one honest guardian must be among those that answered
//     (nominal - threshold + 1 of them, never fewer than 2) - both numbers from the federation's config, which its id hashes;
//   - the e-cash module is the one that answers both recovery_slice_hash and recovery_count: the on-chain wallet module answers the count
//     alone, with another number (measured: module 3 said 8);
//   - a margin of one slice is taken off before it is kept: about a day of the federation, against the few seconds this takes.
// Only for a wallet made just now (wallet-frame.js madeJustNow): typed-in or imported words may have notes from before.
import { readInvite } from '../../arena-node/src/invite.js';

export const BORN_MARGIN = 10000;       // items: one slice of a recovery
export const BORN_WAIT_MS = 4000;       // one federation's guardians, together
export const BORN_GRACE_MS = 700;       // once enough of them have answered: what else still counts
const MODULES = 8, ANSWER_MOST = 100000;
const isCount = (x) => Number.isSafeInteger(x) && x >= 0;

/** One guardian's answer: { module, count } of its one e-cash module, or null (silent, none, or more than one). */
function askGuardian(url, { WebSocketCtor, waitMs }) {
  return new Promise((done) => {
    let ws = null, timer = null, over = false;
    const got = new Map();
    const end = () => {
      if (over) return; over = true; clearTimeout(timer);
      try { ws.close(); } catch { /* not open */ }
      const mints = [];
      for (let i = 0; i < MODULES; i++) if (/^[0-9a-f]{64}$/i.test(String(got.get('h' + i) ?? '')) && isCount(got.get('c' + i))) mints.push({ module: i, count: got.get('c' + i) });
      // every module's two answers are in, or this guardian says nothing: a module not heard of could be the second e-cash module
      done(got.size === 2 * MODULES && mints.length === 1 ? mints[0] : null);
    };
    timer = setTimeout(end, waitMs);
    try { ws = new WebSocketCtor(url); } catch { end(); return; }
    ws.onerror = end; ws.onclose = end;
    ws.onopen = () => { try { for (let i = 0; i < MODULES; i++) for (const [k, method, params] of [['h', 'recovery_slice_hash', [0, 0]], ['c', 'recovery_count', null]])
      ws.send(JSON.stringify({ jsonrpc: '2.0', id: k + i, method: `module_${i}_${method}`, params: [{ auth: null, params }] })); } catch { end(); } };
    ws.onmessage = (e) => {
      try {
        const t = typeof e.data === 'string' ? e.data : new TextDecoder().decode(e.data);
        if (t.length > ANSWER_MOST) { end(); return; }
        const m = JSON.parse(t);
        if (!/^[hc][0-7]$/.test(String(m && m.id)) || got.has(m.id)) return;
        got.set(m.id, m.result === undefined ? null : m.result);
        if (got.size === 2 * MODULES) end();
      } catch { /* not an answer */ }
    };
  });
}

/**
 * THE ITEM A NEW WALLET'S READ MAY START AT, from the federation's `invite` and its `nominal` guardians and `threshold`; null when it is not certain.
 */
export async function readBorn({ invite, nominal, threshold }, { WebSocketCtor, waitMs = BORN_WAIT_MS, graceMs = BORN_GRACE_MS } = {}) {
  let r; try { r = readInvite(invite); } catch { return null; }
  if (!r.federationId || typeof WebSocketCtor !== 'function') return null;
  if (!Number.isInteger(nominal) || !Number.isInteger(threshold) || nominal < 4 || threshold < 1 || threshold > nominal) return null;
  const need = Math.max(2, nominal - threshold + 1);
  const urls = [...new Map(r.guardians.map((g) => [g.peer, String(g.url)])).values()].slice(0, nominal);
  if (urls.length < need) return null;
  // NOT EVERY GUARDIAN IS WAITED FOR, AND NOT THE FIRST FEW TAKEN: those that answer first could be the ones that lie together, so once enough have answered
  // everything that comes within graceMs counts too
  const said = [];
  await new Promise((done) => {
    let left = urls.length, grace = null, over = false;
    for (const u of urls) askGuardian(u, { WebSocketCtor, waitMs }).then((x) => {
      if (over) return;
      if (x) said.push(x);
      if (--left === 0) { over = true; clearTimeout(grace); done(); return; }
      if (grace === null && said.length >= need) grace = setTimeout(() => { over = true; done(); }, graceMs);
    });
  });
  if (said.length < need || said.some((x) => x.module !== said[0].module)) return null;
  const n = Math.min(...said.map((x) => x.count)) - BORN_MARGIN;
  return n > 0 ? n : null;
}
