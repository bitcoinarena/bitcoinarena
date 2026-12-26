// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HEALTH WATCHER'S GATEWAY CLAIMS (kanban #6969: a claim renewed without its Lightning-key proof ended as success and nobody was told).
// Once an hour each seated gateway claim is read at its seat, GET <seat>/gateway-claim?federation=<id>, and checked as the seats check it:
//   claim-none:<fed>:<seat>     the seat serves no claim for that federation
//   claim-bad:<fed>:<seat>      the claim does not stand (signature, node or federation)
//   claim-proof:<fed>:<seat>    no Lightning-key proof by the claim's Lightning key: from protocol 42 such a claim is not seated
//   claim-low:<fed>:<seat>      its gateway holds less e-cash in the federation than a seat needs
//   claim-old:<fed>:<seat>      not signed again for 30 minutes: the renewal job fails (it keeps the last proved claim) or does not run
//   claim-unread:<fed>:<seat>   the seat does not answer: UNKNOWN, and its open alerts stay open
// A finding is said once a second read, on the next pass, shows it too. Read only.
//
//   HW_CLAIMS='<federation name>,<federation id>,<seat label>=<seat url>[,...];...'   empty: the check is off
//   HW_CLAIMS_EVERY_MIN=60   HW_CLAIMS_MIN_SAT=50000 (testnet4's least peg-in)   HW_CLAIMS_MAX_AGE_MIN=30

import { secp256k1, schnorr } from '@noble/curves/secp256k1.js';
import { checkGatewayClaim, checkGatewayLnProof } from '../../arena-protocol/src/gateway-claim.js';
import { GATEWAY_MINIMUMS } from '../../arena-protocol/src/gateway-seats.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
// THE TAG SWITCH'S NETWORK (kanban #5012): this watcher reads testnet4's seats (its least peg-in below is testnet4's)
setTagNetwork('testnet4');

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const recover = (sig, bit, digest) => secp256k1.recoverPublicKey(Uint8Array.from([bit, ...sig]), digest, { prehash: false });

