// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PORTABLE WALLET, CLIENT SIDE (kanban #3930 step 3, #3995; spec §24C.1, rulings 11948, 11958-11961, 11980, 11982). The player signs in
// with a private sign-in name and a PIN on the login page (§24C.3-§24C.5: never on a node's page); this module is what that page runs. It
// talks to the sync servers' doors (arena-node sync-service.js, step 2) with the crypto of step 1 (sync-crypto.js) and touches no storage
// and no DOM: the page hands in the servers, a fetch and the seed, and gets the seed back.
//
//   syncServersFrom({ seats })              the census's sync servers, read from GET /sync-servers at a few seats; each announcement
//                                           checked here (BIP-340 by the node key; the oprf_pub used is the signed one)
//   drawSyncServers(servers, { count })     at random, weighted by bond, three (count) different operator_ids and hosts (§24C.1 C5)
//   createPortableWallet({ name, pin, seed, servers })    K random, Shamir t of n, one share per drawn server, the blob { v, seed, set }
//   signInPortableWallet({ name, pin, servers })          every server asked for its lookup id; the newest rev that opens wins
//   resharePortableWallet({ signedIn, servers, ... })     a new K to a full set (a server gone, or a new PIN), the old set never left short
//   unlockPortableWallet({ name, seed, servers })         SYNC_UNLOCK by the owner key where a record is locked
//
// HOW A RECORD IS WRITTEN (the create flow of kanban #3994 Q4, its default until spec rules): POST /sync/eval answers 404 for an unknown id,
// so the wallet first writes a PLACEHOLDER at rev 1 signed by the owner key (the seed's child; random auth key, share and blob), evaluates
// the PIN (one try), writes the real record at a higher rev signed by the owner key, and opens with the eval's nonce (the try forgiven, and
// the record proven to carry the auth key of this PIN). Rev 1 is therefore never a real record: a create writes rev 2 (3 or 4 when it is made
// again, #6115), a re-share max + 1.
//
// WHAT A RE-SHARE MUST NEVER DO: leave neither the old nor the new rev with a threshold of holders. It writes the servers new to the set
// first and replaces the old holders only after; with a full set of n >= 2t - 1 (2 of 3, 3 of 5: the shapes this wallet makes) the new rev
// reaches t before the old one falls below t at every step.
//
// THE SIGN-IN NAME IS PRIVATE (§24C.1): the servers keep only ids; a name is guessable, so a wrong PIN costs a try at each server asked.
// Anybody who knows a name can put records under it (first come), so no count of evaluations stops a sign-in (kanban #6131): every server
// holding the name is asked, at most once each, until a wallet opens. A wallet alone under its name is held by its own servers only, so a
// mistyped PIN still costs one try at each of them: three (2 of 3).
//
// NO ONE SERVER CAN TEST THE PIN (kanban #4588): records are version 2 (sync-crypto.js) - the share masked by the server's POPRF output, the
// auth key from K. A server answers its record with the evaluation; the page joins K from a threshold of masked shares and opens the blob,
// which is the one check of the PIN, and only then signs the opens (which forgive the tries) with the K-derived auth key. The page never
// signs with a key of one server's output alone - a server that answers no version 2 record gets no open, so it cannot turn the page's
// signature into an offline PIN test either. A wrong PIN is told by no subset of the shares opening the blob, not by a server's refusal.
import * as S from './sync-crypto.js';
import { endpointRoot, nodeEndpointRefusal, localHostName } from './node-discovery.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { peerAnswer } from '../../arena-protocol/src/peer-answer.js';
import { wordsFor } from './bip39.js';
import { sha256 } from '@noble/hashes/sha2.js';

export const PORTABLE_SECRET_MIN = 6;

/**
 * IN PLAIN WORDS (kanban #5186, owner playtest 2026-12-16: "opening the share at <a node's host>" - "versteht keiner"): what the login page
 * shows a player is plain English - no shares, sync servers, revs, thresholds, node ids or host names. An error a player reads carries the
 * technical reason in `detail` (the page logs it to the console only) and a `code` the page's retry rules go by, not the wording.
 * onStep(text, detail): `text` for the player, `detail` for the console.
 */
export function plainError(message, { code = null, detail = null } = {}) {
  const e = new Error(message);
  if (code) e.code = code;
  if (detail) e.detail = detail;
  return e;
}
export const SIGNIN_CODE = Object.freeze({ TOO_FEW: 'too-few-answered', SILENT: 'not-found-some-silent', NO_WALLET: 'no-wallet', WRONG: 'wrong-name-or-pin',
  WAIT: 'wait', LOCKED: 'locked', OLD_FORMAT: 'old-format', TWO_WALLETS: 'two-wallets',
  UNREAD: 'records-unread' });
export const SAVE_CODE = Object.freeze({ FEW_SERVERS: 'too-few-backup-nodes', REFUSED: 'backup-refused', NOT_WRITTEN: 'backup-not-written', TAKEN: 'name-taken',
  LIMITED: 'too-many-new-wallets' });
// kanban #5186 (measured on the live seats: every seat answered 429 "too many new records from this address" and the page said "a backup node
// did not answer"): when every refusal was the seats' limit of new wallets per address, that is what the player is told
// kanban #5193: with the wait the seats named (retry-after, the soonest of them) - "again in about 40 minutes", not only "later"
const waitSay = (s) => (!Number.isFinite(s) || s <= 0 ? 'later' : s <= 90 ? 'in about a minute' : s < 5400 ? `in about ${Math.ceil(s / 60)} minutes` : `in about ${Math.round(s / 3600)} hours`);
export const limitedSay = (waitS = null) => {
  const s = Number(waitS);
  const when = waitSay(s);
  return `Too many new wallets were created from your internet connection recently. Please try again ${when}.`;
};
export const SYNC_DOOR_MS = 10000;
// kanban #6131: one evaluation of a sign-in. They go one server after another: 14 servers x 4 s stay inside the 60 s a server keeps the
// first one's nonce and inside the 120 s of the page
const SIGNIN_EVAL_MS = 4000;
const SEATS_ASKED_MOST = 5;
const SEATS_ASKED_EVER = 16;     // kanban #4531: the most seats one read of the list asks
const SEATS_AGREEING_LEAST = 2;   // kanban #4861: a server one seat alone names is never taken, whatever answered
const HOLDERS_TAKEN_LEAST = 2;    // kanban #4614: servers holding a real record under a name before create calls it taken
const ROWS_PER_SEAT_MOST = 256;   // kanban #4861: a seat's list is cut here (the census has a few dozen sync servers)
const randomBytes = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));

/** Why `pin` is not taken as a PIN or password, or null: at least 6 characters (a PIN of 6 digits, or a longer password), at most 128. */
export function portableSecretRefusal(pin) {
  const s = String(pin ?? '');
  if ([...s].length < PORTABLE_SECRET_MIN) return `Your password must be at least ${PORTABLE_SECRET_MIN} characters.`;
  if (s.length > 128) return 'Your password can be at most 128 characters.';
  if (/^\s|\s$/.test(s)) return 'Your password cannot start or end with a space.';
  return null;
}
/** Why `name` is not a sign-in name, or null (3..32 of a-z 0-9 . _ - after NFKC and lower case). */
export const signInNameRefusal = (name) => (S.syncName(name) ? null : 'Your username must be 3 to 32 characters: letters a-z, digits, dots, dashes or underscores.');
/** Threshold and count this wallet makes: 2 <= t, n <= 5, n >= 2t - 1 (so a re-share never leaves both revs short). */
export function shapeRefusal(threshold, count) {
  if (!Number.isInteger(threshold) || !Number.isInteger(count) || threshold < 2 || count < threshold || count > S.SYNC_MAX_COUNT) return `2 <= threshold <= count <= ${S.SYNC_MAX_COUNT}`;
  if (count < 2 * threshold - 1) return `a wallet of ${threshold} of ${count} cannot be re-shared safely: count is at least 2 x threshold - 1`;
  return null;
}

// ---- the doors

/** One door of one server: { status, body, retryAfter } - a network failure is status 0. */
async function door(fetcher, root, path, { method = 'GET', body = null, ms = SYNC_DOOR_MS } = {}) {
  try {
    const init = { method, headers: body ? { 'content-type': 'application/json' } : {}, ...(body ? { body: JSON.stringify(body) } : {}) };
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') init.signal = AbortSignal.timeout(ms);
    const r = await fetcher(`${root}${path}`, init);
    let b = null; try { b = peerAnswer(await r.json()); } catch { b = null; }   // kanban #6209: an object readable as text, or none
    const ra = r.headers && typeof r.headers.get === 'function' ? Number(r.headers.get('retry-after')) : NaN;
    return { status: r.status, body: b, retryAfter: Number.isFinite(ra) ? ra : null };
  } catch (e) { return { status: 0, body: null, why: String((e && e.message) || e) }; }
}

// THE HOST a server runs on, for "three different hosts": its name. On a devnet page (localOk) a local name counts with its port - every node
// of a devnet is on the one machine, and the rule would leave it one server
const hostOf = (root, localOk = false) => {
  try { const u = new URL(root); return localOk && localHostName(u.hostname) ? u.host.toLowerCase() : u.hostname.toLowerCase(); } catch { return root; }
};

