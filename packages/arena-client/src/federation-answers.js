// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// DOES A FEDERATION ANSWER AT ALL (kanban #7016). A wallet read that has brought no slice yet is either silent or on a slow line: there the first slices take minutes. Its guardians are asked a
// light question to tell the two apart, and so are those of the player's own federation: over one full line neither answers in time. ANY answer counts, an error too. In doubt - no invite, no
// WebSocket, the question itself failing - the federation of the read counts as answered (the read then keeps its turn), and the player's own as not answered (it then measures nothing).
import { readInvite } from '../../arena-node/src/invite.js';
import { confirmedGuardians, wholeInvite } from './guardian-invites.js';
import { ASK_AFTER_MS } from './recovery-turn.js';

export const ANSWERS_WAIT_MS = 15000;   // over before the read would count as silent (ASK_AFTER_MS)
export const OWN_ANSWER_MS = 5000;      // the player's own federation measures the line only when it answers this fast
export const ASK_AGAIN_MS = 20000;
const ASK_SLEPT_MS = 5000;                  // a round that ends this much after its limit: the page slept through it

/** True as soon as n - floor((n - 1) / 3) of the n guardians `invite` names have answered; false when `waitMs` is over or too many have failed; `inDoubt` when no question can be put. */
export function federationAnswers(invite, { WebSocketCtor, waitMs = ANSWERS_WAIT_MS, inDoubt = true } = {}) {
  return new Promise((done) => {
    const sockets = [];
    let timer = null, over = false, answered = 0, failed = 0;
    const end = (a) => {
      if (over) return; over = true; clearTimeout(timer);
      for (const ws of sockets) { try { ws.close(); } catch { /* not open */ } }
      done(a);
    };
    try {
      // the guardians its verified records name (kanban #7975: one false invite with names of its own made a majority that never answers); without
      // them every guardian noted, as the join itself asks: an invite may name only one, and that one down (kanban #7016)
      const urls = confirmedGuardians(readInvite(invite).federationId)
        || [...new Map(readInvite(wholeInvite(invite) || invite).guardians.map((g) => [g.peer, String(g.url)])).values()];
      if (!urls.length || typeof WebSocketCtor !== 'function') { end(inDoubt); return; }
      const need = urls.length - Math.floor((urls.length - 1) / 3);
      timer = setTimeout(() => end(false), waitMs);
      for (const url of urls) {
        const ws = new WebSocketCtor(url);
        sockets.push(ws);
        let said = false;   // each guardian counts once
        const fail = () => { if (said) return; said = true; failed += 1; if (failed > urls.length - need) end(false); };
        ws.onerror = fail; ws.onclose = fail;
        ws.onopen = () => { try { ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'module_0_recovery_count', params: [{ auth: null, params: null }] })); } catch { fail(); } };
        ws.onmessage = (e) => {
          try {
            const m = JSON.parse(typeof e.data === 'string' ? e.data : new TextDecoder().decode(e.data));
            if (said || m.id !== 1 || (m.result === undefined && m.error === undefined)) return;
            said = true; answered += 1; if (answered >= need) end(true);
          } catch { /* not an answer */ }
        };
      }
    } catch { end(inDoubt); }
  });
}

/**
 * Asks about those of `running` that have brought no slice for ASK_AFTER_MS, and at the same moment, as the measure, the guardians of the player's own federation that waits (`first`, its
 * progress, or nothing). A read's progress gets `answers` only by a verdict, and keeps it: true - its guardians answered; false - they did not within ANSWERS_WAIT_MS although the player's own
 * answered within OWN_ANSWER_MS: otherwise it is the line or the device that is silent. A round the page slept through says nothing. No verdict: asked again, ASK_AGAIN_MS after that round ended.
 * To be called only while another read waits; `heard` is called after every round. Returns in how many ms the next question is due, Infinity when none is.
 */
export function askThoseSilent(running, first, silentSince, now, heard) {
  let left = Infinity;
  for (const r of running) {
    if (!first?.invite || r.answers !== undefined || r.gapMs !== undefined) continue;
    const due = Math.max(silentSince(r) + ASK_AFTER_MS, (r.askedMs ?? -Infinity) + ASK_AGAIN_MS) - now;   // askedMs: when its last round ended, Infinity while one is out
    if (due > 0) { left = Math.min(left, due); continue; }
    r.askedMs = Infinity;
    askBoth(r, first.invite).then(heard);
  }
  return left;
}

async function askBoth(r, ownInvite) {
  const from = Date.now(), WebSocketCtor = globalThis.WebSocket;
  const [other, own] = await Promise.all([
    federationAnswers(r.invite, { WebSocketCtor }),
    federationAnswers(ownInvite, { WebSocketCtor, waitMs: OWN_ANSWER_MS, inDoubt: false }).then((a) => a && Date.now() - from <= OWN_ANSWER_MS),   // by the clock: a timer may be late
  ]);
  r.askedMs = Date.now();
  if (r.askedMs - from > ANSWERS_WAIT_MS + ASK_SLEPT_MS) return;
  if (other) r.answers = true; else if (own) r.answers = false;
}
