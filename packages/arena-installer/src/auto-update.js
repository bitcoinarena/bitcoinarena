// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUTO UPDATE (2026-10-19: "Also include an Auto update for v0.1.1", "Publish it on a but unlisted for now, only nodes
// see it. Later it's going to be on public GitHub"). A node updates itself to a newer release:
//
//   1. the newest release is the signed release/latest.json (release-latest.js: believed only under the Arena release key);
//   2. newer than the release this node runs, and auto_update not off in arena.conf: this node's own asset is fetched - in pieces from the
//      unlisted path latest.json names (tools/release/unlisted.mjs; Cloudflare Pages serves at most 25 MiB a file), joined, its SHA-256
//      checked against latest.json, and SHA256SUMS + SHA256SUMS.sigs/.sig checked against the release keys, 2 of 3 (release-verify.js) as a manual update does;
//   3. unpacked beside the running release and the node moved to it by update.js - outside a market seating window, backed up, the same
//      node answering after, rolled back by itself if not.
//
// `bitcoinarena update` does it once, now; `bitcoinarena auto-update` is the service that checks every 30 minutes. That service names the
// node's own command (<home>/bin/bitcoinarena; <home>/bin/arenanode on a node installed before 2026.1.9.8, which runs it since), not a release, so an update never stops it mid-way; after an update it ends and its service starts it
// again from the new release.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync, readFileSync, rmSync, renameSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync, execFile } from 'node:child_process';
import { keptKeyset } from './release-verify.js';
import { readTrust, followsSomeone, followed, checkAssetTrusted, keepVerifiedKeyset, writePublisherMark, shortId, NO_PUBLISHER_SENTENCE } from './release-publishers.js';
import { updateNode, resumeUpdate, readJournal, openJournal, takeUpdateLock, roomForUpdate, freeBytesAt } from './update.js';
import { nodeOf } from './node-services.js';
import { QUIET } from '../../arena-node/src/log-level.js';
import { within, mbOf, progressBar } from './update-progress.js';
import { moveAgentsInteractive } from './launchd-interactive.js';

const run = (cmd, args) => new Promise((ok) => execFile(cmd, args, { timeout: 60000 }, (e, out, err) => ok({ ok: !e, code: e ? e.code : 0, out: String(out || ''), err: String(err || '') })));

/** The release files' name (kanban #635, 2026-10-25: "Es muss bitcoin-arena-node heissen"); before 2026.1.8, arena-node. */
export const ASSET_PREFIX = 'bitcoin-arena-node';
export const LEGACY_ASSET_PREFIX = 'arena-node';
/** This system's asset of a release: bitcoin-arena-node-<v>-<linux|darwin|windows>-<x64|arm64>.tar.gz (.zip on Windows). */
export const assetNameFor = (version, platform = process.platform, arch = process.arch, prefix = ASSET_PREFIX) =>
  `${prefix}-${version}-${platform === 'win32' ? 'windows' : platform}-${arch}${platform === 'win32' ? '.zip' : '.tar.gz'}`;

/** auto_update in arena.conf: on unless 0 / off / no / false. */
/** A node that guards a federation: custody among the roles in arena.conf (kanban #1093 part 3). */
export const isGuardian = (node) => String((node && node.conf && node.conf.values && node.conf.values.roles) || '').split(/[\s,]+/).includes('custody');
/** Its own seat's answer: may this guardian take release `version` now (GET /update-stage). */
export async function stageOf(node, version, fetcher = fetch) {
  if (!node || !node.port) return { go: false, why: 'this guardian\'s seat port is not known, so its turn cannot be asked' };
  try {
    const r = await fetcher(`http://127.0.0.1:${node.port}/update-stage?version=${encodeURIComponent(version)}`, { signal: AbortSignal.timeout(30000), cache: 'no-store' });
    const j = await r.json();
    return r.ok && j && typeof j.go === 'boolean' ? j : { go: false, why: `its seat answered ${r.status}` };
  } catch (e) { return { go: false, why: `its seat did not answer the stage: ${e.message}` }; }
}
export const autoUpdateOn = (values) => !['0', 'off', 'no', 'false'].includes(String(values.auto_update ?? '1').trim().toLowerCase());

