// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A NODE READS FOR A MARKET (kanban #920, docs/MARKET-CREATOR.md). A market names an address and every node reads it, so an address is an attack on the node:
// public hosts only, checked on the address the connection really uses (the lookup below answers it, so a name cannot turn private between the check and the
// connect), no redirects, no cookies, a small answer, a short time.
import { lookup as dnsLookup } from 'node:dns';
import https from 'node:https';
import { checkMarketCode, marketHostProblem, marketUrlProblem, privateAddress } from '../../arena-protocol/src/market-check.js';
import { runMarketCode } from './market-sandbox.js';

export const READ_MAX_BYTES = 1 << 20, READ_MS = 10000, SOCKET_MS = 30000, SOCKET_MESSAGES = 1000, READS_MAX = 3, INIT_STEPS = 4;

/** A lookup that refuses any answer that is not public: handed to the connection itself. */
export function publicLookup(host, options, done) {
  dnsLookup(host, { ...options, all: true }, (e, list) => {
    if (e) return done(e);
    const bad = list.find((x) => privateAddress(x.address));
    if (bad) return done(new Error('that host is not public'));
    if (options && options.all) return done(null, list);
    return done(null, list[0].address, list[0].family);
  });
}

/** One address read: the answer's text. */
export function readPage(url, { lookup = publicLookup, maxBytes = READ_MAX_BYTES, timeoutMs = READ_MS } = {}) {
  return new Promise((done, fail) => {
    const bad = marketUrlProblem(url); if (bad) { fail(new Error(bad)); return; }
    const q = https.get(url, { lookup, headers: { 'user-agent': 'bitcoin-arena-node', accept: '*/*' }, timeout: timeoutMs, agent: false }, (r) => {
      if (r.statusCode !== 200) { r.destroy(); fail(new Error(`answered ${r.statusCode}`)); return; }
      let size = 0; const parts = [];
      r.on('data', (x) => { size += x.length; if (size > maxBytes) { r.destroy(); fail(new Error('the answer is over 1 MB')); return; } parts.push(x); });
      r.on('end', () => done(Buffer.concat(parts).toString('utf8')));
      r.on('error', fail);
    });
    q.on('timeout', () => q.destroy(new Error('no answer in time')));
    q.on('error', fail);
    setTimeout(() => q.destroy(new Error('no answer in time')), timeoutMs).unref();
  });
}

const parsed = (text) => { try { return JSON.parse(text); } catch { return text; } };

/** ONE STEP OF A SOCKET'S INIT CODE (kanban #921): on connecting, and then on each message of its first few, what to send. Checked here each time and run in the market sandbox.
 *  `init(message, step)` answers a text, a list of them, or null. */
export async function socketStart(code, message, step, { parse = null, run = runMarketCode } = {}) {
  const check = checkMarketCode(code, parse || (await import('acorn')).parse, 'init');
  if (!check.ok) return { ok: false, why: check.problems[0].why };
  const got = await run({ code: `${code}\nfunction decide(reads) { return init(reads.message, reads.step); }`, reads: { message, step }, market: null });
  if (!got.ok) return got;
  const send = got.out === null ? [] : Array.isArray(got.out) ? got.out : [got.out];
  return send.every((x) => typeof x === 'string') ? { ok: true, send } : { ok: false, why: 'init answers text, a list of them, or null' };
}

/** A socket read for a moment: its messages. The address is checked first; the runtime's WebSocket takes no lookup of ours. */
export function readSocket(r, { most = SOCKET_MESSAGES, waitMs = SOCKET_MS, WS = globalThis.WebSocket, lookup = publicLookup } = {}) {
  return new Promise((done, fail) => {
    const bad = marketUrlProblem(r.url, true); if (bad) { fail(new Error(bad)); return; }
    // kanban #7231: a socket's address carries no fragment; and whatever is thrown below is this read's own refusal
    if (String(r.url).includes('#')) { fail(new Error('A socket address takes no fragment')); return; }
    lookup(new URL(r.url).hostname, {}, (e) => {
      if (e) { fail(e); return; }
      let ws = null, t = null;
      const refuse = (err) => { clearTimeout(t); try { ws?.close(); } catch { /* closed */ } fail(err); };
      try {
        const got = []; ws = new WS(r.url);
        const end = () => { clearTimeout(t); try { ws.close(); } catch { /* closed */ } done(got); };
        t = setTimeout(end, waitMs);
        let steps = 0;
        const start = async (message) => {
          if (!r.init || steps > INIT_STEPS) return;
          const said = await socketStart(r.init, message, steps++);
          if (!said.ok) { refuse(new Error(`its init code: ${said.why}`)); return; }
          for (const x of said.send) ws.send(x);
        };
        ws.onopen = () => { try { if (r.subscribe) ws.send(String(r.subscribe)); } catch (err) { refuse(err); return; } start(null).catch(refuse); };
        ws.onmessage = (m) => { try { const one = parsed(String(m.data)); got.push(one); if (got.length >= most) end(); else start(one).catch(refuse); } catch (err) { refuse(err); } };
        ws.onerror = () => { clearTimeout(t); fail(new Error('the socket refused')); };
        // kanban #4734: a socket the far end closed ends its read with what it got - never held open for the whole SOCKET_MS
        ws.onclose = () => end();
      } catch (err) { refuse(err); }
    });
  });
}

/** Every read of a market: { reads: { id: value } } or { why }. */
export async function readMarketSources(list, options = {}) {
  if (!Array.isArray(list) || list.length > READS_MAX) return { why: `At most ${READS_MAX} reads` };
  const reads = {};
  for (const r of list) {
    if (!r || !/^[a-z][a-zA-Z0-9]*$/.test(String(r.id))) return { why: 'Name each read in letters' };
    const unlisted = marketHostProblem(r.url, options.hosts); if (unlisted && marketUrlProblem(r.url, r.kind === 'ws') === null) return { why: `${r.id}: ${unlisted}` };
    const init = r.kind === 'ws' ? r.init || (options.inits || {})[new URL(r.url).hostname] : null;
    try { reads[r.id] = r.kind === 'ws' ? await readSocket({ ...r, init }, options.socket) : parsed(await readPage(r.url, options.page)); } catch (e) { return { why: `${r.id}: ${e.message}` }; }
  }
  return { reads };
}