/**
 * The sync servers of the census, from GET /sync-servers at up to five of `seats` (node roots): one per node key, the newest valid
 * announcement; an announcement whose signature does not verify, or that names another node or oprf key than the row, is dropped.
 * -> [{ node (hex), nodeKey (32), operatorId, bondSats (BigInt), root, host, oprfPub (32), atMs }].
 *
 * NO ONE SEAT DECIDES (kanban #4538): the announcement signs only node, oprf key and time - the row's endpoint, operatorId and bondSats are
 * the seat's word. A server is kept only when more than half of the seats that answered name it with the same endpoint and operatorId, and
 * its bond is the lower median of what those seats say. One seat can no longer add servers of its own (nor inflate a bond, nor move an
 * endpoint) and so draw a threshold of a new wallet's shares onto servers whose OPRF keys it holds.
 *
 * NOR ONE ANSWERING SEAT, NOR SEATS OUTSIDE THE CENSUS (kanban #4861, prepub K-04): a majority of one is one - when only the picked seat
 * answered, it alone chose every server. A server is now kept only when at least two seats name it alike (with none answering besides, no
 * server: fail closed); `census` (the node keys of the census the page checked against the chain, a Set or array of hex) when given keeps
 * only its nodes, so seats that agree still cannot add servers of their own; a seat's list is read up to 256 rows.
 */
//
// QUICK (kanban #4531, the owner 2026-12-13: sign-in sat 10+ s on "finding the sync servers"; two of the fourteen seats answered nothing):
// `most` seats are asked at once (default five, at most 16) and the list is read as soon as `quorum` of them answered (default: every seat
// asked, as before; never fewer than two - #4861) or `ms` ran out; the rules above apply to the seats that answered by then.
export async function syncServersFrom({ seats, fetcher = fetch, localOk = false, ms = SYNC_DOOR_MS, census = null, most = SEATS_ASKED_MOST, quorum = Infinity } = {}) {
  const inCensus = census ? new Set([...census].map((k) => String(k).toLowerCase())) : null;
  const asked = (seats || []).slice(0, Math.max(1, Math.min(Number(most) || SEATS_ASKED_MOST, SEATS_ASKED_EVER)));
  const need = Math.max(SEATS_AGREEING_LEAST, Number(quorum) || 0);
  const lists = await new Promise((done) => {
    const got = asked.map(() => ({ status: 0, body: null }));
    let left = asked.length, ok = 0, over = false;
    if (!left) { done(got); return; }
    asked.forEach((s, i) => door(fetcher, String(s).replace(/\/+$/, ''), '/sync-servers', { ms }).then((l) => {
      if (over) return;
      got[i] = l;
      if (l.status === 200 && l.body && Array.isArray(l.body.servers)) ok++;
      if (--left === 0 || ok >= need) { over = true; done(got.slice()); }
    }));
  });
  // per node key and (endpoint, operatorId): each seat's newest row for it (a seat counts once)
  const byNode = new Map();
  let answered = 0;
  lists.forEach((l, seat) => {
    if (l.status !== 200 || !l.body || !Array.isArray(l.body.servers)) return;
    answered++;
    for (const row of l.body.servers.slice(0, ROWS_PER_SEAT_MOST)) {
      const s = serverOfRow(row, { localOk });
      if (!s || (inCensus && !inCensus.has(s.node))) continue;   // kanban #4861: only the checked census's nodes
      const claims = byNode.get(s.node) || new Map(); byNode.set(s.node, claims);
      const key = JSON.stringify([s.root, s.operatorId]);
      const bySeat = claims.get(key) || new Map(); claims.set(key, bySeat);
      if (!bySeat.has(seat) || bySeat.get(seat).atMs < s.atMs) bySeat.set(seat, s);
    }
  });
  const out = [];
  for (const claims of byNode.values()) {
    let top = null;
    for (const bySeat of claims.values()) if (!top || bySeat.size > top.size) top = bySeat;
    if (!top || top.size * 2 <= answered || top.size < SEATS_AGREEING_LEAST) continue;   // kanban #4538: a majority of the answering seats; #4861: never one seat alone
    const rows = [...top.values()];
    const bonds = rows.map((r) => r.bondSats).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const newest = rows.reduce((a, r) => (r.atMs > a.atMs ? r : a));
    out.push({ ...newest, bondSats: bonds[(bonds.length - 1) >> 1] });
  }
  return out.sort((a, b) => (a.node < b.node ? -1 : 1));
}
/** One row of GET /sync-servers, checked: or null. */
export function serverOfRow(row, { localOk = false } = {}) {
  try {
    if (!row || typeof row.announce !== 'string' || !/^[0-9a-f]+$/i.test(row.announce)) return null;
    const a = S.decodeSyncAnnounce(fromHex(row.announce.toLowerCase()));
    if (!a.valid || a.version !== S.SYNC_VERSION) return null;
    const node = toHex(a.node);
    if (String(row.node || '').toLowerCase() !== node) return null;
    if (row.oprfPub && String(row.oprfPub).toLowerCase() !== toHex(a.oprfPub)) return null;
    if (!row.endpoint || nodeEndpointRefusal(row.endpoint, { localOk })) return null;
    const root = endpointRoot(row.endpoint);
    if (!root) return null;
    const bond = /^\d{1,20}$/.test(String(row.bondSats)) ? BigInt(row.bondSats) : 0n;
    if (bond <= 0n) return null;
    return { node, nodeKey: a.node, operatorId: String(row.operatorId || ''), bondSats: bond, root, host: hostOf(root, localOk), oprfPub: a.oprfPub, atMs: Number(a.atMs) };
  } catch { return null; }
}

// ---- the draw

/** A uniform BigInt in [0, n) from random bytes (rejection sampling). */
function below(n, random) {
  const bits = n.toString(2).length, bytes = Math.ceil(bits / 8), mask = (1n << BigInt(bits)) - 1n;
  for (;;) {
    let v = 0n; for (const b of random(bytes)) v = (v << 8n) | BigInt(b);
    v &= mask;
    if (v < n) return v;
  }
}
const operatorOfServer = (s) => s.operatorId || `node:${s.node}`;

/**
 * THE DRAW THAT REPLACES A SERVER WHICH REFUSED ITS SHARE (kanban #5121): one server of `free` by the rule the set was drawn with - `sameOperator`
 * (testnet, #4532: any operator, distinct hosts) or the operator rule. Read when called, so a set whose rule was settled after this was made
 * is replaced by that rule. -> ({ keep, avoid }) => [server].
 */
export const replacementDraw = (free, o = {}) => ({ keep = [], avoid = [] } = {}) => drawSyncServers(free, { count: 1, keep, avoid, ...(o.random ? { random: o.random } : {}), ...(o.sameOperator ? { anyOperator: true } : {}) });

/**
 * `count` servers of `servers`, at random weighted by bond, no two of one operator_id and no two on one host (§24C.1 C5 - never derived
 * from the name). `keep`: servers already in the set (their operators and hosts are taken); `avoid`: node hexes not to draw.
 * -> the drawn servers (keep not included). Throws when the census has too few distinct operators.
 */
export function drawSyncServers(servers, { count = S.SYNC_DEFAULT.count, keep = [], avoid = [], random = randomBytes, anyOperator = false } = {}) {
  const operatorOf = anyOperator ? (s) => `node:${s.node}` : operatorOfServer;   // kanban #4532: testnet only - see createPortableWallet
  const ops = new Set(keep.map(operatorOf)), hosts = new Set(keep.map((s) => s.host)), nodes = new Set([...keep.map((s) => s.node), ...avoid]);
  const out = [];
  while (out.length < count) {
    const pool = (servers || []).filter((s) => !nodes.has(s.node) && !ops.has(operatorOf(s)) && !hosts.has(s.host) && s.bondSats > 0n);
    if (!pool.length) throw new Error(`the census has ${out.length + keep.length} sync servers of different operators and hosts for this wallet, ${count + keep.length} are needed`);
    const total = pool.reduce((a, s) => a + s.bondSats, 0n);
    let at = below(total, random), pick = pool[pool.length - 1];
    for (const s of pool) { if (at < s.bondSats) { pick = s; break; } at -= s.bondSats; }
    out.push(pick); nodes.add(pick.node); ops.add(operatorOf(pick)); hosts.add(pick.host);
  }
  return out;
}

// ---- one record at one server

const probe = async (fetcher, s, name, ms = SYNC_DOOR_MS) => {
  const id = S.lookupId(s.nodeKey, name);
  const r = await door(fetcher, s.root, `/sync/record?id=${toHex(id)}`, { ms });
  // kanban #4614: one server's answer is read inside its own check - a rev that is no u64 decimal, or a threshold / count out of the record
  // format's range, makes that server 'not answered' (neither held nor free), never a throw out of the Promise.all over every server
  if (r.status === 200 && r.body && r.body.exists === true) {
    const { rev, threshold, count } = r.body;
    const ok = typeof rev === 'string' && /^\d{1,20}$/.test(rev) && BigInt(rev) < (1n << 64n)
      && Number.isInteger(threshold) && Number.isInteger(count) && threshold >= 2 && threshold <= count && count <= S.SYNC_MAX_COUNT;
    if (ok) return { server: s, id, rev: BigInt(rev), threshold, count, locked: r.body.locked === true, exists: true };
    return { server: s, id, exists: null, status: r.status };
  }
  if (r.status === 404) return { server: s, id, exists: false };
  return { server: s, id, exists: null, status: r.status };   // not answered: neither held nor free
};

/** POST /sync/eval + finalize: -> { out, nonce, record } or { status, why, retryAfter }. Counts one try at that server. `record`: the
 * bytes the server answered with the evaluation (kanban #4588: where the masked share comes from), or null. */
