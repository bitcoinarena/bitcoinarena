// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE CENSUS KEY SIGNS (spec 5A.3B, kanban #972). FROST over BIP-340, one nonce pair per node for its several shares (frost-bip340.js signNodeShare340). Two rounds, seat to seat. A holder answers the first only after its own
// `check` of the request: for a slash start, that it pays the hold output its node signed to, and that the proof holds on this holder's own replay. Whatever it answers is bound to that digest. A nonce is used once, whatever
// comes back: the session goes before anything is signed, and a restart loses it, which costs a filer one more try. Nothing here is a secret on the wire.
// THE SIGNING SET IS BOUND (kanban #1155): the x each node brings set the Lagrange coefficients, so a holder signs only for a set of real shares of the key (its own record says
// which), with its own shares exactly, and the xs go into the binding factors with the nonces: a list whose xs were changed after R is another signature, and adds up to nothing.
//
// A NONCE IS DRAWN FOR A BOUNDED NUMBER OF ASKS (kanban #1187): the door is anyone's, and a request that passes the checks once (a real started bond, public bytes) passed them every time, so each ask
// drew a nonce pair and a session that lived 10 minutes. Now a holder keeps at most `limits.perDigest` open sessions for one digest, `limits.perKey` for one key and `limits.total` in all, and checks
// at most `limits.checking` requests at once; past any of these it refuses before it draws a nonce, and past the total or the checking it refuses before the check, so no replay is spent on it either.
// A filer that gives up hands back the sessions it will not use (a share asked with no signers ends a session), so its own retries do not fill the cap.
//
//   POST /census-sign/commit   a request -> { ok, session, node, xs, hiding, binding, bind } or { ok: false, why }
//   POST /census-sign/share    { session, signers: [{ id, node, xs, hiding, binding }] } -> { ok, z }
import { CENSUS_KEY_SHARES_MAX } from '../../arena-protocol/src/genesis.js';
import { randomBytes } from 'node:crypto';
import { schnorr } from './schnorr.js';
import { aggregate340, nonceGenerate340, verifyNodeShare340 } from '../../arena-protocol/src/frost-bip340.js';
import { lagrangeOf } from '../../arena-protocol/src/census-dkg.js';
import { fromHex, toHex, taggedHash } from '../../arena-protocol/src/hash.js';
import { decodeCensusKeyRecord } from '../../arena-protocol/src/census-key.js';
import { feldmanGroup } from './curve.js';
import { censusKeyInWorker } from './census-key-work.js';
import { capAnswer } from './peer-read.js';

const random = (n) => new Uint8Array(randomBytes(n));
const SESSION_MS = 600000;
/** How many signing sessions a holder keeps open, and how many requests it checks at once (kanban #1187). A filer asks each holder once per try and hands back what it does not use. */
export const SESSION_LIMITS = Object.freeze({ perDigest: 4, perKey: 32, total: 256, checking: 16 });
/**
 * THE ASKER, SIGNED (kanban #1386, audit 2 #1204 RES-7): the door is anyone's, and an outsider re-sending valid requests (public data, a liquidation
 * escrow's digest varied by its load height) held every key's sessions - every holder answered "busy" to the real filer. A filer now signs its ask
 * with its node key: `asker` { node, at (ms), sig } over tagged_hash(CENSUS_ASK_TAG, the request without `asker` as canonical JSON || '|' || at).
 * A holder that knows the census (`isAsker`) counts a census node's sessions per asker, keeps the unsigned ones in a small pool of their own, and
 * evicts the oldest unsigned session of a key when a signed ask finds it full.
 */
export const CENSUS_ASK_TAG = 'ARENA/v1/CensusSignAsk';
// `seen`: the asks a holder remembers. Only census nodes' asks take a place, and 4096 is far past what honest filers send one holder while an ask is fresh, at some 200 bytes each
export const ASK_LIMITS = Object.freeze({ perAskerDigest: 4, perAskerKey: 16, anonymous: 32, anonymousPerKey: 8, seen: 4096 });
export const ASK_FRESH_MS = 600000;
const canonical = (v) => (Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object'
  ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v));
export const askId = (request, at) => { const { asker, ...plain } = request || {}; return taggedHash(CENSUS_ASK_TAG, new TextEncoder().encode(`${canonical(plain)}|${at}`)); };
/** A request signed by its filer: `asker` { node (hex), sign(digest) -> 64 bytes }. */
export const signAsk = (request, asker, at = Date.now()) => ({ ...request, asker: { node: String(asker.node).toLowerCase(), at, sig: toHex(asker.sign(askId(request, at))) } });
const scalarHex = (z) => z.toString(16).padStart(64, '0');
/**
 * The wire's commitment list as the signers hash it: by id, whatever order it came in, each node with the x of the shares it signs for. The xs are in the
 * binding factors (frost.js encodeCommitmentList, kanban #1155), so the Lagrange set is fixed with R.
 */
