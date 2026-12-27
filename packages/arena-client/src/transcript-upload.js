// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE RUN IS SAFE BEFORE THE VICTORY SCREEN (§13A "Client duty"): "on delivery, the reference client uploads its complete
// transcript to at least two committee nodes and, if configured, to an independent mirror before showing the victory screen. This is
// what makes the veto work for a player who closes the browser immediately afterwards."
//
// The batches already stream to the seats live, so "uploads" is checked, not repeated: each committee node is asked for the transcript
// it holds (GET /transcript: its bytes, x-transcript-hash, x-ticks); the run is safe once AT LEAST TWO hold the same transcript - one
// hash - reaching the run's last tick. The mirror, when one is configured, is handed those bytes, after they are checked against the
// hash the nodes agree on. Until two agree the page holds the victory screen and says why.
import { decodeTranscript, transcriptHash, transcriptHashFor } from '../../arena-protocol/src/transcript.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { SETTLEMENT_THRESHOLD } from '../../arena-protocol/src/payout.js';
import { seatsOf } from './seat-identity.js';
import { decodeCheckpoint, checkpointId, splitSigned, SIGNED_CHECKPOINT_BYTES } from '../../arena-protocol/src/checkpoint.js';
import { decodeCheckpointReceipt, receiptId, splitSignedReceipt, SIGNED_RECEIPT_BYTES } from '../../arena-protocol/src/receipt.js';

// AS MANY AS SETTLE THE ROUND (2026-10-30: "0 of 2 macht gar keinen sinn"): the two was the two-node test network's; a run fewer than five signer nodes hold cannot settle
export const NODES_HOLDING = SETTLEMENT_THRESHOLD;
// kanban #1508: EACH NODE GETS A BOUNDED WAIT. One seat that takes GET /transcript and never answers (or dribbles the body) held the
// whole ask - and with it the page's "keep this tab open" - for ever, while the other seats held the run. A node whose answer (its
// status and headers) has not come within this many ms is counted as unanswered and the others decide. kanban #1868: the bound is on
// the ANSWER and on a body that STALLS this long, never on the whole transfer - an honest seat still sending on a slow link is not silent.
export const NODE_WAIT_MS = 8000;
/** The most one seat's list of marks or receipts is read up to (kanban #6074). */
const FINAL_MARK_BYTES_MAX = 4 * 1024 * 1024;

/**
 * HOW MANY SEATS OF THE COMMITTEE HAVE RECEIPTED THE RUN'S FINAL MARK (kanban #6074), read off the seats by a tab that no longer has the run's client: each
 * seat's mark at `tick` (GET /checkpoints), then the receipts over those marks (GET /receipts), each counted only when it verifies under a key of `keys`.
 * A seat brings in one mark and one check per key, however much it serves. `read(url)` -> the answer's bytes. -> the most seats behind one mark
 */
async function finalMarkSigners({ roundId, entryId, bases, tick, keys, verify, read }) {
  const q = `round=${toHex(roundId)}&entry=${toHex(entryId)}`, at = (b, door) => read(`${String(b).replace(/\/+$/, '')}/${door}?${q}`);
  const seats = new Set((keys || []).map((k) => (typeof k === 'string' ? k.toLowerCase() : toHex(k)))), ids = new Set(), signed = new Map();
  await Promise.all(bases.map(async (base) => {
    try {
      const b = await at(base, 'checkpoints');
      for (let i = b.length - SIGNED_CHECKPOINT_BYTES; i >= 0; i -= SIGNED_CHECKPOINT_BYTES) {
        const m = decodeCheckpoint(splitSigned(b.subarray(i, i + SIGNED_CHECKPOINT_BYTES)).body);
        if (m.tick === tick && toHex(m.roundId) === toHex(roundId) && toHex(m.entryId) === toHex(entryId)) { ids.add(toHex(checkpointId(m))); return; }
      }
    } catch { /* a seat that does not say holds none that is known */ }
  }));
  if (ids.size) await Promise.all(bases.map(async (base) => {
    try {
      const b = await at(base, 'receipts'), tried = new Set();
      for (let i = b.length - SIGNED_RECEIPT_BYTES; i >= 0; i -= SIGNED_RECEIPT_BYTES) {
        const { body, signature } = splitSignedReceipt(b.subarray(i, i + SIGNED_RECEIPT_BYTES)), r = decodeCheckpointReceipt(body);
        const id = toHex(r.checkpointId), key = toHex(r.nodePubkey);
        if (!ids.has(id) || !seats.has(key) || tried.has(id + key)) continue;
        tried.add(id + key);
        if (!verify(signature, receiptId(r), r.nodePubkey)) continue;
        if (!signed.has(id)) signed.set(id, new Set());
        signed.get(id).add(key);
      }
    } catch { /* it adds none */ }
  }));
  return Math.max(0, ...[...signed.values()].map((x) => x.size));
}

