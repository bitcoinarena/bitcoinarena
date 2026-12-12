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
// the record proven to carry the auth key of this PIN). Rev 1 is therefore never a real record: a create writes rev 2, a re-share max + 1.
//
// WHAT A RE-SHARE MUST NEVER DO: leave neither the old nor the new rev with a threshold of holders. It writes the servers new to the set
// first and replaces the old holders only after; with a full set of n >= 2t - 1 (2 of 3, 3 of 5: the shapes this wallet makes) the new rev
// reaches t before the old one falls below t at every step.
//
// THE SIGN-IN NAME IS PRIVATE (§24C.1): the servers keep only ids; a name is guessable, so a wrong PIN costs a try at each server asked -
// the sign-in stops after two refusals with nothing opened, so a mistyped PIN costs at most two tries, at two servers.
import * as S from './sync-crypto.js';
import { endpointRoot, nodeEndpointRefusal, localHostName } from './node-discovery.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

export const PORTABLE_SECRET_MIN = 6;
export const SYNC_DOOR_MS = 10000;
const SEATS_ASKED_MOST = 5;
const randomBytes = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));

/** Why `pin` is not taken as a PIN or password, or null: at least 6 characters (a PIN of 6 digits, or a longer password), at most 128. */
export function portableSecretRefusal(pin) {
  const s = String(pin ?? '');
  if ([...s].length < PORTABLE_SECRET_MIN) return `a PIN is at least ${PORTABLE_SECRET_MIN} digits (a longer password is better)`;
  if (s.length > 128) return 'a password is at most 128 characters';
  if (/^\s|\s$/.test(s)) return 'a PIN or password does not start or end with a space';
  return null;
}
/** Why `name` is not a sign-in name, or null (3..32 of a-z 0-9 . _ - after NFKC and lower case). */
export const signInNameRefusal = (name) => (S.syncName(name) ? null : 'a sign-in name is 3 to 32 letters a-z, digits, dots, dashes or underscores');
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
    let b = null; try { b = await r.json(); } catch { b = null; }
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
 */
