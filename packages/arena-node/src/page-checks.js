// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// EVERY NODE CHECKS EVERY OTHER'S PAGE, AND THE MAIN PLACE OF THE LOGIN PAGE (kanban #3930 step 5, #3997; spec §24C.2, §24C.5).
//
// The check of a node (checkNode): /release/running, /release/sums, /release/sums.sigs, /release/page-hashes from the node's address; the
// sums signed by a publisher this node trusts (release-publishers.js verifyRelease) or result 3; PAGE-SHA256SUMS a line of the sums and the
// bundle the node names, or a mismatch; then the chosen files from /app/<bundle id>/<path>, each compared for size, SHA-256 and the policy
// header - fetched as a browser would (ordinary browser headers, nothing that marks it as a check). A light check is the entry document and
// three files chosen at random, at a random moment in every 6 hours; a full check is the whole bundle, once a day.
//
// The check of a place (checkPlace): the same files at <place><path> compared with the PAGE-SHA256SUMS of the newest signed pointer of that
// publisher this node knows; the subject is SHA-256 of the place's address. A place that serves the bytes of an older signed release (one
// this node also knows) is signed as a match of THAT bundle, which the list shows as "outdated" (§24C.5), never as a mismatch.
//
// The book (createPageCheckBook): the checks this seat holds - its own and those handed in or pulled from other seats - each verified
// (signature, a census checker, at_ms neither ahead nor older than 30 days). A mismatch is pushed to every census seat at once (like an
// address announcement); everything else is pulled on the address clock. The evidence of a mismatch - the bundle path and the subject's
// own signed serving header (x-arena-served, kind 3) - rides with it: a header that verifies over the wrong body makes it PROVEN.
import { createHash } from 'node:crypto';
import { decodePageCheck, encodePageCheck, pathHashOf, placeSubjectOf, pageStateOf, RESULT, ZERO32, HISTORY_MS, DAY_MS, PAGE_CHECK_BYTES } from '../../arena-client/src/page-check.js';
import { parsePageHashes, policyHeaderOf, sumsLine, parsePagePointer, PAGE_HASHES_FILE, PAGE_POINTER_FILE } from './app-bundle.js';
import { servedStands, SERVED_HEADER, SERVED_KIND } from '../../arena-protocol/src/served-sig.js';
import { timed } from './slow.js';

export const LIGHT_WINDOW_MS = 6 * 3600e3;
export const FULL_WINDOW_MS = DAY_MS;
export const LIGHT_FILES = 3;
export const SELF_CHECK_MS = 3600e3;
export const REQUEST_SPACING_MS = 10 * 60e3;
const FUTURE_SKEW_MS = 10 * 60e3;
const PER_PAIR_MOST = 200;
const DECODED_MOST = 20000;   // kept check reads (#5168): ~10 x the 2000 rows one about()/since() reads
const LIST_MOST = 1048576;
/** kanban #6994: the most asks of one turn that wait to be verified (the seat's own pull is not counted), and the slices the login page's turn takes before the own pull gets one. */
export const PAGE_WAITING_MOST = 32, PAGE_AHEAD_IN_ROW = 4;
const CHECK_HEX = new RegExp(`^[0-9a-f]{${PAGE_CHECK_BYTES * 2}}$`);
// what a browser sends - nothing that marks the fetch as a check (§24C.2 "fetched as a browser would")
export const BROWSER_HEADERS = Object.freeze({
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'accept-language': 'en-US,en;q=0.9' });

const sha = (b) => createHash('sha256').update(b).digest('hex');
const hexOf = (b) => Buffer.from(b).toString('hex');
const fromHex = (h) => Uint8Array.from(Buffer.from(String(h), 'hex'));
export const httpBaseOf = (endpoint) => String(endpoint || '').replace(/^ws(s?):/i, 'http$1:').replace(/(?<!\/)\/+$/, '');
/** The subject of the served header of an /app/ answer: SHA-256 of "/app/<bundle id>/<path>". */
export const appServedSubject = (bundle, path) => fromHex(sha(Buffer.from(`/app/${bundle}/${path}`, 'utf8')));