const commitmentsOf = (signers) => signers.map((s) => ({ id: s.id, hiding: fromHex(s.hiding), binding: fromHex(s.binding), xs: s.xs })).sort((a, b) => a.id - b.id);
/** What a holder that binds the xs says at its commit. A filer leaves out one that does not: its share would not add up with the others'. */
export const CENSUS_SIGN_BIND = 1;

/**
 * ONE SIGNING SESSION'S STATE, AND THE ONE WAY IT MOVES (kanban #1155). none -> committed (a nonce pair drawn, in memory only) -> used (gone before
 * anything is signed, whatever comes of it). Nothing moves back, and a restart is none: the nonce was never written down.
 */
export const SESSION = Object.freeze({ NONE: 'none', COMMITTED: 'committed', USED: 'used' });
const MOVES = Object.freeze({ [SESSION.NONE]: [SESSION.COMMITTED], [SESSION.COMMITTED]: [SESSION.USED], [SESSION.USED]: [] });

const isHex = (v, bytes) => typeof v === 'string' && v.length === bytes * 2 && /^[0-9a-f]+$/.test(v);
/**
 * THE SIGNING SET A HOLDER ACCEPTS (kanban #1155): a list from the wire, read against what this holder knows of the key. Every x is an integer share
 * of the key, 1..total, brought once; this node's entry carries its own commitment and exactly the x it holds; together they reach the threshold.
 * Answers { ok, mine } or { ok: false, why }.
 */
export function signingSetOf(signers, { me, hiding, binding, held, total, threshold }) {
  if (!Array.isArray(signers) || !signers.length) return { ok: false, why: 'name the signers' };
  if (signers.length > total) return { ok: false, why: `${signers.length} signers of a key of ${total} shares` };
  const ids = new Set(), nodes = new Set(), xs = new Set();
  for (const x of signers) {
    if (!x || typeof x !== 'object') return { ok: false, why: 'a signer is an object' };
    if (!Number.isInteger(x.id) || x.id < 1 || x.id > signers.length || ids.has(x.id)) return { ok: false, why: `signer id ${x.id} is not one of 1..${signers.length}, once` };
    if (!isHex(x.node, 32) || nodes.has(x.node)) return { ok: false, why: 'a signer names a node key, once' };
    if (!isHex(x.hiding, 33) || !isHex(x.binding, 33)) return { ok: false, why: `signer ${x.id} carries no commitment` };
    if (!Array.isArray(x.xs) || !x.xs.length) return { ok: false, why: `signer ${x.id} names no shares` };
    for (const v of x.xs) {
      if (!Number.isInteger(v) || v < 1 || v > total) return { ok: false, why: `${v} is not a share of this key: they are 1..${total}` };
      if (xs.has(v)) return { ok: false, why: `the share at ${v} is named twice` };
      xs.add(v);
    }
    ids.add(x.id); nodes.add(x.node);
  }
  const mine = signers.find((x) => x.node === me);
  if (!mine || mine.hiding !== hiding || mine.binding !== binding) return { ok: false, why: 'that list does not carry this node\'s commitment' };
  if (mine.xs.length !== held.size || mine.xs.some((v) => !held.has(v))) return { ok: false, why: 'that list names other shares for this node than it holds' };
  if (xs.size < threshold) return { ok: false, why: `${xs.size} of the ${threshold} shares that key takes` };
  return { ok: true, mine };
}

/** What this holder knows of a key it holds: its shares' range and threshold, from the record its own keygen kept (CensusKeyStore). Null for none (key 0 is kept without one). */
export const rosterOfRecord = (publicKey, shares) => {
  if (!shares.record || !shares.record.length) return null;
  const r = decodeCensusKeyRecord(shares.record);
  if (toHex(r.publicKey) !== toHex(publicKey)) return null;
  return { total: r.totalShares, threshold: r.threshold };
};

/**
 * THE HOLDER'S SIDE. `check(request)` -> { ok, digest, publicKey[, epoch] } or { ok: false, why }; `held(publicKey, epoch)` CensusKeyStore's: the shares of the generation the check names,
 * the newest where it names none. `work` the worker's job, as in a run.
 * `rosterOf(publicKey, held)` -> { total, threshold } this holder trusts for that key, by default its own record of it.
 */