export function claimsConfig(env = process.env) {
  const n = (k, d) => (env[k] != null && env[k] !== '' ? Number(env[k]) : d);
  const seats = String(env.HW_CLAIMS || '').split(';').map((x) => x.trim()).filter(Boolean).flatMap((x) => {
    const [fed, id, ...doors] = x.split(',').map((y) => y.trim());
    if (!fed || !/^[0-9a-f]{64}$/.test(String(id))) return [];
    return doors.map((d) => { const at = d.indexOf('='); return { id: `${fed}:${d.slice(0, at)}`, fed, federationId: id, seat: d.slice(0, at), url: d.slice(at + 1).replace(/\/+$/, '') }; })
      .filter((s) => s.seat && /^https?:\/\//.test(s.url));
  });
  return { seats, everyMs: n('HW_CLAIMS_EVERY_MIN', 60) * 60000, minSats: n('HW_CLAIMS_MIN_SAT', Number(GATEWAY_MINIMUMS.testnet4.pegInSats)),
    maxAgeMs: n('HW_CLAIMS_MAX_AGE_MIN', 30) * 60000 };
}

// ---------------------------------------------------------------- THE READ
/** The seats asked: [{ ...seat, claim }], claim null where the seat serves none, or [{ ...seat, error }] where it does not answer. */
export function readClaims(fetchFn, seats, { timeoutMs = 20000 } = {}) {
  return Promise.all(seats.map(async (s) => {
    try {
      const r = await fetchFn(`${s.url}/gateway-claim?federation=${s.federationId}`, { signal: AbortSignal.timeout(timeoutMs) });
      if (r.status === 404) return { ...s, claim: null };
      if (r.status !== 200) return { ...s, error: `HTTP ${r.status}` };
      return { ...s, claim: await r.json() };
    } catch (e) { return { ...s, error: String(e.message || e).slice(0, 200) }; }
  }));
}

/** The seats due: never read, not answering last time, a finding not yet seen twice, or read an hour ago. */
export function claimsDue(c, kept = {}, nowMs) {
  return c.seats.filter((s) => { const k = kept[s.id]; return !k || k.error || k.again || nowMs - k.atMs >= c.everyMs; });
}

// ---------------------------------------------------------------- THE JUDGEMENT (pure)
const sat = (x) => Number(x).toLocaleString('en-US');

/** One seat's claim as read at `readMs` -> [{ kind, what }]; [] when it stands, is proved, funded and fresh. */
export function judgeClaim(seat, claim, readMs, c) {
  if (!claim) return [{ kind: 'none', what: 'the seat serves no gateway claim' }];
  const stands = checkGatewayClaim(claim, verify);
  if (!stands.ok || claim.federationId !== seat.federationId) return [{ kind: 'bad', what: `the gateway claim does not stand: ${stands.ok ? 'it names another federation' : stands.why}` }];
  const found = [], proof = checkGatewayLnProof(claim, recover);
  if (!proof.ok) found.push({ kind: 'proof', what: `${proof.why} (from protocol 42 it is not seated)` });
  if (!(Number(claim.pegInSats) >= c.minSats)) found.push({ kind: 'low', what: `the gateway holds ${sat(claim.pegInSats)} sat of e-cash there, a seat needs ${sat(c.minSats)}` });
  const age = readMs - Number(claim.atMs);
  if (!(age <= c.maxAgeMs)) found.push({ kind: 'old', what: `the claim was not signed again for ${Math.floor(age / 60000)} min: its renewal job fails or does not run` });
  return found;
}

/**
 * The problems. `readings` are the seats read this pass; the others are judged by their last reading, kept in `st` - its age by the time
 * it was read, so a claim does not grow old between two reads. A finding alerts once `confirm` reads in a row show it. A seat that does
 * not answer: its old alerts are held, not repeated, not resolved.
 */
export function assessClaims(readings, c, problems, streak, st, nowMs, confirm) {
  if (!c.seats.length) return;
  st.gwClaims = st.gwClaims || {};
  for (const r of readings || []) {
    const prev = st.gwClaims[r.id];
    if (r.error) { st.gwClaims[r.id] = { ...prev, error: r.error, again: false }; continue; }
    const found = judgeClaim(r, r.claim, nowMs, c).map((f) => ({ ...f, n: (prev?.found?.find((p) => p.kind === f.kind)?.n || 0) + 1 }));
    st.gwClaims[r.id] = { atMs: nowMs, found, again: found.some((f) => f.n < confirm) };
  }
  for (const s of c.seats) {
    const k = st.gwClaims[s.id];
    if (!k) continue;
    const name = `federation ${s.fed}, ${s.seat}`;
    const add = (kind, title, alert, lines = []) => problems.push({ key: `claim-${kind}:${s.id}`, ticket: '6969', title, lines, alert,
      tried: ['nothing (read-only)'], needs: 'the claim job and the gateway checked, see #6969' });
    if (k.error) {
      const count = streak(`claim-unread:${s.id}`, true);
      add('unread', `${name}: gateway claim UNKNOWN, the seat does not answer`, count >= confirm, [k.error]);
    }
    for (const f of k.found || []) add(f.kind, `${name}: ${f.what}`, !k.error && f.n >= confirm);
  }
}

/** The plain log line of the seats read this pass. */
export function claimsLine(readings, c) {
  if (!readings || !readings.length) return null;
  return readings.map((r) => {
    if (r.error) return `${r.fed} ${r.seat} UNKNOWN`;
    const found = judgeClaim(r, r.claim, r.readMs ?? Date.now(), c);
    return `${r.fed} ${r.seat} ${found.length ? found.map((f) => f.kind).join('+') : 'ok'}${r.claim ? ` ${sat(r.claim.pegInSats)} sat` : ''}`;
  }).join('; ');
}
