// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT THIS CLIENT BELIEVES ABOUT A FEDERATION (spec §23A.4): its guardians' newest signed record, read from
// the round's nodes (GET /federations) and checked against the census this client checked itself (committee.js) -
// at least the threshold of the federation's bonded guardians, the invite naming that federation. Nothing else: "a client
// trusts nothing about a federation that has no record it can verify".
//   OPEN      everything as before
//   DRAINING  no deposit into it (said by name); everything else runs, withdrawals included
//   CRITICAL  Withdraw and Move only
//   HALTED    everything frozen, said so
//   CLOSED    its successor holds everything
//   unverified  no record that stands: shown, and nothing about it is taken on trust
import { majorityThenGrace, COMPARE_GRACE_MS, checkedTipFor } from './committee.js';
import { verifyFederationRecords, newestRecord, loadReserveOf, splitSignedRecord, federationRecordId, FEDERATION_STATUS } from '../../arena-protocol/src/federation-record.js';
import { networkOf } from '../../arena-protocol/src/constants.js';
import { genesisFor } from '../../arena-protocol/src/genesis.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { censusKnown, roundKnown } from './census-known.js';
import { MAINNET_CLOCKS } from '../../arena-protocol/src/federation-slash.js';
import { readInvite } from '../../arena-protocol/src/invite.js';
import { readWithOneRetry, answerJsonUpTo } from './reread.js';
// ONE SEAT'S /federations ANSWER IS READ UP TO A BOUND (kanban #4125, audit #1489 r70-client-2): a gzip bomb (~100 KB on the wire, ~100 MB
// inflated) was held and parsed whole on every balance, deposit pick and evacuation read; over the bound = that seat failed.
export const FEDERATIONS_ANSWER_MAX_BYTES = 1024 * 1024;
import { noteRecordInvite } from './guardian-invites.js';
import { createTrustedGuardianKeys, recordInviteSource } from '../../arena-protocol/src/trusted-guardian-keys.js';
// THE PAGE'S TRUSTED GUARDIAN KEYS (kanban #2609): createTrustedGuardianKeys().guardianKeysOf is what a page hands federationStatuses
export { createTrustedGuardianKeys };

// HEX BY TABLE (kanban #1391, profiled on stage UI 603: the regex-and-map decode of each seat's signed records took 1.1 s of every minute of an RPS page):
// the same bytes for hex; a character that is not hex reads as 0, as parseInt's NaN did
const HEX_VALUE = (() => { const t = new Int8Array(128).fill(-1); for (let i = 0; i < 10; i++) t[48 + i] = i; for (let i = 0; i < 6; i++) { t[97 + i] = 10 + i; t[65 + i] = 10 + i; } return t; })();
const hexToBytes = (h) => {
  const s = String(h), out = new Uint8Array(s.length >> 1);
  for (let i = 0; i < out.length; i++) { const a = HEX_VALUE[s.charCodeAt(2 * i)], b = HEX_VALUE[s.charCodeAt(2 * i + 1)]; out[i] = a >= 0 && b >= 0 ? (a << 4) | b : a >= 0 ? a : 0; }
  return out;
};
const bytesToHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export const inviteFederationId = (invite) => { const f = readInvite(invite).federationId; return f ? hexToBytes(f) : null; };

/** What a page may do with a federation in each status. */
export const FEDERATION_ALLOWS = Object.freeze({
  OPEN: { deposit: true, join: true, withdraw: true, move: true },
  DRAINING: { deposit: false, join: true, withdraw: true, move: true },
  CRITICAL: { deposit: false, join: false, withdraw: true, move: true },
  HALTED: { deposit: false, join: false, withdraw: false, move: false },
  CLOSED: { deposit: false, join: false, withdraw: true, move: true },
  unverified: { deposit: true, join: true, withdraw: true, move: true },
});

/**
 * NO RECORD STANDS, AND ONE REFUSED SAYS THE FEDERATION IS IN TROUBLE (kanban #2603, feedback #037): a genuine HALTED record refused here
 * (four bonded strangers naming the federation in their adverts lifted its threshold past its seven signers) made the federation
 * 'unverified', which allowed everything - deposits and joins into a halted federation. When every record of a federation was refused
 * and one of them names DRAINING, CRITICAL, HALTED or CLOSED, it stays 'unverified' (nothing taken on trust), with no deposit and no
 * join; withdraw and move stay open, so a player is never held in a federation on an unverified word.
 */
export const UNVERIFIED_RESTRICTED = Object.freeze({ deposit: false, join: false, withdraw: true, move: true });
const RESTRICTIVE = new Set([FEDERATION_STATUS.DRAINING, FEDERATION_STATUS.CRITICAL, FEDERATION_STATUS.HALTED, FEDERATION_STATUS.CLOSED]);
const HOLD_RANK = Object.freeze({ OPEN: 0, DRAINING: 1, CRITICAL: 2, CLOSED: 3, HALTED: 4 });
const statusName = (v) => Object.keys(FEDERATION_STATUS).find((k) => FEDERATION_STATUS[k] === v) || null;
/** The restrictive status a refused record of `fid` names, or null (it does not decode, names another federation, or says OPEN). */
function refusedRestrictive(bytes, fid) {
  try {
    const r = splitSignedRecord(bytes).record;
    return bytesToHex(r.federationId) === fid && RESTRICTIVE.has(r.status) ? statusName(r.status) : null;
  } catch { return null; }
}

/**
 * THE HEIGHT OF A REFUSED RECORD THAT f+1 OF THE LISTED NODES SIGNED, else null (kanban #8017). f = floor((n - 1) / 3) of the known nominal n, so at
 * least one honest guardian said it. A record can be refused here for this round's census alone (above the height bound, a signer not in it), so no
 * census is asked: each listed node's signature over the record's id, each node once.
 */
// The first listed node's signature that is wrong ends the record's reading: a gathered record holds none, so one made up costs one check and seats that
// answer first with made-up ones cannot use up the reads the genuine word needs
const LISTED_WORD_CHECKS_MAX = 64;   // the records of one federation whose signatures one read checks
function listedSignedHeight(bytes, fid, nodes, verify) {
  const { record, signatures } = splitSignedRecord(bytes);
  const need = Math.floor(((knownFederation(fid)?.nominal ?? nodes.length) - 1) / 3) + 1;
  const id = federationRecordId(record), signed = new Set();
  for (const sig of signatures) {
    const node = bytesToHex(sig.nodePubkey);
    if (!nodes.includes(node) || signed.has(node)) continue;
    let good = false; try { good = verify(sig.signature, id, sig.nodePubkey) === true; } catch { good = false; }
    if (!good) return null;
    signed.add(node);
    if (signed.size >= need) return record.height;
  }
  return null;
}