// `isAsker(nodeHex)` (sync or async): whether that node may sign asks - a census node; not given: every ask counted as one, as before (kanban #1386)
export function createCensusSigner({ key, check, held, work = censusKeyInWorker, now = Date.now, rosterOf = rosterOfRecord, limits = SESSION_LIMITS, isAsker = null, askLimits = ASK_LIMITS }) {
  const me = toHex(key);
  let checking = 0;
  const sessions = new Map();                    // session id -> { state: committed, ... }; none and used are not in it
  const stateOf = (id) => (sessions.get(id) || { state: SESSION.NONE }).state;
  /** THE ONE TRANSITION. Compare and set: `from` must be the state now, or nothing moves and the answer is null. To used drops the nonce first. */
  function move(id, from, to, data = {}) {
    const s = sessions.get(id) || { state: SESSION.NONE };
    if (s.state !== from || !MOVES[from].includes(to)) return null;
    if (to === SESSION.COMMITTED) { const next = { ...data, state: to }; sessions.set(id, next); return next; }
    sessions.delete(id);
    return { ...s, state: to };
  }
  const prune = () => { for (const [id, s] of sessions) if (now() - s.atMs > SESSION_MS) move(id, SESSION.COMMITTED, SESSION.USED); };
  /** THE ADMISSION (kanban #1187): whether one more session may open, counted over the sessions open now. Synchronous with the move that opens it, so no two asks pass on one free place. */
  const fullFor = (publicKey, digest) => {
    const k = toHex(publicKey), d = toHex(digest);
    let ofKey = 0, ofDigest = 0;
    for (const s of sessions.values()) if (toHex(s.publicKey) === k) { ofKey += 1; if (toHex(s.digest) === d) ofDigest += 1; }
    if (ofDigest >= limits.perDigest) return `this holder has ${ofDigest} signing sessions open for that very request: one is used or expires first`;
    if (ofKey >= limits.perKey) return `this holder has ${ofKey} signing sessions open for that key: one is used or expires first`;
    return null;
  };
  // WHO ASKS (kanban #1386): a census node whose signature over this very request is fresh, or null - an unsigned (or unprovable) ask
  async function askerOf(request) {
    const a = request && request.asker;
    if (!isAsker || !a || typeof a !== 'object' || !isHex(String(a.node || ''), 32) || !isHex(String(a.sig || ''), 64) || !Number.isFinite(Number(a.at))) return null;
    if (Math.abs(now() - Number(a.at)) > ASK_FRESH_MS) return null;
    let id = null, good = false; try { id = askId(request, Number(a.at)); good = schnorr.verify(fromHex(a.sig), id, fromHex(a.node)); } catch { good = false; }
    if (!good) return null;
    let known = false; try { known = !!(await isAsker(a.node)); } catch { known = false; }
    return known ? { node: a.node, id: toHex(id) } : null;
  }
  // THE ASKS THIS HOLDER HAS HAD (kanban #6635): ask id -> when, oldest first. An ask stays fresh at most 2 x ASK_FRESH_MS after it was first seen (its `at` may lie that far ahead or behind)
  const seen = new Map();
  /** True the first time only. Looked up and set in one synchronous step, so of two equal asks at the same moment one is taken. */
  const firstTime = (id) => {
    for (const [old, atMs] of seen) { if (now() - atMs <= 2 * ASK_FRESH_MS) break; seen.delete(old); }
    if (seen.has(id)) return false;
    if (seen.size >= askLimits.seen) seen.delete(seen.keys().next().value);
    seen.set(id, now());
    return true;
  };
  // THE ADMISSION BY ASKER (kanban #1386): a signed ask is counted against its own asker; unsigned asks share a small pool; a signed ask that finds the
  // key or the holder full takes the place of the oldest unsigned session (of that key first). Synchronous with the move that opens the session.
  const admitByAsker = (publicKey, digest, asker) => {
    const k = toHex(publicKey), d = toHex(digest);
    const open = [...sessions.entries()];
    if (asker) {
      const mine = open.filter(([, s]) => s.asker === asker && toHex(s.publicKey) === k);
      if (mine.filter(([, s]) => toHex(s.digest) === d).length >= askLimits.perAskerDigest) return `this holder has ${askLimits.perAskerDigest} signing sessions open for that request from you: one is used or expires first`;
      if (mine.length >= askLimits.perAskerKey) return `this holder has ${askLimits.perAskerKey} signing sessions open for that key from you: one is used or expires first`;
      const ofKey = open.filter(([, s]) => toHex(s.publicKey) === k).length;
      if (ofKey >= limits.perKey || sessions.size >= limits.total) {
        const anon = open.filter(([, s]) => !s.asker).sort((a, b) => (toHex(a[1].publicKey) === k ? 0 : 1) - (toHex(b[1].publicKey) === k ? 0 : 1) || a[1].atMs - b[1].atMs);
        if (!anon.length) return `this holder has ${sessions.size} signing sessions open: one is used or expires first`;
        move(anon[0][0], SESSION.COMMITTED, SESSION.USED);   // the oldest unsigned one makes room
      }
      return null;
    }
    const anon = open.filter(([, s]) => !s.asker);
    if (anon.length >= askLimits.anonymous) return `this holder has ${anon.length} unsigned signing sessions open: sign the ask with a census node key`;
    const anonKey = anon.filter(([, s]) => toHex(s.publicKey) === k);
    if (anonKey.length >= askLimits.anonymousPerKey) return `this holder has ${anonKey.length} unsigned signing sessions open for that key: sign the ask with a census node key`;
    if (anonKey.filter(([, s]) => toHex(s.digest) === d).length >= limits.perDigest) return `this holder has ${limits.perDigest} unsigned signing sessions open for that very request`;
    if (sessions.size >= limits.total) return `this holder has ${sessions.size} signing sessions open: one is used or expires first`;
    return null;
  };
  async function takeCommit(request) {
    prune();
    const signed = isAsker ? await askerOf(request) : null;
    let asker = signed && signed.node;
    // AN ASK IS FOR ONE HOLDER, ONCE (kanban #6635): another node's or a malformed one is as unsigned, never against the filer; this node's own a second time opens nothing and counts nothing
    const ask = request ? request.ask : undefined;
    if (asker && ask !== undefined) {
      if (!ask || !isHex(ask.to, 32) || !isHex(ask.nonce, 16) || ask.to !== me) asker = null;
      else if (!firstTime(signed.id)) return { ok: false, why: 'this holder has had that ask before: each ask is sent once' };
    }
    if (request && (request.asker || ask !== undefined)) { const { asker: _a, ask: _b, ...plain } = request; request = plain; }   // the check reads the request as it always did
    // THE GENERATION THE FILER NAMES (kanban #6184): signed with the ask, so taken off only here. No integer >= 0 is as not named
    let signWith = null;
    if (request && request.signWith !== undefined) { const { signWith: g, ...plain } = request; request = plain; signWith = Number.isSafeInteger(g) && g >= 0 ? g : null; }
    // BEFORE THE CHECK, since the check may cost a replay: a holder full in all, or busy checking, spends nothing on the ask
    if (!isAsker && sessions.size >= limits.total) return { ok: false, why: `this holder has ${sessions.size} signing sessions open: one is used or expires first`, busy: true };
    if (isAsker && !asker && [...sessions.values()].filter((s) => !s.asker).length >= askLimits.anonymous) return { ok: false, why: 'this holder has as many unsigned signing sessions open as it keeps: sign the ask with a census node key', busy: true };
    if (checking >= limits.checking) return { ok: false, why: `this holder is checking ${checking} requests already`, busy: true };
    let checked;
    checking += 1;
    try { checked = await check(request); } finally { checking -= 1; }
    if (!checked.ok) return checked;
    const epoch = checked.epoch ?? signWith, shares = held(checked.publicKey, epoch);   // the check's own epoch always wins
    if (!shares) return { ok: false, why: `this node holds no shares of that key${epoch === null ? '' : ` from epoch ${epoch}`}`, ...(epoch !== null && { lacks: epoch }) };
    const roster = rosterOf(checked.publicKey, shares);
    if (!roster || !Number.isInteger(roster.total) || !Number.isInteger(roster.threshold) || roster.threshold < 1 || roster.threshold > roster.total)
      return { ok: false, why: 'this node keeps no record of that key to sign by' };
    if ([...shares.shares.keys()].some((x) => !Number.isInteger(x) || x < 1 || x > roster.total)) return { ok: false, why: 'this node\'s shares are not that key\'s' };
    prune();
    const full = isAsker ? admitByAsker(checked.publicKey, checked.digest, asker)
      : sessions.size >= limits.total ? `this holder has ${sessions.size} signing sessions open: one is used or expires first` : fullFor(checked.publicKey, checked.digest);
    if (full) return { ok: false, why: full, busy: true };
    const anyShare = [...shares.shares.values()][0];
    const nonces = { hiding: nonceGenerate340(random(32), anyShare), binding: nonceGenerate340(random(32), anyShare) };
    const session = toHex(random(16)), hiding = toHex(feldmanGroup.pointFromScalar(nonces.hiding)), binding = toHex(feldmanGroup.pointFromScalar(nonces.binding));
    if (!move(session, SESSION.NONE, SESSION.COMMITTED, { nonces, digest: checked.digest, publicKey: checked.publicKey, shares, roster, hiding, binding, atMs: now(), asker }))
      return { ok: false, why: 'that session is taken' };
    return { ok: true, session, node: me, xs: [...shares.shares.keys()], hiding, binding, bind: CENSUS_SIGN_BIND, ...(Number.isSafeInteger(shares.epoch) && { epoch: shares.epoch }) };
  }
  async function takeShare({ session, signers } = {}) {
    const s = move(session, SESSION.COMMITTED, SESSION.USED);   // ONE USE, whatever comes of it
    if (!s) return { ok: false, why: 'no such session here' };
    const set = signingSetOf(signers, { me, hiding: s.hiding, binding: s.binding, held: s.shares.shares, total: s.roster.total, threshold: s.roster.threshold });
    if (!set.ok) return set;
    const z = await work({ kind: 'frostShare', id: set.mine.id, held: s.shares.shares, groupPublicKey: Uint8Array.from([0x02, ...s.publicKey]), nonces: s.nonces, message: s.digest, commitments: commitmentsOf(signers) });
    if (!z.ok) return z;
    return { ok: true, z: scalarHex(z.z) };
  }
  // THE KEY'S PUBLIC SHARES AS THIS NODE KEPT THEM (kanban #4650): the Feldman commitments its own keygen checked, so a filer that holds can name a holder whose share is junk
  const publicShares = (publicKey, epoch = null) => { const h = held(publicKey, epoch); return h && Array.isArray(h.commitments) && h.commitments.length ? h.commitments : null; };
  return { takeCommit, takeShare, sessions: () => sessions.size, stateOf, publicShares };
}