async function evaluateAt(fetcher, s, id, pin, ms = SYNC_DOOR_MS) {
  const b = S.blindPin(pin, id, s.oprfPub);
  const e = await door(fetcher, s.root, '/sync/eval', { method: 'POST', body: { id: toHex(id), blinded: toHex(b.blinded) }, ms });
  if (e.status !== 200 || !e.body) return { status: e.status, why: (e.body && e.body.why) || e.why || `eval answered ${e.status}`, retryAfter: e.retryAfter };
  let out;
  try { out = S.finalizePin(pin, id, b, { evaluated: fromHex(e.body.evaluated), proof: fromHex(e.body.proof) }); }
  catch { return { status: -1, why: 'the server\'s evaluation does not prove its announced key' }; }
  const record = typeof e.body.record === 'string' && /^[0-9a-f]+$/i.test(e.body.record) && e.body.record.length <= S.SYNC_RECORD_MAX * 2 ? fromHex(e.body.record.toLowerCase()) : null;
  if (typeof e.body.nonce !== 'string' || !/^[0-9a-f]{32}$/i.test(e.body.nonce)) return { status: -1, why: 'the server answered no nonce of 16 bytes' };
  return { out, nonce: fromHex(e.body.nonce.toLowerCase()), triesLeft: e.body.tries_left, record };
}

/** kanban #4588: the version 2 record a server answered with its evaluation, checked against what was asked - or null. */
function evalRecordOf(e, id, rev) {
  let rec; try { rec = e.record && S.decodeSyncRecord(e.record); } catch { return null; }
  if (!rec || rec.version !== S.SYNC_RECORD_VERSION || !rec.valid || toHex(rec.id) !== toHex(id) || rec.rev !== rev) return null;
  // kanban #6131: only a record its OWNER key signed. A record signed by the auth key it names itself can name anybody's owner key and blob
  // and would take a place in that wallet's group (no page writes one)
  if (rec.signer !== S.SIGNER_OWNER) return null;
  let y; try { y = S.unmaskShare(e.out, id, rec.encShare); } catch { return null; }
  return { rec, x: rec.index, y };
}
/** All `k`-subsets of `list` with distinct share indexes (a list is one group of groupShare, at most SYNC_MAX_COUNT = 5: at most 10). */
function subsetsOf(list, k, from = 0, pick = []) {
  if (pick.length === k) return [pick];
  const out = [];
  for (let i = from; i < list.length; i++) if (!pick.some((p) => p.x === list[i].x)) out.push(...subsetsOf(list, k, i + 1, [...pick, list[i]]));
  return out;
}

/**
 * kanban #6131: THE SHARES THAT CAN BELONG TOGETHER - one rev, threshold, count, owner key and blob: a wallet writes the same blob into each
 * record of its set, and at most `count` of them. A group takes no more than `count` records, whatever share numbers they claim, so the joins
 * stay few whatever is planted. -> the group `s` was put into, or null (full: `s` is not joined).
 */
function groupShare(groups, s) {
  const k = `${s.h.rev}/${s.rec.threshold}/${s.rec.count}/${toHex(s.rec.ownerPub)}/${toHex(s.rec.blob)}`;
  const list = groups.get(k) || [];
  if (list.length >= s.rec.count) return null;
  list.push(s); groups.set(k, list);
  return list;
}

/** POST /sync/open with `auth` (kanban #4588: the record's K-derived auth key): -> { record (decoded) } or { status, why }. */
async function openAt(fetcher, s, id, auth, nonce) {
  const o = await door(fetcher, s.root, '/sync/open', { method: 'POST', body: { id: toHex(id), nonce: toHex(nonce), sig: toHex(S.signOpen(auth.secret, id, nonce)) } });
  if (o.status !== 200 || !o.body || typeof o.body.record !== 'string') return { status: o.status, why: (o.body && o.body.why) || o.why || `open answered ${o.status}` };
  let rec; try { rec = S.decodeSyncRecord(fromHex(o.body.record)); } catch (e) { return { status: -1, why: `the server answered no SYNC_RECORD: ${e.message}` }; }
  if (toHex(rec.id) !== toHex(id) || toHex(rec.authPub) !== toHex(auth.pub) || !rec.valid) return { status: -1, why: 'the server answered another record than the one this PIN opens' };
  return { record: rec };
}

const putRecord = (fetcher, s, bytes) => door(fetcher, s.root, '/sync/record', { method: 'PUT', body: { record: toHex(bytes) } });

export const CREATE_TRIES_MOST = 3;    // kanban #6115: how often a create makes the wallet in all
const FORGET_MS = 4000;                // kanban #6115: how long the drop of a failed try's share, and the server's time for it, are waited for

/** The server's own time in ms, from the answer it signs over the asker's nonce (GET /release), or null. A browser shows a page no Date header of another origin. */
async function serverTimeMs(fetcher, s) {
  const nonce = toHex(randomBytes(16));
  const r = await door(fetcher, s.root, `/release?nonce=${nonce}`, { ms: FORGET_MS });
  return r.status === 200 && r.body && r.body.nonce === nonce && Number.isSafeInteger(r.body.atMs) && r.body.atMs > 0 ? r.body.atMs : null;
}

/**
 * SYNC_FORGET by the owner key of this seed at each server of `set` for this name (kanban #6115: what a failed try of a create left there).
 * A server drops only a record that names this key, so nobody else's. A server takes it only with a time within 10 minutes of its own clock:
 * refused (400) with this device's time, it is sent again with the time that server says. No answer or a 5xx is asked once more, as a write
 * is. -> Set of the node hexes that did not confirm (200 dropped, 404 none).
 *
 * `late`: a node whose drop got no clear answer is added, also when the repeat was answered - that drop may still arrive, and it names no rev:
 * it would delete what a later try of this press (the same owner key) wrote there.
 */
async function dropShares({ name, seed, servers, fetcher = fetch, nowMs = () => Date.now() }, set, late) {
  const owner = S.ownerKeyOf(seed), left = new Set();
  await Promise.all(set.map(async (node) => {
    const s = servers.find((x) => x.node === node);
    const id = S.lookupId(s.nodeKey, name);
    const forget = async (atMs) => {
      const r = await door(fetcher, s.root, '/sync/forget', { method: 'POST', ms: FORGET_MS,
        body: { forget: toHex(S.encodeSyncForget({ id, atMs }, { signer: S.SIGNER_OWNER, secret: owner.secret })) } });
      if (r.status === 0 || r.status >= 500) late.add(node);
      return r;
    };
    const drop = async () => {
      const r = await forget(nowMs());
      const at = r.status === 400 ? await serverTimeMs(fetcher, s) : null;
      return at === null ? r : forget(at);
    };
    let r = await drop();
    if (r.status === 0 || r.status >= 500) { await new Promise((done) => setTimeout(done, COMMIT_AGAIN_MS)); r = await drop(); }
    if (r.status !== 200 && r.status !== 404) left.add(node);
  }));
  return left;
}

/** The placeholder at rev 1 (owner-signed; random auth key, share, blob) that lets POST /sync/eval evaluate under a new id. */
function placeholderBytes(id, owner, { threshold, count }, random) {
  const blob = random(28 + 16);
  // auth_pub all zero: "no PIN yet" (ruling 12028 Q4) - never opened, dropped by the server 24 h after this rev 1 unless rev 2 follows
  return S.encodeSyncRecord({ id, rev: 1, threshold, count, index: 1, authPub: new Uint8Array(32), ownerPub: owner.pub, encShare: random(60), blob },
    { signer: S.SIGNER_OWNER, secret: owner.secret });
}

/**
 * PHASE 1 at one server: a record under `id` there (a placeholder when there is none), then the PIN evaluated: -> { out, nonce } or a
 * refusal { why, taken? }. `held`: what the probe found (exists true/false).
 */
async function prepareAt(fetcher, s, id, pin, owner, shape, held, random) {
  if (held === false) {
    const p = await putRecord(fetcher, s, placeholderBytes(id, owner, shape, random));
    if (p.status === 409) return { why: 'the name is taken at this server', taken: true };
    if (p.status !== 201) return { why: `${(p.body && p.body.why) || p.why || `the placeholder answered ${p.status}`}${p.retryAfter ? `, again in ${p.retryAfter} s` : ''}`, limited: p.status === 429, retryAfter: p.retryAfter };
  }
  const e = await evaluateAt(fetcher, s, id, pin);
  if (!e.out) return { why: e.why, retryAfter: e.retryAfter };
  // kanban #6131: a held record that names another owner takes no write of ours - said here, before anything is written
  let rec = null; try { rec = e.record && S.decodeSyncRecord(e.record); } catch { rec = null; }
  return held && rec && toHex(rec.ownerPub) !== toHex(owner.pub) ? { why: 'another wallet\'s record is there', foreign: true } : e;
}

/**
 * kanban #6131: may the records of `rest` (the targets still to write, in order) be written after `done` new ones? At every step, also when
 * the very next write fails, t servers must hold the new rev or t good records must still be untouched.
 */
function staysOpen(rest, done, threshold) {
  for (let j = 0; j <= rest.length; j++) if (Math.max(done + j, rest.slice(j).filter((t) => t.good).length) < threshold) return false;
  return true;
}

