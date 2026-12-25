// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A READ THAT SURVIVES A DEAD KEPT-ALIVE SOCKET (M3.3-27).
//
// Measured on the regtest rehearsal: after the event loop was held past the
// server's keep-alive (5 s by Node's default) - a replay does that - the next
// read went out on a pooled socket the server had already closed, and failed
// `fetch failed: ECONNRESET` in a few ms. The provider was counted as having
// given no chain, and `Client.at` refused. Asked again, the same read succeeds:
// measured 5 of 5 on the second attempt.
//
// So a READ is asked once more, and only when the failure is the connection's
// own - a reset, a broken pipe, the other side closed - never an HTTP answer
// and never a refused connection (a server that is down is down; asking twice
// is waiting twice). A write is never asked twice: posting a round, an entry or
// a handout again is a second act, whatever the door would make of it. A
// browser's fetch does this retry by itself, which is why the page never met
// the flake; Node's does not.
const CONNECTION_LOST = new Set(['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET']);

/** Did this fetch fail because the connection it rode was already gone? */
export const connectionLost = (e) => !!(e && e.cause && CONNECTION_LOST.has(e.cause.code));

// AND A READ THAT NEVER ENDS ENDS (measured 2026-10-27: two market bots stood still for 7 min, each on one census read of a
// loaded seat that took the connection and never answered): a read with no signal of its own gives up after READ_MS
export const READ_MS = 30000;

/** `fetcher(url, opts)`, asked once more if a read lost its connection. */
export async function readWithOneRetry(fetcher, url, opts) {
  if (!(opts && opts.signal)) opts = { ...(opts || {}), signal: AbortSignal.timeout(READ_MS) };
  try {
    return await fetcher(url, opts);
  } catch (e) {
    const method = String((opts && opts.method) || 'GET').toUpperCase();
    if (method !== 'GET' || !connectionLost(e) || (opts && opts.signal && opts.signal.aborted)) throw e;
    return fetcher(url, opts);
  }
}

// A SEAT THAT HANGS COSTS A SECOND, NOT ITS WHOLE LIMIT: for an answer that proves itself (a contract that hashes to the round's id), whichever
// seat hands it over. Asked one after another, one silent seat at the head of the list held an opened round for READ_MS.
export const NEXT_SEAT_MS = 1000;
const RE_ASKS = 3;   // seats asked again at the same time: a browser opens six connections to the seats' host, and hanging seats would hold them all
/** Did the seat say nothing at all: its read ran into a limit (the caller's own too), or the link failed? An answer that is too long is one. */
const unanswered = (e, signal) => signal.aborted || (e?.silent === true && !e.tooLong) || e instanceof TypeError || e?.name === 'TimeoutError' || e?.name === 'AbortError';
/**
 * The first answer of `ask(node, signal)` that does not throw. The seats are asked in their order: the next when one has failed, or has said
 * nothing for NEXT_SEAT_MS and goes on being waited for. The answer ends the other reads; null when no seat gives one.
 * A LINK THAT DROPS LOSES EVERY READ UNDER WAY: asked one after another, the seats at the end of the list were asked after it was back. So seats that
 * said nothing are asked again, one each NEXT_SEAT_MS, none sent later than all the first reads would have taken one after another.
 */
export function firstAnswer(nodes, ask) {
  return new Promise((resolve) => {
    const reads = new Set(), left = [...nodes], lost = [], start = performance.now();
    let firsts = nodes.length, inTurnMs = 0, over = false, waiting;
    const end = (answer) => {
      over = true;
      clearTimeout(waiting);
      for (const read of reads) { clearTimeout(read.limit); read.abort(); }
      resolve(answer);
    };
    const again = () => lost.length > 0 && (firsts > 0 || performance.now() - start < inTurnMs);
    const send = (node, first) => {
      const read = new AbortController(), sent = performance.now();
      read.limit = setTimeout(() => read.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), READ_MS);
      reads.add(read);
      const ended = () => { clearTimeout(read.limit); reads.delete(read); };
      ask(node, read.signal).then((answer) => { ended(); if (!over) end(answer); }, (e) => {
        ended();
        if (over) return;
        if (unanswered(e, read.signal)) lost.push(node);
        const tookMs = performance.now() - sent;
        if (first) { firsts -= 1; inTurnMs += tookMs; }
        if (left.length || tookMs >= NEXT_SEAT_MS) next(); else if (!reads.size && !again()) end(null);
      });
    };
    const next = () => {
      clearTimeout(waiting);
      waiting = setTimeout(next, NEXT_SEAT_MS);
      if (left.length) send(left.shift(), true);
      else if (again()) { if (reads.size - firsts < RE_ASKS) send(lost.shift(), false); } else if (!reads.size) end(null);
    };
    if (left.length) next(); else end(null);
  });
}

