// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SYNC SERVICE OF ONE NODE (kanban #3930 step 2, #3994; spec §24C.1, rulings 11948, 11958-11961, 11980, 11982). A player's wallet
// seed is sealed under a key K split over a few sync servers; this node holds one share of some records and hands a share out only to
// the right PIN, through RFC 9497 POPRF (packages/arena-client/src/sync-crypto.js, step 1). What it keeps per lookup id: the
// SYNC_RECORD and a try counter - no name, no e-mail, no account.
//
//   GET  /sync/info                  -> { announce, node, oprfPub, maxRecord, atMs }       this node's signed SYNC_ANNOUNCE
//   GET  /sync/record?id=            -> { exists, rev, threshold, count, locked }           no secret
//   POST /sync/eval { id, blinded }  -> { evaluated, proof, nonce, tries_left, record }     counts one try
//   POST /sync/open { id, nonce, sig } within 60 s of its eval -> { record }               the tries are reset
//   PUT  /sync/record { record }     -> 201 new, 200 replaced
//   POST /sync/unlock { unlock }, POST /sync/forget { forget }
//   Answers: 404 unknown id, 409 taken or rev not higher, 423 locked, 429 wait (always with retry-after), 413 too large, 400 bad
//   signature, 507 full (ruling 12028 Q3: the wallet takes another server and never retries this one for that create).
//
// THE RULINGS OF 12028 (kanban #3994): a create is PUT rev 1 signed by the owner key with auth_pub all zero ("no PIN yet": such a record is
// never opened), one evaluation, PUT rev 2 with the real auth_pub, then the open. A record still at "no PIN yet" 24 h after its rev 1 is
// dropped, so an abandoned create does not hold the id (Q4 a). No door is a free way to test a guess (Q4 b): a PUT or forget waits behind the
// tries' spacing and lock as an evaluation does; an unlock (the owner's way out of a lock) is taken whenever it verifies.
// A FORGED SIGNATURE IS NOT A TRY (kanban #4869, prepub K-12): counting a PUT, unlock or forget that did not verify as a try (Q4 b as first
// built) let anyone who knew a sign-in name lock the player's record with ten forged requests, and lock it again after every unlock. A
// signature tests no PIN - the auth key comes from K, which takes counted evaluations - so it is refused (400) without touching the
// tries, and the forged signatures are limited per address instead (429 with retry-after).
//
// THE TRIES (C2, C4): every evaluation is a try; a try is forgiven only when the client then proves the PIN (POST /sync/open, signed by
// the record's auth key, derived from the POPRF output). Tries 1..5 come at once; tries 6..10 wait 1 min, 5 min, 30 min, 2 h, 12 h after
// the try before; 10 tries not forgiven LOCK the record - no evaluation, data kept - until a SYNC_UNLOCK signed by the owner key. The
// 10th try may still be forgiven inside its 60 s: the lock stands once no open of it is pending.
// ONE SERVER CANNOT TEST A PIN (kanban #4588): a record is version 2 (sync-crypto.js) - its share masked by the POPRF output, its auth key
// from K - so this node's own OPRF key checks no PIN guess against what it holds. The evaluation hands the record out with its answer
// (after the try is counted): the page needs a threshold of masked shares to join K before it can sign an open. A PUT of a version 1
// record (share and auth key of this node's output alone) is refused; a version 1 record already held stays until replaced or dropped.
// THE OPRF KEY IS NOT IN THE DATABASE (§24C.1 tests: "a stolen server database without its OPRF key opens nothing"): it is the caller's
// (main.js keeps it in a file of its own beside the store); the records and tries are in the store.
import {
  SYNC_VERSION, SYNC_RECORD_VERSION, SYNC_RECORD_MAX, decodeSyncRecord, decodeSyncUnlock, decodeSyncForget, encodeSyncAnnounce, evaluatePin, openSigned,
} from '../../arena-client/src/sync-crypto.js';