export const COMMIT_AGAIN_MS = 1000;   // kanban #6115: the wait before a write without an answer is asked once more
/** PHASE 2 at one server: the real record at `rev`, owner-signed, then (when a nonce is open) the open that proves it and forgives the try. */
async function commitAt(fetcher, s, prep, { id, rev, threshold, count, index, share, blob, owner, K, notes = null }) {
  // kanban #4588: version 2 - the share masked by this server's output, the auth key from K (no PIN test for this server alone)
  const auth = S.recordAuthKeyOf(K, id);
  const encShare = S.maskShare(prep.out, id, share);
  const bytes = S.encodeSyncRecord({ version: S.SYNC_RECORD_VERSION, id, rev, threshold, count, index, authPub: auth.pub, ownerPub: owner.pub, encShare, blob }, { signer: S.SIGNER_OWNER, secret: owner.secret });
  const whyOf = (a) => (a.body && a.body.why) || a.why || `the write answered ${a.status}`;
  let w = await putRecord(fetcher, s, bytes), repeated = false;
  // kanban #6115 (a create, which hands in `notes`): no answer, a cut connection or a 5xx is asked once more. A clear refusal is not, and
  // neither is 507 "full" (ruling 12028 Q3: that server is not retried)
  if (notes && (w.status === 0 || (w.status >= 500 && w.status !== 507))) {
    notes.push(`the write at ${s.node.slice(0, 16)} was repeated (${whyOf(w)})`);
    await new Promise((r) => setTimeout(r, COMMIT_AGAIN_MS));
    w = await putRecord(fetcher, s, bytes); repeated = true;
  }
  // the first write may have arrived with only its answer lost: the server then refuses the rev as not higher (409) - the open tells whether
  // the record it holds is this one (auth key from this K, this rev)
  const maybeThere = repeated && w.status === 409 && !!prep.nonce;
  // kanban #6115: `refused` - the one write sent was answered with a clear no, so no share is there; else one may be
  if (!maybeThere && w.status !== 200 && w.status !== 201) return { ok: false, why: whyOf(w), refused: !repeated && ((w.status >= 400 && w.status < 500) || w.status === 507) };
  if (prep.nonce) {
    const o = await openAt(fetcher, s, id, auth, prep.nonce);
    // the write stands (owner-signed, its rev answered); only the proof and the forgiven try are missing - said, not fatal
    if (!o.record) return maybeThere ? { ok: false, why: `${whyOf(w)}, and it did not open: ${o.why}` } : { ok: true, rev, unproven: o.why };
    if (o.record.rev !== BigInt(rev)) return { ok: false, why: `the server opened rev ${o.record.rev}, not the rev ${rev} just written` };
  }
  return { ok: true, rev };
}

// ---- create, sign in, re-share

/**
 * WRITE A SET (create and re-share): `targets` [{ server, id, held, prep? }] in write order (servers new to the set first), K split t of n,
 * the blob sealed at `rev` under K. Phase 1 (placeholders + evaluations) for every target without a prep; a target refused there is replaced
 * by a fresh draw (when `draw` is given) - before any real record is written, so the set named in the blob is the set written. Phase 2: a
 * failure stops the writes there and says so. -> { set, rev, written, failed: { server, why, refused } }.
 * kanban #6131: THE ORDER OF THE WRITES is not the order of the set - servers new to it first, then kept members without a good record
 * (`good`: a record at the rev opened, unlocked), the good ones last; inside each part in the set's order. Before the first good record is
 * written over, staysOpen is asked; when no order can give it (the new and the good records left are fewer than 2t - 1: a kept member took
 * no write, or a 2 of 2 wallet) the writes stop there, failed, and the old records stand. A kept member without a good record that answers
 * the write with a clear no does not end it: the others are written while t new records can still be reached (`failed` names it).
 */
async function writeSet({ fetcher, name, pin, seed, servers, targets, threshold, count, rev, nowMs, random, draw, onStep, nwc = null, entropy = null, notes = null }) {
  const owner = S.ownerKeyOf(seed), shape = { threshold, count };
  const avoid = new Set(targets.map((t) => t.server.node));
  const ready = [];
  // kanban #5193 (measured: 7 of 9 seats at their limit of new records for this address, 2 silent - the player read "a backup node did not
  // answer"): the refusals of the whole write are counted; when most were that limit, the player is told it, with the seats' soonest wait
  let refusals = 0, limits = 0, waitS = null;
  const limitedMost = () => limits > 0 && 2 * limits >= refusals;
  for (let i = 0; i < targets.length; i++) {
    let t = targets[i], refused = '';
    for (let tries = 0; ; tries++) {
      if (!t.prep) {
        onStep(`${refused ? 'Trying another node for' : 'Preparing'} your encrypted backup (${i + 1} of ${count})…`, `${refused}preparing the share at ${t.server.host}`);
        const p = await prepareAt(fetcher, t.server, t.id, pin, owner, shape, t.held, random);
        if (p.out) t = { ...t, prep: p };
        else {
          if (p.foreign) t = { ...t, good: false };
          refused = `${t.server.host} did not take the share (${p.why || 'no answer'}) - `; refusals++;
          if (p.limited) { limits++; if (Number.isFinite(p.retryAfter) && p.retryAfter > 0) waitS = waitS === null ? p.retryAfter : Math.min(waitS, p.retryAfter); }
        }
      }
      if (t.prep) break;
      if (!draw || tries >= 4 || t.good) {   // kanban #6131: a server with a good record is never dropped from the set
        if (limitedMost()) throw plainError(limitedSay(waitS), { code: SAVE_CODE.LIMITED, detail: `${refused}${limits} of ${refusals} refusals were the limit of new records per address` });
        throw plainError('A backup node did not answer while your wallet was being saved. Nothing was saved. Please try again.',
          { code: SAVE_CODE.REFUSED, detail: `the sync server ${t.server.host} did not take the share - nothing was written to the others` });
      }
      let repl;
      try { [repl] = draw({ keep: [...ready, ...targets.slice(i + 1)].map((x) => x.server), avoid: [...avoid] }); }
      catch (e) {   // kanban #5186: no server left to replace the one that refused - said in plain words, the reason in the detail
        if (limitedMost()) throw plainError(limitedSay(waitS), { code: SAVE_CODE.LIMITED, detail: `${refused}${limits} of ${refusals} refusals were the limit of new records per address` });
        throw plainError('Your wallet could not be saved on enough nodes right now. Nothing was saved. Please try again in a few minutes.',
          { code: SAVE_CODE.FEW_SERVERS, detail: `${refused}no replacement: ${String((e && e.message) || e)}` });
      }
      avoid.add(repl.node);
      const pr = await probe(fetcher, repl, name);
      if (pr.exists !== false) continue;   // held by somebody under this name, or silent: another draw
      t = { server: repl, id: pr.id, held: false, fresh: true };
    }
    ready.push(t);
  }
  const K = random(32);
  const shares = S.shamirSplit(K, threshold, count, random);
  const set = ready.map((t) => t.server.node);
  const blob = await S.sealBlob(K, { seed: toHex(seed), set, created: nowMs(), nwc, entropy: wordsFor(seed, entropy) ? entropy : null }, rev);   // kanban #4887: the NWC URI sealed with the seed; #8435: and the 12 words' bytes
  const written = [];
  const part = (t) => (t.fresh ? 0 : t.good ? 2 : 1);
  const order = ready.map((_, i) => i).sort((a, b) => part(ready[a]) - part(ready[b]));
  let checked = false, skipped = null;
  for (const [k, i] of order.entries()) {
    const t = ready[i];
    if (t.good && !checked) {
      if (!staysOpen(order.slice(k).map((x) => ready[x]), written.length, threshold)) {
        return { set, rev, written, failed: skipped || { server: t.server.node, why: 'not written: writing over it could leave no wallet', refused: true } };
      }
      checked = true;
    }
    onStep(`Saving your encrypted backup (${k + 1} of ${count})…`, `writing share ${k + 1} of ${count} to ${t.server.host}`);
    const c = await commitAt(fetcher, t.server, t.prep, { id: t.id, rev, threshold, count, index: shares[i].x, share: shares[i].y, blob, owner, K, notes });
    if (!c.ok) {
      const failed = { server: t.server.node, why: c.why, refused: c.refused === true };
      if (t.fresh || t.good || !failed.refused || written.length + order.length - k - 1 < threshold) return { set, rev, written, failed: skipped || failed };
      skipped = skipped || failed;
      continue;
    }
    written.push(t.server.node);
  }
  return { set, rev, written, failed: skipped };
}

/**
 * A NEW PORTABLE WALLET for `seed` (32 bytes) under `name` + `pin`: refused when any sync server holds a real record under the name (it is
 * somebody's - choose another), else `count` servers drawn and a share written to each. -> { set, rev, threshold, count }.
 *
 * ONE SERVER'S HICCUP DOES NOT COST THE WALLET (kanban #6115): a write without an answer is asked once more (commitAt). A share that still is
 * not written makes the wallet again without that server - new draw, new K, one rev higher, so its shares are opened before any leftover -
 * at most CREATE_TRIES_MOST times in all. A failed try's shares are dropped first (dropShares), and THE NEXT TRY STARTS ONLY WHEN NONE CAN BE
 * LEFT: every server written to confirmed the drop, and so did the failed one unless it refused the write outright. Else the create ends there,
 * so a press never leaves more behind than one try: piled-up shares would read as somebody's wallet under this name, or use up the tries of a
 * sign-in. What such a press left may still open with the name and password; the next press goes on with that wallet (resumeOwn) and then
 * answers its `seed` (and `nwc`), not the ones handed in.
 */