/**
 * THE FEDERATION'S STATUS AS THIS CLIENT CAN STAND BEHIND IT. `census` is the entries of a census this client checked
 * (with their advertisements); `verify` BIP-340. Answers { status, allows, signers, height, from, why }.
 */
export async function federationStatus({ federationIdHex, nodes, census, verify, fetcher = fetch, keptMs = 0, guardianKeysOf = null, tip = null, censusHeight = null }) {
  const fid = String(federationIdHex).toLowerCase();
  // KEPT A WHILE WHEN ASKED (kanban #625, the owner's log 2026-10-24 20:30Z: each order read the status of every other federation the
  // browser holds notes in, 52-126 s while seats restarted): a status that stood is reused for `keptMs`
  const had = keptMs > 0 ? STATUS_KEPT.get(fid) : null;
  if (had && Date.now() - had.at < keptMs) return had.status;
  const all = await federationStatuses({ nodes, census, verify, fetcher, only: fid, guardianKeysOf, tip, censusHeight });
  const st = all.get(fid) || { status: 'unverified', allows: FEDERATION_ALLOWS.unverified, why: all.why || 'no node holds a record of this federation' };
  if (st.status !== 'unverified') STATUS_KEPT.set(fid, { status: st, at: Date.now() });
  return st;
}
const STATUS_KEPT = new Map();
const STATUS_ASK_MS = 6000;
export const TRUSTED_KEYS_WAIT_MS = 2000;   // kanban #2609: how long one read waits for a federation's trusted keys
const FEDERATION_ROWS_PER_SEAT = 2, FEDERATIONS_PER_SEAT = 16;   // kanban #1684: what one seat's GET /federations may cost
/** A RECORD'S HEIGHT IS BOUNDED (kanban #2604): above `tip`, or - with no tip - above the census height the page checked plus this many
 * blocks (a week: a record is signed at a seat's census height, newer than the round's census by the round's age, never by more), it is
 * refused - a made-up far height would otherwise be the newest record for good. */
export const CENSUS_TIP_SLACK = 1008;

/** HOW MANY OF `n` ASKED SEATS MUST NAME ONE MARK BEFORE THE PAGE ACTS ON IT (kanban #4574): f+1 of 3f+1, at least one. */
export const alarmSeatsOf = (n) => Math.floor((Math.max(1, n) - 1) / 3) + 1;
const ALARM_HEX64 = /^[0-9a-f]{64}$/;
/** The mark a seat's alarm names ('inflation:session:<n>' | 'unbacked-spend:<txid>'), or null when it is not a standing alarm of `fid` (kanban #4574). */
function alarmMarkOf(fid, a) {
  if (!a || typeof a !== 'object' || (a.state !== 'RAISED' && a.state !== 'CONFIRMED')) return null;
  if (a.federation !== undefined && String(a.federation).toLowerCase() !== fid) return null;
  if (a.kind === 'inflation') return Number.isInteger(a.session) && a.session >= 0 ? `inflation:session:${a.session}` : null;
  if (a.kind === 'unbacked-spend') { const t = String(a.txid ?? '').toLowerCase(); return ALARM_HEX64.test(t) ? `unbacked-spend:${t}` : null; }
  return null;
}

/**
 * EVERY FEDERATION THE SEATS LIST, EACH AS federationStatus ANSWERS IT (§23A.3,: Move is offered against the
 * others' loads): one read of each seat's /federations, every record checked against the same census. A Map, federation
 * id hex -> status with `federation`; `only` keeps one. `.why` says why none stood when the map is empty.
 */