/** A seat's announced endpoint as the address its doors answer at. */
export const seatUrl = (endpoint) => String(endpoint).replace(/^ws/, 'http').replace(/(?<!\/)\/+$/, '').replace(/\/guardian$/, '');
/** The height at which `holdersAt` answers the newest generation: what a holder signs with where its check names none. */
export const NEWEST = Number.MAX_SAFE_INTEGER;
/**
 * THE GENERATION A FILER NAMES (kanban #6184): { epoch, holders: [{ key, url, ids }], total }, as the chain reads the key at `height`, by default its newest record. A holder keeps every
 * generation it finished and signs with the newest, on the chain or not; so the filer says which it asks for, and knows each holder's share numbers there. `generationAt` and `holdersOf`
 * the scan's, `urlOf(key)` where a holder is asked, `me` this node's key: not asked, its shares counted. Null where nothing can be read, never an error: the filer then asks as it always did.
 */
export async function signingGeneration({ keyHex, height = NEWEST, generationAt, holdersOf, urlOf, me = null }) {
  try {
    const g = generationAt(keyHex, height);
    if (!g) return null;
    const all = (await holdersOf(keyHex, g.height)).filter((h) => Array.isArray(h.ids) && h.ids.length);
    const holders = all.filter((h) => h.key !== me).map((h) => ({ key: h.key, ids: h.ids, url: urlOf(h.key) })).filter((h) => h.url);
    return holders.length ? { epoch: g.epoch, holders, total: all.reduce((n, h) => n + h.ids.length, 0) } : null;
  } catch { return null; }
}
const isPoint = (v) => { if (!isHex(v, 33)) return false; try { return feldmanGroup.msm([fromHex(v)], [1n]).some((b) => b !== 0); } catch { return false; } };
/**
 * A COMMIT IS WHAT THE HOLDER ASKED WOULD SEND, OR IT DOES NOT COUNT (kanban #6184, #6386). `asked` the holders known at that address (none: the form alone is read). Answers why not, or null.
 */
