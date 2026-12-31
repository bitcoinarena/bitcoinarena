// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE GAMES THIS NODE HOSTS, AND THE CORE A ROUND IS REPLAYED BY (§0A.2-0A.6; M3; 2026-09-15 08:03:
// "the truck game is one use of the federated consensus network, not the network"; 2026-10-06: the engine is Bitcoin
// Arena, a game is a plugin).
//
// The one door between the engine and any game. A game is handed to serve() by the node's launcher as a registration
// - { name, manifest, gameId, cores } (core/plugin/nextblock.js is nextblock's) - and lands here, in a map by game_id,
// only if its manifest is a game (arena-protocol/src/manifest.js manifestStands: its developer's signature, its parent rule)
// and every core the node installed for it is one the manifest lists, with configs the manifest lists. A round is then
// played only on a game this node hosts, on a core it installed for that game, under a config it installed, and only if
// the round fits the manifest (run length, rank curve, min_score). Nothing here imports a game: `replay.js` drives the
// adapter it is handed (start, eventsOf, step, stateHash, result, picture, runTicksFits).
import { coreAnswersRefused } from './runtime-pin.js';   // kanban #4221
import { toHex } from '../../arena-protocol/src/hash.js';
import { networkOf, TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { manifestStands, roundFitsManifest, isAttested, isHeadToHead, gameIdOf, payoutRuleForRound, attestorsBondedFor, encodeManifest } from '../../arena-protocol/src/manifest.js';
import { sharedWorldOf } from '../../arena-protocol/src/known-game.js';
import { holdManifest } from '../../arena-protocol/src/game-registry.js';
import { dayRoundOf } from '../../arena-protocol/src/day-round.js';   // kanban #3990
import { MAX_MANIFEST_BYTES, ASSET_TYPES, MAX_ASSET_BYTES, MAX_PACKAGE_ASSETS, assetRefsOf } from './plugin-check.js';   // kanban #3847, #3975
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { verifyEd25519 } from './ed25519.js';
import { gameInfoStands, gameInfoJson } from '../../arena-protocol/src/game-info.js';
import { sandboxFor, sandboxChecked, timeError } from './core-sandbox.js';

const sleepNow = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

/**
 * THE GAMES A NODE HOSTS, by game_id (hex): the registrations its launcher handed it, each checked here once - a
 * manifest that is not a game, or a core or config installed for it that its manifest does not list, is refused with
 * the reason, and the node does not start on it. A map already made by this function is handed back as it is. None
 * given hosts none (§0A.4: nothing is implied; the reference launcher hands nextblock).
 */
export function hostedPlugins(registrations = [], { verify = verifyEd25519, log = (l) => console.warn(l), donors = [], againMs = 0, sleep = sleepNow, load = sandboxChecked } = {}) {
  if (registrations instanceof Map) return registrations;
  // A PACKAGE'S CONFIGS GET BACK WHAT THE PACKAGE FORMAT DROPS (kanban #3371, audit hosting a6-3-1): a version taken from a package (owner install,
  // autoUpdate) has every config as {} (#1814: only the signed manifest's hashes), so Next Block's worldShared and de2f263d's committeeBeforeMs
  // were lost and the seat replayed shared-world rounds with each player's own seed. An empty config takes the object another registration
  // (or `donors`: what the seat already hosts) gives the same core hash and config hash; and below, the configs the protocol's known-game table
  // plays as one world (sharedWorldOf, what the player's page reads) are shared here too
  const donated = new Map();
  const coresOf = (p) => (p && p.cores instanceof Map ? [...p.cores] : []);
  for (const p of [...registrations, ...donors]) for (const [ch, c] of coresOf(p))
    for (const [h, cfg] of (c && c.configs) || []) if (cfg && typeof cfg === 'object' && Object.keys(cfg).length && !donated.has(`${ch}|${h}`)) donated.set(`${ch}|${h}`, cfg);
  for (const p of registrations) for (const [ch, c] of coresOf(p))
    for (const [h, cfg] of [...((c && c.configs) || [])]) if (cfg && typeof cfg === 'object' && !Object.keys(cfg).length && donated.has(`${ch}|${h}`)) c.configs.set(h, donated.get(`${ch}|${h}`));
  // donors: a game taken in while the node runs may name a parent the node hosts (kanban #7586)
  const byId = new Map([...donors, ...registrations].map((p) => { try { return [toHex(p.gameId), p.manifest]; } catch { return [null, null]; } }));
  // AN INSTALLED UPDATE CARRIES ITS ANCESTORS' MANIFESTS: its parent stands even when no longer hosted
  for (const p of registrations) for (const a of (p && p.ancestors) || []) { try { const k = toHex(gameIdOf(a)); if (!byId.has(k)) byId.set(k, a); } catch { /* not a manifest */ } }
  const out = new Map();
  // ONE VERSION THE NODE CANNOT HOST IS LEFT OUT, NOT THE NODE STOPPED (measured in the installer walk of d3b3ddf6, 2026-10-25: the
  // Up/Down app's app.json left out btc-updown-v20, v21 names v20's manifest as its parent, and the new node stopped at "that game is
  // not one this node can host" on every start): a registration that does not stand is refused with its reason and logged, the rest
  // are hosted - hosting less is never unsafe. Nothing that stands: the node does not start, as before.
  const left = new Map();   // registration -> why it is not hosted
  const host = (p) => {
    try { hostOne(p); left.delete(p); } catch (e) { left.set(p, e); log(`[games] left out: ${e.message}`); }
  };
  const lateOnes = () => [...left].filter(([, e]) => e.outOfTime === true).map(([p, e]) => ({ p, why: e.message }));
  for (const p of registrations) host(p);
  // kanban #7586: before the node leaves with no game, the ones that only ran out of time are loaded once more
  if (againMs && !out.size && lateOnes().length) {
    log(`[games] no game loaded in time: loading once more in ${againMs / 1000} s`);
    sleep(againMs);
    for (const { p } of lateOnes()) host(p);
  }
  const refused = [...left.values()].map((e) => e.message);
  if (registrations.length && !out.size) throw new Error(`no game this node can host: ${refused.join('; ')}`);
  Object.defineProperty(out, 'refused', { value: Object.freeze(refused) });
  Object.defineProperty(out, 'late', { value: Object.freeze(lateOnes()) });
  Object.defineProperty(out, 'handed', { value: Object.freeze([...registrations]) });
  return out;
  // A HOSTED CLIENT'S ASSETS (kanban #3975, spec §25B.3): a registration's `assets` ([{ url, type, hash? }], a file: URL each) read and hashed
  // here, and every asset its clients name ("/asset/<hash>", plugin-check.js assetRefsOf) must be one of them: a node hosts a game only with all.
  function assetsOf(p) {
    const out = new Map(), named = new Set();
    const list = Array.isArray(p.assets) ? p.assets : [];
    if (list.length > MAX_PACKAGE_ASSETS) throw new Error(`game "${p.manifest.gameName}": ${list.length} assets, more than ${MAX_PACKAGE_ASSETS}`);
    for (const a of list) {
      if (!a || !ASSET_TYPES.includes(a.type)) throw new Error(`game "${p.manifest.gameName}": an asset's type is one of ${ASSET_TYPES.join(', ')}`);
      let bytes; try { bytes = readFileSync(new URL(a.url)); } catch (e) { throw new Error(`game "${p.manifest.gameName}": asset ${String(a.url).slice(0, 80)} does not read: ${e.message}`); }
      if (bytes.length > MAX_ASSET_BYTES) throw new Error(`game "${p.manifest.gameName}": an asset is over ${MAX_ASSET_BYTES} bytes`);
      const hash = createHash('sha256').update(bytes).digest('hex');
      if (a.hash !== undefined && a.hash !== hash) throw new Error(`game "${p.manifest.gameName}": asset ${String(a.hash).slice(0, 16)} changed on disk`);
      out.set(hash, Object.freeze({ hash, url: String(a.url), type: a.type, size: bytes.length }));
      for (const h of assetRefsOf(bytes)) named.add(h);
    }
    for (const u of Array.isArray(p.clientUrls) ? p.clientUrls : []) { let b; try { b = readFileSync(new URL(u)); } catch { continue; } for (const h of assetRefsOf(b)) named.add(h); }
    for (const h of named) if (!out.has(h)) throw new Error(`game "${p.manifest.gameName}": its client names asset ${h.slice(0, 16)}, which it is not handed with - a node hosts a game only with all of its assets`);
    return out;
  }
  function hostOne(p) {
    if (!p || !p.manifest || !(p.cores instanceof Map)) throw new Error('a game is handed to a node as { name, manifest, gameId, cores }');
    const stands = manifestStands(p.manifest, { verify, parentOf: (id) => byId.get(toHex(id)) || null });
    if (!stands.ok) throw new Error(`that game is not one this node can host: ${stands.why}`);
    // kanban #3847: a manifest past MAX_MANIFEST_BYTES is not hosted (nor listed in GET /games, where it hid every other game of the seat)
    const mBytes = encodeManifest(p.manifest).length;
    if (mBytes > MAX_MANIFEST_BYTES) throw new Error(`game "${p.manifest.gameName}": its manifest is ${mBytes} bytes, more than the ${MAX_MANIFEST_BYTES} a seat hosts for one game`);
    const id = toHex(stands.gameId);
    if (p.gameId !== undefined && toHex(p.gameId) !== id) throw new Error(`game "${p.manifest.gameName}" is registered as ${toHex(p.gameId).slice(0, 16)}, and its manifest is ${id.slice(0, 16)}`);
    // THE GAME DEV'S DONATION SET (§0A.8): the recipients its manifest names by id - a registration whose set
    // does not hash to the manifest's game_donation_set is refused, so no node pays a game dev a set its developer did not sign
    let gameSetId;
    try { gameSetId = toHex(donationSetId(p.donationSet)); }
    catch (e) { throw new Error(`game "${p.manifest.gameName}" is handed with no donation set that stands: ${e.message}`); }
    if (gameSetId !== toHex(p.manifest.gameDonationSetId))
      throw new Error(`game "${p.manifest.gameName}" is handed a donation set ${gameSetId.slice(0, 16)}, and its manifest names ${toHex(p.manifest.gameDonationSetId).slice(0, 16)}`);
    for (const [hash, core] of p.cores) {
      const listed = p.manifest.cores.find((c) => toHex(c.hash) === hash);
      if (!listed) throw new Error(`game "${p.manifest.gameName}": core ${hash.slice(0, 16)} is installed for it, and its manifest lists no such core`);
      // kanban #2823 (#1489 r23-hosting-3): the listed configs as a set, once - `some` per config was quadratic (3000 configs: ~1.1 s at every start)
      const listedConfigs = new Set(listed.configs.map((h) => toHex(h)));
      for (const config of core.configs.keys())
        if (!listedConfigs.has(config))
          throw new Error(`game "${p.manifest.gameName}": config ${config.slice(0, 16)} is installed on core ${hash.slice(0, 16)}, and its manifest lists no such config for it`);
      // A VERSION-40 MANIFEST'S CORE RUNS UNDER ITS RULES (kanban #4453, ruling #4445 items 2-3, #4446 (b)): the per-call allocation count and the
      // engine's errors replaced, at every load of it (sandboxFor reads `v40`); a core object handed without the mark gets it here
      if (Number(p.manifest.requiredProtocolVersion) >= TWO_ZERO_VERSION && core.v40 !== true) {
        if (!Object.isExtensible(core)) throw new Error(`game "${p.manifest.gameName}": core ${hash.slice(0, 16)} is handed frozen without the version-40 rules its manifest requires`);
        core.v40 = true;
      }
      // AND IT LOADS IN ITS SANDBOX (§0A.6): read and hashed by this node, linked to its own files only, run
      // with no network, file system or clock - the only way this node ever runs it. One that does not is not hosted.
      // kanban #3679: a version a start left unloaded is loaded when first needed (loadKept), not here
      if (!p.unloaded) {
        try { load(core); }   // kanban #2688: the check keeps no thread
        catch (e) { throw timeError(`game "${p.manifest.gameName}": core ${hash.slice(0, 16)} does not load in its sandbox: ${e.message}`, e.outOfTime === true); }
      }
    }
    const assets = assetsOf(p);   // kanban #3975
    // `replayPage`: the game's own replay page, when it has one - the engine serves it, never draws a game
    // `sharedWorld`: the configs the game says make one world per round (a config's `worldShared`), which the engine's
    // seed asks of the round's game instead of a list of its own
    const installed = new Set([...p.cores.values()].flatMap((c) => [...c.configs.keys()]));
    // held first (kanban #3970): sharedWorldOf reads the manifest's own round facts
    holdManifest(p.manifest);   // kanban #3967: what the round checks read of a game is its signed manifest, not a compiled table
    const sharedWorld = [...new Set([...[...p.cores.values()].flatMap((c) => [...c.configs].filter(([, cfg]) => cfg && cfg.worldShared).map(([h]) => h)),
      ...sharedWorldOf(stands.gameId).filter((h) => installed.has(h))])];   // kanban #3371
    out.set(id, Object.freeze({ name: p.name || p.manifest.gameName, gameId: stands.gameId, manifest: p.manifest, cores: p.cores,
      // kanban #3679: `kept` - a superseded version left unloaded at start: { unloaded, loadedMs }, changed once by loadKept
      kept: p.unloaded ? { unloaded: true, loadedMs: null } : null,
      replayPage: p.replayPage || null, sharedWorld: Object.freeze(sharedWorld),
      // the name a player knows the game by and its square icon (an SVG file), when it gives them
      title: typeof p.title === 'string' && p.title ? p.title : (p.name || p.manifest.gameName), icon: p.icon || null,
      // the game's own check of the round fields only it reads (contracts.js contractWarnings appends it)
      roundWarnings: typeof p.roundWarnings === 'function' ? p.roundWarnings : null,
      // the game dev's donation set, checked above against the manifest
      donationSet: p.donationSet,
      // the client files the game ships (the plugin store packages them, checked against the manifest)
      clientUrls: Array.isArray(p.clientUrls) ? [...p.clientUrls] : [],
      // kanban #3975 (§25B.3): its clients' assets, hash -> { hash, url, type, size }, each read and hashed here (GET /asset serves them)
      assets,
      // its earlier versions' signed manifests (an installed update's chain), oldest first
      ancestors: Array.isArray(p.ancestors) ? [...p.ancestors] : [],
      // the opaque marker below them when its chain went on further (plugin-check.js packageWindow, kanban #2332): served, never read
      ancestorCut: typeof p.ancestorCut === 'string' ? p.ancestorCut : null,
      // its description and website, signed by its developer beside the manifest: kept only when they stand
      info: (() => { if (!p.info) return null; const i = gameInfoStands(p.info, { gameId: stands.gameId, manifest: p.manifest, verify });
        return i.ok ? Object.freeze({ ...gameInfoJson(p.info) }) : null; })() }));
  }
}

/**
 * ONE MORE GAME for the map a node serves from, checked as a start checks it, against the same donors and parents: what the node hosts and
 * every registration its start was handed, hosted or not (kanban #7586). Answers its entry, or throws the refusal.
 */
export function hostOneMore(hosted, registration, opts = {}) {
  const id = toHex(gameIdOf(registration.manifest));
  const entry = hostedPlugins([registration], { ...opts, donors: [...hosted.values(), ...(hosted.handed || [])] }).get(id);
  hosted.set(id, entry);
  return entry;
}

/**
 * DOES THIS NODE'S ADVERTISEMENT NAME THE GAMES IT HOSTS (§0A.42026-10-07)? An advertised game this
 * node does not host would draw it into game/verify committees it cannot serve: refused, by name - the node does not
 * start. A hosted game the advertisement does not name only means the node is not drawn for it until an advertisement
 * update names it: said, not refused.
 */
export function advertisedAppsCheck(advert, plugins) {
  const hosted = new Set(plugins.keys());
  const advertised = (advert && Array.isArray(advert.hostedGames) ? advert.hostedGames : []).map(toHex);
  const notHosted = advertised.filter((g) => !hosted.has(g));
  const unadvertised = [...hosted].filter((g) => !advertised.includes(g)).map((g) => plugins.get(g).name);
  if (notHosted.length)
    return { ok: false, notHosted, unadvertised,
      why: `this node's advertisement names game${notHosted.length === 1 ? '' : 's'} ${notHosted.map((g) => g.slice(0, 16)).join(', ')} `
        + 'it does not host (ARENA_APPS): it would be drawn to replay rounds it cannot play - post an advertisement update or host the game' };
  return { ok: true, unadvertised };
}

/** Every core a node installed, over all the games it hosts, by hash: what a stored round's replay page may be served from. */
export function installedCoresOf(plugins) {
  const all = new Map();
  for (const p of plugins.values()) for (const [hash, core] of p.cores) all.set(hash, core);
  return all;
}

/**
 * A CORE'S RUN LENGTH UNDER A CONFIG (M3 R1 R3): its `runTicks(config)` where it has one, else its one RUN_TICKS (the
 * truck's BLOCK_TICKS) - the length of a run whose round names none, and, since the 82/90 fork, the longest one may.
 */
export function runTicksOf(core, config) {
  if (!core) return null;
  const k = configKey(config);
  // kanban #3556, #3766: an ask already answered or failed is reused without touching the sandbox on the seat's thread
  if (k !== null) {
    const failed = coreMemo(RUN_TICKS_FAILED, core);
    if (held(failed, k)) throw new Error(recall(failed, k));
    const answered = coreMemo(RUN_TICKS_ANSWERED, core);
    if (answered.has(k)) return recall(answered, k);
  }
  // ASKED OF THE CORE IN ITS SANDBOX (§0A.6), never of a core imported into this thread
  let s;
  try { s = sandboxFor(core); } catch { return null; }
  if (!s) return null;
  if (!s.meta.runTicks) return s.meta.RUN_TICKS;
  { const why = coreAnswersRefused(); if (why) throw new Error(why); }   // kanban #4221: off the release's runtime no core answer
  try {
    const v = s.call('runTicks', { config });
    if (k !== null) remember(coreMemo(RUN_TICKS_ANSWERED, core), k, v);
    return v;
  }
  catch (e) { if (k !== null) remember(coreMemo(RUN_TICKS_FAILED, core), k, String(e && e.message || e).slice(0, 400)); throw e; }
}
/**
 * RUN-LENGTH MEMOS HOLD THE LAST MEMO_CAP ASKS (LRU), NOT THE FIRST (kanban #3754, #3766):
 * - Failed asks (FITS_FAILED, RUN_TICKS_FAILED) and answered asks (FITS_ANSWERED, RUN_TICKS_ANSWERED) keep separate
 *   bounded LRU maps per core identity (url|root|hash), so neither can evict the other and neither an idle sandbox
 *   sweep nor memo churn makes round.open re-ask the core synchronously on the seat's thread.
 */
const MEMO_CAP = 1024;
const CORE_MEMO_CAP = 256;
// A FAILURE THAT SAYS NOTHING OF THE ASK IS KEPT ONLY PASSING_KEPT_MS (kanban #4203, audit #4138 q91-longrun-hosting-1): each ask runs on a fresh
// core thread, and one whose LOAD (or meta ask, or compile apart) ran out of time - a core process paused by its machine, a swap storm - was
// kept for the seat's life: every later round of that game at that length was refused until a restart, though the core answered again. The
// failures sandboxFor does not keep (kanban #1586, #2710, #3843) are kept long enough for round.open's ask right after POST /round's (#3556),
// then asked again; a spin on the asked length itself is remembered as before (#2807). Answers (#3766) are kept as they are.
const PASSING = /did not stop within \d+ ms \((loading|meta)\)|did not compile within \d+ ms in a process of its own|compile was stopped by the machine \(\w+\) in a process of its own/;
export const PASSING_KEPT_MS = 30000;
function remember(memo, k, v, cap = MEMO_CAP) {
  memo.delete(k);
  memo.set(k, (typeof v === 'string' || (v && typeof v === 'object' && typeof v.why === 'string')) && PASSING.test(typeof v === 'string' ? v : v.why) ? { passing: v, at: Date.now() } : v);
  while (memo.size > cap) memo.delete(memo.keys().next().value);
}
// is k held (a passing failure only for PASSING_KEPT_MS)?
function held(memo, k) {
  if (!memo.has(k)) return false;
  const x = memo.get(k);
  if (x && typeof x === 'object' && 'passing' in x && !(Date.now() - x.at < PASSING_KEPT_MS)) { memo.delete(k); return false; }
  return true;
}
function recall(memo, k) { const v = memo.get(k); memo.delete(k); memo.set(k, v); return v && typeof v === 'object' && 'passing' in v ? v.passing : v; }
const coreKey = (core) => (core && (core.url || core.sourceHash || core.hash)
  ? `${core.url || ''}|${core.root || ''}|${core.sourceHash || core.hash || ''}`
  : null);
const makeCoreMemos = () => ({ byKey: new Map(), byObj: new WeakMap() });
function coreMemo(store, core) {
  const ck = coreKey(core);
  if (ck !== null) {
    if (store.byKey.has(ck)) return recall(store.byKey, ck);
    const m = new Map();
    remember(store.byKey, ck, m, CORE_MEMO_CAP);
    return m;
  }
  return store.byObj.get(core) || store.byObj.set(core, new Map()).get(core);
}
const RUN_TICKS_FAILED = makeCoreMemos();    // core -> config -> refusal string (kanban #3556, #3754)
const RUN_TICKS_ANSWERED = makeCoreMemos();  // core -> config -> runTicks answer (kanban #3766)
const FITS_FAILED = makeCoreMemos();         // core -> blockTicks -> refusal of an ask that did not answer (kanban #2807, #3754)
const FITS_ANSWERED = makeCoreMemos();       // core -> blockTicks -> { fits, runTicks } (kanban #3766)
const configKey = (config) => { try { return JSON.stringify(config === undefined ? null : config, (k, x) => (typeof x === 'bigint' ? `${x}n` : ArrayBuffer.isView(x) ? Array.from(x) : x)); } catch { return null; } };

/**
 * ONE-SHOT HANDOFF FROM POST /round'S runLengthFitsAsync TO round.open(contract) (kanban #3766): bound to the
 * contract object and verified against (core, config, blockTicks), so round.open reuses the non-blocking verdict
 * directly without touching the core sandbox on the seat's thread. WeakMap drops it if round.open throws earlier.
 */
const CHECKED_RUN_LENGTH = new WeakMap();
export function noteRunLength(contract, core, config, blockTicks, verdict) {
  if (!contract || typeof contract !== 'object' || !verdict || typeof verdict.ok !== 'boolean') return;
  CHECKED_RUN_LENGTH.set(contract, { core, ck: coreKey(core), config, configKey: configKey(config), blockTicks, verdict });
}
export function takeRunLength(contract, core, config, blockTicks) {
  if (!contract || typeof contract !== 'object') return null;
  const entry = CHECKED_RUN_LENGTH.get(contract);
  if (!entry) return null;
  CHECKED_RUN_LENGTH.delete(contract);
  const ck = coreKey(core);
  const sameCore = ck !== null ? ck === entry.ck : core === entry.core;
  const k = configKey(config);
  const sameConfig = k !== null ? k === entry.configKey : config === entry.config;
  if (!sameCore || !sameConfig || blockTicks !== entry.blockTicks) return null;
  return entry.verdict;
}

async function runTicksOfAsync(core, s, config) {
  if (!s.meta.runTicks) return s.meta.RUN_TICKS;
  const k = configKey(config);
  if (k !== null) {
    const failed = coreMemo(RUN_TICKS_FAILED, core);
    if (held(failed, k)) throw new Error(recall(failed, k));
    const answered = coreMemo(RUN_TICKS_ANSWERED, core);
    if (answered.has(k)) return recall(answered, k);
  }
  const ask = async (box) => {
    const v = await box.callAsync('runTicks', { config });
    if (k !== null) remember(coreMemo(RUN_TICKS_ANSWERED, core), k, v);
    return v;
  };
  if (typeof s.endedWhy === 'function' && s.endedWhy() === 'ended by the node') s = sandboxFor(core);
  try { return await ask(s); }
  catch (e) {
    if (String(e && e.message) === 'ended by the node') {
      const fresh = sandboxFor(core);
      try { return await ask(fresh); }
      catch (e2) { if (k !== null && String(e2 && e2.message) !== 'ended by the node') remember(coreMemo(RUN_TICKS_FAILED, core), k, String(e2 && e2.message || e2).slice(0, 400)); throw e2; }
    }
    if (k !== null) remember(coreMemo(RUN_TICKS_FAILED, core), k, String(e && e.message || e).slice(0, 400));
    throw e;
  }
}

/**
 * MAY A ROUND NAME THIS RUN LENGTH ON THIS CORE (the 82/90 fork, 2026-10-01: "The round length must be part of
 * the contract - not a fixed constant")? A core held to one length (the truck before the fork) takes that one; a core
 * that takes the round's length takes any it says fits (1 .. RUN_TICKS for the truck).
 */
export function runLengthFits(core, config, blockTicks) {
  if (!core) return { ok: false, why: 'no core to check that round\'s run length against' };
  if (Number.isInteger(blockTicks) && !Number.isInteger(core.fixedRunTicks)) {
    // kanban #2807, #3754, #3766: a runTicksFits ask already answered or failed for this core and length is reused
    // before touching the sandbox, so round.open never re-asks the core on the seat's thread
    const failed = coreMemo(FITS_FAILED, core);
    if (held(failed, blockTicks)) return recall(failed, blockTicks);
    const answered = coreMemo(FITS_ANSWERED, core);
    if (answered.has(blockTicks)) {
      const a = recall(answered, blockTicks);
      if (a.fits) return { ok: true };
      const own = a.runTicks !== null ? a.runTicks : runTicksOf(core, config);
      return { ok: false, why: `that round says a run is ${blockTicks} ticks, and ${core.name} runs 1 to ${own}` };
    }
  }
  let s;
  try { s = sandboxFor(core); } catch (e) { return { ok: false, why: `${core.name}'s core does not load in its sandbox: ${e.message}` }; }
  if (!Number.isInteger(blockTicks)) return { ok: false, why: 'that round names no run length' };
  if (Number.isInteger(core.fixedRunTicks))
    return blockTicks === core.fixedRunTicks ? { ok: true }
      : { ok: false, why: `that round says a run is ${blockTicks} ticks and this core ends one at ${core.fixedRunTicks} (${core.name}) - a run is not replayed to a length its core does not stop at` };
  if (!s.meta.runTicksFits) {
    // A CORE OF ONE LENGTH UNDER ITS CONFIG (it takes none from the round): that length only.
    const own = runTicksOf(core, config);
    return blockTicks === own ? { ok: true }
      : { ok: false, why: `that round says a run is ${blockTicks} ticks and this core ends one at ${own}` };
  }
  const failed = coreMemo(FITS_FAILED, core);
  { const why = coreAnswersRefused(); if (why) return { ok: false, why }; }   // kanban #4221
  let fits;
  try { fits = !!s.call('runTicksFits', { ticks: blockTicks }); }
  catch (e) { const r = { ok: false, why: `${core.name}'s runTicksFits did not answer: ${String(e && e.message || e).slice(0, 200)}` }; remember(failed, blockTicks, r); return r; }
  remember(coreMemo(FITS_ANSWERED, core), blockTicks, { fits, runTicks: s.meta.runTicks ? null : s.meta.RUN_TICKS });
  return fits ? { ok: true }
    : { ok: false, why: `that round says a run is ${blockTicks} ticks, and ${core.name} runs 1 to ${runTicksOf(core, config)}` };
}

/**
 * runLengthFits FOR THE SEAT'S OWN THREAD WHILE IT SERVES (kanban #3556, #3766, RCE audit #3552): POST /round asks the core's
 * runTicksFits (and runTicks) without blocking (core-sandbox.js callAsync), caches the answer or failure in the bounded LRU
 * memos, and returns the verdict directly without calling synchronous runLengthFits.
 */
export async function runLengthFitsAsync(core, config, blockTicks) {
  if (!core) return { ok: false, why: 'no core to check that round\'s run length against' };
  if (coreAnswersRefused()) return runLengthFits(core, config, blockTicks);   // kanban #4221: no core asked off the release's runtime
  if (Number.isInteger(blockTicks) && !Number.isInteger(core.fixedRunTicks)) {
    const failed = coreMemo(FITS_FAILED, core);
    if (held(failed, blockTicks)) return recall(failed, blockTicks);
    const answered = coreMemo(FITS_ANSWERED, core);
    if (answered.has(blockTicks)) {
      const a = recall(answered, blockTicks);
      if (a.fits) return { ok: true };
      let own = a.runTicks;
      if (own === null) {
        const k = configKey(config);
        const rtFailed = k !== null ? coreMemo(RUN_TICKS_FAILED, core) : null;
        if (rtFailed && held(rtFailed, k)) throw new Error(recall(rtFailed, k));
        const rtAnswered = k !== null ? coreMemo(RUN_TICKS_ANSWERED, core) : null;
        if (rtAnswered && rtAnswered.has(k)) own = recall(rtAnswered, k);
        else {
          let s;
          try { s = sandboxFor(core); } catch { own = null; }
          if (s) own = typeof s.callAsync === 'function' ? await runTicksOfAsync(core, s, config) : runTicksOf(core, config);
        }
      }
      return { ok: false, why: `that round says a run is ${blockTicks} ticks, and ${core.name} runs 1 to ${own}` };
    }
  }
  let s;
  try { s = sandboxFor(core); } catch (e) { return { ok: false, why: `${core.name}'s core does not load in its sandbox: ${e.message}` }; }
  if (!Number.isInteger(blockTicks)) return { ok: false, why: 'that round names no run length' };
  if (Number.isInteger(core.fixedRunTicks))
    return blockTicks === core.fixedRunTicks ? { ok: true }
      : { ok: false, why: `that round says a run is ${blockTicks} ticks and this core ends one at ${core.fixedRunTicks} (${core.name}) - a run is not replayed to a length its core does not stop at` };
  if (typeof s.callAsync !== 'function') return runLengthFits(core, config, blockTicks);
  if (!s.meta.runTicksFits) {
    const own = await runTicksOfAsync(core, s, config);
    return blockTicks === own ? { ok: true }
      : { ok: false, why: `that round says a run is ${blockTicks} ticks and this core ends one at ${own}` };
  }
  const failed = coreMemo(FITS_FAILED, core);
  let fits;
  try { fits = !!(await s.callAsync('runTicksFits', { ticks: blockTicks })); }
  catch (e) { const r = { ok: false, why: `${core.name}'s runTicksFits did not answer: ${String(e && e.message || e).slice(0, 200)}` }; remember(failed, blockTicks, r); return r; }
  const entry = { fits, runTicks: s.meta.runTicks ? null : s.meta.RUN_TICKS };
  remember(coreMemo(FITS_ANSWERED, core), blockTicks, entry);
  if (fits) return { ok: true };
  const own = await runTicksOfAsync(core, s, config);
  remember(coreMemo(FITS_ANSWERED, core), blockTicks, entry);
  return { ok: false, why: `that round says a run is ${blockTicks} ticks, and ${core.name} runs 1 to ${own}` };
}


/**
 * WHAT A GAME'S ITEMS UNLOCK: its manifest's catalogue as { item id: unlock hash (hex) }, handed to a replay with
 * the round's core so an entry's items reach the core's start as the unlocks they pay for. A game that sells none answers {}.
 */
export function itemUnlocksOf(plugin) {
  const out = {};
  for (const it of (plugin && plugin.manifest && plugin.manifest.items) || []) out[it.id] = toHex(it.unlock);
  return out;
}

/**
 * THE GAME, CORE AND CONFIG A ROUND IS PLAYED WITH: the game its gameId names among the games this node hosts; the core
 * its simCoreHash names among the cores the node installed for that game; the config its configHash names among that
 * core's; and the round fits the game's manifest. Anything else is refused by name - 27A.7.5: not selectable for that
 * round, it serves nothing there, it is not ejected and not slashed.
 */
/**
 * A VERSION LEFT UNLOADED AT START, LOADED WHEN FIRST NEEDED (kanban #3679, ruled in #3706): each of its cores loaded in its sandbox as
 * hostedPlugins would have at start (the trial passed on these bytes at an earlier start) and its export checked. Never refused for
 * being unloaded: a round, replay, re-run, objection or re-verify that reaches it gets it loaded. { ok, loaded } or { ok: false, why }.
 */
export function loadKept(plugin) {
  const k = plugin && plugin.kept;
  if (!k || !k.unloaded) return { ok: true, loaded: false };
  for (const [hash, core] of plugin.cores || []) {
    let meta;
    try { meta = sandboxChecked(core).meta; } catch (e) { return { ok: false, why: `game "${plugin.manifest.gameName}": core ${String(hash).slice(0, 16)} does not load in its sandbox: ${e.message}`, later: true }; }   // tried again at the next ask (#7788)
    if (meta && !meta.decide && !meta.core) return { ok: false, why: `game "${plugin.manifest.gameName}": core ${String(hash).slice(0, 16)} exports neither DECIDE nor CORE` };
  }
  k.unloaded = false; k.loadedMs = Date.now();
  return { ok: true, loaded: true };
}

export function pluginForRound(contract, plugins) {
  if (!contract || !(contract.gameId instanceof Uint8Array) || contract.gameId.length !== 32)
    return { ok: false, why: 'that round names no 32-byte game (game_id, §0A.3)' };
  const plugin = plugins instanceof Map ? plugins.get(toHex(contract.gameId)) : undefined;
  if (!plugin)
    return { ok: false, why: `this node does not host game ${toHex(contract.gameId).slice(0, 16)}: it plays only the games it hosts `
      + '(§0A.4) - not selectable for that round, it serves nothing there, and is not slashed' };
  { const k = loadKept(plugin); if (!k.ok) return k; }   // kanban #3679: a version left unloaded at start is loaded now
  // AN ATTESTED GAME (§0A.7a): no core, no config, no run - the round's result is its attestors' signed
  // outcome. Answered with no core at all, so nothing downstream can replay it: a replay asked for such a round finds none.
  if (isAttested(plugin.manifest)) {
    const fits = roundFitsManifest(contract, plugin.manifest, plugin.gameId);
    if (!fits.ok) return { ok: false, why: fits.why };
    // no attestor bond is posted anywhere yet: on mainnet a key-named attested game is refused (§0A.7a, #1365)
    const bonded = attestorsBondedFor(plugin.manifest, networkOf(contract.networkId));
    if (!bonded.ok) return { ok: false, why: bonded.why };
    return { ok: true, plugin, attested: true, core: null, config: null, runTicks: null };
  }
  const runs = coreOfGame(contract, plugin);
  if (!runs.ok) return runs;
  // AND THE GAME'S OWN TERMS (§0A.3, §0A.5): a run no longer than its manifest allows, its rank curve, its min_score floor.
  const fits = roundFitsManifest(contract, plugin.manifest, plugin.gameId);
  if (!fits.ok) return { ok: false, why: fits.why };
  // A HEAD-TO-HEAD GAME: its core is its decide adapter - nothing is replayed, the round's end is its reveal
  // deadline, and its results are decided over all the round's reveals at once (verify.js)
  if (isHeadToHead(plugin.manifest)) return { ok: true, plugin, ...runs, headToHead: true, runTicks: null };
  return { ok: true, plugin, ...runs };
}

/**
 * HOW A ROUND PAYS, AS THIS NODE READS IT: the payout rule of the game the round names, from the manifest this
 * node hosts it under (manifest.js payoutRuleForRound) - { ok, payoutShares } with null for §18A's curve, or a refusal for a
 * round that may pay by a top split whose game this node does not host. The one place the node's settlement, its standing
 * line and its signed table take the rule from, so each computes the same table as the protocol does.
 */
export function payoutRuleOfRound(contract, plugins) {
  const hosted = plugins instanceof Map && contract && contract.gameId instanceof Uint8Array && contract.gameId.length === 32
    ? plugins.get(toHex(contract.gameId)) : undefined;
  return payoutRuleForRound(contract, hosted ? hosted.manifest : null);
}

/**
 * THE CORE AND CONFIG A ROUND NAMES, AMONG THOSE A NODE INSTALLED FOR ONE GAME (M3 R1): the core its simCoreHash names
 * and the config its configHash names on that core, or a refusal by name. `pluginForRound` asks it once the round's game
 * is found; it reads nothing of the manifest.
 */
export function coreOfGame(contract, plugin) {
  const installed = plugin.cores;
  if (!contract || !(contract.simCoreHash instanceof Uint8Array) || contract.simCoreHash.length !== 32)
    return { ok: false, why: 'that round names no 32-byte core' };
  const core = installed.get(toHex(contract.simCoreHash));
  if (!core)
    return { ok: false, why: `this signer node holds no core ${toHex(contract.simCoreHash).slice(0, 16)}: it is not selectable for `
      + 'that round (27A.7.5) - it serves nothing there, and is not slashed' };
  if (!(contract.configHash instanceof Uint8Array) || !core.configs.has(toHex(contract.configHash)))
    return { ok: false, why: `this signer node runs ${core.name} but not the config `
      + `${contract.configHash instanceof Uint8Array ? toHex(contract.configHash).slice(0, 16) : '(none)'} that round names: `
      + 'not selectable for it (27A.7.5)' };
  // A PAIR KEPT ONLY FOR THE ROUNDS ALREADY MADE WITH IT (de2f263d with the founding config): refused past its cut-over
  const config = core.configs.get(toHex(contract.configHash));
  if (config && config.committeeBeforeMs !== undefined
      && !(typeof contract.committeeTimeMs === 'bigint' && contract.committeeTimeMs < BigInt(config.committeeBeforeMs)))
    return { ok: false, why: `${core.name} runs the config ${toHex(contract.configHash).slice(0, 16)} only for rounds made before `
      + `${new Date(config.committeeBeforeMs).toISOString()}: a round on this core names the config of the rules it plays (27A.6)` };
  // A DAY ROUND (kanban #3990, ruling 12010): a round of a game whose manifest names the day shape is that game's day round or refused by
  // name; its core goes to every replay with its own run clock (each entry's run from its join tick) and the day's level this seat holds
  // (the attested candles in dollars and the level seed its core derived; null while none is held - no entry is taken before, day-level.js)
  const day = plugin.manifest ? dayRoundOf(contract, plugin.manifest) : null;
  if (day && !day.ok) return { ok: false, why: `${plugin.manifest.gameName}: ${day.why}` };
  // (`dayRound`: replay.js replays no run of it without that level when its core derives a level seed, kanban #5363)
  if (day) return { ok: true, core: { ...core, ownClock: true, dayRound: true, level: dayLevelOf(contract, core) }, config, runTicks: contract.blockTicks, day: day.day };
  // AND THE ROUND'S RUN LENGTH (the 82/90 fork): its contract's blockTicks, carried with the core to every replay of it.
  return { ok: true, core, config, runTicks: contract.blockTicks };
}

/** THE DAY LEVELS THIS SEAT HOLDS (kanban #3990): server.js hands the source - (contract, core) -> { candles, seed } | null (day-level.js). */
let dayLevelSource = () => null;
export function setDayLevelSource(f) { dayLevelSource = typeof f === 'function' ? f : () => null; }
function dayLevelOf(contract, core) { try { return dayLevelSource(contract, core) || null; } catch { return null; } }
