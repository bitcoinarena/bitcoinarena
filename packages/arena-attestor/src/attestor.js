// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN ATTESTOR OF A PERIOD MARKET (spec §0A.7b.1). Every 10 s it reads its sources and keeps the median, in whole
// cents. At the end of each round's window - the period before the round's entry close (attested.js marketWindowOf) - it
// applies the market's rule (up-down.js upDownOutcome: Up when the 60 s average at the window's end is at or above the 60 s
// average at its start, a tie Up), and signs the attestation body {round, outcome, observed_at = the window's end}. Honest attestors that saw the same
// outcome sign THE SAME BYTES, so their signatures combine: a seat takes an attestation only with the market's threshold of
// its attestors' signatures on it (attestationStands), and its intake is unchanged. So each attestor serves its own
// signature (GET /attestation?round=), pulls the others', and once the threshold of signatures over one body is held, posts
// that attestation to every seat - with retry. No reading a minute before the window's start: it signs nothing for that window.
//
// THE VALUE MODE (feature 8, scalar markets, protocol 7): for a scalar market the attestor signs the VALUE it observed
// instead of an outcome - a ValueAttestation (arena-protocol scalar.js: its own type byte and tag, never an outcome's) of the
// 60 s average at the window's end in whole cents, the same END PRICE the Up/Down rule reads (up-down.js upDownPrices). Honest
// attestors whose readings agree to the cent sign the same bytes and combine exactly as outcomes do; attestors that saw
// different cents sign different bodies, and only a threshold over ONE value makes an attestation (two values standing at a
// seat void the round - attested.js). A value needs no price to beat: only a reading a minute before the window's end.
import { createPrivateKey, createPublicKey, sign as edSign, verify as edVerify } from 'node:crypto';
import { attestationBodyId, encodeAttestation } from '../../arena-protocol/src/attested.js';
import { upDownOutcome, upDownPrices, UP_DOWN_OUTCOMES, UP_DOWN_AVERAGE_MS } from '../../arena-protocol/src/up-down.js';
import { valueAttestationBodyId, encodeValueAttestation } from '../../arena-protocol/src/scalar.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { decodeManifest, gameIdOf, isScalar, developerSigned, RESULT_TYPE } from '../../arena-protocol/src/manifest.js';
import { decodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { seriesId as seriesIdOf, seriesRoundCheck } from '../../arena-protocol/src/series.js';
import { parseSeriesLine } from '../../arena-protocol/src/series-line.js';

const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');

/** An attestor key from a PKCS#8 DER (or a raw 32-byte Ed25519 seed): { key, pubkey }. */
export function attestorKey(bytes) {
  const der = bytes.length === 32 ? Buffer.concat([PKCS8_ED25519, Buffer.from(bytes)]) : Buffer.from(bytes);
  const key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('an attestor key is Ed25519');
  return { key, pubkey: new Uint8Array(createPublicKey(key).export({ type: 'spki', format: 'der' }).subarray(-32)) };
}

/**
 * WAS THE AVERAGE ENDING AT EACH OF `ends` READ (kanban #3049, audit attest r4-1-2; the drawn seat's rule, drawn-attestor.js windowRead,
 * #2461): upDownPrices takes each reading as in force until the next, so a daemon down over a window's end that restored its readings
 * from SAMPLES_FILE signed the end price from a reading minutes old - measured, a last reading 310 s before the end signed 'Up' at
 * 81,000.00 where the unread end was 79,000.00. A 60 s average counts only with a reading at most `gapMs` before its first moment, no
 * gap over `gapMs` inside it, and one at most `gapMs` before its last moment. `gapMs` is three readings (the daemon reads every 10 s).
 */
export const READ_GAP_MS = 30000n;
export function averagesRead(samples, ends, gapMs = READ_GAP_MS) {
  const at = (samples || []).map((x) => x && x.atMs).filter((t) => typeof t === 'bigint').sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const to of ends) {
    const from = to - UP_DOWN_AVERAGE_MS;
    const inForce = at.filter((t) => t <= from);
    let last = inForce.length ? inForce[inForce.length - 1] : null;
    if (last === null || from - last > gapMs) return false;
    for (const t of at.filter((y) => y > from && y < to)) { if (t - last > gapMs) return false; last = t; }
    if (to - last > gapMs) return false;
  }
  return true;
}