function commitFault(c, asked) {
  if (!isHex(c.node, 32)) return 'its commit names no node key';
  const own = asked && asked.find((h) => h.key === c.node);
  if (asked && !own) return 'its commit names another node than the holder asked there';
  if (!Array.isArray(c.xs) || !c.xs.length) return 'its commit names no shares';
  // the length first: a list of any length is never walked. No key has more shares than CENSUS_KEY_SHARES_MAX, whatever this node reads of it
  if (own && own.ids && c.xs.length !== own.ids.length) return `its commit names ${c.xs.length} shares, that holder has ${own.ids.length}`;
  if (c.xs.length > CENSUS_KEY_SHARES_MAX) return `its commit names ${c.xs.length} shares, a key has ${CENSUS_KEY_SHARES_MAX} at most`;
  if (new Set(c.xs).size !== c.xs.length || !c.xs.every((x) => Number.isInteger(x) && x > 0 && x <= CENSUS_KEY_SHARES_MAX)) return 'its commit names a share that is no share number, or one twice';
  if (own && own.ids && !c.xs.every((x) => own.ids.includes(x))) return 'its commit names shares that holder does not have';
  if (!isPoint(c.hiding) || !isPoint(c.binding)) return 'its commit carries no commitment that is a curve point';
  return null;
}
/**
 * THE FILER'S SIDE: asks holders until the threshold of shares has committed, then each of those for its share, and answers { ok, signature } or { ok: false, why, refused }. A share that does not add up shows in the
 * signature, which is checked here before anything is sent. `urls` the seats to ask, `own` this node's signer or null, `request` as `check` reads it. A holder that refuses is named in `refused`, with its reason
 * and what it handed back (`claims` and `unjudged`, a served-file payout's).
 *
 * ONE LYING HOLDER DOES NOT STOP THE KEY (kanban #4650): a holder could commit like any other and then answer no share or a junk one, and the whole try failed - every
 * try, since the next one asked the same holders. Now a try that fails on a share is made again, with fresh commits, without the holder that broke it: one that gave
 * no share is named at once; for a sum that does not add up, each share is checked against its holder's public part (z.G = s.(D + rho.E) + c.sum lambda_x.Y_x,
 * Y_x from the key's Feldman commitments: `commitments`, or this node's own record of them through `own`) and the ones that fail are named. A filer that knows no
 * commitments cannot name the liar, so it signs next with the fewest holders that reach the threshold, the least suspected first, and never again with a set
 * that already failed. At most `rounds` tries, and it fails closed: no signature leaves here unverified.
 */