export const SYNC_TRIES_LOCK = 10;
export const SYNC_FREE_TRIES = 5;
/** The wait before try 6, 7, 8, 9, 10 (after the try before it), ms. */
export const SYNC_TRY_SPACING_MS = Object.freeze([60e3, 5 * 60e3, 30 * 60e3, 2 * 3600e3, 12 * 3600e3]);
export const SYNC_OPEN_WINDOW_MS = 60e3;
/** A SYNC_UNLOCK / SYNC_FORGET is taken within this much of the server's clock, and an unlock only newer than the last one taken. */
export const SYNC_SIGNED_SKEW_MS = 10 * 60e3;
/** The announcement is signed again when it is older than this (the seats list one only up to 7 days old). */
export const SYNC_ANNOUNCE_RESIGN_MS = 24 * 3600e3;
// PER ADDRESS (§24C.1 "evaluation also limited per address so one caller cannot burn many names"; "address logs at most 24 h"). The
// numbers are this node's, not the spec's (asked on kanban #3994): an honest sign-in evaluates once per server; a create writes once.
export const SYNC_EVALS_PER_ADDRESS_HOUR = 30;
export const SYNC_CREATES_PER_ADDRESS_DAY = 20;
/**
 * NEW RECORDS PER ADDRESS AND DAY ON THIS NODE (kanban #6053, live 2026-12-21: 20 a day were used up by one address and every seat refused the next
 * wallet for 14 h; behind a mobile carrier or a shared line many players are one address). `raw` ARENA_SYNC_CREATES_PER_DAY, a whole number from 1; unset:
 * SYNC_CREATES_PER_ADDRESS_DAY, on testnet4 SYNC_CREATES_PER_ADDRESS_DAY_TESTNET4. recordsMost still bounds the disk.
 */
export const SYNC_CREATES_PER_ADDRESS_DAY_TESTNET4 = 500;
export function syncCreatesPerDay(raw, network) {
  const given = String(raw ?? '').trim();
  if (given) { if (!/^[1-9]\d{0,5}$/.test(given)) throw new Error(`ARENA_SYNC_CREATES_PER_DAY=${given} is not a whole number from 1 to 999999`); return Number(given); }
  return network === 'testnet4' ? SYNC_CREATES_PER_ADDRESS_DAY_TESTNET4 : SYNC_CREATES_PER_ADDRESS_DAY;
}
/** kanban #4869: PUTs, unlocks and forgets whose signature does not verify, per address and hour (an honest page sends none). */
export const SYNC_BAD_SIGNATURES_PER_ADDRESS_HOUR = 20;
export const SYNC_RECORDS_MOST = 200000;   // 200k x 1280 bytes = 256 MB at most on this node's disk
/** A record still at "no PIN yet" (auth_pub all zero) this long after its rev 1 is dropped (ruling 12028 Q4 a). */
export const SYNC_NO_PIN_DROP_MS = 24 * 3600e3;
/** The one sentence the installer and the owner page say (ruling 12028 Q5); `command`: the node's command-line name. */
export const syncNotice = (command = 'bitcoinarena') => `This node keeps encrypted wallet backups for players. It cannot read them. Switch off: ${command} config set sync 0, then ${command} restart node.`;
const ADDRESSES_HELD_MOST = 100000;

const toHex = (b) => Buffer.from(b).toString('hex');
const noPin = (rec) => rec.authPub.every((x) => x === 0);
const fromHex = (h) => new Uint8Array(Buffer.from(h, 'hex'));
const hexOf = (v, bytes) => (typeof v === 'string' && v.length === bytes * 2 && /^[0-9a-fA-F]+$/.test(v) ? fromHex(v) : null);
const hexUpTo = (v, most) => (typeof v === 'string' && v.length >= 2 && v.length % 2 === 0 && v.length <= most * 2 && /^[0-9a-fA-F]+$/.test(v) ? fromHex(v) : null);