/**
 * THIS ATTESTOR'S WORD ON ONE WINDOW: `samples` [{ atMs, price }] (its medians), the round and its window. Answers
 * { ok, body, signature (hex), key (hex), priceToBeat, endPrice, label } or why it signs nothing.
 */
export function attestWindow({ samples, roundId, window, attestor, gapMs = READ_GAP_MS }) {
  const out = upDownOutcome(samples, { startMs: window.startMs, endMs: window.endMs });
  if (!out.ok) return { ok: false, why: out.why };
  if (!averagesRead(samples, [window.startMs, window.endMs], gapMs)) return { ok: false, why: 'this attestor did not read the window\'s start and end averages: it signs nothing for it' };
  const body = { roundId, outcome: out.outcome, observedAtMs: window.endMs };
  const signature = new Uint8Array(edSign(null, Buffer.from(attestationBodyId(body)), attestor.key));
  return { ok: true, body, signature: toHex(signature), key: toHex(attestor.pubkey), priceToBeat: out.priceToBeat, endPrice: out.endPrice, label: out.label };
}

/**
 * THIS ATTESTOR'S VALUE FOR ONE WINDOW (a scalar market): the 60 s average ending at the window's end, whole cents, signed as a
 * value attestation body {round, value, observed_at = the window's end}. Answers { ok, body, signature, key, value } or why not.
 */
export function attestValue({ samples, roundId, window, attestor, gapMs = READ_GAP_MS }) {
  // the end price alone: upDownPrices over the last millisecond of the window reads the 60 s average ending at its end
  const p = upDownPrices(samples, { startMs: window.endMs - 1n, endMs: window.endMs });
  if (!p.ok) return { ok: false, why: 'no reading a minute before the window\'s end: the value is not known' };
  if (!averagesRead(samples, [window.endMs], gapMs)) return { ok: false, why: 'this attestor did not read the average at the window\'s end: the value is not known here' };
  const body = { roundId, value: p.endPrice, observedAtMs: window.endMs };
  const signature = new Uint8Array(edSign(null, Buffer.from(valueAttestationBodyId(body)), attestor.key));
  return { ok: true, body, signature: toHex(signature), key: toHex(attestor.pubkey), value: p.endPrice, label: `${p.endPrice} cents` };
}
const isValueWord = (w) => typeof w.body.value === 'bigint';

/** An ed25519 signature over a body id, by a raw 32-byte key (the fixed attestors' scheme): true or false, never a throw. */
const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex');
export function verifyEd25519Word(signature, digest, key) {
  try { return edVerify(null, Buffer.from(digest), createPublicKey({ key: Buffer.concat([ED25519_SPKI, Buffer.from(key)]), format: 'der', type: 'spki' }), Buffer.from(signature)); }
  catch { return false; }
}

/**
 * THE SIGNATURES THAT COMBINE: of the words given (this attestor's and the others' - { body, key, signature }), the body the
 * most named attestors signed, and its attestation once it carries `threshold` of them - else null. Only keys the market
 * names count, each once.
 * ONLY A SIGNATURE THAT VERIFIES COUNTS, AND THE FIRST GOOD ONE OF A KEY STAYS (kanban #1487, feedback #009 by Hexbox Tools 2026-11-11): a peer's word
 * was taken unchecked and a later word replaced an earlier one of the same key, so one drawn seat answering /attestation-word with the honest body and a
 * junk signature - or with an honest seat's key on its junk - made every honest seat's combined attestation fail attestationStands (it refuses on the
 * first bad signature), and the round went VOID with 6 good signatures. `verify(signature, bodyId, key)` is the attestors' scheme: ed25519 by default
 * (the fixed attestors), BIP-340 for the drawn ones (the seat passes schnorr.verify). Pass the caller's own word first: it is never replaced.
 */