// `asker` { node (hex), sign(digest) }: this filer's node key - each remote ask goes signed (kanban #1386); null: unsigned, as before
// TWO PASSES (kanban #6184): first the holders of `generation` (as signingGeneration answers it), each asked to sign with it; where that gives no signature, `urls` as always. Each pass has its own commits,
// so one set never mixes them. `total` the key's shares, by default the generation's in the first pass.
export async function gatherCensusSignature({ request, digest, publicKey, threshold, urls, own = null, fetchFn = fetch, timeoutMs = 60000, atOnce = 8, asker = null, commitments = null, rounds = 6, generation = null, total }) {
  // no threshold is no key this node reads: with none, the empty set reaches it, and the sum of no share reads as every holder's fault (kanban #6134)
  if (!Number.isInteger(threshold) || threshold < 1) return { ok: false, why: `no threshold is read for key ${toHex(publicKey).slice(0, 16)}: nobody was asked`, refused: [] };
  const refused = [];
  // THE ONE HOLDER AT AN ADDRESS, for the ask's `to` (kanban #6635): the generation's, in both passes
  const holdersAtUrl = new Map();
  for (const h of generation ? generation.holders : []) holdersAtUrl.set(h.url, [...(holdersAtUrl.get(h.url) || []), h]);
  const pass = async (g, asked) => {
    const known = publicPointsOf(commitments || (own && typeof own.publicShares === 'function' ? own.publicShares(publicKey, g ? g.epoch : null) : null), publicKey);
    const dropped = new Set(), failed = [], judged = g ? holdersAtUrl : new Map(), seen = { other: false, elsewhere: false };
    let last = null;
    for (let round = 0; round < rounds; round += 1) {
      const got = await gatherOnce({ request: g ? { ...request, signWith: g.epoch } : request, digest, publicKey, threshold, urls: asked.filter((u) => !dropped.has(u)), own: own && !dropped.has(OWN) ? own : null, fetchFn, timeoutMs, atOnce, asker, known, failed, holdersAtUrl, judged, epoch: g ? g.epoch : null, named: generation ? generation.epoch : null, total: g && total === undefined ? g.total : total, seen });
      refused.push(...got.refused);
      if (got.ok) return { got: { ...got, refused } };
      last = got;
      if (got.named && got.named.length) {
        for (const n of got.named) { dropped.add(n.ask || OWN); refused.push({ who: n.ask || 'this node', why: n.why }); }
      } else if (got.unnamed) failed.push(got.unnamed);
      else break;                                    // not enough commits, or no set left to try: another round asks the same
    }
    return { got: { ok: false, why: last.why, refused }, other: seen.other };
  };
  if (generation) {
    const first = await pass(generation, [...holdersAtUrl.keys()]);
    if (first.got.ok || !first.other) return first.got;
  }
  return (await pass(null, urls)).got;
}
const OWN = '\u0000own';
/** The key's Feldman commitments as points, or null: the first is the even group key itself, or they are another key's (kanban #4650). */
function publicPointsOf(list, publicKey) {
  if (!Array.isArray(list) || !list.length) return null;
  const points = list.map((c) => (typeof c === 'string' ? (isHex(c, 33) ? fromHex(c) : null) : c instanceof Uint8Array && c.length === 33 ? c : null));
  if (points.some((p) => !p) || toHex(points[0]) !== `02${toHex(publicKey)}`) return null;
  return points;
}
/** Sum over a node's x of lambda_x.Y_x = sum over j of C_j.(sum over x of lambda_x.x^j), one multi-scalar product (kanban #4650). */
function publicPartOf(points, all, xs) {
  const lambda = lagrangeOf(all, xs);
  const scalars = points.map(() => 0n);
  for (const x of xs) {
    let power = 1n;
    for (let j = 0; j < points.length; j += 1) { scalars[j] = (scalars[j] + lambda.get(x) * power) % CURVE_N; power = (power * BigInt(x)) % CURVE_N; }
  }
  return feldmanGroup.msm(points, scalars);
}
const CENSUS_SIGN_ANSWER_BYTES = 1048576;   // kanban #4756
const CURVE_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

const isText = (v) => typeof v === 'string' || Number.isSafeInteger(v);
/** A claim a holder hands back, as far as its taker prints it: whole (it can be nested too deep to write out), its ticket id and its statement. */
const canPrint = (c) => { try { return !!(JSON.stringify(c) + `${c.id}:${c.locked?.hash}:${c.locked?.amountMsat}`); } catch { return false; } };
/**
 * ONE HOLDER'S ANSWER AS IT MAY BE PRINTED AND COMPARED (kanban #6184): its JSON can hold an object that nothing turns into text, and one such field threw out of the whole gather, at
 * every try. Each field the filer prints or compares is a string or a safe integer, or is not there.
 */
