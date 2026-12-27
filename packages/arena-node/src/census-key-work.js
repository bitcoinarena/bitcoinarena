// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HEAVY HALF OF A CENSUS KEY RUN, OFF THE SEAT'S THREAD (kanban #972). Measured at 1000 nodes and 1024 drawn shares, one node's keygen is 130-143 s, nearly all of it the
// batched check, and a deal is 4 s. On the seat's thread either would stop every round it serves, so all of it runs in a worker, one job at a time. A job is a function of
// what it is handed, so a restart simply runs it again. `censusKeyWork` is the job itself, and a test can call it without a worker.
import { isMainThread, parentPort, workerData, Worker } from 'node:worker_threads';
import { randomBytes } from 'node:crypto';
import { CensusDkg } from './dkg.js';
import { feldmanGroup } from './curve.js';
import { encodeCensusComplaint } from '../../arena-protocol/src/census-dkg.js';
import { encodeCensusKeyRecord } from '../../arena-protocol/src/census-key.js';
import { lagrangeOf } from '../../arena-protocol/src/census-dkg.js';
import { signNodeShare340 } from '../../arena-protocol/src/frost-bip340.js';

const random = (n) => new Uint8Array(randomBytes(n));

/**
 * `job`: { kind, key, secret, run, part, deals, statements }. `deals` is the plain bytes of the deals to read, dropped ones left out by the caller. `part` is a reshare dealer's part of the key.
 *   deal     this node's one deal
 *   check    answers each bad deal's complaint and every dealer it refuses
 *   sign     this node's signature on the record of the deals handed in
 *   finish   this node's shares, once `statements` show the threshold on the record of those deals
 *   frostShare  one node's part of a signature (census-sign.js): { id, held, groupPublicKey, nonces, message, commitments }, each commitment with its node's xs. A lambda over 683 shares is half a million products
 */
export async function censusKeyWork(job) {
  if (job.kind === 'frostShare') {
    // THE COEFFICIENTS ARE OVER THE x THE LIST BINDS (kanban #1155): each commitment carries its node's xs and they are hashed with the nonces, so the set is the one R was made over
    const { id, held, groupPublicKey, nonces, message, commitments } = job;
    if (!commitments.every((c) => Array.isArray(c.xs))) return { ok: false, why: 'that commitment list does not name every signer\'s shares' };
    return { ok: true, z: signNodeShare340({ id, held, lambda: lagrangeOf(commitments.flatMap((c) => c.xs), [...held.keys()]), groupPublicKey, nonces, message, commitments, curve: feldmanGroup }) };
  }
  const { kind, key, secret, run, part = null, deals = [], statements = [] } = job;
  const dkg = new CensusDkg({ key, secret, run, part, curve: feldmanGroup, random });
  if (kind === 'deal') return dkg.deal();
  const refused = [];
  for (const bytes of deals) {
    const took = await dkg.accept(bytes);
    if (!took.ok) refused.push({ dealer: took.from || null, why: took.why });
  }
  if (kind === 'check') {
    const seen = dkg.check();
    return { ok: true, complaints: seen.complaints.map(encodeCensusComplaint), bad: [...dkg.bad.keys()], refused, ...(run.reshare && !seen.ok && seen.why ? { why: seen.why } : {}) };
  }
  if (kind === 'sign') {
    if (run.reshare) { const whole = dkg.reshareHolds(); if (!whole.ok) return whole; }
    const said = dkg.statement();
    if (!said) return { ok: false, why: 'this node holds no deal to sign a record of' };
    return { ok: true, ...said, record: encodeCensusKeyRecord(dkg.record()), set: [...dkg.deals.keys()] };
  }
  if (kind === 'finish') {
    const done = dkg.finish(statements);
    if (!done.ok) return { ok: false, why: done.why, have: done.have };
    return { ok: true, publicKey: done.groupPublicKey.subarray(1), negated: done.negated, shares: done.shares, commitments: done.commitments,
      record: encodeCensusKeyRecord(done.record), recordId: done.recordId };
  }
  return { ok: false, why: `no such job: ${kind}` };
}

/** The longest one job may take: 130-143 s are measured for the largest (above). Past it the worker is ended and the job fails. */
export const CENSUS_KEY_JOB_MS = 30 * 60000;

/**
 * One job in one worker, which ends with it. A worker that throws, ends without an answer or gives none within `limitMs` fails the job (kanban #6961):
 * a run's pass waits on it, and one left waiting kept every later pass out until the seat started again. `script`: a test's own worker.
 */
export function censusKeyInWorker(job, { script = new URL(import.meta.url), limitMs = CENSUS_KEY_JOB_MS } = {}) {
  return new Promise((resolve, reject) => {
    const w = new Worker(script, { workerData: { arenaCensusKeyWork: true, job } });
    const timer = setTimeout(() => { reject(new Error(`the census key worker gave no answer in ${limitMs / 1000} s`)); w.terminate(); }, limitMs);
    const failed = (e) => { clearTimeout(timer); reject(e); };   // after an answer this changes nothing: the promise is settled
    w.once('message', (m) => { clearTimeout(timer); resolve(m); w.terminate(); });
    w.once('error', failed);
    w.once('exit', (code) => failed(new Error(`the census key worker ended with ${code} before answering`)));
  });
}

if (!isMainThread && workerData && workerData.arenaCensusKeyWork) {
  censusKeyWork(workerData.job).then((m) => parentPort.postMessage(m), (e) => parentPort.postMessage({ ok: false, why: e.message }));
}