export async function createPortableWallet(o = {}) {
  // out: not used again in this press (a write failed there, or a drop may still arrive there); notes: what went wrong, for the console
  const run = { rev: 2n, out: new Set(), notes: [] };
  try {
    for (let go = 1; ; go++, run.rev++) {
      let made;
      try { made = await createOnce(o, run); }
      catch (e) {   // the first try's refusals are said as they are; a later try that cannot be prepared ends as the write that failed
        const own = e.code === SAVE_CODE.TAKEN ? await resumeOwn(o) : null;
        if (own) return own;
        if (e.detail) e.detail = cutHex(e.detail);
        if (go === 1 || e.code === SAVE_CODE.TAKEN || e.code === SAVE_CODE.LIMITED) throw e;
        run.notes.push(`try ${go}: ${e.detail || e.message}`);
        break;
      }
      if (!made.failed) return made;
      const { server, why, refused } = made.failed;
      run.notes.push(`try ${go}: the share at ${server.slice(0, 16)} was not written (${why})`);
      run.out.add(server);
      const left = await dropShares(o, made.set, run.out);
      const still = [...made.written, ...(refused ? [] : [server])].filter((n) => left.has(n));
      if (still.length) {
        run.notes.push(`try ${go}: the drop was not confirmed by ${still.map((n) => n.slice(0, 16)).join(', ')} - no further try`);
        if (still.length >= HOLDERS_TAKEN_LEAST) rememberUnfinished(o, still);   // fewer shares than that open no wallet
        break;
      }
      if (go >= CREATE_TRIES_MOST) break;
    }
    throw plainError('Your wallet could not be saved on enough nodes. Please try again.',
      { code: SAVE_CODE.NOT_WRITTEN, detail: cutHex(`${run.notes.join('; ')} - create the wallet again`) });
  } finally {
    if (run.notes.length) console.warn(`[arena] #6115 create: ${cutHex(run.notes.join('; '))}`);
  }
}
// no name, password, seed or share: long hex a server may have put in its answer is cut from what is printed
const cutHex = (text) => String(text).replace(/[0-9a-f]{32,}/gi, '...');

// A CREATION OF THIS PAGE THAT MAY HAVE LEFT ITS WALLET (kanban #6115): kept in memory only, never stored - gone with the page
export const CREATE_RESUME_MS = 10 * 60e3;
let unfinished = [];   // [{ name, pin, seed (hex), at, held: the nodes that may hold a share of it }]
function rememberUnfinished({ name, pin, seed, nowMs = () => Date.now() }, held) {
  const at = nowMs();
  unfinished = [...unfinished.filter((u) => at - u.at < CREATE_RESUME_MS), { name: S.syncName(name), pin, seed: toHex(seed), at, held }];
}
const unfinishedOf = (name, now) => unfinished.filter((u) => u.name === S.syncName(name) && now - u.at < CREATE_RESUME_MS);

/**
 * The name is held: is it by a creation of this page that failed less than 10 minutes ago? Only when this page itself wrote under exactly this
 * name and password is a sign-in made - so Create never tests a password of somebody else - and only the wallet with the seed of that
 * creation is taken. A set found short is re-shared, as after a sign-in. -> { set, rev, threshold, count, seed, nwc, entropy } or null.
 */
async function resumeOwn({ name, pin, servers, fetcher = fetch, random, nowMs = () => Date.now(), onStep = () => {}, nwc = null }) {
  const own = unfinishedOf(name, nowMs()).filter((u) => u.pin === pin);
  if (!own.length) return null;
  let r;
  try { r = await signInPortableWallet({ name, pin, servers, fetcher, onStep }); } catch { return null; }   // the refusal stays "taken"
  if (!own.some((u) => u.seed === toHex(r.seed))) return null;
  let { set, rev } = r;
  const newNwc = nwc && nwc !== r.nwc ? nwc : null;
  if (r.needsReshare || newNwc) {
    try {
      const rs = await resharePortableWallet({ name, pin, signedIn: r, servers, fetcher, random, nowMs, onStep, ...(newNwc ? { nwc: newNwc } : {}) });
      if (!rs.failed) ({ set, rev } = rs);
    } catch (e) { console.warn(`[arena] #6115 create: the wallet found again was not re-shared (${cutHex((e && (e.detail || e.message)) || e)})`); }
  }
  return { set, rev, threshold: r.threshold, count: r.count, seed: r.seed, nwc: newNwc || r.nwc, entropy: r.entropy };
}

/** One try of createPortableWallet -> the wallet made, or { failed, set, written } when a share was not written. */
async function createOnce({ name, pin, seed, servers, threshold = S.SYNC_DEFAULT.threshold, count = S.SYNC_DEFAULT.count, fetcher = fetch,
  random = randomBytes, nowMs = () => Date.now(), onStep = () => {}, fewOk = false, nwc = null, entropy = null }, run) {
  const why = signInNameRefusal(name) || portableSecretRefusal(pin) || shapeRefusal(threshold, count);
  if (why) throw new Error(why);
  if (!(seed instanceof Uint8Array) || seed.length !== 32) throw new Error('a wallet seed is 32 bytes');
  onStep('Checking that your username is free…', `asking ${(servers || []).length} sync servers whether the name is free`);
  const probes = await Promise.all((servers || []).map((s) => probe(fetcher, s, name)));
  // kanban #4614: a name is taken when at least two servers hold a real record under it (every record is at least 2 of n, so a wallet has
  // two holders) - one server's word alone does not make every fresh name taken; that server is only left out of the draw (not 'free')
  if (probes.filter((p) => p.exists && p.rev >= 2n).length >= HOLDERS_TAKEN_LEAST) throw plainError('This username is already taken. Please choose another one.', { code: SAVE_CODE.TAKEN });
  // kanban #6115: an unfinished creation of this page under this name may have left a wallet that does not show as taken while one of its
  // servers is silent - no second wallet beside it (no sign-in could tell them apart) before every one of them has answered
  const heard = new Set(probes.filter((p) => p.exists !== null).map((p) => p.server.node));
  if (unfinishedOf(name, nowMs()).some((u) => u.held.some((n) => !heard.has(n)))) {
    throw plainError('A backup node from your last try is not answering yet. Please try again in a few minutes.',
      { code: SAVE_CODE.NOT_WRITTEN, detail: 'a node that may hold a share of the unfinished creation did not answer - no new wallet yet' });
  }
  const free = probes.filter((p) => p.exists === false && !run.out.has(p.server.node)).map((p) => p.server);
  // kanban #5121: a refused share's replacement is drawn by the set's own rule (any operator on testnet) - with the operator rule it threw
  // "the census has 2 sync servers of different operators and hosts ..., 3 are needed" whenever one testnet seat refused (live 2026-12-15)
  let sameOperator = false;
  const draw = replacementDraw(free, { random, get sameOperator() { return sameOperator; } });
  // TESTNET ONLY (kanban #4532, owner 2026-12-10 "3 fuer testnet erstmal ignorieren"; 12-11 "Das muss auch auf testnet gehen"): `fewOk`, which only
  // the login page on a checked testnet4 census sets, takes the smallest set the record format allows (2 of 2, sync-crypto: threshold >= 2)
  // when the census has too few distinct operators and hosts for the default; a census that has them still gets the default
  // and when even two operators are not there (our testnet: 13 of 14 seats name one operator id), two servers on two hosts regardless of
  // operator - "3 fuer testnet erstmal ignorieren" (owner 2026-12-10)
  // kanban #4531 (playtest 2026-12-12 07:56 local: an account made 2 of 2 could not be opened while one of its two seats restarted): on testnet,
  // with too few operators, 2 of 3 over three hosts first - one seat may be down at sign-in - and 2 of 2 only when three are not there
  let drawn;
  const tries = [{ count, threshold }, { count: 3, threshold: 2, anyOperator: true }, { count: 2, threshold: 2 }, { count: 2, threshold: 2, anyOperator: true }];
  let last = null;
  for (const [k, t] of tries.entries()) {
    if (k > 0 && !fewOk) break;
    try { drawn = drawSyncServers(free, { count: t.count, random, ...(t.anyOperator ? { anyOperator: true } : {}) }); count = t.count; threshold = t.threshold; sameOperator = !!t.anyOperator; break; }
    catch (e) { last = last || e; }
  }
  if (!drawn) throw plainError('Not enough backup nodes are online right now to save your wallet. Please try again in a few minutes.', { code: SAVE_CODE.FEW_SERVERS, detail: String((last && last.message) || last) });
  const targets = drawn.map((s) => ({ server: s, id: probes.find((p) => p.server === s).id, held: false, fresh: true }));
  const w = await writeSet({ fetcher, name, pin, seed, servers, targets, threshold, count, rev: run.rev, nowMs, random, draw, onStep, nwc, entropy, notes: run.notes });
  if (w.failed) return { failed: w.failed, set: w.set, written: w.written };
  return { set: w.set, rev: w.rev, threshold, count, ...(sameOperator ? { sameOperator: true } : {}) };
}

/**
 * The one check of the PIN (kanban #4588): some `threshold` of the masked shares in `list` [{ x, y, rec, h, nonce }] gives a K that opens the
 * blob at `rev`. No request is made here (kanban #6131). -> { K, blob, used } or null. kanban #4748: the blob's seed must be the one whose
 * owner key signed the records used.
 */
async function joinOpen(list, threshold, rev) {
  let K = null, blob = null, used = null;
  for (const sub of subsetsOf(list, threshold)) {
    const cand = S.shamirJoin(sub.map(({ x, y }) => ({ x, y })));
    for (const s of sub) { try { blob = await S.openBlob(cand, s.rec.blob, rev); break; } catch { blob = null; } }
    if (blob && /^[0-9a-f]{64}$/.test(String(blob.seed)) && Array.isArray(blob.set)) {
      const owner = toHex(S.ownerKeyOf(fromHex(blob.seed)).pub);
      if (sub.every((s) => toHex(s.rec.ownerPub) === owner)) { K = cand; used = sub; break; }
    }
    blob = null;
  }
  return K ? { K, blob, used } : null;
}

/**
 * The opens that forgive the tries, signed with each record's K-derived auth key (a server whose record names another auth key gets no
 * signature), each server once. kanban #6131: an open tells its server that the password was right. A sign-in that returns a wallet opens
 * that wallet's records; one that stops opens the records of every wallet that opened; no record whose K was not opened.
 */