// `guardianKeysOf(fidHex)` (optional): the federation config's guardian keys when the page holds that config (its lock client's
// guardians().keys) - every record of that federation is then held to them (verifyFederationRecord guardianKeys, kanban #2603)
// `guardianNodesOf(fidHex)`: the nodes whose signature counts for that federation, null = every census entry that names it (kanban #8017, known-federations.js)
// ONE FEDERATION'S RECORDS ARE JUDGED TOGETHER (kanban #2604, feedback #038): every row of a federation from every seat of this read goes
// through verifyFederationRecords at once - without the config, no record stands on its own nominal (a one-node record over a genuine 7 of 7
// HALTED or CLOSED one was the newest and read OPEN). `tip` / `censusHeight`: the height bound (CENSUS_TIP_SLACK).
export async function federationStatuses({ nodes, census, verify, fetcher = fetch, only = null, guardianKeysOf = null, guardianNodesOf: signersOf = guardianNodesOf, tip = null, censusHeight = null }) {
  const verified = new Map(), refused = new Map(), failed = [], alarms = new Map(), firsts = new Map(), restrictive = new Map(), standing = new Map();
  const signedWords = new Map();             // fid with a list -> [{ says, height }], refused records its guardians signed
  const seen = new Map();                    // fid -> Map(record hex -> [seat])
  // AND UP TO THE TIP THIS PAGE CHECKED (the test network, 2026-12-25: the login page's round had a census 1,310 blocks old, so every seat's newest record stood above census height plus
  // slack, none was taken, and a new wallet was handed over without a federation): the slack stands in for a tip nobody knows; a chain two sources agreed on is one
  const bound = Number.isInteger(tip) ? tip : Number.isInteger(censusHeight) ? Math.max(censusHeight + CENSUS_TIP_SLACK, checkedTipFor(census) ?? 0) : null;
  const keysOf = (fid) => { if (typeof guardianKeysOf !== 'function') return null; try { const k = guardianKeysOf(fid); return Array.isArray(k) && k.length ? k : null; } catch { return null; } };
  const add = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
  // NOT HELD FOR THE SLOWEST SEAT, NOR FOR A HUNG ONE (kanban #625: asked with no limit, a restarting seat held an order 26 s a read): each
  // seat within STATUS_ASK_MS, and once more than half answered the rest get COMPARE_GRACE_MS - the records are signed, the newest that stands is taken
  let closed = false;
  await majorityThenGrace((nodes || []).map(async (u) => {
    try {
      const r = await readWithOneRetry(fetcher, `${String(u).replace(/\/+$/, '')}/federations`, { signal: AbortSignal.timeout(STATUS_ASK_MS) });
      if (closed) return;
      if (!r.ok) { failed.push(`${u}: ${r.status}`); return; }
      const j = await answerJsonUpTo(r, FEDERATIONS_ANSWER_MAX_BYTES);
      // ONE SEAT'S ANSWER IS BOUNDED (kanban #1684): a seat that listed one federation's record thousands of times, each copy with 32
      // made-up signatures under the bonded guardians' public keys, cost the page 64,000 schnorr verifies a read on its main thread (minutes
      // frozen, every order with it). From each seat at most FEDERATION_ROWS_PER_SEAT rows of one federation and FEDERATIONS_PER_SEAT
      // federations are checked, and a record (its exact bytes) already checked in this read is not checked again
      const rows = new Map();
      for (const f of Array.isArray(j.federations) ? j.federations : []) {
        const fid = String(f && f.federation).toLowerCase();
        if (only && fid !== only) continue;
        if (!f) continue;
        const n = rows.get(fid) || 0;
        if (n >= FEDERATION_ROWS_PER_SEAT || (!n && rows.size >= FEDERATIONS_PER_SEAT)) continue;
        rows.set(fid, n + 1);
        // A RESERVE ALARM (kanban #1093 part 5): a seat that saw a mark of theft in the federation's signed history names it. COUNTED, NOT
        // TAKEN FROM ONE SEAT (kanban #4574): the first alarm object any one seat sent was copied as it was (no state, no mark, no other seat),
        // so one seat of seven serving a made-up {kind, state: 'WITHDRAWN'} beside the guardians' OPEN record stopped deposits, showed a theft
        // accusation and kept a draining federation's notes out of its named successor. Now only a standing alarm (RAISED or CONFIRMED) with
        // its mark (the inflation's session, the unbacked spend's txid) counts, once per seat, from a row inside the seat's row limits; it acts
        // when ALARM_SEATS_OF of the asked seats name the same mark (below). Each seat still refuses money into it at its own door (alarmRefusal)
        const mark = alarmMarkOf(fid, f.alarm);
        if (mark) {
          if (!alarms.has(fid)) alarms.set(fid, new Map());
          const m = alarms.get(fid);
          if (!m.has(mark)) m.set(mark, { alarm: { ...f.alarm, from: u }, seats: new Set() });
          m.get(mark).seats.add(String(u));
        }
        // ONE AGE VOTE PER SEAT (kanban #4732): a seat's first row with a firstHeight is its only vote - one seat listing the genuine record
        // twice at firstHeight 0 cast two and the lower median read a 10-block-old federation as ancient. It counts only if a record of this
        // federation from that seat verifies (below)
        if (Number.isInteger(f.firstHeight) && f.firstHeight >= 0) {
          if (!firsts.has(fid)) firsts.set(fid, new Map());
          if (!firsts.get(fid).has(String(u))) firsts.get(fid).set(String(u), f.firstHeight);
        }
        const hex = String(f.record).toLowerCase();
        // THE RECORD IS FILED UNDER THE FEDERATION IT NAMES, NEVER UNDER THE SEAT'S LABEL (kanban #2154, #2222, a44 refute of #1684): one seat
        // listed federation A's genuine OPEN record under B's id and B, HALTED by its own guardians, showed OPEN. The body is decoded first
        // (cheap, no signature checked) and a row whose record names another federation than its label is refused before any verify
        let named = null;
        try { named = bytesToHex(splitSignedRecord(hexToBytes(hex)).record.federationId); } catch { /* verify says why */ }
        if (named !== null && named !== fid) { add(refused, fid, `${u}: that record is of another federation`); continue; }
        if (!seen.has(fid)) seen.set(fid, new Map());
        if (!seen.get(fid).has(hex)) seen.get(fid).set(hex, []);
        seen.get(fid).get(hex).push(u);
      }
    } catch (e) { if (!closed) failed.push(`${u}: ${e.message}`); }
  }), COMPARE_GRACE_MS);
  closed = true;
  // the alarms that stand for this read (kanban #4574): a mark named by more than a third of the distinct seats asked (f+1 of n = 3f+1) -
  // at least one honest seat; one seat alone suffices only when one seat is asked
  const alarmNeed = alarmSeatsOf(new Set((nodes || []).map(String)).size);
  for (const [fid, marks] of [...alarms]) {
    const best = [...marks.values()].sort((a, b) => b.seats.size - a.seats.size)[0];
    if (best && best.seats.size >= alarmNeed) alarms.set(fid, { ...best.alarm, seats: best.seats.size }); else alarms.delete(fid);
  }
  // THE TRUSTED KEYS (kanban #2609): a guardianKeysOf carrying learn/wait (trusted-guardian-keys.js) is handed every record's invite - where its
  // fetch asks first; never trusted, the federation id decides - and waited for at most TRUSTED_KEYS_WAIT_MS, every federation at once. Not
  // there in time: this read is judged by the keyless rules, and the keys are there for the next
  if (guardianKeysOf && typeof guardianKeysOf.wait === 'function') {
    await Promise.all([...seen].map(([fid, byHex]) => {
      if (keysOf(fid)) return null;
      // NOT FIRST COME (kanban #2618, feedback #047): each record's invite with the node keys whose signatures over it verify - the fetch's
      // book bounds them per signer and evicts one that fails the id check, so strangers' junk invites cannot keep the genuine one out
      const invites = new Map();
      for (const hex of byHex.keys()) {
        try {
          const r = splitSignedRecord(hexToBytes(hex)).record;
          if (bytesToHex(r.federationId) !== fid || !r.invite || invites.has(String(r.invite))) continue;
          const src = recordInviteSource(hexToBytes(hex), verify);
          if (src) invites.set(src.invite, src);
        } catch { /* not a record */ }
      }
      return guardianKeysOf.wait(fid, [...invites.values()], TRUSTED_KEYS_WAIT_MS).catch(() => null);
    }));
  }
  for (const [fid, byHex] of seen) {
    const hexes = [...byHex.keys()];
    const verdicts = verifyFederationRecords(hexes.map(hexToBytes), { census: guardianCensus(fid, census, signersOf), verify, inviteFederationId, guardianKeys: keysOf(fid), tip: bound });
    const nodes = signersOf(fid);
    let checks = 0;
    hexes.forEach((hex, i) => {
      // a record stands only for the federation it names (kanban #2154)
      const v = verdicts[i].ok && verdicts[i].record && bytesToHex(verdicts[i].record.federationId) !== fid ? { ok: false, why: 'that record is of another federation' } : verdicts[i];
      for (const u of byHex.get(hex)) {
        // ITS GUARDIANS, for a join one guardian cannot serve (guardian-invites.js) - ONLY ONCE THE RECORD VERIFIES (kanban #1556: one seat
        // answering first with an unsigned record naming the player's federation took every peer slot, so the join fallback named only its hosts)
        if (v.ok) { add(verified, fid, { ...v, from: u }); }
        else add(refused, fid, `${u}: ${v.why}`);
        // WITHOUT THE CONFIG KEYS, ANY RECORD'S RESTRICTIVE WORD HOLDS DEPOSIT AND JOIN (kanban #2605, feedback #039): with no guardian keys
        // a client cannot tell the federation's guardians from bonded strangers naming it - 8 bonded sybils signed their own OPEN record of
        // nominal 11 and the genuine 7/7 HALTED record fell under #2604's threshold, so the page read OPEN. Every counting rule loses to enough
        // bonds; this one fails closed: a record of this federation (verified or not) naming DRAINING, CRITICAL, HALTED or CLOSED keeps deposit
        // and join off. The worst a stranger gets is a held deposit; withdraw and move stay open.
        // WITH THE KEYS ONLY A RECORD THAT ITSELF STANDS HOLDS, also a lower one (kanban #8023): strangers sign an OPEN above a genuine HALTED.
        // OF A FEDERATION WITH A LIST of its guardians' nodes a record that stands decides alone and a stranger's word closes nothing; a refused
        // record's word holds only when f+1 of the listed nodes signed it (below).
        // the MOST restrictive word of each kind is kept (kanban #2611, feedback #040: a sybil DRAINING record over a genuine HALTED one stood as
        // DRAINING and let join through) - HALTED > CLOSED > CRITICAL > DRAINING
        const says = refusedRestrictive(hexToBytes(hex), fid), words = v.ok ? standing : restrictive;
        if (says && (v.ok || !nodes) && (!words.has(fid) || HOLD_RANK[says] > HOLD_RANK[words.get(fid)])) words.set(fid, says);
      }
      if (v.ok) noteRecordInvite(hex, { listed: !!nodes });
      else if (nodes && checks < LISTED_WORD_CHECKS_MAX) {
        const says = refusedRestrictive(hexToBytes(hex), fid);
        if (!says) return;
        checks++;
        const height = listedSignedHeight(hexToBytes(hex), fid, nodes, verify);
        if (height !== null) add(signedWords, fid, { says, height });
      }
    });
  }
  const out = new Map();
  for (const fid of new Set([...verified.keys(), ...refused.keys()])) {
    const best = pageRecord(verified.get(fid) || []);
    const why = (refused.get(fid) || failed)[0];
    // of a federation with a list: the most restrictive word its guardians signed, of no lower height than the record that stands
    const signed = (signedWords.get(fid) || []).filter((w) => !best || w.height >= best.record.height).map((w) => w.says)
      .sort((a, b) => HOLD_RANK[b] - HOLD_RANK[a])[0] || null;
    const says = best ? null : signed || restrictive.get(fid) || null;   // no record stands: what a refused one says
    const signedWhy = `its guardians signed a record that says ${signed}, which this page cannot check whole yet, so no deposit or join`;
    // a standing record does not lift another record's restrictive word (kanban #2605, #8023): without the config keys any record's, with them
    // a standing one's; of a federation with a list it decides alone
    const word = keysOf(fid) || (HOLD_RANK[standing.get(fid)] || 0) >= (HOLD_RANK[restrictive.get(fid)] || 0) ? standing.get(fid) : restrictive.get(fid);
    const other = signersOf(fid) ? signed : word;
    const held = best && other && HOLD_RANK[other] > (HOLD_RANK[best.status] || 0) ? other : null;
    const st = best ? { ...statusOfRecord(best), federation: fid,
      ...(held ? { allows: { ...statusOfRecord(best).allows, deposit: false, join: false }, heldBy: held,
        why: signed ? signedWhy : keysOf(fid) ? `another record of this federation that stands says ${held}, so no deposit or join`
        : `a record of this federation says ${held} and this client holds no guardian keys to rule it out, so no deposit or join` } : {}) }
      : { status: 'unverified', allows: says ? UNVERIFIED_RESTRICTED : FEDERATION_ALLOWS.unverified, federation: fid,
        ...(says ? { refusedSays: says } : {}),
        why: `${why ? `no record stands: ${why}` : 'no node holds a record of this federation'}${signed ? ` - ${signedWhy}` : says ? ` - a refused record says ${says}, so no deposit or join` : ''}` };
    // ITS AGE (§23A.2, kanban #1323): the median of the first heights the seats hold of it - one seat cannot make a young federation look old
    // (kanban #4732): one vote per seat whose record of it verified in this read, and the UPPER median - at an even count the younger age, so a
    // split read holds first deposits back rather than letting them in
    const stood = new Set((verified.get(fid) || []).map((v) => String(v.from)));
    const fh = [...(firsts.get(fid) || new Map())].filter(([u]) => stood.has(u)).map(([, h]) => h).sort((a, b) => a - b);
    if (stood.size) st.seats = stood.size;   // how many of the seats asked served a record of it that stands
    const aged = fh.length ? { ...st, firstHeight: fh[Math.floor(fh.length / 2)] } : st;
    out.set(fid, alarms.has(fid) ? { ...aged, alarm: alarms.get(fid), allows: { ...aged.allows, deposit: false } } : aged);
  }
  if (!out.size && failed.length) out.why = `no record stands: ${failed[0]}`;
  return out;
}