// THE ROUND'S OWN MARKET NAMES THE KEYS, NOT THE DAEMON'S FLAGS (kanban #2635, bypass of #1487): the fixed daemon attests every
// version of the market that names its key, but combined by its one --attestors list. A version that rotated an attestor out (v2
// names A, B, D; the flags still say A, B, C) let the dropped C serve a VALID word that A and B put into the attestation, and every
// seat's attestationStands refused the whole of it on C's key - each retry the same, the round VOID at its deadline. `manifest`
// (the decoded manifest of the version the round's contract names) now decides which keys count and the threshold; `attestors` /
// `threshold` stand only when no manifest is known. A drawn market's per-round set is passed as `attestors`, with no manifest.
// ONLY THE ROUND'S OWN WORDS (kanban #4517): a seat answered GET /attestation-word with an older round's public words, three signers against R's
// two, and R2's attestation won and was posted as R's - every seat refused it, R went VOID. `roundId` names the round (default: the caller's own
// word, words[0]); a word of any other round is left out.
export function combine(words, { attestors = [], threshold, manifest = null, verify = verifyEd25519Word, roundId = null }) {
  const ridOf = (x) => { try { return x === null || x === undefined ? null : (typeof x === 'string' ? x.toLowerCase() : toHex(x)); } catch { return null; } };
  const rid = roundId !== null ? ridOf(roundId) : (words && words[0] && words[0].body ? ridOf(words[0].body.roundId) : null);
  if (manifest && Array.isArray(manifest.attestors) && manifest.attestors.length && Number.isInteger(manifest.attestThreshold) && manifest.attestThreshold > 0) {
    // THE BACKUP SET COMBINES TOO, NEVER MIXED WITH THE FIRST (kanban #5384, #1328): the manifest's first set first; when it holds no
    // threshold and the manifest names a backup set, that set alone by its own threshold (attested.js attestationStands takes either set,
    // the backup one once it is open) - else a withholding first-set attestor left the backup set's signed round VOID at its deadline
    const first = combineBy(words, manifest.attestors, manifest.attestThreshold, verify, rid);
    if (first) return first;
    const b = manifest.backupAttestors;
    if (b && Array.isArray(b.attestors) && b.attestors.length && Number.isInteger(b.threshold) && b.threshold > 0) return combineBy(words, b.attestors, b.threshold, verify, rid);
    return null;
  }
  return combineBy(words, attestors, threshold, verify, rid);
}
function combineBy(words, attestors, threshold, verify, rid) {
  const ridOf = (x) => { try { return x === null || x === undefined ? null : (typeof x === 'string' ? x.toLowerCase() : toHex(x)); } catch { return null; } };
  const named = new Set(attestors.map((k) => (typeof k === 'string' ? k.toLowerCase() : toHex(k))));
  const byBody = new Map();
  for (const w of words) {
    if (!w || !w.body || !named.has(w.key)) continue;
    if (rid !== null && ridOf(w.body.roundId) !== rid) continue;
    // an outcome word and a value word never meet in one body: each is identified under its own tag
    let digest; try { digest = isValueWord(w) ? valueAttestationBodyId(w.body) : attestationBodyId(w.body); } catch { continue; }
    const id = isValueWord(w) ? `v${toHex(digest)}` : toHex(digest);
    let good = false;
    try { good = /^[0-9a-f]{128}$/.test(String(w.signature)) && verify(fromHex(w.signature), digest, fromHex(w.key)) === true; } catch { good = false; }
    if (!good) continue;
    if (!byBody.has(id)) byBody.set(id, { body: w.body, sigs: new Map() });
    const sigs = byBody.get(id).sigs;
    if (!sigs.has(w.key)) sigs.set(w.key, w.signature);
  }
  const best = [...byBody.values()].sort((a, b) => b.sigs.size - a.sigs.size)[0];
  if (!best || best.sigs.size < threshold) return null;
  const signatures = [...best.sigs].sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(0, Math.max(threshold, best.sigs.size))
    .map(([key, sig]) => ({ key: fromHex(key), signature: fromHex(sig) }));
  const bytes = typeof best.body.value === 'bigint' ? encodeValueAttestation({ ...best.body, signatures }) : encodeAttestation({ ...best.body, signatures });
  return { body: best.body, signers: best.sigs.size, bytes };
}

/** A word on the wire (JSON) and back. */
export const wordToJson = (w) => ({ body: { roundId: toHex(w.body.roundId), ...(isValueWord(w) ? { value: String(w.body.value) } : { outcome: w.body.outcome }), observedAtMs: String(w.body.observedAtMs) },
  key: w.key, signature: w.signature, priceToBeat: w.priceToBeat !== undefined ? String(w.priceToBeat) : null, endPrice: w.endPrice !== undefined ? String(w.endPrice) : null, label: w.label || null });