function plain(answer) {
  if (!answer || typeof answer !== 'object') return answer;
  const drop = (o, f) => { if (o[f] !== undefined && !isText(o[f])) delete o[f]; };
  const out = { ...answer };
  for (const f of ['epoch', 'why', 'node', 'session', 'bind']) drop(out, f);
  if (out.missed && typeof out.missed === 'object') { out.missed = { ...out.missed }; drop(out.missed, 'txid'); }
  // what a refusal hands on is printed too (claims.learn): a ticket id or a claim that cannot be stays behind, the others go on
  if (Array.isArray(out.unjudged)) out.unjudged = out.unjudged.filter(isText);
  if (Array.isArray(out.claims)) out.claims = out.claims.filter(canPrint);
  return out;
}
const UNREADABLE = 'an answer that cannot be read';

/** ONE TRY: commits, a signing set, shares. A failure on a share answers `named` (the holders that broke it) or `unnamed` (the set, when nobody can be named). */
async function gatherOnce({ request, digest, publicKey, threshold, urls, own, fetchFn, timeoutMs, atOnce, asker, known, failed, holdersAtUrl, judged, epoch, named, total, seen }) {
  const post = async (url, path, body) => {
    const r = await fetchFn(`${url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    // A HOLDER'S ANSWER IS READ UP TO A CAP (kanban #4756): a commit or share answer is a few hundred bytes per x; a bare r.json() let one
    // holder stream a huge body that every filer buffered whole, on every pass. Past CENSUS_SIGN_ANSWER_BYTES the read stops and throws.
    return capAnswer(r, CENSUS_SIGN_ANSWER_BYTES).json();
  };
  /** A payout a holder says it missed (served-file-payout-run.js), as far as it has that shape. */
  const missedOf = (m) => (m && /^[0-9a-f]{64}$/.test(String(m.txid)) && Array.isArray(m.lacks) && m.lacks.length <= 1000 && m.lacks.every((i) => Number.isInteger(i) && i >= 0) ? { txid: String(m.txid), lacks: m.lacks } : null);
  const said = [], refused = [], taken = new Set();
  let have = 0;
  // A COMMIT COUNTS ONCE PER NODE AND PER x, and only from a holder that binds its xs (kanban #1155): an older one would sign another list
  const take = (who, c) => {
    if (c && c.ok && c.bind !== CENSUS_SIGN_BIND) { refused.push({ who: who || 'this node', why: 'that holder does not bind its shares into the signature (kanban #1155): it needs the update' }); return; }
    // whether a second pass is worth its time (kanban #6184)
    if (epoch !== null && c && ((c.ok && c.epoch !== epoch) || (!c.ok && c.lacks !== undefined))) seen.other = true;
    // whether `total` can be held against the numbers here (kanban #6184)
    if (epoch === null && named !== null && c && c.ok && c.epoch !== undefined && c.epoch !== named) seen.elsewhere = true;
    if (epoch !== null && c && c.ok && c.epoch !== undefined && c.epoch !== epoch) { refused.push({ who: who || 'this node', why: `it signs with the shares of epoch ${String(c.epoch).slice(0, 20)}, asked were those of ${epoch}` }); return; }
    const fault = who && c && c.ok ? commitFault(c, judged.get(who)) : null;   // this node's own commit is not a stranger's
    if (fault) { refused.push({ who, why: `${fault} (kanban #6184)` }); return; }
    const fresh = c && c.ok && Array.isArray(c.xs) && c.xs.length && c.xs.every((x) => !taken.has(x));
    if (fresh && !said.some((x) => x.node === c.node)) { said.push({ ...c, ask: who }); have += c.xs.length; for (const x of c.xs) taken.add(x); } else if (c && !c.ok) refused.push({ who: who || 'this node', why: c.why, ...(Array.isArray(c.claims) && { claims: c.claims }), ...(Array.isArray(c.unjudged) && { unjudged: c.unjudged }), ...(missedOf(c.missed) && { missed: missedOf(c.missed) }) });
  };
  // A SESSION THIS FILER WILL NOT USE IS HANDED BACK (kanban #1187): a share asked with no signers ends it at the holder, so a try that comes to nothing leaves nothing open there
  const unused = [];
  const handBack = (list) => Promise.all(list.map((c) => (c.ask ? post(c.ask, '/census-sign/share', { session: c.session, signers: [] }) : own.takeShare({ session: c.session, signers: [] })).catch(() => null)));
  // what one holder's answer makes throw refuses that holder alone (kanban #6184)
  const takeOrHandBack = (who, answer) => {
    try {
      const c = plain(answer), before = said.length;
      take(who, c);
      if (c && c.ok && typeof c.session === 'string' && said.length === before) unused.push({ ...c, ask: who });
    } catch { refused.push({ who: who || 'this node', why: UNREADABLE }); }
  };
  if (own) takeOrHandBack(null, await own.takeCommit(request).catch((e) => ({ ok: false, why: e.message })));
  // EVERY POST ITS OWN ASK (kanban #6635): signed with the holder it is for and a fresh nonce, where exactly one holder is known at that address
  const askOf = (url) => {
    const at = holdersAtUrl.get(url);
    return signAsk(at && at.length === 1 && isHex(at[0].key, 32) ? { ...request, ask: { to: at[0].key, nonce: toHex(random(16)) } } : request, asker);
  };
  const left = [...urls];
  while (have < threshold && left.length) {
    await Promise.all(left.splice(0, atOnce).map(async (u) => takeOrHandBack(u, await post(u, '/census-sign/commit', asker ? askOf(u) : request).catch((e) => ({ ok: false, why: e.message })))));
  }
  if (have < threshold) { await handBack([...said, ...unused]); return { ok: false, why: `${have} of the ${threshold} shares of that key answered`, refused }; }
  // AFTER A SUM THAT NAMED NOBODY (kanban #4650): the fewest holders that reach the threshold, the least suspected first, and never a set that already failed
  let chosen = said;
  if (failed.length) {
    const keyOf = (c) => c.ask || OWN;
    const suspicion = (c) => failed.filter((f) => f.has(keyOf(c))).length;
    const order = [...said].sort((a, b) => suspicion(a) - suspicion(b) || (a.node < b.node ? -1 : 1));
    chosen = [];
    let count = 0;
    for (const c of order) { if (count >= threshold) break; chosen.push(c); count += c.xs.length; }
    const keys = new Set(chosen.map(keyOf));
    if (failed.some((f) => [...f].every((k) => keys.has(k)))) { await handBack([...said, ...unused]); return { ok: false, why: 'the shares of every set of these holders that reaches the threshold do not add up to a signature of that key', refused }; }
    unused.push(...said.filter((c) => !chosen.includes(c)));
  }
  if (unused.length) await handBack(unused);
  const signers = [...chosen].sort((a, b) => (a.node < b.node ? -1 : 1)).map((c, i) => ({ id: i + 1, node: c.node, xs: c.xs, hiding: c.hiding, binding: c.binding, session: c.session, ask: c.ask }));
  const wire = signers.map(({ id, node, xs, hiding, binding }) => ({ id, node, xs, hiding, binding }));
  const answers = await Promise.all(signers.map(async (s) => {
    const body = { session: s.session, signers: wire };
    const answer = await (s.ask ? post(s.ask, '/census-sign/share', body) : own.takeShare(body)).catch((e) => ({ ok: false, why: e.message }));
    try { return plain(answer); } catch { return { ok: false, why: UNREADABLE }; }
  }));
  // A HOLDER THAT GAVE NO SHARE, OR NO SCALAR, IS NAMED (kanban #4650), and the next try goes without it
  const zOf = (a) => (a && a.ok && isHex(a.z, 32) ? BigInt(`0x${a.z}`) : null);
  const missing = signers.filter((s, i) => { const z = zOf(answers[i]); return z === null || z <= 0n || z >= CURVE_N; });
  // A SHARE NUMBER PAST THE KEY'S TOTAL (kanban #6184): who named it is left out of the next try
  const outside = missing.length && !seen.elsewhere && Number.isInteger(total) ? signers.filter((s) => s.ask && s.xs.some((x) => x > total)) : [];
  if (outside.length) return { ok: false, why: `a holder names a share past the ${total} of that key`, refused, named: outside.map((s) => ({ ask: s.ask, why: `names a share past the ${total} of that key` })) };
  if (missing.length) {
    return { ok: false, why: `${missing[0].node.slice(0, 16)} gave no share: ${answers[signers.indexOf(missing[0])] && answers[signers.indexOf(missing[0])].why}`, refused,
      named: missing.map((s) => ({ ask: s.ask, why: `gave no share: ${String((answers[signers.indexOf(s)] || {}).why || 'none').slice(0, 200)}` })) };
  }
  const groupPublicKey = Uint8Array.from([0x02, ...publicKey]);
  const list = commitmentsOf(signers);
  const { signature } = aggregate340({ commitments: list, message: digest, groupPublicKey, shares: answers.map(zOf), curve: feldmanGroup });
  let good = false; try { good = schnorr.verify(signature, digest, publicKey); } catch { good = false; }
  if (good) return { ok: true, signature, signers: signers.map((s) => s.node), shares: signers.reduce((n, s) => n + s.xs.length, 0), refused };
  const why = `the ${signers.length} shares do not add up to a signature of that key`;
  if (known) {
    const all = signers.flatMap((s) => s.xs);
    const broke = signers.filter((s, i) => !verifyNodeShare340({ id: s.id, share: zOf(answers[i]), publicPart: publicPartOf(known, all, s.xs), groupPublicKey, message: digest, commitments: list, curve: feldmanGroup }));
    if (broke.length) return { ok: false, why, refused, named: broke.map((s) => ({ ask: s.ask, why: 'its signature share does not match its public share of the key' })) };
  }
  return { ok: false, why, refused, unnamed: new Set(signers.map((s) => s.ask || OWN)) };
}