// THE PAGE'S PICK DOES NOT FOLLOW THE FASTER SEAT (kanban #1937): a record's height is its census height, so the guardians sign several
// records at one height over time (OPEN with all seated, CRITICAL once two owners left), and a seat that has not gathered since keeps the
// OPEN one. newestRecord sorts by height only, so at a tie the first seat to answer set the page's status: the same signed facts read
// CRITICAL in one tab and OPEN (deposit allowed) in the next. Here the newest height, and at one height CLOSED (final, as the seats keep
// it), else the WORSE status (OPEN < DRAINING < CRITICAL < HALTED): every record compared stands at its census' threshold, and the page
// takes the careful one; last the record id, so any order of answers gives the same pick.
const PAGE_STATUS_RANK = Object.freeze({ OPEN: 0, DRAINING: 1, CRITICAL: 2, HALTED: 3, CLOSED: 4 });
const idHex = (v) => (v.id instanceof Uint8Array ? bytesToHex(v.id) : String(v.id ?? ''));
export function pageRecord(verified) {
  const ok = (verified || []).filter((v) => v && v.ok);
  ok.sort((a, b) => (b.record.height - a.record.height)
    || ((PAGE_STATUS_RANK[b.status] ?? 0) - (PAGE_STATUS_RANK[a.status] ?? 0))
    || (idHex(a) < idHex(b) ? -1 : idHex(a) > idHex(b) ? 1 : 0));
  return ok[0] || null;
}