/** The entry document of a list: the one it names (ruling 12711 Q2, "entry <path>"), else verify.html (the login page, §24C.3), else index.html. */
export function entryOf(files, named = null) {
  if (named && files.has(named)) return named;
  const paths = [...files.keys()];
  return ['verify.html', 'index.html'].find((p) => files.has(p)) || paths.find((p) => /\.html?$/i.test(p)) || paths[0];
}
/** The paths a check reads: the whole list (full), or the entry and `n` others drawn at random (light). */
export function pathsToCheck(files, { full = false, n = LIGHT_FILES, random = Math.random, entry: named = null } = {}) {
  const all = [...files.keys()];
  const entry = entryOf(files, named);
  if (full) return [entry, ...all.filter((p) => p !== entry)];
  const rest = all.filter((p) => p !== entry).map((p) => [random(), p]).sort((a, b) => a[0] - b[0]).slice(0, n).map(([, p]) => p);
  return [entry, ...rest];
}

/** One GET as a browser: { status, bytes, headers } or { status: 0 } (no answer). `most`: bytes read at most (more: cut, `over` set). */
export async function browserGet(url, { fetchImpl = fetch, most = LIST_MOST, timeoutMs = 30000 } = {}) {
  try {
    const r = await fetchImpl(url, { headers: BROWSER_HEADERS, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
    const chunks = []; let n = 0, over = false;
    if (r.body && typeof r.body.getReader === 'function') {
      const rd = r.body.getReader();
      for (;;) {
        const { done, value } = await rd.read();
        if (done) break;
        n += value.length;
        if (n > most) { over = true; try { await rd.cancel(); } catch { /* gone */ } break; }
        chunks.push(value);
      }
    } else { const b = Buffer.from(await r.arrayBuffer()); if (b.length > most) over = true; chunks.push(b.subarray(0, most)); }
    const headers = {}; try { for (const [k, v] of r.headers) headers[k.toLowerCase()] = v; } catch { /* none */ }
    return { status: r.status, bytes: Buffer.concat(chunks.map((c) => Buffer.from(c))), headers, over };
  } catch { return { status: 0, bytes: null, headers: {}, over: false }; }
}

/**
 * Compare the files `paths` of `list` (parsePageHashes) read by `get(path)`. -> { result, path, got, expected, served } of the first file that
 * did not match (a mismatch before a missing answer), or { result: MATCH, path: entry, got }. `headers`: compare the policy header too.
 */
export async function compareFiles({ list, paths, get, headers = true }) {
  let missing = null, entryGot = null;
  for (const path of paths) {
    const want = list.files.get(path);
    const r = await get(path, want.size);
    // ruling 12711 Q3: 404 or 410 - the place SAYS it does not serve a file of the release it claims - is a mismatch (unproven: no signed body);
    // no answer at all, a timeout or a 5xx is "no answer"
    if (r && (r.status === 404 || r.status === 410)) return { result: RESULT.MISMATCH, path, got: null, expected: want.sha256, served: null, why: `answered ${r.status}` };
    if (!r || r.status !== 200 || !r.bytes) { if (!missing) missing = { result: RESULT.NO_ANSWER, path, got: null, expected: want.sha256, status: r ? r.status : 0 }; continue; }
    const got = r.over ? sha(Buffer.concat([r.bytes, Buffer.from('+')])) : sha(r.bytes);
    const served = r.headers ? r.headers[SERVED_HEADER] || null : null;
    if (r.over || r.bytes.length !== want.size || got !== want.sha256) return { result: RESULT.MISMATCH, path, got, expected: want.sha256, served, why: 'body' };
    if (headers && String(r.headers['content-security-policy'] || '') !== policyHeaderOf(list, path)) return { result: RESULT.MISMATCH, path, got, expected: want.sha256, served, why: 'content-security-policy header' };
    if (path === paths[0]) entryGot = got;
  }
  if (missing) return missing;
  return { result: RESULT.MATCH, path: paths[0], got: entryGot || list.files.get(paths[0]).sha256 };
}

/**
 * The check of one node at `base` (http(s) origin). `verify({ sums, sigs })` -> { ok, publisher: { id, name } } (verifyRelease with this
 * node's list). -> { result, bundle (hex or null), path, got, expected, served, release: { version, publisher }, list, pointer? }.
 */
export async function checkNode({ base, verify, full = false, random = Math.random, fetchImpl = fetch }) {
  const get = (p, most = LIST_MOST) => browserGet(`${base}${p}`, { fetchImpl, most });
  const run = await get('/release/running', 65536);
  let running = null; try { running = run.status === 200 ? JSON.parse(run.bytes.toString('utf8')) : null; } catch { running = null; }
  const [sums, sigs, hashes] = await Promise.all([get('/release/sums'), get('/release/sums.sigs'), get('/release/page-hashes')]);
  const claimed = running && /^[0-9a-f]{64}$/.test(String(running.bundle || '')) ? running.bundle : null;
  if (!running || hashes.status !== 200 || sums.status !== 200 || sigs.status !== 200) return { result: RESULT.NO_ANSWER, bundle: claimed, path: null, why: 'no release, sums or page hashes answered' };
  const bundle = sha(hashes.bytes);
  const v = (() => { try { return verify({ sums: sums.bytes, sigs: sigs.bytes.toString('utf8') }); } catch (e) { return { ok: false, why: e.message }; } })();
  if (!v || !v.ok) return { result: RESULT.UNTRUSTED, bundle, path: null, why: (v && v.why) || 'not signed by a publisher this node trusts' };
  const release = { version: running.version || null, publisher: v.publisher ? { id: v.publisher.id, name: v.publisher.name } : null };
  if (sumsLine(sums.bytes, PAGE_HASHES_FILE) !== bundle || (claimed && claimed !== bundle))
    return { result: RESULT.MISMATCH, bundle, path: PAGE_HASHES_FILE, got: bundle, expected: sumsLine(sums.bytes, PAGE_HASHES_FILE), release, why: 'the page hashes are not the ones the signed sums name' };
  let list; try { list = parsePageHashes(hashes.bytes); } catch (e) { return { result: RESULT.MISMATCH, bundle, path: PAGE_HASHES_FILE, got: bundle, expected: null, release, why: e.message }; }
  const paths = pathsToCheck(list.files, { full, random, entry: list.entry });
  const c = await compareFiles({ list, paths, get: (p, size) => get(`/app/${bundle}/${p.split('/').map(encodeURIComponent).join('/')}`, size + 1) });
  // the pointer of that publisher, when the node holds one (a place is checked against the newest this node knows)
  let pointer = null;
  if (release.publisher) {
    const pt = await get(`/release/pointer?publisher=${release.publisher.id}`, 8192);
    try { if (pt.status === 200 && sumsLine(sums.bytes, PAGE_POINTER_FILE) === sha(pt.bytes)) { const p = parsePagePointer(pt.bytes); if (p.bundle === bundle && p.publisher === release.publisher.id) pointer = p; } } catch { pointer = null; }
  }
  return { ...c, bundle, release, list, pointer, listBytes: hashes.bytes };
}

/**
 * The check of a place of the login page (§24C.5). `known`: [{ bundle, list, seq }] of the place's publisher, newest first - the first is
 * the newest signed pointer this node knows. -> { result, bundle, path, got, expected } (a match of an older bundle: outdated).
 */
export async function checkPlace({ place, known, full = false, random = Math.random, fetchImpl = fetch }) {
  const newest = known[0];
  const base = String(place).replace(/(?<!\/)\/+$/, '');
  const cache = new Map();
  const get = async (p, size) => { if (!cache.has(p)) cache.set(p, await browserGet(`${base}/${p.split('/').map(encodeURIComponent).join('/')}`, { fetchImpl, most: size })); return cache.get(p); };
  const paths = pathsToCheck(newest.list.files, { full, random, entry: newest.list.entry });
  // a place cannot send headers (GitHub Pages): each document carries its policy inside its bytes (ruling 12080 Q4) - bytes only
  const c = await compareFiles({ list: newest.list, paths, get: (p, size) => get(p, size + 1), headers: false });
  if (c.result !== RESULT.MISMATCH) return { ...c, bundle: newest.bundle };
  for (const older of known.slice(1)) {
    const op = paths.filter((p) => older.list.files.has(p));
    if (!op.length) continue;
    const o = await compareFiles({ list: older.list, paths: op, get: (p, size) => get(p, size + 1), headers: false });
    if (o.result === RESULT.MATCH) return { ...o, bundle: older.bundle, outdated: true };
  }
  return { ...c, bundle: newest.bundle };
}

/** The signed PAGE_CHECK of an outcome. */
export function signCheck({ subject, checker, outcome, atMs, secret }) {
  const bundle = /^[0-9a-f]{64}$/.test(String(outcome.bundle || '')) ? fromHex(outcome.bundle) : ZERO32;
  return encodePageCheck({ subject, checker, bundle, result: outcome.result, pathHash: outcome.path ? pathHashOf(outcome.path) : ZERO32,
    bodyHash: outcome.got ? fromHex(outcome.got) : ZERO32, atMs }, secret);
}

/**
 * Is this mismatch PROVEN (§24C.2): the subject's own serving header over the body seen, for a path whose line in the bundle's list
 * (`listOf(bundle)` -> parsed list or null) names another hash. `verify` is BIP-340.
 */
export function provenBy(check, { path, served, listOf, verify }) {
  if (!check || check.result !== RESULT.MISMATCH || !path || !served) return false;
  if (hexOf(pathHashOf(path)) !== check.pathHash) return false;
  const list = listOf(check.bundle);
  const want = list && list.files.get(path);
  if (!want || want.sha256 === check.bodyHash) return false;
  const s = servedStands(served, { kind: SERVED_KIND.APP, subject: appServedSubject(check.bundle, path), bodyHash: fromHex(check.bodyHash), node: fromHex(check.subject), verify });
  return s.ok === true;
}

/** The book of checks a seat holds (db: node:sqlite-like prepare/exec). */
export function createPageCheckBook({ db, nowMs = () => Date.now(), isCensusNode = () => null, operatorOf = () => null, verifyServed = null, decode = decodePageCheck, decodeTaken = decodePageCheck, sliceMs = 20 }) {
  db.exec('CREATE TABLE IF NOT EXISTS page_checks (subject TEXT NOT NULL, checker TEXT NOT NULL, at_ms INTEGER NOT NULL, result INTEGER NOT NULL, body TEXT NOT NULL, path TEXT, served TEXT, PRIMARY KEY (subject, checker, at_ms))');
  db.exec('CREATE INDEX IF NOT EXISTS page_checks_at ON page_checks (at_ms)');
  const lists = new Map();   // bundle id -> parsed list (own, and every list a check verified)
  const keepList = (bundle, list) => { if (bundle && list) { lists.set(bundle, list); if (lists.size > 64) lists.delete(lists.keys().next().value); } };
  // EACH KEPT CHECK READ ONCE (kanban #5168, measured 2026-12-16/18: GET /page-checks?node= 2-4 s on the loop - about() read up to 2000 rows
  // and checked every row's BIP-340 signature again, twice per request, and /page-states once per census node). The read is a pure function
  // of the row's signed bytes (body = the whole check, signature included), so it is kept by those bytes: a new or replaced check is new
  // bytes and is read and verified afresh, a pruned one is no longer selected; nothing else changes the answer, so nothing can go stale.
  // path/served come from the row each time. At most DECODED_MOST kept (the oldest dropped first).
  const decoded = new Map();   // body hex -> frozen decoded check (valid or not) | null (a wrong shape)
  const decodedRow = (body) => {
    const k = String(body);
    if (decoded.has(k)) return decoded.get(k);
    let c; try { c = Object.freeze(decode(k)); } catch { c = null; }
    decoded.set(k, c);
    if (decoded.size > DECODED_MOST) decoded.delete(decoded.keys().next().value);
    return c;
  };
  const rowOf = (r) => { const c = decodedRow(r.body); return c && c.valid ? { ...c, path: r.path || null, served: r.served || null } : null; };
  const isProven = (c) => !!verifyServed && provenBy(c, { path: c.path, served: c.served, listOf: (b) => lists.get(b) || null, verify: verifyServed });
  // A CHECK HELD BYTE FOR BYTE IS NOT VERIFIED AGAIN (kanban #6104: every pull of four seats verified up to 2,000 checks each, most of them held already, on the seat's one
  // thread). A check is its signed bytes and its signature, and take() below, the one writer of the table, verified the very bytes it wrote. Anything else - one bit of a field
  // or of the signature, a check not held - is decoded and verified
  const heldRow = db.prepare('SELECT body FROM page_checks WHERE subject = ? AND checker = ? AND at_ms = ?');
  const heldAsGiven = (text) => {
    if (!CHECK_HEX.test(text)) return null;
    // the fields where decodePageCheck reads them, in its order
    const c = { version: parseInt(text.slice(2, 6), 16), subject: text.slice(6, 70), checker: text.slice(70, 134), bundle: text.slice(134, 198), result: parseInt(text.slice(198, 200), 16),
      pathHash: text.slice(200, 264), bodyHash: text.slice(264, 328), atMs: Number(BigInt(`0x${text.slice(328, 344)}`)), hex: text, valid: true };
    const row = heldRow.get(c.subject, c.checker, c.atMs);
    return row && row.body === text ? c : null;
  };
  /** One check in: { ok, kept, status, why }. `self`: this node's own (its checker key needs no census). */
  function take(hex, { path = null, served = null, self = false } = {}) {
    const text = String(hex || '').toLowerCase();
    const held = heldAsGiven(text);
    let c = held;
    if (!c) try { c = decodeTaken(text); } catch (e) { return { ok: false, status: 400, why: `not a PAGE_CHECK: ${e.message}` }; }
    if (!c.valid) return { ok: false, status: 400, why: 'the checker\'s signature does not stand' };
    if (c.version !== 1) return { ok: false, status: 400, why: 'unknown PAGE_CHECK version' };
    const now = nowMs();
    if (c.atMs > now + FUTURE_SKEW_MS) return { ok: false, status: 400, why: 'at_ms is ahead of this seat\'s clock' };
    if (now - c.atMs > HISTORY_MS) return { ok: false, status: 400, why: 'older than 30 days' };
    if (!self && isCensusNode(c.checker) !== true) return { ok: false, status: 409, why: 'the checker is not a node of this seat\'s census' };
    if (c.subject === c.checker) return { ok: false, status: 400, why: 'a node does not check itself in a PAGE_CHECK' };
    if (held) return { ok: true, kept: false, check: c };   // there already: a check once kept takes no other path or header
    const p = typeof path === 'string' && path.length <= 256 && hexOf(pathHashOf(path)) === c.pathHash ? path : null;
    const s = p && typeof served === 'string' && served.length <= 300 ? served : null;
    const r = db.prepare('INSERT OR IGNORE INTO page_checks (subject, checker, at_ms, result, body, path, served) VALUES (?, ?, ?, ?, ?, ?, ?)').run(c.subject, c.checker, c.atMs, c.result, c.hex, p, s);
    const kept = Number(r.changes) > 0;
    if (kept) {
      // at most PER_PAIR_MOST per (subject, checker): the oldest go first
      db.prepare('DELETE FROM page_checks WHERE subject = ? AND checker = ? AND at_ms NOT IN (SELECT at_ms FROM page_checks WHERE subject = ? AND checker = ? ORDER BY at_ms DESC LIMIT ?)')
        .run(c.subject, c.checker, c.subject, c.checker, PER_PAIR_MOST);
    }
    return { ok: true, kept, check: c };
  }
  /** Age out: mismatches after 30 days, everything else after 2 days; a mismatch carried with the subject's signed serving header (a proof)
   *  stays until the proof is filed and judged (ruling 12711 Q6) - kept here, it is what is filed. */
  const prune = () => {
    const now = nowMs();
    db.prepare('DELETE FROM page_checks WHERE (at_ms < ? AND NOT (result = 1 AND served IS NOT NULL)) OR (result != 1 AND at_ms < ?)').run(now - HISTORY_MS, now - 2 * DAY_MS);
  };
  const aboutRows = (subject) => db.prepare('SELECT * FROM page_checks WHERE subject = ? ORDER BY at_ms DESC LIMIT 2000').all(String(subject).toLowerCase());
  const aboutOf = (rows) => rows.map(rowOf).filter(Boolean);
  const about = (subject) => aboutOf(aboutRows(subject));
  const sinceRows = (ms, limit) => db.prepare('SELECT * FROM page_checks WHERE at_ms > ? ORDER BY at_ms ASC LIMIT ?').all(Number(ms) || 0, Math.min(Math.max(1, Number(limit) || 2000), 2000));
  const since = (ms, limit = 2000) => sinceRows(ms, limit).map(rowOf).filter(Boolean);
  // THE CHECKS VERIFIED WITH THE THREAD GIVEN BACK (kanban #6104): after a start no row's read is kept yet, and a first ask verified up to 2,000 of them in one piece. One
  // slice of one job at a time, however many ask or pull: what one job verified the next finds kept (decodedRow). Three turns: the login page's ask first, then this seat's
  // own pull (its address clock waits for it: other callers' reads must not hold it), then the reads for other seats and the node list. From the next slice on.
  // FAIR TO THE OWN PULL (kanban #6994): a stranger who always finds unread rows would keep the first turn busy for good, so after PAGE_AHEAD_IN_ROW of its slices
  // the pull gets one. AND NO LINE WITHOUT END: with PAGE_WAITING_MOST asks of a turn waiting, the next is refused (`busy`)
  const turns = [[], [], []];
  let pumping = false, ahead = 0;   // ahead: slices of the first turn since the own pull had one
  async function pump() {
    pumping = true;
    for (let at; (at = turns.findIndex((q) => q.length)) >= 0;) {
      if (at === 0 && turns[1].length && ahead >= PAGE_AHEAD_IN_ROW) at = 1;
      ahead = at === 0 ? ahead + 1 : 0;
      const queue = turns[at], job = queue[0];
      try {
        const done = timed(job.label, () => { const until = performance.now() + sliceMs; for (;;) { const s = job.steps.next(); if (s.done) return s; if (performance.now() >= until) return null; } });
        if (done) { queue.shift(); job.resolve(done.value); }
      } catch (e) { queue.shift(); job.reject(e); }
      await new Promise((ok) => setImmediate(ok));
    }
    pumping = false;
  }
  /** `steps` (a generator that yields between pieces of its work) run in its turn, in slices written down under `label`: its return value. */
  const inTurn = (label, steps, { turn = 2 } = {}) => new Promise((resolve, reject) => {
    if (turn !== 1 && turns[turn].length >= PAGE_WAITING_MOST) { reject(Object.assign(new Error(`${PAGE_WAITING_MOST} asks for page checks wait already: ask again later`), { busy: true })); return; }
    turns[turn].push({ label, steps, resolve, reject });
    if (!pumping) pump();
  });
  function* sinceSteps(ms, limit) {
    const out = [];
    for (const r of sinceRows(ms, limit)) { const c = rowOf(r); if (c) out.push(c); yield; }
    return out;
  }
  /** since(), in its turn: the rows are those held when the turn comes. */
  const sinceSliced = (ms, limit = 2000) => inTurn('page checks read since', sinceSteps(ms, limit));
  function* verifySteps(rows) { for (const r of rows) { decodedRow(r.body); yield; } }
  /**
   * The rows held about each of `subjects`, every one verified, as a Map for aboutOf() and stateOf(): the Map itself, with no turn of the loop, when all are
   * verified already; else a promise of it, after the others were verified in their turn. `turn` 0: the login page's ask. Refused (`busy`) when too many wait.
   */
  const readAbout = (subjects, { turn = 2 } = {}) => {
    const by = new Map(subjects.map((s) => [s, aboutRows(s)]));
    const unread = [...by.values()].flat().filter((r) => !decoded.has(String(r.body)));
    return unread.length ? inTurn('page checks read about', verifySteps(unread), { turn }).then(() => by) : by;
  };
  const stateOf = (subject, { newestBundle = null, newestSinceMs = null, rows = null } = {}) => pageStateOf(rows ? aboutOf(rows) : about(subject), { nowMs: nowMs(), operatorOf, proven: isProven, newestBundle, newestSinceMs, selfOf: String(subject).toLowerCase() });
  const wire = (c) => ({ check: c.hex, ...(c.path ? { path: c.path } : {}), ...(c.served ? { served: c.served } : {}) });
  return { take, prune, about, aboutOf, readAbout, since, sinceSliced, inTurn, stateOf, wire, keepList, listOf: (b) => lists.get(b) || null, isProven };
}

/**
 * The plan: when each subject is checked next. A light check at a random moment in every LIGHT window, a full one in every FULL window,
 * drawn anew per window, per subject. `due(subjects)` -> [{ subject, full }] whose moment has come (each once per window); `soon(subject)`
 * puts a light check of it first (a node asked for one, POST /page-check-request).
 */
export function createCheckPlan({ nowMs = () => Date.now(), random = Math.random, lightMs = LIGHT_WINDOW_MS, fullMs = FULL_WINDOW_MS } = {}) {
  const next = new Map();   // subject -> { light, full }
  const draw = (windowMs, now) => (Math.floor(now / windowMs) + 1) * windowMs + Math.floor(random() * windowMs);
  const firstIn = (windowMs, now) => { const start = Math.floor(now / windowMs) * windowMs; const at = start + Math.floor(random() * windowMs); return at >= now ? at : draw(windowMs, now); };
  const asked = new Set();
  return {
    due(subjects) {
      const now = nowMs(); const out = [];
      for (const s of subjects) {
        if (!next.has(s)) next.set(s, { light: firstIn(lightMs, now), full: firstIn(fullMs, now) });
        const n = next.get(s);
        if (n.full <= now) {   // the full check covers the light one that falls due with it
          out.push({ subject: s, full: true }); n.full = draw(fullMs, now);
          if (n.light <= now) n.light = draw(lightMs, now);
          asked.delete(s); continue;
        }
        if (n.light <= now || asked.has(s)) { out.push({ subject: s, full: false, ...(asked.has(s) ? { asked: true } : {}) }); n.light = draw(lightMs, now); asked.delete(s); }
      }
      return out;
    },
    soon(subject) { asked.add(subject); },
    nextOf: (s) => next.get(s) || null,
  };
}