/**
 * `nodes` the committee's bases; `finalTick` the run's last tick (the client's own count); `mirror` an optional base. Answers
 * { safe, holders: [base], hash, ticks, mirrored, why }.
 */
// `finalMark` (kanban #6074): { seats() } the receipts the run's own client counts by now, or { tick, keys, verify } for a tab without it - then the run is safe only
// once `need` seats have receipted its final mark too. Every seat may hold every tick and the run still end at an earlier mark, as FAILED: a seat signs a run
// only up to the last mark five of them receipted. Answered in `marked`; not given, the ticks alone decide, as before.
// `keys` and `verify` (kanban #4304): the round's committee keys and BIP-340 - given, URLs of one host count as one holder unless each proves its own key
export async function secureTranscript({ roundId, entryId, nodes, finalTick, mirror = null, fetcher = fetch, need = NODES_HOLDING, waitMs = NODE_WAIT_MS, keys = null, verify = null, finalMark = null } = {}) {
  const q = `round=${toHex(roundId)}&entry=${toHex(entryId)}`;
  const said = [];
  // kanban #1508, #1687: every request this function makes - each node's GET /transcript and the mirror's POST - races one timer for
  // its answer; the abort also ends a fetcher that honours the signal. Kept inside the function: the page runs this function out of
  // the bundle, and the #1687 check runs exactly that text.
  // kanban #1868: the timer covers time to the answer only. Which transcript a node holds is in its answer's headers (x-transcript-hash,
  // x-ticks - the same headers the count always rested on), so the count reads no body at all and drops each one at once: before, one
  // 8 s timer ran over all seven ~117 KB bodies arriving together on one link, and below ~0.8 Mbit/s every honest seat was cut off as
  // "no answer" on every try, a run all seven hold reported not held. Bytes are read only for the mirror, one holder at a time, bounded
  // by a stall (no byte for waitMs) and a total of 8 x waitMs, so a seat that dribbles cannot hold "safe" either.
  const bounded = async (url, init) => {
    const ac = new AbortController();
    let timer;
    const late = new Promise((_, no) => { timer = setTimeout(() => { ac.abort(); no(new Error(`no answer in ${waitMs} ms`)); }, waitMs); });
    try { return { r: await Promise.race([late, fetcher(url, { ...init, signal: ac.signal })]), ac }; }
    catch (e) { ac.abort(); throw e; }
    finally { clearTimeout(timer); }
  };
  const readBytes = async (r, ac, max = Infinity) => {
    let stall, total, cut;
    const stop = new Promise((_, no) => { cut = (why) => { ac.abort(); no(new Error(why)); }; });
    const poke = () => { clearTimeout(stall); stall = setTimeout(() => cut(`body stalled for ${waitMs} ms`), waitMs); };
    poke();
    total = setTimeout(() => cut(`body not read in ${8 * waitMs} ms`), 8 * waitMs);
    const read = (async () => {
      const reader = r.body && typeof r.body.getReader === 'function' ? r.body.getReader() : null;
      if (!reader) return new Uint8Array(await r.arrayBuffer());
      const parts = []; let n = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        poke(); parts.push(value); n += value.length;
        if (n > max) cut(`more than ${max} bytes`);
      }
      const out = new Uint8Array(n); let at = 0;
      for (const p of parts) { out.set(p, at); at += p.length; }
      return out;
    })();
    try { return await Promise.race([stop, read]); }
    finally { clearTimeout(stall); clearTimeout(total); }
  };
  // a body the count does not need is cancelled, not aborted: an abort after the answer would also reject a body nobody reads
  const drop = (r) => { try { const c = r && r.body && typeof r.body.cancel === 'function' ? r.body.cancel() : null; if (c && c.catch) c.catch(() => {}); } catch { /* nothing to drop */ } };
  const getFrom = (base) => bounded(`${String(base).replace(/\/+$/, '')}/transcript?${q}`, {});
  // HOLDERS ARE SEATS, NOT SPELLINGS (kanban #4304, audit q93-seat-client-1; the #3350/#3574/#3753 step this door missed): one box listed as
  // evil.test, evil.test/, EVIL.test, evil.test/a and evil.test/b answered the unsigned x-ticks / x-transcript-hash on each and counted five
  // holders - "your run is safe", the player closed the tab before the honest seats held the tail. Each source once (origin + first path
  // segment); with the committee's keys, one host's URLs are one holder unless each proves its own key (seat-identity.js seatsOf)
  // (inline, not seat-identity.js distinctSources: the shipped bundles' copy of this function is checked on its own, v1-refute-16)
  const sourceOf = (u) => { try { const x = new URL(String(u)); return `${x.protocol}//${x.host}/${x.pathname.split('/').filter(Boolean)[0] || ''}`; } catch { return String(u).replace(/\/+$/, ''); } };
  const sources = [], seenSource = new Set();
  for (const u of nodes || []) { const k = sourceOf(u); if (!seenSource.has(k)) { seenSource.add(k); sources.push(u); } }
  let seatOf = new Map(sources.map((u) => [u, u]));
  if (Array.isArray(keys) && keys.length && typeof verify === 'function') {
    try { seatOf = new Map(); for (const g of await seatsOf(sources, { keys, verify, fetcher, ms: waitMs })) for (const u of g.urls) seatOf.set(u, g.id); }
    catch { seatOf = new Map(sources.map((u) => [u, u])); }
  }
  const held = await Promise.all(sources.filter((u) => seatOf.has(u)).map(async (base) => {
    try {
      const { r } = await getFrom(base);
      drop(r);   // kanban #1868: the count needs the headers only; the body is not downloaded
      if (!r.ok) { said.push(`${base}: ${r.status}`); return null; }
      const ticks = Number(r.headers.get('x-ticks')), hash = String(r.headers.get('x-transcript-hash') || '').toLowerCase();
      return { base, ticks, hash };
    } catch (e) { said.push(`${base}: ${e.message}`); return null; }
  }));
  const groups = new Map();
  for (const h of held) {
    if (!h || !/^[0-9a-f]{64}$/.test(h.hash)) continue;
    if (!(h.ticks >= finalTick)) { said.push(`${h.base}: holds ${h.ticks} of ${finalTick} ticks`); continue; }
    if (!groups.has(h.hash)) groups.set(h.hash, []);
    groups.get(h.hash).push(h);
  }
  // one holder per seat: a seat's first URL that holds the run stands for it
  for (const [h, list] of groups) { const one = new Set(); groups.set(h, list.filter((x) => { const s = seatOf.get(x.base) || x.base; if (one.has(s)) return false; one.add(s); return true; })); }
  const best = [...groups.values()].sort((a, b) => b.length - a.length)[0] || [];
  if (best.length < need)
    return { safe: false, need, holders: best.map((h) => h.base), hash: best[0] ? best[0].hash : null, ticks: best[0] ? best[0].ticks : null, mirrored: false,
      why: `${best.length} of the ${need} committee nodes the run needs hold its whole transcript (${said.join('; ') || 'no answer'})` };
  let marked = null;
  if (finalMark) {
    marked = typeof finalMark.seats === 'function' ? finalMark.seats() : await finalMarkSigners({ roundId, entryId, bases: best.map((h) => h.base), tick: finalMark.tick, keys: finalMark.keys, verify: finalMark.verify,
      read: async (url) => { const { r, ac } = await bounded(url, {}); if (!r.ok) { drop(r); throw new Error(String(r.status)); } return readBytes(r, ac, FINAL_MARK_BYTES_MAX); } });
    if (marked < need) return { safe: false, need, marked, holders: best.map((h) => h.base), hash: best[0].hash, ticks: best[0].ticks, mirrored: false,
      why: `${marked} of the ${need} committee nodes the run needs have receipted its final mark` };
  }
  let mirrored = false, mirrorWhy = null;
  if (mirror) {
    // kanban #1868: one holder's bytes at a time (the link is not split seven ways), checked against the agreed hash before the POST
    let copy = null;
    for (const h of best) {
      try {
        const { r, ac } = await getFrom(h.base);
        if (!r.ok) { drop(r); continue; }
        const bytes = await readBytes(r, ac);
        { const d = decodeTranscript(bytes);   // kanban #4321: a version-40 run's agreed hash is over the marks' bodies (transcriptHashFor at 40), either rule matches only its own bytes
          if (toHex(transcriptHash(d)) === h.hash || toHex(transcriptHashFor(d, 40)) === h.hash) { copy = { ...h, bytes }; break; } }
      } catch { /* the next holder */ }
    }
    if (!copy) mirrorWhy = 'no node\'s bytes hash to the transcript the nodes agree on';
    else {
      try {
        // kanban #1687: a mirror that takes the POST and never answers no longer holds "safe" once the nodes agree
        const { r } = await bounded(`${String(mirror).replace(/\/+$/, '')}/transcript?${q}`, { method: 'POST', body: copy.bytes });
        drop(r);
        mirrored = r.ok; if (!r.ok) mirrorWhy = `the mirror answered ${r.status}`;
      } catch (e) { mirrorWhy = e.message; }
    }
  }
  return { safe: true, need, ...(marked === null ? {} : { marked }), holders: best.map((h) => h.base), hash: best[0].hash, ticks: best[0].ticks, mirrored,
    why: `${best.length} committee nodes hold the whole transcript${mirror ? (mirrored ? ', and the mirror took it' : ` (mirror: ${mirrorWhy})`) : ''}` };
}