function statusOfRecord(best) {
  // LOAD AGAINST THE PLAYERS' MONEY (§23A.3a RULED 2026-11-07, kanban #1322): the record's player reserve when it names one
  const load = best.record.exposureCapSats > 0n ? Number((loadReserveOf(best.record) * 10000n) / best.record.exposureCapSats) / 10000 : null;
  const refusesDeposit = loadRefusesDeposit({ load, networkId: best.record.networkId });
  return { status: best.status, allows: refusesDeposit ? { ...FEDERATION_ALLOWS[best.status], deposit: false } : FEDERATION_ALLOWS[best.status],
    loadRefusesDeposit: refusesDeposit, signers: best.signers, height: best.record.height, from: best.from, network: networkOf(best.record.networkId),
    nominal: best.record.nominal, threshold: best.record.threshold, exposureCapSats: String(best.record.exposureCapSats),
    // THE LOAD (§23A.3): the signed reserve over the signed exposure cap - what the federation holds against what
    // its smallest set of leavers' bonds covers; null when the record names no cap
    reserveSats: String(best.record.reserveSats ?? 0n),
    load,
    // THE SUCCESSION (§23A.6): the successor the guardians named (hex, or null) and this federation's own invite,
    // so a page can open the player's wallet in the successor from the successor's record
    successorId: best.record.successorId && best.record.successorId.some((x) => x) ? bytesToHex(best.record.successorId) : null,
    invite: best.record.invite || null,
    // THE GATEWAY FEE CAP (§23A.9, kanban #1324): a swap's or a migration's leg in this federation goes only through a gateway at or under it
    gatewayFeeMax: best.record.gatewayFeeMax || null };
}

/**
 * A DEPOSIT REFUSED FOR THE LOAD (§23A.3: "A deposit into a federation at load >= 1 is refused by the client") - RULED
 * 2026-10-12 (option A): on mainnet only. A test network (regtest, testnet4) shows the load and warns,
 * and refuses nothing: testnet4's one federation holds 4.33x its cover, and its bonds are not raised for it.
 */
const TEST_NETWORKS = new Set(['regtest', 'testnet4']);
export function loadRefusesDeposit({ load, networkId }) {
  return typeof load === 'number' && load >= 1 && !TEST_NETWORKS.has(networkOf(networkId));
}

/**
 * WHICH FEDERATION A FIRST DEPOSIT GOES INTO (§23A.3, RULED: "the one holding least"): among the checked statuses
 * (`federationStatus` answers, each with its `federation` id), the OPEN ones on the known-good list (`known(fid)`), the
 * lowest load; ties by the newest record (its height). A federation whose load the record does not say comes after every
 * one that says it. Null when none is OPEN.
 */
export function pickFederation(statuses, { known = () => true, need = 'deposit' } = {}) {
  // a federation whose deposits are stopped (an alarm, or its load on mainnet) is not picked (kanban #1093 part 5, #807); AND ITS allows SAY
  // SO for what is asked (kanban #2611, feedback #040): a federation #2605 holds (OPEN, but a record says HALTED or CLOSED and this client has
  // no guardian keys) is OPEN with deposit and join off - the lock picker and the evacuation target read only the status and took it
  // AND NEVER, FOR A DEPOSIT, ONE THAT TAKES NO NEW DEPOSITS (kanban #5121, live 2026-12-15 ~14:50Z: the login page handed every new wallet
  // 4dc88be7 - noNewDeposits since #807, load 8 % so always the lowest - and its welcome found no e-cash ready and no invoice allowed: 0 sat)
  const open = (statuses || []).filter((f) => f && f.status === 'OPEN' && known(f.federation) && !(need === 'deposit' && f.alarm) && !(f.allows && f.allows[need] === false)
    && !(need === 'deposit' && !takesDeposits(f.federation)));
  if (!open.length) return null;
  const loadOf = (f) => (typeof f.load === 'number' ? f.load : Infinity);
  return [...open].sort((a, b) => loadOf(a) - loadOf(b) || (b.height || 0) - (a.height || 0))[0];
}

/**
 * THE FEDERATION A DEPOSIT GOES INTO (§23A.3 "First deposit. The client takes the OPEN federations of the census, drops those
 * not on its known-good list ..., and picks the one with the lowest load"). A FIRST deposit - this
 * browser holds no federation's wallet yet (`held` empty) - goes to pickFederation's answer over the verified statuses whose
 * record names an invite; a returning player stays ("A returning player stays in his federation"; Move is offered apart).
 * Otherwise, or when nothing better is verified, the lobby's federation.
 *   lobbyInvite        the lobby round's federation invite
 *   statuses           federationStatuses' answers (each with federation, status, load, invite)
 *   held               federation ids hex this browser holds a wallet in (ledgerFederations)
 *   known(fid)         on the known-good list or confirmed here
 *   sameFederation(invite, fid)   whether an invite names that federation (inviteNamesFederation)
 * Answers { invite, federation, lowest, why }.
 */
/**
 * TOO YOUNG FOR A FIRST DEPOSIT (§23A.2 RULED 2026-11-07, kanban #1297/#1323): "no federation younger than drain_blocks receives first deposits by
 * default" - its newest record's height less its first height (the seats' median) under its network's drain_blocks. A federation whose first
 * height no seat says is not held back (seats before this rule).
 */
export const drainBlocksOf = (network) => { try { return genesisFor(network).drainBlocks; } catch { return MAINNET_CLOCKS.drainBlocks; } };
export function tooYoung(f, { drainBlocks = null } = {}) {
  if (!f || !Number.isInteger(f.firstHeight) || !Number.isInteger(f.height)) return false;
  const d = Number.isInteger(drainBlocks) ? drainBlocks : drainBlocksOf(f.network);
  return f.height - f.firstHeight < d;
}
// `chosen` a federation id the player picked himself: a young one is taken then
export function depositFederation({ lobbyInvite, statuses = [], held = [], known = () => true, sameFederation = () => false, always = true, chosen = null, drainBlocks = null }) {
  const lobby = (why) => ({ invite: lobbyInvite, federation: null, lowest: false, why });
  // EVERY DEPOSIT TO THE LOWEST LOAD (RULED 2026-10-13 ~11:50Z: "It should always take the federation with less funds so
  // it's evened out"): a returning player too - the page sums every federation's wallet (ARENA_SUM_BALANCES), so where the money
  // sits is no longer the player's concern. `always: false` is §23A.3's earlier rule, a returning player staying where it holds.
  if (!always && held && held.length) {
    const mine = (statuses || []).find((f) => f && f.invite && takesDeposits(f.federation) && held.includes(String(f.federation).toLowerCase()));
    if (mine && !sameFederation(lobbyInvite, mine.federation)) return { invite: mine.invite, federation: mine.federation, lowest: false, why: 'a returning player stays in the federation it holds' };
    return lobby('a returning player stays in the federation it holds');
  }
  // A FEDERATION THAT TAKES NO NEW DEPOSITS IS NOT PICKED, whatever its load (kanban #807): at load 2 it won every pick from A at load 1338
  const pickedHere = chosen ? String(chosen).toLowerCase() : null;
  const open = (statuses || []).filter((f) => f && f.invite && takesDeposits(f.federation)
    && (String(f.federation).toLowerCase() === pickedHere || !tooYoung(f, { drainBlocks })));
  const pick = (pickedHere && pickFederation(open.filter((f) => String(f.federation).toLowerCase() === pickedHere), { known })) || pickFederation(open, { known });
  if (!pick) return lobby('no OPEN, known federation with a signed load');
  if (sameFederation(lobbyInvite, pick.federation)) return { invite: lobbyInvite, federation: pick.federation, lowest: true, why: 'the lobby federation is the lowest-load one' };
  return { invite: pick.invite, federation: pick.federation, lowest: true,
    why: `deposit: federation ${String(pick.federation).slice(0, 16)} has the lowest load (${typeof pick.load === 'number' ? pick.load.toFixed(2) : '-'})` };
}

