// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// EACH RUN IS POSTED AS SOON AS IT IS AGREED (kanban #7802). From the auditors' protocol a seat counts only the postings it held by the
// round's window open + 120 s (finality.js transcriptPostBy), and the close asks for agreement only after every replay, then posts one run
// after another: one slow run held back all of them. This loop, one per closed round, posts each run this seat signed once it is agreed and
// takes the peers' postings of it until the threshold is held or the deadline is past. It settles nothing and signs no result: it calls only
// `publish` (which refuses a run that is not agreed) and `gather`.
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { transcriptPostBy } from './finality.js';

/**
 * Returns `start(roundIdBytes)`: the round's loop, or the one already running. `skip(roundIdBytes, contract)` names a round with no
 * replayed runs; the waits between passes stand in `timers`, which the daemon's close() clears.
 */
export function postAsAgreed({ round, verifier, stopped, skip = () => false, timers = new Set(), everyMs = 2000, atOnce = 4 }) {
  const running = new Map();
  const wait = () => new Promise((go) => {
    const t = setTimeout(() => { timers.delete(t); go(); }, everyMs);
    timers.add(t);
  });

  async function loop(roundIdBytes) {
    const row = round.get(roundIdBytes);
    if (!row) return;
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    if (skip(roundIdBytes, contract)) return;
    const postBy = transcriptPostBy(contract, windowsOf(contract));
    const over = () => stopped() || BigInt(round.now()) > postBy;
    const done = new Set();
    const said = new Set();
    const say = (line) => { if (!said.has(line)) { said.add(line); console.log(line); } };

    /** One run: posted if it is agreed; asked for first where it is not. `silent`: the peers that gave no answer in this pass. */
    const one = async (entryId, silent) => {
      const key = toHex(entryId);
      try {
        // not signed here yet: the watch's retry may sign it, so it is looked at again
        if (!round.hasResult(roundIdBytes, entryId, round.pubkey)) return;
        if (round.noQuorum(entryId) || round.entryVoid(entryId)) { done.add(key); return; }
        let posted = await verifier.publish(roundIdBytes, entryId, { silent });
        if (stopped()) return;
        // an answer that names no entry is publish's refusal before it did anything: no run is agreed here yet
        if (!posted.ok && !posted.entryId) {
          const gathered = await verifier.gather(roundIdBytes, entryId, { silent });
          if (stopped() || !(gathered && gathered.ok && gathered.final)) return;
          posted = await verifier.publish(roundIdBytes, entryId, { silent });
          if (stopped()) return;
        }
        for (const r of posted.refused || []) say(`[publish] ${key.slice(0, 16)} ${r}`);
        if (posted.ok) done.add(key);
      } catch (e) {
        if (!stopped()) say(`[publish] ${key.slice(0, 16)} ${e.message}`);
      }
    };

    while (!over()) {
      const open = round.entriesOf(roundIdBytes).filter(({ entryId }) => !done.has(toHex(entryId)));
      if (!open.length) return;
      let next = 0;
      // A NODE THAT TAKES THE CONNECTION AND NEVER ANSWERS costs the peer wait once a pass, not twice a run: the next pass asks it again
      const silent = new Set();
      await Promise.all(Array.from({ length: Math.min(atOnce, open.length) }, async () => {
        while (next < open.length) {
          const { entryId } = open[next++];
          await new Promise((go) => setImmediate(go));
          if (over()) return;
          await one(entryId, silent);
        }
      }));
      if (over() || open.every(({ entryId }) => done.has(toHex(entryId)))) return;
      await wait();
    }
  }

  return function start(roundIdBytes) {
    const key = toHex(roundIdBytes);
    const on = running.get(key);
    if (on) return on;
    const p = loop(roundIdBytes).finally(() => running.delete(key));
    running.set(key, p);
    return p;
  };
}