export function wordFromJson(j) {
  if (!j || !j.body || !/^[0-9a-f]{64}$/.test(String(j.body.roundId)) || !/^[0-9]{1,20}$/.test(String(j.body.observedAtMs))
      || !/^[0-9a-f]{64}$/.test(String(j.key)) || !/^[0-9a-f]{128}$/.test(String(j.signature))) return null;
  const at = { roundId: fromHex(j.body.roundId), observedAtMs: BigInt(j.body.observedAtMs) };
  // a value word (a scalar market's) or an outcome word - never both
  if (j.body.value !== undefined) {
    if (j.body.outcome !== undefined || !/^-?[0-9]{1,19}$/.test(String(j.body.value))) return null;
    return { body: { roundId: at.roundId, value: BigInt(j.body.value), observedAtMs: at.observedAtMs }, key: j.key, signature: j.signature };
  }
  if (!Number.isInteger(j.body.outcome)) return null;
  return { body: { roundId: at.roundId, outcome: j.body.outcome, observedAtMs: at.observedAtMs }, key: j.key, signature: j.signature };
}

/**
 * THE MARKETS THIS ATTESTOR SIGNS FOR (2026-10-20: "Prediction market outcomes and balance changes were working last week, so
 * something broke. Write tests to make sure it can never break again" - the units named their markets by a hand-kept --game-id
 * list, v1 and v2; versions 3 to 14 went live beside them, their rounds were never attested, and no order on them was ever decided
 * or paid): the ids given, and every market a seat hosts (its /games rows, { id, manifest hex }) of this game's name whose manifest
 * names this attestor's key - an attested outcome market for --mode outcome, a scalar one for --mode value - so a new version of
 * the market is attested from the first listing that carries it. A row whose id is not its manifest's is not taken.
 */
export function marketsToAttest({ games = [], name, key, mode = 'outcome', ids = [], verify = verifyEd25519Word }) {
  const out = new Set(ids.map((x) => String(x).toLowerCase()));
  for (const v of marketVersions({ games, name, key, mode, ids, verify })) out.add(v.id);
  return out;
}

/**
 * THE VERSIONS OF THE MARKET THAT NAME THIS KEY (2026-10-20: "Attestors need a dynamic list of versions to support, always
 * including the latest version"): of the seats' /games rows, each version once - { id, version } - oldest first, so the last is
 * the latest; the list an attestor shows on /status and logs whenever it changes.
 */
// ONLY A MANIFEST ITS DEVELOPER SIGNED, AND OF THE NAMED MARKET'S DEVELOPER (kanban #2080, #1489, refute 4 of fix:attest:3): a seat's
// /games rows are unsigned - one seat listed a manifest of this game's name naming this attestor's key with a garbage signature and a
// day-long round_period, and its id joined the markets and their grids; that seat then labelled the REAL round with it, its close was
// off the forged day grid, and the round was never worked (VOID, a refund the seat chose after watching the price). A version is now
// believed only when its developer key signed its body (manifest.js manifestStands' first rule; its parent is checked when a seat lists
// it - a parent no longer hosted is not listed, so its absence is no refusal), and, when the operator named markets (--game-id, `ids`)
// and a seat lists one of them, only of THAT developer key: anyone can sign a manifest of their own key under this game's name.
// An id the operator named is always kept, as before (its manifest is bound to it by its hash).
const manifestsOf = (games) => {
  const out = new Map();                 // id hex -> manifest, each row whose id is its manifest's
  for (const g of games) {
    let m; try { m = decodeManifest(fromHex(String(g && g.manifest))); } catch { continue; }
    let id; try { id = toHex(gameIdOf(m)); } catch { continue; }
    if (String(g.id).toLowerCase() === id) out.set(id, m);
  }
  return out;
};
export function marketVersions({ games = [], name, key, mode = 'outcome', ids = [], verify = verifyEd25519Word }) {
  const keyHex = String(key).toLowerCase();
  const all = manifestsOf(games);
  const named = new Set(ids.map((x) => String(x).toLowerCase()));
  const devKeys = new Set([...named].filter((id) => all.has(id)).map((id) => toHex(all.get(id).gameDevPubkey)));
  const byId = new Map();
  for (const [id, m] of all) {
    if (m.resultType !== RESULT_TYPE.ATTESTED || m.gameName !== name) continue;
    if (isScalar(m) !== (mode === 'value')) continue;
    // a backup attestor (kanban #5384) signs for the market as its first set does
    const backupKeys = (m.backupAttestors && Array.isArray(m.backupAttestors.attestors)) ? m.backupAttestors.attestors : [];
    if (![...m.attestors, ...backupKeys].some((a) => toHex(a) === keyHex)) continue;
    if (!named.has(id)) {
      const signed = developerSigned(m, verify).ok;   // one key's signature, or a key set's threshold (kanban #3989)
      if (!signed) continue;
      if (devKeys.size && !devKeys.has(toHex(m.gameDevPubkey))) continue;
      const parent = m.version > 1 ? all.get(toHex(m.parentManifestId)) : null;
      if (parent && (toHex(parent.gameDevPubkey) !== toHex(m.gameDevPubkey) || parent.version + 1 !== m.version)) continue;
    }
    byId.set(id, { id, version: m.version });
  }
  return [...byId.values()].sort((a, b) => a.version - b.version || (a.id < b.id ? -1 : 1));
}