async function forgiveTries(fetcher, joins) {
  const done = new Set();
  for (const { K, list } of joins) {
    for (const s of list) {
      const auth = S.recordAuthKeyOf(K, s.h.id);
      if (done.has(s.h.server.node) || toHex(s.rec.authPub) !== toHex(auth.pub)) continue;
      done.add(s.h.server.node);
      await openAt(fetcher, s.h.server, s.h.id, auth, s.nonce);
    }
  }
}

/**
 * kanban #6131: NO TRY AT A RECORD THAT CANNOT MAKE A WALLET - the holders whose group (rev, threshold and count as their probes say) has
 * at least `threshold` of them, locked ones counted. An old record alone at its rev is never asked, so it cannot use up its ten tries; a
 * probe that lies only leaves its own record out.
 */
function couldBeWhole(holders) {
  const keyOf = (p) => `${p.rev}/${p.threshold}/${p.count}`, size = new Map();
  for (const p of holders) size.set(keyOf(p), (size.get(keyOf(p)) || 0) + 1);
  return holders.filter((p) => size.get(keyOf(p)) >= p.threshold);
}

/**
 * kanban #4748 (audit wf20 d1-collusion-client 2): NO NEWER REV FROM OUTSIDE THE WALLET. Every holder that could make a wallet
 * (couldBeWhole), is not locked and not yet asked is asked too - in the opened wallet's set or not (kanban #6131: its maker chose that set, and can name anybody's servers in it); their records and the ones read so far (`read`, kanban #6131) are grouped by rev, shape and owner key,
 * and a group whose threshold opens a blob under this PIN must
 * open the SAME seed - else two wallets answer this name and PIN, one of them made by servers that know the PIN, and the sign-in stops
 * (the 24 words still sign in). A holder whose record opens nothing (no PIN: a squatter, a leftover share) is no evidence and changes nothing,
 * so one server, or servers that do not know the PIN, cannot block a sign-in this way. Bounded: each holder asked at most once.
 * -> { same, other }: [{ K, list }] of the groups that opened the same seed, and of those that opened another one (the caller stops, or
 * with a device's mark leaves them out).
 */
async function outsideAgrees(fetcher, { holders, evaluated, asked, read, seed, pin }) {
  const ask = holders.filter((p) => !p.locked && !asked.has(p.server.node));
  if (!ask.length) return { same: [], other: [] };   // what was read alone was tried as it came in
  const answers = await Promise.all(ask.map(async (h) => ({ h, e: await evaluateAt(fetcher, h.server, h.id, pin, SIGNIN_EVAL_MS) })));
  const groups = new Map();   // groupShare: [{ x, y, rec, h, nonce }]
  const add = (s) => groupShare(groups, s);
  read.forEach(add);
  for (const { h, e } of answers) {
    if (!e.out) continue;
    evaluated.set(h.server.node, { id: h.id, out: e.out, rev: h.rev });
    const got = evalRecordOf(e, h.id, h.rev);
    if (got) add({ ...got, h, nonce: e.nonce });
  }
  const same = [], other = [];
  for (const list of groups.values()) {
    const t = list[0].rec.threshold;
    if (new Set(list.map((s) => s.x)).size < t) continue;
    const j = await joinOpen(list, t, list[0].h.rev);
    if (!j) continue;
    (String(j.blob.seed).toLowerCase() === String(seed).toLowerCase() ? same : other).push({ K: j.K, list });
  }
  return { same, other };
}

/**
 * kanban #6131: the locked records that could be another whole wallet - grouped by threshold and count as their probes say, a group of at
 * least `threshold` servers. -> { locked, threshold, count } or null.
 */
function wholeLocked(holders) {
  const groups = new Map();
  for (const p of holders.filter((h) => h.locked)) {
    const k = `${p.threshold}/${p.count}`;
    const g = groups.get(k) || { locked: 0, threshold: p.threshold, count: p.count };
    g.locked++; groups.set(k, g);
  }
  return [...groups.values()].find((g) => g.locked >= g.threshold) || null;
}

const UNREAD_SAY = "This name's records could not be read. Please sign in with your 12 or 24 words.";

/** kanban #6131: records-unread - the wallet of the device's mark did not open and no other one is taken; the 24 words sign in. */
function unreadRefusal(holders) {
  const whole = wholeLocked(holders);
  return plainError(UNREAD_SAY, { code: SIGNIN_CODE.UNREAD,
    detail: whole ? `${whole.locked} locked record(s) of a ${whole.threshold} of ${whole.count} wallet under this name` : 'another wallet than the one this device knows under this name opened' });
}

/**
 * SIGN IN: every sync server asked for its lookup id; the newest rev whose holders open a threshold of shares under this PIN gives K,
 * the blob gives the seed and the set. No overall stop (kanban #6131): records other people put under the name - strangers, or a second
 * player who created it at the same moment (kanban #6132) - must not use up the tries of the owner's sign-in. Each holder is asked at most
 * once, and only one that could make a wallet (couldBeWhole): a wrong name or PIN spends one try at each of them (a wallet alone: its
 * `count` servers; a name others wrote to: all of them).
 * kanban #6131 (ruled): locked records stop nothing - anybody who knows the name can lock records. Without a `mark` (walletMarkOf, kept
 * after a sign-in by words) the wallet that opens is returned, with `unread: true` when locked records could be another whole wallet; with
 * a `mark`, no other wallet is returned - another one that opens is passed over, and the marked one is taken beside it (none: records-unread).
 * -> { seed (32), set, rev, threshold, count, created, opened: Map(node -> { id, out }), holders, missing, needsReshare, locked: [node],
 *      unread? }.
 */