/** The room a release takes before it is moved to (kanban #1440): its archive (about 210 MB) and its unpacked tree (about 550 MB), rounded up. */
export const RELEASE_ROOM_BYTES = 2 ** 30;
export const SMALL_PIECE_BYTES = 2 ** 20;   // kanban #4194: SHA256SUMS, its signatures, a key set
/** A RELEASE THIS NODE ROLLED BACK IS TRIED AGAIN ONCE A DAY, not every check (kanban #1369, audit 2 #1204 INSTALLER-DOORS-9). */
export const ROLLED_BACK_RETRY_MS = 24 * 3600_000;
const recorded = (home) => { try { return JSON.parse(readFileSync(join(home, 'auto-update.json'), 'utf8')); } catch { return null; } };
const record = (home, r) => { try { writeFileSync(join(home, 'auto-update.json'), JSON.stringify({ atMs: Date.now(), ...r }, null, 2) + '\n', { mode: 0o600 }); } catch { /* the log has it */ } };

/**
 * One check, and an update when a newer release is out. `latest(ownVersion)` the release reader's read; `force` updates even when
 * auto_update is off (`bitcoinarena update`). Answers { ok, upToDate?, skipped?, from?, to?, why? }.
 * THE UPDATE'S PROGRESS (kanban #706): once a newer release is found, `progress` takes { pct, step, detail } - the download 0-50 % by its
 * bytes, the signature, unpacking, then the node's move (update.js) 60-100 % - and at the end { done } or { failed, step, why }. A check
 * that finds nothing to do reports nothing (the service's log stays quiet).
 */
export async function checkOnce({ progress = () => {}, ...o }) {
  let at = null, ended = false;
  const tell = (p) => { if (p.done || p.failed) ended = true; else at = p; try { progress(p); } catch { /* a reporter never stops the update */ } };
  const say = (pct, step, detail = '') => tell({ pct: pct ?? (at ? at.pct : 0), step, detail });
  let r;
  try { r = await updateOnce({ ...o, say, moved: within(tell, 60, 100) }); } catch (e) { if (at && !ended) tell({ failed: true, pct: at.pct, step: at.step, why: e.message }); throw e; }
  if (at && !ended) tell(r.ok ? { done: true, pct: 100 } : { failed: true, pct: at.pct, step: at.step, why: r.why });
  return r;
}