/**
 * WHERE A STAKE IS LOCKED FOR A ROUND THAT TAKES ANY FEDERATION (2026.0.3 step 72026-10-13: "Es muss möglich
 * sein für alle Spiele über alle Federation zu zahlen", "It should always take the federation with less funds so it's evened out").
 * A lock spends notes of one federation, so only a federation whose wallet here covers the stake can hold it; among those the
 * lowest-load OPEN, known one (pickFederation). `parts` [{ federation, msat }] the wallet per federation (the summed balance's
 * parts); `statuses` federationStatuses' answers with invites. Answers { federation, invite, why } or { federation: null, why }.
 */
export function lockFederation({ stakeMsat, parts = [], statuses = [], known = () => true } = {}) {
  const need = BigInt(stakeMsat || 0);
  const covers = new Set((parts || []).filter((p) => p && p.federation && BigInt(p.msat ?? 0) >= need).map((p) => String(p.federation).toLowerCase()));
  if (!covers.size) return { federation: null, why: `no federation's wallet here holds the ${need / 1000n} sat stake: deposit first (it goes to the lowest-load federation)` };
  const pick = pickFederation((statuses || []).filter((f) => f && f.invite && covers.has(String(f.federation).toLowerCase())), { known, need: 'join' });
  if (!pick) return { federation: null, why: 'no federation that holds the stake here is OPEN and known' };
  return { federation: String(pick.federation).toLowerCase(), invite: pick.invite,
    why: `lock in federation ${String(pick.federation).slice(0, 16)}: it holds the stake here and has the lowest load of those that do (${typeof pick.load === 'number' ? pick.load.toFixed(2) : '-'})` };
}

/**
 * MOVE, OFFERED (§23A.3): a returning player stays in their federation; Move is offered when it is above 90 % load and
 * another OPEN federation is below 50 % - that one named. (DRAINING and CRITICAL are not offers: §23A.6 moves by itself.)
 */
export function moveOffer(own, others = []) {
  if (!own || own.status !== 'OPEN' || typeof own.load !== 'number' || own.load <= 0.9) return null;
  const to = pickFederation((others || []).filter((f) => f && f.federation !== own.federation && typeof f.load === 'number' && f.load < 0.5));
  return to ? { from: own.federation, to: to.federation, fromLoad: own.load, toLoad: to.load } : null;
}

/** The sentence a page shows when a federation holds more than its guardians' bonds cover (load >= 1), else ''. */
export function loadSays(fed) {
  if (!fed || typeof fed.load !== 'number' || fed.load < 1) return '';
  const sat = (x) => `${Number(BigInt(x || 0)).toLocaleString('en-US')} sat`;
  return `Load ${fed.load.toFixed(2)}: this federation holds ${sat(fed.reserveSats)}, more than the ${sat(fed.exposureCapSats)} its guardians' bonds cover.`
    + (fed.loadRefusesDeposit ? ' No deposit goes into it; play in another federation.' : '');
}

/**
 * ALL FEDERATIONS TOGETHER, FOR THE DEPOSIT SCREEN (2026-10-12: "show the total amount of funds in all
 * federations, number of federations we have and total health before we will stop accepting deposits ... green/yellow/red
 * ... Show the total possible capacity"). From the verified statuses (federationStatuses), the ones with a signed cap:
 *   reserveSats  every federation's signed reserve, summed (the funds held)
 *   capSats      the OPEN federations' exposure caps, summed (the possible capacity) - ONE SUM FOR EVERY SURFACE (kanban #3788, feedback
 *                #574: the wallet's Federations box said 450,000 sat while the Health caps of the open federations made 400,000 - a
 *                federation that takes no deposit any more, DRAINING, CRITICAL, HALTED or CLOSED, was counted as capacity)
 *   freeSats     what OPEN federations can still take before each reaches load 1 - where a deposit stops (§23A.3, ruled A:
 *                on mainnet; a test network shows and refuses nothing)
 *   load         the OPEN federations' reserve / their cap; band green below 0.7, yellow from 0.7, red from 0.9 (Move is offered there)
 */
export function custodySummary(statuses, { networkTest = false } = {}) {
  const list = [...(statuses || [])].filter((f) => f && f.status !== 'unverified' && f.exposureCapSats !== undefined);
  let reserve = 0n, openReserve = 0n, cap = 0n, free = 0n;
  for (const f of list) {
    const r = BigInt(f.reserveSats || 0), c = BigInt(f.exposureCapSats || 0);
    reserve += r;
    if (f.status !== 'OPEN') continue;
    openReserve += r; cap += c;
    if (c > r) free += c - r;
  }
  const load = cap > 0n ? Number((openReserve * 10000n) / cap) / 10000 : null;
  const band = load === null ? 'unknown' : load >= 0.9 ? 'red' : load >= 0.7 ? 'yellow' : 'green';
  return { federations: list.length, open: list.filter((f) => f.status === 'OPEN').length, reserveSats: String(reserve), capSats: String(cap),
    freeSats: String(free), load, band, networkTest };
}

/** What the possible capacity counts, said the same way wherever the sum is shown (kanban #3788). */
export function capacitySays(c) {
  const sat = (x) => `${Number(BigInt(x || 0)).toLocaleString('en-US')} sat`;
  const n = c && c.open ? c.open : 0;
  return `Possible capacity, what the guardians' bonds of the ${n} open federation${n === 1 ? '' : 's'} cover: ${sat(c && c.capSats)}.`
    + (c && c.federations > n ? ` A federation that takes no deposit (draining, critical, halted or closed) is not counted.` : '');
}