export async function signInPortableWallet({ name, pin, servers, fetcher = fetch, onStep = () => {}, ms = SYNC_DOOR_MS, mark = null } = {}) {
  const why = signInNameRefusal(name) || (String(pin ?? '').length ? null : 'Please type your password.');
  if (why) throw new Error(why);
  onStep('Looking for your wallet…', `asking ${(servers || []).length} sync servers for this name`);
  // kanban #4531: `ms` - how long each server's record is waited for (a dead server held every sign-in for the whole 10 s door wait)
  const probes = await Promise.all((servers || []).map((s) => probe(fetcher, s, name, ms)));
  const holders = probes.filter((p) => p.exists && p.rev >= 2n);
  const locked = holders.filter((p) => p.locked).map((p) => p.server.node);
  if (!holders.length) {
    throw probes.some((p) => p.exists === null)
      ? plainError('Your wallet was not found, but some nodes did not answer. Please try again in a minute.', { code: SIGNIN_CODE.SILENT, detail: 'no sync server holds this name - some did not answer' })
      : plainError('There is no wallet with this username. Check the username, or create a new wallet.', { code: SIGNIN_CODE.NO_WALLET, detail: 'no wallet under this sign-in name' });
  }
  const revs = [...new Set(holders.map((p) => p.rev))].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  // kanban #4588: no server refuses a wrong PIN any more (it cannot tell) - a wrong PIN is told by nothing opening. kanban #6131: `most`
  // (threshold + 1) stops nothing; it only says how many proven records make the final words "wrong" when no join was tried
  const most = Math.min(S.SYNC_MAX_COUNT, Math.max(2, ...holders.map((p) => (Number.isInteger(p.threshold) ? p.threshold : 2)))) + 1;
  const whole = couldBeWhole(holders);   // kanban #6131: only these are asked
  const evaluated = new Map();   // node -> { id, out, rev }: every proven evaluation of this sign-in
  // kanban #4768: only evaluations that answered a valid record of the rev asked (proven holders) count toward "wrong PIN" - seats that
  // claim a rev and answer no record are no evidence about the PIN; each server is asked at most once, so the evaluations stay bounded by
  // the servers
  let joinFailed = false, oldFormat = 0, proven = 0;
  const unmarked = [];   // [{ K, list }] of the wallets that opened and are not the one of `mark`
  const waits = [];
  // kanban #6131: what cannot be judged - locked records (here; at an evaluation below), servers that ask to wait, silent servers
  let shut = locked.length, silent = probes.filter((p) => p.exists === null).length;
  const shares = new Map();   // groupShare: [{ x, y, rec, h, nonce }] (kanban #6131: the shares of one wallet together; the rev is in its key)
  const read = [];   // every record that answered, of every rev and owner: [{ x, y, rec, h, nonce }] (kanban #6131)
  const asked = new Set();   // kanban #6131: every node sent an evaluation, answered or not - none is asked twice
  for (const rev of revs) {
    const group = whole.filter((p) => p.rev === rev && !p.locked);
    for (const [at, h] of group.entries()) {
      onStep(`Loading your wallet (backup ${at + 1} of ${group.length})…`, `opening the share at ${h.server.host}`);
      asked.add(h.server.node);
      const e = await evaluateAt(fetcher, h.server, h.id, pin, SIGNIN_EVAL_MS);
      if (!e.out) {
        if (e.status === 429) waits.push(e.retryAfter); else if (e.status === 423) shut++; else if (e.status === 0 || e.status >= 500) silent++;
        continue;
      }
      evaluated.set(h.server.node, { id: h.id, out: e.out, rev });
      const got = evalRecordOf(e, h.id, rev);
      if (!got) { try { if (e.record && S.decodeSyncRecord(e.record).version === 1) oldFormat++; } catch { /* not a record */ } continue; }
      proven++;
      const share = { ...got, h, nonce: e.nonce };
      read.push(share);
      const list = groupShare(shares, share);
      if (!list || new Set(list.map((s) => s.x)).size < got.rec.threshold) continue;
      // the one check of the PIN: some threshold of the masked shares gives a K that opens the blob
      const j = await joinOpen(list, got.rec.threshold, rev);
      if (!j) { joinFailed = true; continue; }
      const { blob, used } = j;
      // kanban #6131: with a mark, another wallet is passed over before anybody else is asked - the loop goes on to the marked one
      if (mark != null && mark !== walletMarkOf(fromHex(blob.seed))) { unmarked.push({ K: j.K, list }); continue; }
      const set = blob.set.map((n) => String(n).toLowerCase());
      // kanban #4748: the wallet just opened is checked against the holders OUTSIDE its set - two seats that know the PIN could otherwise
      // serve a rev of their own (a seed they chose, its blob naming only them) and be taken first: a threshold of other holders opening
      // another wallet under this name and PIN fails the sign-in closed
      const { same, other } = await outsideAgrees(fetcher, { holders: whole, evaluated, asked, read, seed: blob.seed, pin });
      if (mark == null && other.length) {
        // kanban #6131: the password was right for each of them - their tries are given back before the stop
        await forgiveTries(fetcher, [{ K: j.K, list }, ...same, ...other]);
        throw plainError('Two different wallets answer to this username and password, so some nodes may not be honest. Please restore with your 12 or 24 words.',
          { code: SIGNIN_CODE.TWO_WALLETS, detail: 'two different wallets open under this sign-in name and PIN - some sync servers are lying' });
      }
      await forgiveTries(fetcher, [{ K: j.K, list }, ...same]);
      // kanban #6131: which servers answered a record of this wallet at this rev - the re-share's good records
      const ours = toHex(S.ownerKeyOf(fromHex(blob.seed)).pub);
      for (const x of [...read, ...same.flatMap((g) => g.list)]) if (x.h.rev === rev && toHex(x.rec.ownerPub) === ours) evaluated.get(x.h.server.node).own = true;
      const byNode = new Map((servers || []).map((s) => [s.node, s]));
      const holdsRev = new Set(holders.filter((p) => p.rev === rev && !p.locked).map((p) => p.server.node));
      const missing = set.filter((n) => !byNode.has(n) || !holdsRev.has(n));
      const rec = used[0].rec;
      return { seed: fromHex(blob.seed), set, rev, threshold: rec.threshold, count: rec.count, created: blob.created, nwc: typeof blob.nwc === 'string' ? blob.nwc : null, entropy: wordsFor(fromHex(blob.seed), blob.entropy) ? blob.entropy : null, opened: evaluated, holders, missing,
        needsReshare: missing.length > 0 || set.length < rec.count, locked, ...(mark == null && wholeLocked(holders) ? { unread: true } : {}) };
    }
  }
  if (unmarked.length) {
    await forgiveTries(fetcher, unmarked);
    throw unreadRefusal(holders);
  }
  if (oldFormat && !joinFailed) {
    throw plainError('This wallet was saved by an older version of this page and can no longer be opened with a password. Please restore with your 12 or 24 words.',
      { code: SIGNIN_CODE.OLD_FORMAT, detail: 'a record of the old format (kanban #4588)' });
  }
  // kanban #6131: "wrong" only when sure. What was not judged can be the player's own wallet: alone (as many as the smallest threshold named),
  // or with the shares of a group below its threshold (read here, or never asked: a record alone by its probe) - then what stands in the way
  // is said, not "wrong", which records somebody else planted under the name may have caused
  const sayNo = joinFailed || proven >= most;
  const unjudged = shut + waits.length + silent;
  const unasked = new Map();
  for (const p of holders.filter((h) => !h.locked && !asked.has(h.server.node))) {
    const k = `${p.rev}/${p.threshold}/${p.count}`;
    unasked.set(k, { n: (unasked.get(k)?.n || 0) + 1, t: p.threshold });
  }
  const partial = [...[...shares.values()].map((l) => ({ n: new Set(l.map((x) => x.x)).size, t: l[0].rec.threshold })), ...unasked.values()];
  const mayBeOwn = unjudged > 0 && (unjudged >= Math.min(...holders.map((p) => p.threshold)) || partial.some((g) => g.n < g.t && g.n + unjudged >= g.t));
  if (sayNo && !mayBeOwn) throw plainError('Wrong username or password.', { code: SIGNIN_CODE.WRONG });
  // kanban #6131: the readable records say no, and a locked one could be the player's own - anybody who knows the name can lock a record, so
  // both are named
  if (sayNo && shut && !waits.length) {
    throw plainError(`Either the password is wrong, or this wallet is locked after too many tries. Check the password, or open the wallet with your 12 or 24 words.`,
      { code: SIGNIN_CODE.LOCKED, detail: `locked at ${shut} sync server(s), and the records read do not open` });
  }
  if (waits.length) {
    const s = Math.min(...waits.filter(Number.isFinite));
    // kanban #6131: with a locked record among them waiting may open nothing, and anybody can make a record ask to wait
    if (shut) {
      throw plainError(`Too many tries. Some nodes ask to wait, others have locked this wallet. Try again ${waitSay(s)}, or open it with your 12 or 24 words.`,
        { code: SIGNIN_CODE.WAIT, detail: `${waits.length} sync server(s) ask to wait before the next try (${s} s), ${shut} locked` });
    }
    throw plainError(`Too many tries. Please wait${Number.isFinite(s) ? ` ${s} seconds` : ' a moment'} and try again.`, { code: SIGNIN_CODE.WAIT, detail: `the sync servers ask to wait before the next try (${s} s)` });
  }
  if (locked.length) {
    throw plainError('This wallet is locked after too many wrong passwords. Restore with your 12 or 24 words (or use a device that is still signed in) to unlock it.',
      { code: SIGNIN_CODE.LOCKED, detail: `locked at ${locked.length} sync server(s)` });
  }
  // kanban #6131: `unheard` - the page does not ask again by itself here, every round costs a try
  if (sayNo && silent) {
    throw Object.assign(plainError("Either the password is wrong, or nodes with this name's records do not answer. Try again in a minute, or sign in with your 12 or 24 words.",
      { code: SIGNIN_CODE.UNREAD, detail: `${silent} sync server(s) did not answer: the password cannot be told wrong` }), { unheard: true });
  }
  throw plainError('Not enough of your wallet backups answered. Please try again in a minute, or restore with your 12 or 24 words.',
    { code: SIGNIN_CODE.TOO_FEW, detail: 'fewer sync servers than the threshold opened a share' });
}

/**
 * RE-SHARE to a full set with a new K (§24C.1: "a wallet that finds fewer than all its servers re-shares with a new key to a full set at
 * the next sign-in"), and with `newPin` a new PIN. `signedIn`: what signInPortableWallet answered. The set's members still in the census
 * and holding the rev are kept; the rest drawn afresh (weighted by bond, different operators and hosts). -> { set, rev, written, failed }.
 */
export async function resharePortableWallet({ name, pin, newPin = null, signedIn, servers, fetcher = fetch, random = randomBytes, nowMs = () => Date.now(), onStep = () => {}, nwc } = {}) {
  // kanban #4887: the NWC URI the wallet keeps - the one it had (nwc undefined), a new one, or none (null)
  const { seed, set, threshold, count, opened, holders } = signedIn || {};
  if (!(seed instanceof Uint8Array)) throw new Error('re-share after a sign-in');
  const usePin = newPin == null ? pin : newPin;
  const why = signInNameRefusal(name) || portableSecretRefusal(usePin) || shapeRefusal(threshold, count);
  if (why) throw new Error(why);
  const byNode = new Map((servers || []).map((s) => [s.node, s]));
  const probes = await Promise.all((servers || []).map((s) => probe(fetcher, s, name)));
  const mine = new Set(set);
  // kanban #4635 (audit wf20 d0-page-client 3): the new rev is set only by the rev the sign-in OPENED and by what the wallet's own set (the
  // servers named in that opened blob, the only ones it writes over) holds - not by any server that answers exists with a rev: one seat
  // naming rev 2^64 - 1 for every id made top + 1 wrap to 0 in the record's u64 and every holder refused the re-share (no PIN change).
  // A rev that would not fit a u64 fails closed with a reason instead of wrapping.
  const top = [...probes.filter((p) => p.exists && mine.has(p.server.node)).map((p) => p.rev), BigInt(signedIn.rev)].reduce((a, b) => (a > b ? a : b), 1n);
  const rev = top + 1n;
  if (rev >= (1n << 64n) - 1n) throw plainError('Your wallet backups could not be refreshed.', { detail: `a server of this wallet's set names rev ${top}: no higher rev fits - re-share refused` });
  // kanban #6131: a member of the set with an unlocked record at another rev is kept and written over too - the sign-in asks no record that
  // stands alone at its rev (a re-share cut off half way), so it is not in `opened`
  const keep = set.filter((n) => byNode.has(n) && (opened.has(n) || probes.some((p) => p.server.node === n && p.exists && (p.rev === BigInt(signedIn.rev) || (p.rev >= 2n && !p.locked)))))
    .map((n) => byNode.get(n)).slice(0, count);
  const free = probes.filter((p) => p.exists === false && !mine.has(p.server.node)).map((p) => p.server);
  let fresh;
  try { fresh = drawSyncServers(free, { count: count - keep.length, keep, random }); }
  catch (e) { throw plainError('Not enough backup nodes are online right now to refresh your wallet backups.', { code: SAVE_CODE.FEW_SERVERS, detail: String((e && e.message) || e) }); }
  const draw = (o) => drawSyncServers(free, { count: 1, random, ...o });
  const idAt = (s) => probes.find((p) => p.server === s).id;
  // kanban #6131: a good record is one of the rev the sign-in opened, unlocked, of the wallet's shape - and, where the sign-in read it, this
  // wallet's. A server silent now keeps what the sign-in read there. It is written over after every other one (writeSet).
  const good = (s) => {
    const p = probes.find((x) => x.server === s), o = opened.get(s.node), at = BigInt(signedIn.rev);
    const read = o && o.rev === at;   // the sign-in had its record of this rev
    if (p.exists === null) return !!(read && o.own);
    return p.exists && !p.locked && p.rev === at && p.threshold === threshold && p.count === count && (!read || !!o.own);
  };
  // a server without a good record is asked again (prepareAt), so a lock or another owner's record shows before anything is written
  const prepOf = (s) => (newPin == null && opened.has(s.node) && good(s) ? { out: opened.get(s.node).out, nonce: null } : null);
  const targets = [...fresh.map((s) => ({ server: s, id: idAt(s), held: false, fresh: true })),
    ...keep.map((s) => ({ server: s, id: idAt(s), held: true, prep: prepOf(s), good: good(s) }))];
  return writeSet({ fetcher, name, pin: usePin, seed, servers, targets, threshold, count, rev, nowMs, random, draw, onStep, nwc: nwc === undefined ? (signedIn.nwc || null) : nwc, entropy: signedIn.entropy || null });
}

