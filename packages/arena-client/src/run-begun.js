// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/**
 * HAD MY RUN BEGUN? (kanban #7119) - asked of the round's nodes before the lobby offers a paid round on another of them: the run is kept in the tab storage of the game node's own
 * address, so the next node's page starts from nothing with the same session key, and a second first mark for one entry is a FORFEIT.
 * The same question and the same rule as the hosted Next Block page's own (askRun and runBegunOf in its shell): every door is asked at once for the entry's transcript, signed by
 * the entry's session key (kanban #4093), and x-ticks says how far it is. `receipts` seats hold a stored mark, so with `need` nodes heard none can sit at the silent ones alone.
 */
import { INPUTS_READ_HEADER, inputsReadHeader } from '../../arena-protocol/src/inputs-read.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const runDoorOf = (endpoint) => {
  let u; try { u = new URL(String(endpoint)); } catch { return null; }
  const way = { 'ws:': 'http:', 'wss:': 'https:', 'http:': 'http:', 'https:': 'https:' }[u.protocol];
  return way ? way + '//' + u.host + u.pathname.replace(/\/+$/, '') : null;
};

/** answers: [{ node, ticks: number|null, first }] - `first` marks the one door of a node that counts as hearing it; any door's count is taken. */
function runBegunJudge(answers, receipts) {
  const nodes = new Set(answers.map((a) => a.node)), heard = new Set();
  let ticks = 0;
  for (const a of answers) {
    if (!Number.isInteger(a.ticks) || a.ticks < 0) continue;
    if (a.first) heard.add(a.node);
    ticks = Math.max(ticks, a.ticks);
  }
  // no receipts number known: every node has to be heard
  const r = Math.max(1, Math.min(Number(receipts) || 1, nodes.size)), need = Math.max(r, nodes.size - r + 1);
  return { need, heard: heard.size, known: nodes.size > 0 && heard.size >= need, begun: ticks > 0, ticks };
}

async function runReadHeader(round, entry, pkcs8Hex, atMs) {
  try {
    const key = await globalThis.crypto.subtle.importKey('pkcs8', fromHex(pkcs8Hex), { name: 'Ed25519' }, true, ['sign']);
    const x = (await globalThis.crypto.subtle.exportKey('jwk', key)).x.replace(/-/g, '+').replace(/_/g, '/');
    const signer = Uint8Array.from(atob(x + '='.repeat((4 - (x.length % 4)) % 4)), (c) => c.charCodeAt(0));
    const sign = async (digest) => new Uint8Array(await globalThis.crypto.subtle.sign({ name: 'Ed25519' }, key, digest));
    return { [INPUTS_READ_HEADER]: await inputsReadHeader({ roundId: round, entryId: entry, signer: toHex(signer), sign, atMs }) };
  } catch (e) { console.warn('[arena] #7119 the read could not be signed: ' + (e && e.message ? e.message : e)); return {}; }
}

/**
 * committee: the doors [{ node, endpoint }] (a node may have several). drawn: every node of the round - one without a door counts as silent.
 * offMs: how far this device's clock is behind the nodes' (they refuse a read signed more than 5 min off).
 * -> { need, heard, known, begun, ticks }. A door is waited for `ms`; once enough nodes were heard, the others get `graceMs` more.
 */
export async function askRunBegun({ round, entry, session, committee = [], drawn = [], receipts = 0, fetcher = fetch, ms = 6000, graceMs = 700, offMs = 0 }) {
  const headers = await runReadHeader(round, entry, session, Date.now() + (Number(offMs) || 0)), said = [], counted = new Set();
  for (const c of committee) {
    const at = runDoorOf(c && c.endpoint), node = String((c && c.node) || '').toLowerCase();
    if (!at || said.some((x) => x.at === at)) continue;
    said.push({ node, at, ticks: null, first: !counted.has(node) });
    counted.add(node);
  }
  const doors = said.slice();
  for (const n of drawn) { const node = String(n).toLowerCase(); if (!counted.has(node)) { counted.add(node); said.push({ node, ticks: null, first: false }); } }
  return new Promise((done) => {
    let left = doors.length, soon = null;
    const end = () => { clearTimeout(soon); done(runBegunJudge(said, receipts)); };
    if (!left) { end(); return; }
    for (const x of doors) {
      Promise.resolve()
        .then(() => fetcher(x.at + '/transcript?round=' + round + '&entry=' + entry, { headers, signal: AbortSignal.timeout(ms), cache: 'no-store' }))
        .then((r) => {
          const n = r.ok ? r.headers.get('x-ticks') : null;
          if (r.body && r.body.cancel) r.body.cancel().catch(() => {});
          if (n !== null && /^\d+$/.test(n)) x.ticks = Number(n);
        })
        .catch(() => { /* no answer */ })
        .then(() => { if (--left === 0) end(); else if (!soon && runBegunJudge(said, receipts).known) soon = setTimeout(end, graceMs); });
    }
  });
}