/** The deposit screen's line and its tooltip for a custodySummary. */
export function custodySays(c) {
  if (!c || !c.federations) return { line: 'Federations: none verified yet', tip: 'No federation record could be checked yet.', band: 'unknown' };
  const sat = (x) => `${Number(BigInt(x)).toLocaleString('en-US')} sat`;
  const pct = c.load === null ? '-' : `${Math.round(c.load * 100)} %`;
  const line = `${c.federations} federation${c.federations === 1 ? '' : 's'} · ${sat(c.reserveSats)} held · health ${pct} · capacity ${sat(c.capSats)} (${sat(c.freeSats)} free)`;
  const tip = `Funds held in all federations: ${sat(c.reserveSats)}. ${capacitySays(c)} `
    + `Still free before deposits stop: ${sat(c.freeSats)}. A federation takes no deposit once its load reaches 100 % (its funds equal its cover). `
    + `Green below 70 %, yellow from 70 %, red from 90 % (Move is offered there).`
    + (c.networkTest ? ' This is a test network: the load is shown, and no deposit is refused for it.' : '');
  return { line, tip, band: c.band, capacity: capacitySays(c) };
}

/** The sentence a page shows when Move is offered (moveOffer's answer), else ''. */
export function moveSays(offer) {
  if (!offer) return '';
  const pct = (x) => `${Math.round(x * 100)} %`;
  return `This federation is at ${pct(offer.fromLoad)} load; federation ${String(offer.to).slice(0, 16)} is at ${pct(offer.toLoad)}. Move is offered: your money can go there.`;
}

/** The sentence a page shows for a federation with a reserve alarm (kanban #1093 part 5), else ''. */
export function alarmSays(fed) {
  if (!fed || !fed.alarm) return '';
  const what = fed.alarm.kind === 'inflation' ? 'more e-cash was redeemed than was ever issued'
    : fed.alarm.kind === 'unbacked-spend' ? 'its reserve was spent on the chain with no peg-out its guardians signed' : 'a mark of theft was seen';
  return `Deposits into this federation are stopped: in its own signed history, ${what}. Your notes in it are covered by its guardians' bonds; Withdraw and Move stay open while they work.`;
}

/** The sentence a page shows for a status that holds something back. */
export function federationSays(status) {
  return ({
    DRAINING: 'This federation is being replaced: no new deposit goes into it. Play, Withdraw and Move work as before.',
    CRITICAL: 'This federation is one guardian away from halting: only Withdraw and Move are open.',
    HALTED: 'This federation has halted: every note and lock is frozen until its guardians return or it is liquidated.',
    CLOSED: 'This federation is closed: its successor holds everything.',
    unverified: 'No signed record of this federation could be checked: nothing about it is taken on trust.',
  })[status] || '';
}

/** The sentence for a federation whose record stands OPEN while its guardians' newer word holds deposit and join (heldBy, kanban #8017), else ''. */
export function heldSays(st) {
  if (!st || !st.heldBy) return '';
  return `This federation's record says ${st.heldBy}: no deposit and no join until that is cleared. Withdraw works as before.`;
}

// ---- the known-good list and the player's own confirmation (spec §23.6) ----
import { federationIsKnown, knownFederation, takesDeposits, takesNewRounds, guardianCensus, guardianNodesOf } from '../../arena-protocol/src/known-federations.js';
export { federationIsKnown, knownFederation, guardianNodesOf };

/** Every guardian of `federationIdHex` in a census this client checked: operator, node key, guardian endpoint, bond. */
export function guardianRowsOf(census, federationIdHex) {
  const fid = String(federationIdHex).toLowerCase();
  const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  const rows = [];
  for (const e of census || []) {
    const g = ((e.advert && e.advert.guardianOf) || []).find((x) => hex(x.federationId) === fid);
    if (g) rows.push({ operator: (e.advert && e.advert.operatorId) || '', nodeKey: hex(e.pubkey), guardianKey: hex(g.guardianKey),
      endpoint: (e.advert && e.advert.guardianEndpoint) || '', bondSats: String(e.bondSats) });
  }
  return rows.sort((a, b) => (a.nodeKey < b.nodeKey ? -1 : 1));
}

const CONFIRM_KEY = 'arena.fed.confirmed.';
/** This browser's own confirmation of a federation not on the list: asked once, kept until Forget. */
export const federationConfirmed = (storage, fidHex) => { try { return !!storage.getItem(CONFIRM_KEY + String(fidHex).toLowerCase()); } catch { return false; } };
export function confirmFederation(storage, fidHex, nowMs = Date.now()) { storage.setItem(CONFIRM_KEY + String(fidHex).toLowerCase(), String(nowMs)); }
export function forgetFederation(storage, fidHex) { storage.removeItem(CONFIRM_KEY + String(fidHex).toLowerCase()); }
export function confirmedFederations(storage) {
  const out = [];
  try { for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k && k.startsWith(CONFIRM_KEY)) out.push({ federation: k.slice(CONFIRM_KEY.length), atMs: Number(storage.getItem(k)) }); } } catch { /* none */ }
  return out;
}

/** Does this invite name the round's federation? The stock Fedimint client checks the config hash itself when it joins. */
export function inviteNamesFederation(invite, federationIdHex) {
  let f; try { f = readInvite(invite).federationId; } catch { return false; }
  return !!f && String(f).toLowerCase() === String(federationIdHex).toLowerCase();
}

/**
 * THE FEDERATION A WITHDRAW READS (with every deposit going to the lowest load): the one of `parts` - the summed
 * balance's split, [{ federation, sats }] - holding the most, among those whose invite a verified status names and whose status
 * allows a withdraw (kanban #2434); else the lobby's. `from` (the federation the wallet's line was about, kanban #8045) goes first when it
 * is one of them.
 * `remembered` (fid -> invite or null) is the invite this browser opened that federation's wallet with: it opens one whose record the page
 * could not read, never one whose status forbids a withdraw (kanban #8045). `cannot` names the holders nothing opens.
 * One federation per withdraw; a withdraw over several federations at once is a later step.
 */