export { UP_DOWN_OUTCOMES };

/**
 * THE ROUND'S CLOSE FROM ITS OWN CONTRACT, NOT FROM A SEAT'S WORD (kanban #1489 / #1705, refute of fix:attest:3): a seat's GET
 * /rounds row is unsigned, so the seat listed first could name a shifted close, have this attestor sign another window, and -
 * every seat refusing that word (attested.js attestationTimely: observed_at must be the window's end) - turn the round VOID after
 * watching the price. The close is believed only from contract bytes that ARE the round: a round of no series is the hash of its
 * contract (contracts.js roundId); a series round is H(series_id || i), so its contract must also be the one the series' template
 * derives (series.js seriesRoundCheck), the template believed only as the series id it hashes to. `contract` is the bytes of GET
 * /round?id=, `seriesLine` the text of GET /series-template?id= (asked for only when the contract names a series). `marketIds`
 * (a Set of hex ids, may be empty) - the contract must play one of them; `periodMs` - the market's own grid (its manifest's
 * roundPeriodMs; 0 = none): a close off it is no round of the market (attested.js marketWindowOf).
 *   -> { ok: true, closeMs, gameId } | { ok: false, why, seriesId? } (seriesId: the template to fetch, when it was not given)
 */
export function roundCloseOf({ id, contract, seriesLine = null, marketIds = null, periodMs = 0n }) {
  let c;
  try { c = decodeRoundContract(contract instanceof Uint8Array ? contract : new Uint8Array(contract)); } catch (e) { return { ok: false, why: `that contract does not read: ${e.message}` }; }
  const want = String(id).toLowerCase();
  if (c.seriesId !== undefined && c.seriesId !== null) {
    const sid = toHex(c.seriesId);
    if (seriesLine === null || seriesLine === undefined) return { ok: false, why: `round of series ${sid.slice(0, 16)}: its template is needed`, seriesId: sid };
    let t; try { t = parseSeriesLine(String(seriesLine).trim()); } catch (e) { return { ok: false, why: `that series line does not read: ${e.message}` }; }
    let tid; try { tid = toHex(seriesIdOf(t)); } catch (e) { return { ok: false, why: `that series template has no id: ${e.message}` }; }
    if (tid !== sid) return { ok: false, why: `that series line is series ${tid.slice(0, 16)}, not the ${sid.slice(0, 16)} the contract names` };
    const k = seriesRoundCheck(c, [t]);
    if (!k.ok) return { ok: false, why: k.why };
  }
  let rid; try { rid = toHex(roundIdOf(c)); } catch (e) { return { ok: false, why: `that contract has no round id: ${e.message}` }; }
  if (rid !== want) return { ok: false, why: `that contract is round ${rid.slice(0, 16)}, not ${want.slice(0, 16)}` };
  const gameId = toHex(c.gameId);
  if (marketIds && marketIds.size && !marketIds.has(gameId)) return { ok: false, why: `that round plays game ${gameId.slice(0, 16)}, not this market` };
  const p = BigInt(periodMs || 0n);
  if (p > 0n && c.entryCloseMs % p !== 0n) return { ok: false, why: `that round closes at ${c.entryCloseMs}, off the market's ${p} ms grid` };
  return { ok: true, closeMs: c.entryCloseMs, gameId };
}