// A SEAT'S ANSWER READ UP TO A BOUND (kanban #2740; moved here from committee.js for kanban #3848 so join.js can use it without a
// circular import): chunk by chunk, the stream cancelled past `max` (a Content-Length over it refused unread); over = that seat refused.
// `onBytes(n)`: told each chunk's length as it comes (kanban #5985).
export async function bytesUpTo(r, max, onBytes = null) {
  const said = Number(r.headers && typeof r.headers.get === 'function' ? r.headers.get('content-length') : NaN);
  if (Number.isFinite(said) && said > max) { try { await r.body?.cancel(); } catch { /* gone */ } throw new Error(`its answer is ${said} bytes, more than ${max}`); }
  const reader = r.body && typeof r.body.getReader === 'function' ? r.body.getReader() : null;
  if (!reader) { const b = new Uint8Array(await r.arrayBuffer()); if (b.length > max) throw new Error(`its answer is more than ${max} bytes`); return b; }
  const parts = []; let n = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.byteLength;
      if (onBytes) onBytes(value.byteLength);
      if (n > max) throw new Error(`its answer is more than ${max} bytes`);
      parts.push(value);
    }
  } catch (e) { try { await reader.cancel(); } catch { /* gone */ } throw e; }
  const all = new Uint8Array(n); let at = 0;
  for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return all;
}

/** A seat's JSON answer read up to `max` bytes (bytesUpTo, kanban #4125); a stand-in answer with no body stream nor bytes (tests) is read by its json(). */
export async function answerJsonUpTo(r, max) {
  const streams = r.body && typeof r.body.getReader === 'function';
  if (!streams && typeof r.arrayBuffer !== 'function' && typeof r.json === 'function') return r.json();
  return JSON.parse(new TextDecoder().decode(await bytesUpTo(r, max)));
}

// A SEAT'S WORD READ UP TO A BOUND (kanban #3946, gap in #3834 / #3833): a refusal reason or an acceptance line is a line - the page
// read it with r.text() whole, so one seat's gzip answer inflating to ~100 MB was held by the tab on every paid join and collect pass
// (seatPost's 4096-character cut came only after the whole body was read). Now the text is read chunk by chunk up to `max` bytes and
// the stream cancelled past it; what came before the cut is that seat's word, as the cut said before.
export const SEAT_TEXT_MAX = 4096;
export async function reasonUpTo(r, max = SEAT_TEXT_MAX) {
  const reader = r && r.body && typeof r.body.getReader === 'function' ? r.body.getReader() : null;
  if (!reader) return r && typeof r.text === 'function' ? String(await r.text()).slice(0, max) : '';   // a stand-in fetch with no body stream (tests)
  const parts = []; let n = 0;
  try {
    while (n < max) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value.byteLength > max - n ? value.subarray(0, max - n) : value);
      n += parts[parts.length - 1].byteLength;
    }
  } finally { try { await reader.cancel(); } catch { /* gone */ } }
  const all = new Uint8Array(n); let at = 0;
  for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return new TextDecoder().decode(all);
}

// A SEAT'S LINE READ UP TO A BOUND, OR NOT AT ALL (kanban #4017, follow-up of #3945 / #3946): a normal answer that is one line of text
// (a series template, a signed advertisement) was read with r.text() whole. Unlike a refusal's reason, a line cut short is not that
// seat's word: over `max` bytes the read is cancelled and this throws, so that seat counts as not answering (bytesUpTo, then decoded).
export async function lineUpTo(r, max) {
  if (!(r && r.body && typeof r.body.getReader === 'function') && r && typeof r.arrayBuffer !== 'function' && typeof r.text === 'function') {
    const t = String(await r.text());   // a stand-in fetch with only text() (tests)
    if (new TextEncoder().encode(t).byteLength > max) throw new Error(`its answer is more than ${max} bytes`);
    return t;
  }
  return new TextDecoder().decode(await bytesUpTo(r, max));
}