export async function syncServersFrom({ seats, fetcher = fetch, localOk = false, ms = SYNC_DOOR_MS } = {}) {
  const asked = (seats || []).slice(0, SEATS_ASKED_MOST);
  const lists = await Promise.all(asked.map((s) => door(fetcher, String(s).replace(/\/+$/, ''), '/sync-servers', { ms })));
  // per node key and (endpoint, operatorId): each seat's newest row for it (a seat counts once)
  const byNode = new Map();
  let answered = 0;
  lists.forEach((l, seat) => {
    if (l.status !== 200 || !l.body || !Array.isArray(l.body.servers)) return;
    answered++;
    for (const row of l.body.servers.slice(0, 1000)) {
      const s = serverOfRow(row, { localOk });
      if (!s) continue;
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
    if (!top || top.size * 2 <= answered) continue;   // kanban #4538: a majority of the answering seats, or not taken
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

const probe = async (fetcher, s, name) => {
  const id = S.lookupId(s.nodeKey, name);
  const r = await door(fetcher, s.root, `/sync/record?id=${toHex(id)}`);
  if (r.status === 200 && r.body && r.body.exists) return { server: s, id, rev: BigInt(r.body.rev), threshold: r.body.threshold, count: r.body.count, locked: !!r.body.locked, exists: true };
  if (r.status === 404) return { server: s, id, exists: false };
  return { server: s, id, exists: null, status: r.status };   // not answered: neither held nor free
};

/** POST /sync/eval + finalize: -> { out, nonce } or { status, why, retryAfter }. Counts one try at that server. */
async function evaluateAt(fetcher, s, id, pin) {
  const b = S.blindPin(pin, id, s.oprfPub);
  const e = await door(fetcher, s.root, '/sync/eval', { method: 'POST', body: { id: toHex(id), blinded: toHex(b.blinded) } });
  if (e.status !== 200 || !e.body) return { status: e.status, why: (e.body && e.body.why) || e.why || `eval answered ${e.status}`, retryAfter: e.retryAfter };
  let out;
  try { out = S.finalizePin(pin, id, b, { evaluated: fromHex(e.body.evaluated), proof: fromHex(e.body.proof) }); }
  catch { return { status: -1, why: 'the server\'s evaluation does not prove its announced key' }; }
  return { out, nonce: fromHex(e.body.nonce), triesLeft: e.body.tries_left };
}

/** POST /sync/open: -> { record (decoded), bytes } or { status, why }. */
async function openAt(fetcher, s, id, out, nonce) {
  const auth = S.authKeyOf(out, id);
  const o = await door(fetcher, s.root, '/sync/open', { method: 'POST', body: { id: toHex(id), nonce: toHex(nonce), sig: toHex(S.signOpen(auth.secret, id, nonce)) } });
  if (o.status !== 200 || !o.body || typeof o.body.record !== 'string') return { status: o.status, why: (o.body && o.body.why) || o.why || `open answered ${o.status}` };
  let rec; try { rec = S.decodeSyncRecord(fromHex(o.body.record)); } catch (e) { return { status: -1, why: `the server answered no SYNC_RECORD: ${e.message}` }; }
  if (toHex(rec.id) !== toHex(id) || toHex(rec.authPub) !== toHex(auth.pub) || !rec.valid) return { status: -1, why: 'the server answered another record than the one this PIN opens' };
  return { record: rec };
}

const putRecord = (fetcher, s, bytes) => door(fetcher, s.root, '/sync/record', { method: 'PUT', body: { record: toHex(bytes) } });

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
    if (p.status !== 201) return { why: (p.body && p.body.why) || p.why || `the placeholder answered ${p.status}` };
  }
  const e = await evaluateAt(fetcher, s, id, pin);
  return e.out ? e : { why: e.why, retryAfter: e.retryAfter };
}

/** PHASE 2 at one server: the real record at `rev`, owner-signed, then (when a nonce is open) the open that proves it and forgives the try. */
async function commitAt(fetcher, s, prep, { id, rev, threshold, count, index, share, blob, owner }) {
  const shareKey = S.shareKeyOf(prep.out, id), auth = S.authKeyOf(prep.out, id);
  const encShare = await S.sealShare(shareKey, share, id, rev);
  const bytes = S.encodeSyncRecord({ id, rev, threshold, count, index, authPub: auth.pub, ownerPub: owner.pub, encShare, blob }, { signer: S.SIGNER_OWNER, secret: owner.secret });
  const w = await putRecord(fetcher, s, bytes);
  if (w.status !== 200 && w.status !== 201) return { ok: false, why: (w.body && w.body.why) || w.why || `the write answered ${w.status}` };
  if (prep.nonce) {
    const o = await openAt(fetcher, s, id, prep.out, prep.nonce);
    // the write stands (owner-signed, its rev answered); only the proof and the forgiven try are missing - said, not fatal
    if (!o.record) return { ok: true, rev, unproven: o.why };
    if (o.record.rev !== BigInt(rev)) return { ok: false, why: `the server opened rev ${o.record.rev}, not the rev ${rev} just written` };
  }
  return { ok: true, rev };
}

// ---- create, sign in, re-share

/**
 * WRITE A SET (create and re-share): `targets` [{ server, id, held, prep? }] in write order (servers new to the set first), K split t of n,
 * the blob sealed at `rev` under K. Phase 1 (placeholders + evaluations) for every target without a prep; a target refused there is replaced
 * by a fresh draw (when `draw` is given) - before any real record is written, so the set named in the blob is the set written. Phase 2 in
 * order; a failure stops the writes there and says so. -> { set, rev, written, failed }.
 */
async function writeSet({ fetcher, name, pin, seed, servers, targets, threshold, count, rev, nowMs, random, draw, onStep }) {
  const owner = S.ownerKeyOf(seed), shape = { threshold, count };
  const avoid = new Set(targets.map((t) => t.server.node));
  const ready = [];
  for (let i = 0; i < targets.length; i++) {
    let t = targets[i];
    for (let tries = 0; ; tries++) {
      if (!t.prep) {
        onStep(`preparing the share at ${t.server.host}`);
        const p = await prepareAt(fetcher, t.server, t.id, pin, owner, shape, t.held, random);
        if (p.out) t = { ...t, prep: p };
      }
      if (t.prep) break;
      if (!draw || tries >= 4) throw new Error(`the sync server ${t.server.host} did not take the share - nothing was written to the others`);
      const [repl] = draw({ keep: [...ready, ...targets.slice(i + 1)].map((x) => x.server), avoid: [...avoid] });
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
  const blob = await S.sealBlob(K, { seed: toHex(seed), set, created: nowMs() }, rev);
  const written = [];
  for (let i = 0; i < ready.length; i++) {
    const t = ready[i];
    onStep(`writing share ${i + 1} of ${count} to ${t.server.host}`);
    const c = await commitAt(fetcher, t.server, t.prep, { id: t.id, rev, threshold, count, index: shares[i].x, share: shares[i].y, blob, owner });
    if (!c.ok) return { set, rev, written, failed: { server: t.server.node, why: c.why } };
    written.push(t.server.node);
  }
  return { set, rev, written, failed: null };
}

/**
 * A NEW PORTABLE WALLET for `seed` (32 bytes) under `name` + `pin`: refused when any sync server holds a real record under the name (it is
 * somebody's - choose another), else `count` servers drawn and a share written to each. -> { set, rev, threshold, count }.
 */
export async function createPortableWallet({ name, pin, seed, servers, threshold = S.SYNC_DEFAULT.threshold, count = S.SYNC_DEFAULT.count, fetcher = fetch,
  random = randomBytes, nowMs = () => Date.now(), onStep = () => {}, fewOk = false } = {}) {
  const why = signInNameRefusal(name) || portableSecretRefusal(pin) || shapeRefusal(threshold, count);
  if (why) throw new Error(why);
  if (!(seed instanceof Uint8Array) || seed.length !== 32) throw new Error('a wallet seed is 32 bytes');
  onStep('asking every sync server whether the name is free');
  const probes = await Promise.all((servers || []).map((s) => probe(fetcher, s, name)));
  if (probes.some((p) => p.exists && p.rev >= 2n)) throw new Error('this sign-in name is taken - choose another (it is private: never your display name)');
  const free = probes.filter((p) => p.exists === false).map((p) => p.server);
  const draw = (o) => drawSyncServers(free, { count: 1, random, ...o });
  // TESTNET ONLY (kanban #4532, owner 2026-12-10 "3 fuer testnet erstmal ignorieren"; 12-11 "Das muss auch auf testnet gehen"): `fewOk`, which only
  // the login page on a checked testnet4 census sets, takes the smallest set the record format allows (2 of 2, sync-crypto: threshold >= 2)
  // when the census has too few distinct operators and hosts for the default; a census that has them still gets the default
  // and when even two operators are not there (our testnet: 13 of 14 seats name one operator id), two servers on two hosts regardless of
  // operator - "3 fuer testnet erstmal ignorieren" (owner 2026-12-10)
  // kanban #4531 (playtest 2026-12-12 07:56 local: an account made 2 of 2 could not be opened while one of its two seats restarted): on testnet,
  // with too few operators, 2 of 3 over three hosts first - one seat may be down at sign-in - and 2 of 2 only when three are not there
  let drawn, sameOperator = false;
  const tries = [{ count, threshold }, { count: 3, threshold: 2, anyOperator: true }, { count: 2, threshold: 2 }, { count: 2, threshold: 2, anyOperator: true }];
  let last = null;
  for (const [k, t] of tries.entries()) {
    if (k > 0 && !fewOk) break;
    try { drawn = drawSyncServers(free, { count: t.count, random, ...(t.anyOperator ? { anyOperator: true } : {}) }); count = t.count; threshold = t.threshold; sameOperator = !!t.anyOperator; break; }
    catch (e) { last = last || e; }
  }
  if (!drawn) throw last;
  const targets = drawn.map((s) => ({ server: s, id: probes.find((p) => p.server === s).id, held: false, fresh: true }));
  const w = await writeSet({ fetcher, name, pin, seed, servers, targets, threshold, count, rev: 2n, nowMs, random, draw, onStep });
  if (w.failed) throw new Error(`the share at ${w.failed.server.slice(0, 16)} was not written (${w.failed.why}) - create the wallet again`);
  return { set: w.set, rev: w.rev, threshold, count, ...(sameOperator ? { sameOperator: true } : {}) };
}

/**
 * SIGN IN: every sync server asked for its lookup id; the newest rev whose holders open a threshold of shares under this PIN gives K,
 * the blob gives the seed and the set. Stops after two refusals with nothing opened (wrong name or PIN: at most two tries spent).
 * -> { seed (32), set, rev, threshold, count, created, opened: Map(node -> { id, out }), holders, missing, needsReshare, locked: [node] }.
 */
export async function signInPortableWallet({ name, pin, servers, fetcher = fetch, onStep = () => {} } = {}) {
  const why = signInNameRefusal(name) || (String(pin ?? '').length ? null : 'type your PIN');
  if (why) throw new Error(why);
  onStep('asking every sync server for this name');
  const probes = await Promise.all((servers || []).map((s) => probe(fetcher, s, name)));
  const holders = probes.filter((p) => p.exists && p.rev >= 2n);
  const locked = holders.filter((p) => p.locked).map((p) => p.server.node);
  if (!holders.length) throw new Error(probes.some((p) => p.exists === null) ? 'no sync server holds this name - some did not answer; try again later' : 'no wallet under this sign-in name');
  const revs = [...new Set(holders.map((p) => p.rev))].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  const opened = new Map();
  let refused = 0, waits = [];
  for (const rev of revs) {
    const group = holders.filter((p) => p.rev === rev && !p.locked);
    const shares = new Map();   // threshold/count key -> [{ x, y, record }]
    for (const h of group) {
      if (refused >= 2 && !opened.size) throw new Error('wrong sign-in name or PIN');
      onStep(`opening the share at ${h.server.host}`);
      const e = await evaluateAt(fetcher, h.server, h.id, pin);
      if (!e.out) { if (e.status === 429) waits.push(e.retryAfter); continue; }
      const o = await openAt(fetcher, h.server, h.id, e.out, e.nonce);
      if (!o.record) { if (o.status === 400) refused++; continue; }
      opened.set(h.server.node, { id: h.id, out: e.out, rev: o.record.rev });
      if (o.record.rev !== rev) continue;
      let y; try { y = await S.openShare(S.shareKeyOf(e.out, h.id), o.record.encShare, h.id, rev); } catch { continue; }
      const k = `${o.record.threshold}/${o.record.count}`;
      const list = shares.get(k) || []; if (!list.some((s) => s.x === o.record.index)) list.push({ x: o.record.index, y, record: o.record }); shares.set(k, list);
      if (list.length < o.record.threshold) continue;
      const K = S.shamirJoin(list.map(({ x, y: yy }) => ({ x, y: yy })));
      let blob = null;
      for (const s of list) { try { blob = await S.openBlob(K, s.record.blob, rev); break; } catch { /* another holder's copy */ } }
      if (!blob || !/^[0-9a-f]{64}$/.test(String(blob.seed)) || !Array.isArray(blob.set)) continue;
      const set = blob.set.map((n) => String(n).toLowerCase());
      const byNode = new Map((servers || []).map((s) => [s.node, s]));
      const holdsRev = new Set(holders.filter((p) => p.rev === rev && !p.locked).map((p) => p.server.node));
      const missing = set.filter((n) => !byNode.has(n) || !holdsRev.has(n));
      return { seed: fromHex(blob.seed), set, rev, threshold: o.record.threshold, count: o.record.count, created: blob.created, opened, holders, missing,
        needsReshare: missing.length > 0 || set.length < o.record.count, locked };
    }
  }
  if (refused >= 1 && !opened.size) throw new Error('wrong sign-in name or PIN');
  if (waits.length) throw new Error(`the sync servers ask to wait before the next try (${Math.min(...waits.filter(Number.isFinite))} s)`);
  if (locked.length) throw new Error('the record is locked after too many wrong tries: the 24 words (or a signed-in device) unlock it');
  throw new Error('fewer sync servers than the threshold opened a share - try again later, or sign in with the 24 words');
}

/**
 * RE-SHARE to a full set with a new K (§24C.1: "a wallet that finds fewer than all its servers re-shares with a new key to a full set at
 * the next sign-in"), and with `newPin` a new PIN. `signedIn`: what signInPortableWallet answered. The set's members still in the census
 * and holding the rev are kept; the rest drawn afresh (weighted by bond, different operators and hosts). -> { set, rev, written, failed }.
 */
export async function resharePortableWallet({ name, pin, newPin = null, signedIn, servers, fetcher = fetch, random = randomBytes, nowMs = () => Date.now(), onStep = () => {} } = {}) {
  const { seed, set, threshold, count, opened, holders } = signedIn || {};
  if (!(seed instanceof Uint8Array)) throw new Error('re-share after a sign-in');
  const usePin = newPin == null ? pin : newPin;
  const why = signInNameRefusal(name) || portableSecretRefusal(usePin) || shapeRefusal(threshold, count);
  if (why) throw new Error(why);
  const byNode = new Map((servers || []).map((s) => [s.node, s]));
  const probes = await Promise.all((servers || []).map((s) => probe(fetcher, s, name)));
  const mine = new Set(set);
  const top = [...probes.filter((p) => p.exists).map((p) => p.rev), ...(holders || []).map((p) => p.rev), BigInt(signedIn.rev)].reduce((a, b) => (a > b ? a : b), 1n);
  const rev = top + 1n;
  const keep = set.filter((n) => byNode.has(n) && (opened.has(n) || probes.some((p) => p.server.node === n && p.exists && p.rev === BigInt(signedIn.rev))))
    .map((n) => byNode.get(n)).slice(0, count);
  const free = probes.filter((p) => p.exists === false && !mine.has(p.server.node)).map((p) => p.server);
  const fresh = drawSyncServers(free, { count: count - keep.length, keep, random });
  const draw = (o) => drawSyncServers(free, { count: 1, random, ...o });
  const idAt = (s) => probes.find((p) => p.server === s).id;
  const prepOf = (s) => (newPin == null && opened.has(s.node) ? { out: opened.get(s.node).out, nonce: null } : null);
  const targets = [...fresh.map((s) => ({ server: s, id: idAt(s), held: false, fresh: true })),
    ...keep.map((s) => ({ server: s, id: idAt(s), held: true, prep: prepOf(s) }))];
  return writeSet({ fetcher, name, pin: usePin, seed, servers, targets, threshold, count, rev, nowMs, random, draw, onStep });
}

/** UNLOCK by the owner key (the seed: the 24 words, or a device signed in): a SYNC_UNLOCK to every server holding a locked record. */
export async function unlockPortableWallet({ name, seed, servers, fetcher = fetch, nowMs = () => Date.now() } = {}) {
  const owner = S.ownerKeyOf(seed);
  const probes = await Promise.all((servers || []).map((s) => probe(fetcher, s, name)));
  const out = [];
  for (const p of probes.filter((x) => x.exists && x.locked)) {
    const u = S.encodeSyncUnlock({ id: p.id, atMs: nowMs() }, owner.secret);
    const r = await door(fetcher, p.server.root, '/sync/unlock', { method: 'POST', body: { unlock: toHex(u) } });
    out.push({ node: p.server.node, ok: r.status === 200, status: r.status });
  }
  return out;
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