/** The bucket a caller's address counts in: an IPv4 address itself, an IPv6 address by its /64 (one host holds a whole /64). */
export function addressBucket(ip) {
  const a = String(ip || '').toLowerCase();
  if (!a.includes(':')) return a;
  const [head, tail = ''] = a.split('::');
  const h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
  const groups = a.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/** A sliding count per address bucket, bounded in addresses and in time (nothing held longer than `windowMs`, at most 24 h). */
function perAddress(most, windowMs) {
  const seen = new Map();   // bucket -> [ms ...], oldest first; the map in insertion order
  const sweep = (now) => { for (const [k, l] of seen) { while (l.length && now - l[0] >= windowMs) l.shift(); if (!l.length) seen.delete(k); } };
  let swept = 0;
  return {
    /** -> null (counted) or the ms to wait. */
    take(bucket, now) {
      if (now - swept > 60e3) { sweep(now); swept = now; }
      const l = seen.get(bucket) || [];
      while (l.length && now - l[0] >= windowMs) l.shift();
      if (l.length >= most) return Math.max(1000, windowMs - (now - l[0]));
      l.push(now); seen.delete(bucket); seen.set(bucket, l);
      while (seen.size > ADDRESSES_HELD_MOST) seen.delete(seen.keys().next().value);
      return null;
    },
    size: () => seen.size,
  };
}

/**
 * The service. `oprf`: { secretKey, publicKey } (sync-crypto oprfKeyPair); `node`: { pubkey (32), secret } - the node key that signs the
 * announcement; `nowMs`, `random(n)` for tests. Every door method answers { status, body, headers? }.
 */
export function createSyncService({ db, oprf, node, nowMs = () => Date.now(), random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)),
  evalsPerAddressHour = SYNC_EVALS_PER_ADDRESS_HOUR, createsPerAddressDay = SYNC_CREATES_PER_ADDRESS_DAY,
  badSignaturesPerAddressHour = SYNC_BAD_SIGNATURES_PER_ADDRESS_HOUR, recordsMost = SYNC_RECORDS_MOST }) {
  db.exec(`CREATE TABLE IF NOT EXISTS sync_records (id TEXT PRIMARY KEY, body BLOB NOT NULL, tries INTEGER NOT NULL DEFAULT 0,
    last_try_ms INTEGER NOT NULL DEFAULT 0, last_unlock_ms INTEGER NOT NULL DEFAULT 0, touched_ms INTEGER NOT NULL,
    created_ms INTEGER NOT NULL DEFAULT 0, no_pin INTEGER NOT NULL DEFAULT 0)`);
  // a store made by the first build of this service (c549c4620, never deployed - devnets only): the two columns of ruling 12028 Q4 a
  { const cols = new Set(db.prepare('PRAGMA table_info(sync_records)').all().map((c) => c.name));
    if (!cols.has('created_ms')) db.exec('ALTER TABLE sync_records ADD COLUMN created_ms INTEGER NOT NULL DEFAULT 0');
    if (!cols.has('no_pin')) db.exec('ALTER TABLE sync_records ADD COLUMN no_pin INTEGER NOT NULL DEFAULT 0'); }
  const getRowStored = db.prepare('SELECT id, body, tries, last_try_ms, last_unlock_ms, created_ms, no_pin FROM sync_records WHERE id = ?');
  const countRows = db.prepare('SELECT COUNT(*) AS n FROM sync_records');
  const insertRow = db.prepare('INSERT INTO sync_records (id, body, tries, last_try_ms, last_unlock_ms, touched_ms, created_ms, no_pin) VALUES (?, ?, 0, 0, 0, ?, ?, ?)');
  const replaceBody = db.prepare('UPDATE sync_records SET body = ?, touched_ms = ?, no_pin = ? WHERE id = ?');
  const setTries = db.prepare('UPDATE sync_records SET tries = ?, last_try_ms = ? WHERE id = ?');
  const resetTries = db.prepare('UPDATE sync_records SET tries = 0, touched_ms = ? WHERE id = ?');
  const unlocked = db.prepare('UPDATE sync_records SET tries = 0, last_unlock_ms = ?, touched_ms = ? WHERE id = ?');
  // SYNC_FORGET: "the server drops the record" - the one row this service removes, only on the owner's or the PIN's signature
  const dropRow = db.prepare('DELETE FROM sync_records WHERE id = ?');
  // AND THE ABANDONED CREATES (ruling 12028 Q4 a): a record still at "no PIN yet" 24 h after its rev 1
  const dropAbandoned = db.prepare('DELETE FROM sync_records WHERE no_pin = 1 AND created_ms <= ?');
  let sweptMs = 0;
  const sweep = (now) => { if (now - sweptMs >= 60e3) { sweptMs = now; dropAbandoned.run(now - SYNC_NO_PIN_DROP_MS); } };
  /** The row under `id`, or none - an abandoned create is dropped when it is read, not only by the sweep. */
  const getRow = { get(id) {
    const now = nowMs(); sweep(now);
    const row = getRowStored.get(id);
    if (row && row.no_pin === 1 && row.created_ms <= now - SYNC_NO_PIN_DROP_MS) { dropRow.run(id); pending.delete(id); return undefined; }
    return row;
  } };
  const evals = perAddress(evalsPerAddressHour, 3600e3);
  const creates = perAddress(createsPerAddressDay, 24 * 3600e3);
  const forgeries = perAddress(badSignaturesPerAddressHour, 3600e3);   // kanban #4869
  const pending = new Map();   // id hex -> Map(nonce hex -> until ms): the opens a POST /sync/eval made possible (memory only)
  const nodeKey = node.pubkey;
  let announce = null;

  const no = (status, why, headers) => ({ status, body: { ok: false, why }, ...(headers ? { headers } : {}) });
  const recordOf = (row) => decodeSyncRecord(new Uint8Array(row.body));
  const livePending = (idHex, now) => {
    const m = pending.get(idHex); if (!m) return null;
    for (const [n, until] of m) if (until <= now) m.delete(n);
    if (!m.size) { pending.delete(idHex); return null; }
    return m;
  };
  const isLocked = (row, now) => row.tries >= SYNC_TRIES_LOCK && !livePending(row.id, now);
  /** The tries' gate an evaluation passes (423 locked, 429 spaced, with retry-after), or null. `lock`: whether a lock stops this door. */
  const tryGate = (row, now, { lock = true } = {}) => {
    if (lock && row.tries >= SYNC_TRIES_LOCK) return no(423, 'locked after 10 tries: only the owner key opens it again (SYNC_UNLOCK)');
    if (row.tries >= SYNC_FREE_TRIES && row.tries < SYNC_TRIES_LOCK) {
      const wait = row.last_try_ms + SYNC_TRY_SPACING_MS[row.tries - SYNC_FREE_TRIES] - now;
      if (wait > 0) return no(429, `try ${row.tries + 1} of ${SYNC_TRIES_LOCK} is possible in ${Math.ceil(wait / 1000)} s`, { 'retry-after': String(Math.ceil(wait / 1000)) });
    }
    return null;
  };
  /** A signature that does not verify at a PUT, unlock or forget: refused, counted against the caller's address and never as a try on the
   *  id (kanban #4869: a stranger's forgeries locked the player out). */
  const badSignature = (from, now, why) => {
    const w = forgeries.take(addressBucket(from), now);
    if (w !== null) return no(429, 'too many bad signatures from this address', { 'retry-after': String(Math.ceil(w / 1000)) });
    return no(400, why);
  };
  const idOf = (v) => { const b = hexOf(v, 32); return b ? toHex(b) : null; };

  function info() {
    const now = nowMs();
    if (!announce || now - announce.atMs >= SYNC_ANNOUNCE_RESIGN_MS) {
      const bytes = encodeSyncAnnounce({ node: nodeKey, oprfPub: oprf.publicKey, maxRecord: SYNC_RECORD_MAX, atMs: now }, node.secret);
      announce = { bytes, atMs: now };
    }
    return { status: 200, body: { announce: toHex(announce.bytes), node: toHex(nodeKey), oprfPub: toHex(oprf.publicKey), maxRecord: SYNC_RECORD_MAX, atMs: announce.atMs, version: SYNC_VERSION } };
  }

  function record(idParam) {
    const id = idOf(idParam);
    if (!id) return no(400, 'id is 32 bytes hex');
    const row = getRow.get(id);
    if (!row) return { status: 404, body: { exists: false } };
    const r = recordOf(row);
    return { status: 200, body: { exists: true, rev: String(r.rev), threshold: r.threshold, count: r.count, locked: isLocked(row, nowMs()) } };
  }

  /** POST /sync/eval: counts one try, then evaluates. `from`: the caller's address. */
  function evaluate(body, from) {
    const id = idOf(body && body.id), blinded = hexOf(body && body.blinded, 32);
    if (!id || !blinded) return no(400, 'id and blinded are 32 bytes hex each');
    const now = nowMs();
    const row = getRow.get(id);
    if (!row) return no(404, 'no record under this id');
    { const g = tryGate(row, now); if (g) return g; }
    const addrWait = evals.take(addressBucket(from), now);
    if (addrWait !== null) return no(429, 'too many evaluations from this address', { 'retry-after': String(Math.ceil(addrWait / 1000)) });
    let out;
    try { out = evaluatePin(oprf.secretKey, fromHex(id), blinded); } catch { return no(400, 'blinded is not a valid ristretto255 element'); }
    const tries = row.tries + 1;
    setTries.run(tries, now, id);   // counted before the answer leaves
    const nonce = random(16);
    const m = livePending(id, now) || new Map();
    m.set(toHex(nonce), now + SYNC_OPEN_WINDOW_MS);
    while (m.size > SYNC_TRIES_LOCK) m.delete(m.keys().next().value);
    pending.set(id, m);
    // kanban #4588: the record goes with the counted try - its masked share is what the page joins K from (nothing in it checks a PIN)
    return { status: 200, body: { evaluated: toHex(out.evaluated), proof: toHex(out.proof), nonce: toHex(nonce), tries_left: SYNC_TRIES_LOCK - tries, record: toHex(row.body) } };
  }

  /** POST /sync/open: the proof of the PIN; the share's record out, the tries forgiven. */
  function open(body) {
    const id = idOf(body && body.id), nonce = hexOf(body && body.nonce, 16), sig = hexOf(body && body.sig, 64);
    if (!id || !nonce || !sig) return no(400, 'id (32), nonce (16) and sig (64), hex');
    const now = nowMs();
    const row = getRow.get(id);
    if (!row) return no(404, 'no record under this id');
    const m = livePending(id, now);
    if (!m || !m.has(toHex(nonce))) return no(isLocked(row, now) ? 423 : 400, 'no evaluation of this id under this nonce in the last 60 s');
    const r = recordOf(row);
    if (noPin(r)) return no(400, 'no PIN yet: this record is not opened until its rev 2 names its auth key');
    if (!openSigned(r.authPub, fromHex(id), nonce, sig)) return no(400, 'bad signature: not the record\'s auth key');
    pending.delete(id);
    resetTries.run(now, id);
    return { status: 200, body: { record: toHex(row.body) } };
  }

  /** PUT /sync/record: first come creates; a replacement needs a higher rev and the STORED auth or owner key's signature. */
  function put(body, from) {
    const bytes = hexUpTo(body && body.record, SYNC_RECORD_MAX + 1);
    if (typeof (body && body.record) === 'string' && body.record.length > SYNC_RECORD_MAX * 2) return no(413, `a SYNC_RECORD is at most ${SYNC_RECORD_MAX} bytes`);
    if (!bytes) return no(400, 'record: a SYNC_RECORD in hex');
    if (bytes.length > SYNC_RECORD_MAX) return no(413, `a SYNC_RECORD is at most ${SYNC_RECORD_MAX} bytes`);
    let r; try { r = decodeSyncRecord(bytes); } catch (e) { return no(400, `not a SYNC_RECORD: ${e.message}`); }
    // kanban #4588: only version 2 - a version 1 record lets this node test PIN guesses offline with its own OPRF key
    if (r.version !== SYNC_RECORD_VERSION) return no(400, `a version ${SYNC_RECORD_VERSION} record (a page of this release)`);
    const id = toHex(r.id);
    const now = nowMs();
    const row = getRow.get(id);
    if (!row) {
      if (!r.valid) return no(400, 'bad signature: not by the key the record names');
      if (countRows.get().n >= recordsMost) return no(507, 'this sync server holds as many records as it takes');
      const w = creates.take(addressBucket(from), now);
      if (w !== null) return no(429, 'too many new records from this address', { 'retry-after': String(Math.ceil(w / 1000)) });
      try { insertRow.run(id, Buffer.from(bytes), now, now, noPin(r) ? 1 : 0); } catch { return no(409, 'this id is taken'); }
      return { status: 201, body: { ok: true, created: true, rev: String(r.rev) } };
    }
    const have = recordOf(row);
    { const g = tryGate(row, now); if (g) return g; }
    if (r.rev <= have.rev) return no(409, `rev ${r.rev} is not higher than the held ${have.rev}`);
    if (!r.signedBy(have.authPub, have.ownerPub)) return badSignature(from, now, 'bad signature: not by the held record\'s auth key or owner key');
    replaceBody.run(Buffer.from(bytes), now, noPin(r) ? 1 : 0, id);
    return { status: 200, body: { ok: true, replaced: true, rev: String(r.rev) } };
  }

  const freshAt = (atMs, now) => Math.abs(Number(atMs) - now) <= SYNC_SIGNED_SKEW_MS;

  /** POST /sync/unlock: the owner key opens a locked record again (tries 0). */
  function unlock(body, from) {
    const bytes = hexUpTo(body && body.unlock, 256);
    if (!bytes) return no(400, 'unlock: a SYNC_UNLOCK in hex');
    let u; try { u = decodeSyncUnlock(bytes); } catch (e) { return no(400, `not a SYNC_UNLOCK: ${e.message}`); }
    const id = toHex(u.id), now = nowMs();
    const row = getRow.get(id);
    if (!row) return no(404, 'no record under this id');
    if (!u.signedBy(recordOf(row).ownerPub)) { const g = tryGate(row, now, { lock: false }); return g || badSignature(from, now, 'bad signature: not the record\'s owner key'); }
    if (!freshAt(u.atMs, now)) return no(400, 'at_ms is more than 10 minutes from this server\'s clock');
    if (Number(u.atMs) <= row.last_unlock_ms) return no(409, 'an unlock no newer than the last one taken');
    unlocked.run(Number(u.atMs), now, id);
    pending.delete(id);
    return { status: 200, body: { ok: true, locked: false } };
  }

  /** POST /sync/forget: the record dropped, by the auth key or the owner key. */
  function forget(body, from) {
    const bytes = hexUpTo(body && body.forget, 256);
    if (!bytes) return no(400, 'forget: a SYNC_FORGET in hex');
    let f; try { f = decodeSyncForget(bytes); } catch (e) { return no(400, `not a SYNC_FORGET: ${e.message}`); }
    const id = toHex(f.id), now = nowMs();
    const row = getRow.get(id);
    if (!row) return no(404, 'no record under this id');
    const have = recordOf(row);
    { const g = tryGate(row, now); if (g) return g; }
    if (!f.signedBy(have.authPub, have.ownerPub)) return badSignature(from, now, 'bad signature: not the record\'s auth key or owner key');
    if (!freshAt(f.atMs, now)) return no(400, 'at_ms is more than 10 minutes from this server\'s clock');
    dropRow.run(id);
    pending.delete(id);
    return { status: 200, body: { ok: true, forgotten: true } };
  }

  return { info, record, evaluate, open, put, unlock, forget, addressesHeld: () => evals.size() + creates.size() + forgeries.size() };
}