/**
 * UNLOCK by the owner key (the seed: the 24 words, or a device signed in): a SYNC_UNLOCK to every server holding a locked record - with
 * `every`, to every server holding a record (kanban #6131: a server takes it only from the record's owner key, so one ok shows that this
 * wallet has a record under the name). Each server is asked on its own; `onOwner` is called at the first ok, not after the slowest server.
 * -> [{ node, ok, status }] of the servers asked.
 */
export async function unlockPortableWallet({ name, seed, servers, fetcher = fetch, nowMs = () => Date.now(), every = false, onOwner = () => {} } = {}) {
  const owner = S.ownerKeyOf(seed);
  let told = false;
  const out = await Promise.all((servers || []).map(async (s) => {
    const p = await probe(fetcher, s, name, 3000);   // kanban #6131: a dead server must not use up the page's wait
    if (!p.exists || !(every || p.locked)) return null;
    const u = S.encodeSyncUnlock({ id: p.id, atMs: nowMs() }, owner.secret);
    const r = await door(fetcher, s.root, '/sync/unlock', { method: 'POST', body: { unlock: toHex(u) } });
    if (r.status === 200 && !told) { told = true; onOwner(); }
    return { node: s.node, ok: r.status === 200, status: r.status };
  }));
  return out.filter(Boolean);
}

/**
 * THE SYNC SERVERS AT THE ADDRESS THEIR KEY WAS VERIFIED AT (kanban #4532): a seat's sync announcement may still name an old address a public
 * page cannot reach (a tailnet name: Chrome's private-network check refuses it). `verified`: Map(node hex -> https address at which this
 * page read that node's key, GET /identity). A server whose node is in it is asked there, and counts on that host; the rest are unchanged.
 */
export function atVerifiedAddress(servers, verified, { localOk = false } = {}) {
  return (servers || []).map((s) => {
    const at = verified && verified.get(s.node);
    if (!at || (!localOk && !/^(https|wss):\/\//i.test(at)) || nodeEndpointRefusal(at, { localOk })) return s;
    const root = endpointRoot(at);
    return root ? { ...s, root, host: hostOf(root, localOk) } : s;
  });
}

// ---- this account's servers, kept on this device

/**
 * THE ACCOUNT'S SERVERS, KEPT ON THIS DEVICE (kanban #4531, the owner 2026-12-13: "cache this account's sync-server list in the browser
 * (device-bound) so a repeat sign-in skips discovery"). After a sign-in (or a create) the servers its opened wallet names - the set inside
 * the blob K opened, not any seat's word - are kept under sha256(device salt || name): the salt is drawn once on this device and never
 * leaves it, so the name is not kept in clear and another device's copy reads nothing. Read back, each row is checked again (keys, address,
 * bond), the census given drops a server it no longer names, and fewer than two left, or older than ACCOUNT_SERVERS_KEPT_MS, is nothing.
 * A sign-in from the kept servers that finds too few falls back to asking the seats. `store`: { get(k), set(k, v), del?(k) }.
 */
export const ACCOUNT_SERVERS_PREFIX = 'arena.sync.account.';
export const DEVICE_SALT_KEY = 'arena.sync.device';
export const ACCOUNT_SERVERS_KEPT_MS = 7 * 86400000;
const HEX64_RE = /^[0-9a-f]{64}$/;
function accountKey(name, store, { make = false, random = randomBytes } = {}) {
  const n = S.syncName(name);
  if (!n || !store) return null;
  let salt = null;
  try { salt = store.get(DEVICE_SALT_KEY); } catch { salt = null; }
  if (!(typeof salt === 'string' && HEX64_RE.test(salt))) {
    if (!make) return null;
    salt = toHex(random(32));
    try { if (store.set(DEVICE_SALT_KEY, salt) === false) return null; } catch { return null; }
  }
  return ACCOUNT_SERVERS_PREFIX + toHex(sha256(new TextEncoder().encode(`${salt}\n${n}`))).slice(0, 40);
}
/** Keep, for `name` on this device, the servers of `servers` whose node is in `set` (node hexes of the opened wallet). -> true when kept. */
export function keepAccountServers({ name, store, servers, set, nowMs = () => Date.now(), random = randomBytes } = {}) {
  try {
    const inSet = new Set((set || []).map((x) => String(x).toLowerCase()));
    const rows = (servers || []).filter((s) => s && inSet.has(s.node)).slice(0, S.SYNC_MAX_COUNT).map((s) => ({
      node: s.node, nodeKey: toHex(s.nodeKey), oprfPub: toHex(s.oprfPub), operatorId: String(s.operatorId || ''), bondSats: String(s.bondSats), root: s.root, atMs: Number(s.atMs) || 0 }));
    if (rows.length < 2) return false;
    const k = accountKey(name, store, { make: true, random });
    if (!k) return false;
    return store.set(k, JSON.stringify({ v: 1, at: nowMs(), servers: rows })) !== false;
  } catch { return false; }
}
/** This device's kept servers for `name`, checked again: [server] (as syncServersFrom answers them), or null. */
export function keptAccountServers({ name, store, census = null, localOk = false, nowMs = () => Date.now() } = {}) {
  try {
    const k = accountKey(name, store);
    if (!k) return null;
    const j = JSON.parse(store.get(k) || 'null');
    if (!j || j.v !== 1 || !Array.isArray(j.servers) || !Number.isFinite(j.at) || nowMs() - j.at > ACCOUNT_SERVERS_KEPT_MS || j.at > nowMs() + 60000) return null;
    const inCensus = census ? new Set([...census].map((x) => String(x).toLowerCase())) : null;
    const out = [];
    for (const r of j.servers.slice(0, S.SYNC_MAX_COUNT)) {
      if (!r || !HEX64_RE.test(String(r.node)) || String(r.nodeKey) !== String(r.node) || !HEX64_RE.test(String(r.oprfPub))) continue;
      if (inCensus && !inCensus.has(r.node)) continue;
      if (!/^\d{1,20}$/.test(String(r.bondSats)) || BigInt(r.bondSats) <= 0n) continue;
      if (typeof r.root !== 'string' || nodeEndpointRefusal(r.root, { localOk })) continue;
      const root = endpointRoot(r.root);
      if (!root || (!localOk && !/^https:\/\//i.test(root))) continue;
      out.push({ node: r.node, nodeKey: fromHex(r.nodeKey), operatorId: String(r.operatorId || ''), bondSats: BigInt(r.bondSats), root, host: hostOf(root, localOk), oprfPub: fromHex(r.oprfPub), atMs: Number(r.atMs) || 0 });
    }
    return out.length >= 2 ? out : null;
  } catch { return null; }
}
// ---- the wallet this device knows under a name (kanban #6131)

export const WALLET_MARK_PREFIX = 'arena.sync.wallet.';
/** A one-way mark of the wallet of `seed`: a tagged hash of its owner public key - never the seed, a password or a key. */
export function walletMarkOf(seed) {
  return toHex(sha256(new Uint8Array([...new TextEncoder().encode('arena.sync.wallet-mark\n'), ...S.ownerKeyOf(seed).pub])));
}
const markKey = (name, store, opts) => { const k = accountKey(name, store, opts); return k && WALLET_MARK_PREFIX + k.slice(ACCOUNT_SERVERS_PREFIX.length); };
/** Keep, for `name` on this device, the mark of `seed` (a sign-in by words). -> true when kept. */
export function keepWalletMark({ name, store, seed, random = randomBytes } = {}) {
  try {
    const k = markKey(name, store, { make: true, random });
    return !!k && store.set(k, walletMarkOf(seed)) !== false;
  } catch { return false; }
}
/** This device's mark for `name`, or null. */
export function keptWalletMark({ name, store } = {}) {
  try {
    const k = markKey(name, store);
    const m = k ? store.get(k) : null;
    return typeof m === 'string' && HEX64_RE.test(m) ? m : null;
  } catch { return null; }
}
/** Forget this device's mark for `name` (a new wallet was made under it). */
export function forgetWalletMark({ name, store } = {}) {
  try { const k = markKey(name, store); if (k) { if (typeof store.del === 'function') store.del(k); else store.set(k, ''); } } catch { /* nothing kept */ }
}

/** Forget this device's kept servers for `name`. */
export function forgetAccountServers({ name, store } = {}) {
  try { const k = accountKey(name, store); if (k) { if (typeof store.del === 'function') store.del(k); else store.set(k, ''); } } catch { /* nothing kept */ }
}