async function updateOnce({ home, latest, fetcher = fetch, platform = process.platform, arch = process.arch, apply = updateNode, force = false, log = () => {},
  verifyAsset = checkAssetTrusted, trace: given = QUIET, say = () => {}, moved = () => {}, freeBytes = freeBytesAt,
  unpack = (archive, dir) => execFileSync('tar', [archive.endsWith('.zip') ? '-xf' : '-xzf', archive, '-C', dir]) }) {
  // EACH STEP OF THE UPDATE SAID AT --verbose (kanban #693): what is read, fetched and checked, with its time; the decisions at --debug
  const trace = given.tag('update');
  const node = nodeOf(home);
  trace.verbose(`this node: ${home}, release ${node.release || '(none)'} (${node.version || 'no VERSION'}), seat port ${node.port || '-'}`);
  trace.debug(`auto_update in arena.conf: ${node.conf.values.auto_update ?? '(not set: on)'}${force ? '; this update was asked for by hand, so it runs either way' : ''}`);
  if (!force && !autoUpdateOn(node.conf.values)) return { ok: true, skipped: 'auto_update is off in arena.conf' };
  // WHOSE RELEASES (kanban #3929, spec §27A.10): only the publisher this node follows, and only while its list says auto_update. A node
  // without the list (from before it) follows Bitcoin Arena's pinned set as it did. By hand (`bitcoinarena update`) the followed one's offer too.
  const tr = readTrust(home, node.conf.values);
  for (const w of tr.why) trace.verbose(`release publishers: ${w}`);
  const follows = followed(tr.trust);
  trace.debug(`release publishers: ${tr.exists ? tr.path : 'no list (a node from before it): Bitcoin Arena\'s set'}; follows ${follows ? `${follows.name} (${shortId(follows.id)})` : 'nobody'}, auto_update ${tr.trust.auto_update}`);
  if (!force && !followsSomeone(tr.trust)) return { ok: true, skipped: `this node follows no release publisher with auto_update on (${tr.path}): ${NO_PUBLISHER_SENTENCE}` };
  if (force && !follows) return { ok: false, why: `this node follows no release publisher (${tr.path}): name one on the owner page, or install a release by hand with arena-install --update` };
  if (!node.version) return { ok: false, why: 'this node does not know the release it runs (no VERSION in its release)' };
  let t0 = performance.now();
  trace.verbose('reading the newest signed release (latest.json and its signature)');
  const l = await latest(node.version);
  trace.verbose(l.latest ? `the newest release is ${l.latest.version}${l.latest.commit ? ` (${l.latest.commit.slice(0, 12)})` : ''}; this node runs ${node.version}: ${l.newer ? 'newer' : 'not newer'} (${trace.since(t0)})` : `the newest release could not be read: ${l.why} (${trace.since(t0)})`);
  if (!l.latest) return { ok: false, why: l.why || 'the newest release could not be read' };
  if (!l.newer) return { ok: true, upToDate: true, version: node.version, latest: l.latest.version };
  const v = l.latest.version;
  // THE RELEASE ROLLED BACK HERE (kanban #1369): every try stops the node, copies its database and waits up to 7 min before it rolls back
  // again - each 30 min check doing that kept a node down a fifth of the time and filled its disk with backups. The same release (version and,
  // where both name one, commit) is tried again only a day after its rollback; `bitcoinarena update` (force) tries it at once.
  const last = recorded(home);
  const commit = l.latest.commit || null;
  if (!force && last && last.rolledBack && last.to === v && (!last.commit || !commit || last.commit === commit) && Date.now() - Number(last.atMs || 0) < ROLLED_BACK_RETRY_MS)
    return { ok: true, skipped: `release ${v} was rolled back on this node at ${new Date(Number(last.atMs)).toISOString()}: tried again after ${new Date(Number(last.atMs) + ROLLED_BACK_RETRY_MS).toISOString()} (or now with bitcoinarena update)` };
  // STAGED PER FEDERATION (kanban #1093 part 3: "An update reaches at most f guardians of one federation at a time"): a guardian asks its own
  // seat (GET /update-stage) before it fetches; while f of its fellows run the new release without a healthy hour it waits and asks again at the
  // next check. A seat that does not answer is not a yes. An update asked for by hand runs either way.
  if (!force && isGuardian(node)) {
    const st = await stageOf(node, v, fetcher);
    trace.verbose(`staged update: ${st.why}`);
    if (!st.go) { log(`release ${v} is out; this guardian waits its turn: ${st.why}`); return { ok: true, waiting: st.why, version: node.version, latest: v }; }
  }
  // the new name first; a release that still carries the old one (its update channel, for nodes before 2026.1.8) under that
  const name = [assetNameFor(v, platform, arch), assetNameFor(v, platform, arch, LEGACY_ASSET_PREFIX)].find((n) => (l.latest.assets || {})[n]) || assetNameFor(v, platform, arch);
  trace.debug(`this system's asset: ${name} (${platform}-${arch}; ${name.startsWith(`${ASSET_PREFIX}-`) ? 'the new name' : 'the release carries only the name before 2026.1.8'}); the release names ${Object.keys(l.latest.assets || {}).length} asset(s)`);
  const want = (l.latest.assets || {})[name];
  const d = l.latest.download;
  if (!want || !d || !d.base || !d.parts || !Array.isArray(d.parts[name]) || !d.parts[name].length) return { ok: false, why: `release ${v} names no download of ${name} for this system` };
  // ROOM FOR THE RELEASE AND THE BACKUP, BEFORE ANYTHING IS FETCHED (kanban #1440): a release already unpacked whole needs only the backup's
  const base0 = name.replace(/\.(tar\.gz|zip)$/, '');
  const unpackedBefore = (() => { try { return existsSync(join(home, 'releases', base0)) && readFileSync(join(home, 'releases', `.unpacked-${base0}`), 'utf8').trim() === want; } catch { return false; } })();
  const room = roomForUpdate(home, { extra: unpackedBefore ? 0 : RELEASE_ROOM_BYTES, freeBytes });
  trace.debug(`free disk space: ${room.free === null ? 'not said by this system' : `${room.free} bytes, ${room.need} needed`}`);
  if (!room.ok) return { ok: false, why: room.why };
  log(`release ${v} is out (this node runs ${node.version}): fetching ${name} in ${d.parts[name].length} piece(s)`);
  const dir = join(home, 'releases', 'downloads', v);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  // each piece read as it arrives, its bytes counted (`onBytes`) for the progress
  // NO PIECE PAST ITS BOUND (kanban #4194, audit #4138 q91-update-hosting-1): each piece was read whole before anything was checked, so the
  // host answering for d.base made every updater buffer an endless body (1 GiB+) every 30 min; a piece stops at RELEASE_ROOM_BYTES, the
  // signature files and key sets at SMALL_PIECE_BYTES, the reader cancelled
  const get = async (piece, onBytes = () => {}, most = RELEASE_ROOM_BYTES) => {
    const at = performance.now();
    const r = await fetcher(new URL(piece, d.base).href, { signal: AbortSignal.timeout(300000), cache: 'no-store' });
    if (r.status !== 200) throw new Error(`${piece} answered ${r.status}`);
    let b;
    if (r.body && typeof r.body.getReader === 'function') {
      const reader = r.body.getReader(), chunks = [];
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        got += value.length;
        if (got > most) { try { await reader.cancel(); } catch { /* gone */ } throw new Error(`${piece} is longer than ${most} bytes`); }
        chunks.push(Buffer.from(value)); onBytes(value.length);
      }
      b = Buffer.concat(chunks);
    } else { b = Buffer.from(await r.arrayBuffer()); if (b.length > most) throw new Error(`${piece} is longer than ${most} bytes`); onBytes(b.length); }
    trace.verbose(`got ${new URL(piece, d.base).href}: ${b.length} bytes in ${trace.since(at)}`);
    return b;
  };
  // THE WHOLE SIZE FIRST: each piece's Content-Length from a HEAD; where one does not say it, the bar counts pieces instead of bytes
  const sizeOf = async (piece) => {
    try {
      const r = await fetcher(new URL(piece, d.base).href, { method: 'HEAD', signal: AbortSignal.timeout(30000), cache: 'no-store' });
      const n = r.status === 200 && r.headers && typeof r.headers.get === 'function' ? Number(r.headers.get('content-length')) : NaN;
      return Number.isFinite(n) && n > 0 ? n : null;
    } catch { return null; }
  };
  trace.debug(`the download: ${d.base}, ${d.parts[name].length} piece(s) into ${file}${existsSync(file) ? ' (a file is there from before: used when its SHA-256 is the one named)' : ''}`);
  // THE PIECES JOINED, THE WHOLE CHECKED: nothing is unpacked unless its SHA-256 is the one the signed latest.json names
  if (!existsSync(file) || createHash('sha256').update(readFileSync(file)).digest('hex') !== want) {
    const part = `${file}.download`;
    rmSync(part, { force: true });
    const hash = createHash('sha256');
    const pieces = d.parts[name];
    say(0, `Downloading ${v}`);
    const sizes = await Promise.all(pieces.map(sizeOf));
    const total = sizes.every((n) => n) ? sizes.reduce((a, n) => a + n, 0) : null;
    trace.debug(`the download's size: ${total ? `${total} bytes in ${pieces.length} piece(s)` : 'not said by every piece: counted in pieces'}`);
    let have = 0;
    try {
      for (let i = 0; i < pieces.length; i++) {
        let inPiece = 0;
        const b = await get(pieces[i], (n) => {
          have += n; inPiece += n;
          if (total) say(Math.min(50, (have / total) * 50), `Downloading ${v}`, mbOf(have, total));
          else say(((i + (sizes[i] ? Math.min(1, inPiece / sizes[i]) : 0)) / pieces.length) * 50, `Downloading ${v}`, `piece ${i + 1} of ${pieces.length}`);
        });
        hash.update(b); appendFileSync(part, b);
        if (!total) say(((i + 1) / pieces.length) * 50, `Downloading ${v}`, `piece ${i + 1} of ${pieces.length}`);
      }
    } catch (e) { trace.fail('the download', e); rmSync(part, { force: true }); return { ok: false, why: `the download stopped: ${e.message}` }; }
    const got = hash.digest('hex');
    trace.verbose(`${name}: SHA-256 ${got.slice(0, 16)}... ${got === want ? 'is' : 'is NOT'} the one the signed latest.json names`);
    if (got !== want) { rmSync(part, { force: true }); return { ok: false, why: `${name} downloaded with SHA-256 ${got.slice(0, 16)}..., not the ${want.slice(0, 16)}... the signed latest.json names: not used` }; }
    renameSync(part, file);
  } else say(50, `Downloading ${v}`, 'downloaded before');
  say(50, 'Checking the signature');
  let sums, sig, sigs = '';
  try { sums = await get(d.sums || 'SHA256SUMS', undefined, SMALL_PIECE_BYTES); sig = (await get(d.sig || 'SHA256SUMS.sig', undefined, SMALL_PIECE_BYTES)).toString('utf8'); } catch (e) { return { ok: false, why: `SHA256SUMS could not be read: ${e.message}` }; }
  // 2-OF-3 (kanban #3920): every key's signature in SHA256SUMS.sigs, and any key-set change files the release names (download.keysets)
  try { sigs = (await get(d.sigs || 'SHA256SUMS.sigs', undefined, SMALL_PIECE_BYTES)).toString('utf8'); } catch (e) { trace.verbose(`SHA256SUMS.sigs could not be read (${e.message}): only SHA256SUMS.sig counts`); }
  const keysets = [];
  for (const k of Array.isArray(d.keysets) ? d.keysets.slice(0, 64) : []) {
    try { keysets.push(JSON.parse((await get(String(k), undefined, SMALL_PIECE_BYTES)).toString('utf8'))); } catch (e) { trace.verbose(`key-set change ${k} could not be read: ${e.message}`); }
  }
  writeFileSync(join(dir, 'SHA256SUMS'), sums); writeFileSync(join(dir, 'SHA256SUMS.sig'), sig); writeFileSync(join(dir, 'SHA256SUMS.sigs'), sigs);
  // ONLY THE FOLLOWED PUBLISHER'S KEYS (kanban #3929): another trusted publisher's signatures never count for an automatic update
  const c = verifyAsset({ file, sums, sig, sigs, keysets, trusted: keptKeyset(home), trust: tr.trust, only: follows.id });
  trace.verbose(`SHA256SUMS and its signatures against ${follows.name} (${shortId(follows.id)})'s release keys: ${c.ok ? `ok (${(c.keys || []).length} keys)` : `refused (${c.why})`}`);
  if (!c.ok) return { ok: false, why: `refused: ${c.why}` };
  if (c.keyset && keepVerifiedKeyset(home, tr, { publisherId: (c.publisher && c.publisher.id) || follows.id, keyset: c.keyset })) trace.verbose(`${follows.name}'s release key set is now set ${c.keyset.seq} (${c.keyset.threshold} of ${c.keyset.keys.length})`);
  const base = name.replace(/\.(tar\.gz|zip)$/, '');
  const releases = join(home, 'releases');
  t0 = performance.now();
  say(53, `Unpacking ${v}`);
  const newRelease = join(releases, base);
  // UNPACKED WHOLE OR NOT AT ALL (kanban #1166): a tar killed half way into releases/<base> left a partial tree that every later check
  // reused ("there already"), only the archive's hash ever checked. Now the archive goes into releases/.tmp-<base>-<pid> and is renamed
  // into place whole, then marked (.unpacked-<base>: the archive's SHA-256). A folder there without its mark - a partial one, or one an
  // older updater unpacked - is moved aside and unpacked again, unless it is the release this node runs.
  const mark = join(releases, `.unpacked-${base}`);
  const marked = () => { try { return readFileSync(mark, 'utf8').trim() === want; } catch { return false; } };
  if (existsSync(newRelease) && !marked() && newRelease !== node.release) {
    const aside = join(releases, `.stale-${base}-${Date.now()}`);
    renameSync(newRelease, aside);
    try { rmSync(aside, { recursive: true, force: true }); } catch { /* a file still open (Windows): the next check tries again */ }
    trace.verbose(`${newRelease} was there without its mark (a partial unpack, or an older updater's): moved aside, unpacked again`);
  }
  if (!existsSync(newRelease)) {
    const tmp = join(releases, `.tmp-${base}-${process.pid}`);
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    try {
      unpack(file, tmp);
      if (!existsSync(join(tmp, base))) return { ok: false, why: `${name} holds no ${base} folder: not used` };
      renameSync(join(tmp, base), newRelease);
    } finally { rmSync(tmp, { recursive: true, force: true }); }
    writeFileSync(mark, `${want}\n`);
    trace.verbose(`unpacked into ${newRelease} (${trace.since(t0)})`);
  } else trace.verbose(`${newRelease} is there already, whole (its mark names this archive): not unpacked again`);
  log(`${name} checked and unpacked: updating the node ${node.version} -> ${v}`);
  writePublisherMark(releases, base, { publisher: (c.publisher && c.publisher.id) || follows.id, sums, sigs });   // GET /release/running (kanban #3929)
  // the auto update service comes with the update where the node has none yet (a node updated by `bitcoinarena update` keeps updating itself)
  const installUpdaterFn = async (o) => {
    const [{ installUpdater, updaterLauncherStale }, { installProgram }, { serviceFile }] = await Promise.all([import('./launchers.js'), import('./service.js'), import('./node-services.js')]);
    const file = serviceFile('updater', { home, platform, env: process.env });
    return existsSync(file) && !updaterLauncherStale(file, platform) ? { ok: true, already: true } : installUpdater({ ...o, installProgram });
  };
  t0 = performance.now();
  say(60, `Updating your node to ${v}`);
  let r;
  // AN UPDATE THAT THREW IS RECORDED AS ROLLED BACK TOO (kanban #1440, audit 8 O8-1): without the record the #1369 day's wait never applied, and
  // every 30 min check stopped the node again
  try { r = await apply({ home, newRelease, port: node.port, node: join(newRelease, 'runtime', platform === 'win32' ? 'node.exe' : 'node'), installUpdaterFn, trace: given, progress: moved, retryRolledBack: force }); }
  catch (e) { record(home, { ok: false, from: node.version, to: v, why: e.message, rolledBack: true, threw: true, ...(l.latest.commit ? { commit: l.latest.commit } : {}) }); throw e; }
  trace.verbose(`the node moved: ${r.ok ? 'ok' : r.rolledBack ? 'rolled back' : 'not updated'} (${trace.since(t0)})`);
  const out = r.ok ? { ok: true, from: node.version, to: v, backup: r.backup } : { ok: false, from: node.version, to: v, why: r.why, rolledBack: !!r.rolledBack, ...(l.latest.commit ? { commit: l.latest.commit } : {}) };
  record(home, out);
  return out;
}