export function withdrawFederation({ lobbyInvite, parts = [], statuses = [], from = null, remembered = null }) {
  // ONLY A FEDERATION WHOSE STATUS ALLOWS A WITHDRAW (kanban #2434): a HALTED one (FEDERATION_ALLOWS.HALTED.withdraw false) holding
  // the larger part pinned every Withdraw on its frozen notes, and the money in an OPEN federation could not leave through Withdraw
  const canWithdraw = (f) => ((f.allows || FEDERATION_ALLOWS[f.status] || {}).withdraw) !== false;
  const statusesOf = (fid) => (statuses || []).filter((f) => f && String(f.federation).toLowerCase() === String(fid).toLowerCase());
  const inviteOf = (fid) => {
    const all = statusesOf(fid), st = all.find((f) => f.invite && canWithdraw(f));
    if (st) return st.invite;
    return all.every(canWithdraw) && remembered ? remembered(String(fid).toLowerCase()) || null : null;
  };
  const held = [...(parts || [])].filter((p) => p && p.sats > 0 && inviteOf(p.federation)).sort((a, b) => b.sats - a.sats);
  const isAsked = (p) => String(p.federation).toLowerCase() === String(from).toLowerCase();
  const asked = from ? held.find(isAsked) : null, best = asked || held[0];
  // ASKED FOR ONE THAT HOLDS SATS AND CANNOT PAY OUT (kanban #8045): the panel says that it withdraws from another
  const not = from && !asked && (parts || []).some((p) => p && p.sats > 0 && isAsked(p)) ? { askedNot: true } : {};
  const stuck = [...(parts || [])].filter((p) => p && p.sats > 0 && !inviteOf(p.federation)).sort((a, b) => b.sats - a.sats)
    .map((p) => { const all = statusesOf(p.federation), st = all.find((f) => !canWithdraw(f)) || all[0]; return { federation: p.federation, sats: p.sats, status: (st && st.status) || null }; });
  if (stuck.length) not.cannot = stuck;
  return best ? { invite: inviteOf(best.federation), federation: best.federation, sats: best.sats,
    why: `withdraw from federation ${String(best.federation).slice(0, 16)}, which ${asked ? 'was asked for' : 'holds the most'} (${best.sats} sat)`, ...not }
    : { invite: lobbyInvite, federation: null, sats: null, why: 'the lobby\'s federation', ...not };
}

/**
 * WHERE A DRAINING FEDERATION'S NOTES GO (2026-10-13 ~12:00Z: "When a federation is draining the client has automatically
 * to move it to a safe federation"): `from` is a federation's checked status ({ federation, status, successorId }). DRAINING or
 * CRITICAL only. Its named successor when that one is OPEN with an invite; else the lowest-load OPEN, known federation other
 * than itself (pickFederation). Null when there is nowhere safe - the notes stay and the next status read tries again.
 * AND CLOSED (kanban #1982): the drain ends by a clock (the seats' DRAIN_MS and no open round naming it), never by every player's
 * notes being out - a player away for the whole drain comes back to a CLOSED record with his notes still there, and nothing moved them.
 */
export function safeFederation(from, statuses = [], { known = () => true } = {}) {
  if (!from || !['DRAINING', 'CRITICAL', 'CLOSED'].includes(from.status)) return null;
  const me = String(from.federation || '').toLowerCase();
  const usable = (statuses || []).filter((f) => f && f.invite && String(f.federation).toLowerCase() !== me);
  // THE TARGET TAKES NEW MONEY (kanban #2433, #807): moving the notes makes an invoice in it (migrateFromDraining's to.receive), so only a
  // federation that takes deposits and opens rounds and whose load does not refuse a deposit (allows.deposit). The named successor too
  // (kanban #8017: never into one where the player cannot play). None -> null: the notes wait for the next status read
  const takes = usable.filter((f) => takesDeposits(f.federation) && takesNewRounds(f.federation) && !(f.allows && f.allows.deposit === false));
  const succ = from.successorId && !/^0+$/.test(String(from.successorId))
    ? takes.find((f) => String(f.federation).toLowerCase() === String(from.successorId).toLowerCase() && f.status === 'OPEN' && known(f.federation)) : null;
  return succ || pickFederation(takes, { known });
}

/**
 * WHERE THE PLAYER MAY MOVE MONEY BY HAND (kanban #8045), the best first: a status with an invite, OPEN, `known`, that takes new deposits
 * and opens rounds, whose record does not refuse a deposit and does not say it covers nothing (exposure cap 0); never `from` itself.
 * The listed ones first: the one pickFederation takes, then the others by load, then by id, so that no order of the answers chooses a target.
 * After all of them the ones `known` only by the player's own confirmation, by id and marked { listed: false }: nothing their record says
 * moves them up, and the window fills none of them in (confirmed once for a round is no choice of a place for the money).
 */
export function moveTargets(from, statuses = [], { known = () => true } = {}) {
  const me = String(from || '').toLowerCase(), idOf = (f) => String(f.federation).toLowerCase();
  const usable = (statuses || []).filter((f) => f && f.invite && f.status === 'OPEN' && idOf(f) !== me && known(f.federation) && takesDeposits(f.federation)
    && takesNewRounds(f.federation) && !(f.allows && f.allows.deposit === false) && String(f.exposureCapSats) !== '0');
  const loadOf = (f) => (typeof f.load === 'number' ? f.load : Infinity);
  const byLoad = [...usable].sort((a, b) => (loadOf(a) === loadOf(b) ? 0 : loadOf(a) < loadOf(b) ? -1 : 1) || (idOf(a) < idOf(b) ? -1 : 1));
  const listed = byLoad.filter((f) => federationIsKnown(f.federation)), first = pickFederation(listed, { known });
  const own = byLoad.filter((f) => !federationIsKnown(f.federation) && !f.alarm).sort((a, b) => (idOf(a) < idOf(b) ? -1 : 1));
  return [...(first ? [first, ...listed.filter((f) => f !== first)] : []), ...own.map((f) => ({ ...f, listed: false }))];
}

/**
 * MAY THE PAGE MOVE THE NOTES OUT OF `federation` BY ITSELF, on records checked against the census of this round (kanban #8017)? Only where
 * the nodes of its guardians are known here and a built-in node confirms the round's census, for a free round too. A regtest round is decided
 * as before a stake (roundKnown, asked as for a paying round). `asked`, one object per pass, keeps the census answer, so that a silent
 * network is asked once. -> { ok } | { ok: false, why, byHand? }: `byHand` where the census is confirmed and only its guardians are not known
 */
export async function mayMoveByItself({ federation, roundId, round, own, asked = {}, ...ask }) {
  if (!roundId || !round || !round.censusRoot) return { ok: false, why: 'no round was named for this census' };
  const regtest = Array.from(round.networkId || []).join() === Array.from(NETWORK_ID_REGTEST).join();
  asked.census = asked.census || (regtest ? roundKnown({ roundId, round: { ...round, stakeMsat: 1n }, own, ...ask })
    : censusKnown({ roundId, root: round.censusRoot, ...ask }));
  if (regtest || guardianNodesOf(federation)) return asked.census;
  // the player may be told to move them by hand only on records of a confirmed census (kanban #8029): one node's word sends nobody's money anywhere
  return { ok: false, byHand: (await asked.census).ok === true, why: 'the nodes of its guardians are not known to this page' };
}