/** The journal's unfinished update finished under the update lock (kanban #1166); null when none is open. */
export async function resumeUnderLock({ home, log = () => {} }) {
  if (!openJournal(readJournal(home))) return null;
  const held = await takeUpdateLock(home);
  try { return await resumeUpdate({ home, log }); } finally { held.release(); }
}

/**
 * THE ADVERTISEMENT'S GAMES, CHECKED AT EVERY CHECK (kanban #3068 follow-up): a node gets new game versions between releases - installed
 * packages it takes from the network (node.db.plugins) - and refreshHostedGames ran only inside a release update, so a node on the newest
 * release served rock-paper-scissors v11 for days and its advertisement never named it (measured 2026-11-22: 43 games served, 37 advertised,
 * no RPS round drawn). Now each check that finds the node up to date asks it too, under the update lock (no update moves the node meanwhile):
 * the same list again is no transaction; a new one is the update, paid from the node's wallet as after a release. A node with no state (no
 * installer home) or no recorded release is left alone. Answers refreshHostedGames' answer, or null.
 */
export async function refreshGamesNow({ home, refresh = null, lock = takeUpdateLock }) {
  if (!home || !existsSync(join(home, 'state.json'))) return null;
  const { nodeState } = await import('./state.js');
  const s = nodeState(home).read();
  const release = s.release && s.release.path;
  if (!release || !existsSync(release)) return null;
  const held = await lock(home);
  try {
    const go = refresh || (async (o) => (await import('./change-roles.js')).refreshHostedGames(o));
    return await go({ home, release, post: true });
  } finally { held.release(); }
}

/** kanban #3936: how often an advertisement update the node wallet could not pay is tried again (funds may arrive at any time). */
export const UNPAID_RETRY_MS = 5 * 60_000;
const isUnpaid = (why) => /the wallet holds (\d+ sat: an advertisement update needs at least|no coins for the advertisement update)/.test(String(why || ''));

/**
 * The service: a check now (after `firstMs`) and every `everyMs`; after an update it ends with `exitAfterUpdate` (75) so its service
 * starts it again from the new release. `sleep` and `exit` injectable for the tests.
 * THE GAMES REFRESH IS NOT HERE ANY MORE (kanban #3965): the seat itself runs it (advert-refresh.js), so a node with auto_update=0 or a stopped
 * updater keeps its advertisement current too; `games` stays for a caller that asks for it (null: none).
 */
export async function runAutoUpdate({ home, latest, everyMs = 30 * 60_000, firstMs = 10 * 60_000, log = (l) => console.log(`${new Date().toISOString()} ${l}`),
  sleep = (ms) => new Promise((ok) => setTimeout(ok, ms)), exit = (code) => process.exit(code), once = checkOnce, rounds = Infinity, trace = QUIET,
  interactive = (o) => moveAgentsInteractive({ ...o, sh: run }), resume = resumeUnderLock, games = null, unpaidRetryMs = UNPAID_RETRY_MS }) {
  log(`auto update: on for ${home}; first check in ${Math.round(firstMs / 60000)} min, then every ${Math.round(everyMs / 60000)} min`);
  // THE AGENTS AN OLDER UPDATER WROTE (kanban #1128): this service starts from the new release after every update, so the new release moves
  // this node's agents to Interactive itself, once (launchd-interactive.js; macOS only) - not at the update after
  try { const m = await interactive({ home, log }); if (m && m.set) log(`#1128 agents set Interactive: ${m.set.join(', ') || 'none'}; reloaded: ${m.reloaded.join(', ') || 'none'}${m.failed.length ? `; failed: ${m.failed.map((f) => `${f.id} (${f.why})`).join(', ')}` : ''}`); }
  catch (e) { log(`#1128 the agents were not moved to Interactive: ${e.message}`); }
  // AN UPDATE THAT DID NOT FINISH (kanban #1166): this service is started again when its updater died - the journal's update is finished
  // now (kept or rolled back), not left on unverified units until the next release
  try { const r = await resume({ home, log }); if (r) log(`#1166 the unfinished update ${r.from} -> ${r.to}: ${r.resumed} (${r.why})`); }
  catch (e) { log(`#1166 the unfinished update could not be finished: ${e.message}`); }
  await sleep(firstMs);
  let lastGames = null;
  for (let i = 0; i < rounds; i++) {
    let r;
    // the progress in the service's log: one line per step (update-progress.js)
    try { r = await once({ home, latest, log, trace, progress: progressBar({ line: log }).report }); } catch (e) { trace.tag('update').fail('the check', e); r = { ok: false, why: e.message }; }
    log(r.upToDate ? `up to date (${r.version})` : r.skipped ? r.skipped : r.ok ? `updated ${r.from} -> ${r.to}` : `no update: ${r.why}`);
    if (r.ok && r.to) { log('ending: this service starts again from the new release'); return exit(75); }
    // the advertisement's games (kanban #3068 follow-up): said when an update was sent, and when the reason it was not changes - not every 30 min
    if (r.upToDate && games) {
      let g;
      try { g = await games({ home }); } catch (e) { g = { ok: false, why: e.message }; }
      const said = !g || g.unchanged ? null : g.update ? `advertisement: the games update was sent (${g.plan ? `${g.plan.before} -> ${g.plan.after} games, ` : ''}${g.update.txid})` : g.ok ? null : `advertisement: the games were not updated: ${g.why}`;
      if (said && said !== lastGames) log(said);
      lastGames = said;
      // AN UPDATE THE WALLET CANNOT PAY IS TRIED AGAIN EVERY FEW MINUTES (kanban #3936): funds sent to the node wallet are used within
      // `unpaidRetryMs`, not at the next 30-min check; the full release check keeps its own pace
      let waited = 0;
      while (g && !g.ok && isUnpaid(g.why) && unpaidRetryMs > 0 && waited + unpaidRetryMs < everyMs) {
        await sleep(unpaidRetryMs); waited += unpaidRetryMs;
        try { g = await games({ home }); } catch (e) { g = { ok: false, why: e.message }; }
        if (g && g.update) { const sent = `advertisement: the games update was sent once the wallet was funded (${g.update.txid})`; log(sent); lastGames = sent; }
      }
      if (waited) { await sleep(everyMs - waited); continue; }
    }
    await sleep(everyMs);
  }
  return null;
}
