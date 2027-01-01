// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// One process, one round.
//
//     node src/main.js [port] [database]
//
// The database defaults to a file so a round survives the process (none named: db-path.js, outside the repository); pass
// `:memory:` for a node that forgets, which is what the tests use.
//
// CHAIN ACCESS COMES FROM TWO SETTINGS AND NO OTHERS:
//
//     ARENA_BITCOIND_URL      the bitcoind RPC, e.g. http://127.0.0.1:8332/
//     ARENA_BITCOIND_COOKIE   the path of its .cookie file
//     ARENA_FUNDED_ROUNDS     round ids this operator funds (paying rounds only)
//     ARENA_FUNDED_ROUNDS_FILE  the same, one id per line, read on every ask
//     ARENA_STAKE_LOCK_BIN    arena-stake-lock (tools/stake-lock), for stake-lock rounds
//     ARENA_FEDERATION_CLIENT_DIR  the data dir of a client joined to the round's federation
//
// AND WHAT A LAUNCHER USED TO HAND ITS IN-PROCESS NODES, for nodes that run as their own processes (attach, the owner
// 2026-09-29: the seven blwp-tn4-node units own the guardians; tools/run-testnet4-paid.mjs ARENA_ATTACH=1):
//     ARENA_CLOSE_AT_END=1         this node closes every round that is over, itself
//     ARENA_PRICE_FEED=1           this node reads BTC/USD every 5 s and signs the price samples of its nextblock rounds (§11)
//     ARENA_DONATION_NETWORK       REQUIRED: regtest | testnet4 (mainnet from its switch-on): the network's signed test donation set, which the rounds name - and
//                                 the chain this seat reads, for the network store
//     ARENA_FEDERATION_INVITE      the federation invite this seat hands out with its network (GET /network)
//     ARENA_ATTACH_PROOF_DIR       the launcher's headers.bin and bond.json, served on GET /headers and GET /bond,
//                                 read at every ask (the launcher writes them once the nodes are up)
//     ARENA_APPS                   the apps this node hosts: registration modules, comma-separated, each exporting GAME
//                                 (§0A.4: none given hosts none - the engine names no game;
//                                 the installer writes the apps a node ships with - apps= in arena.conf, kanban #569)
//     ARENA_SERIES_FILE            the series this node holds: one Round Contract template per line, hex (serve's
//                                 `series`). Measured 2026-09-29: without it a node process could hold no series at all,
//                                 so every series round was refused - the doors were proved only on in-process nodes.
//
// Both or neither. With them the daemon can read each round's beacon and derive each round's census - which is where it
// learns the other signer nodes' addresses, from the advertisements in their bonds. (It no longer finds a pool output or
// sends a pool payout: that was the withdrawn custody's, §23.6, RULED 2026-09-25.)
//
// HOW FAR BACK A CENSUS IS READ: census.js censusFirstBlock (kanban #820).
import { ENTRY_CLOSE_GRACE_MS } from './round.js';
import { TESTNET4_DONATION_SET } from '../../arena-protocol/src/testnet4-donation-set.js';
import { TESTNET4_DONATION_SET_KEYS } from '../../arena-protocol/src/testnet4-donation-set-keys.js';
import { openStore } from './store.js';
import { tipHeaderView } from './tip-view.js';
import { isOldTestnet4Id, isOldTestnet4Series, OLD_TESTNET4_SERIES_BOND_HEIGHT } from '../../arena-protocol/src/old-series.js';
import { bitcoindRpc, chainSources, blocksOver, sharedBlocksOver, blocksReadOn, blockCache, censusWithFreshHashes, viewWithFreshHashes, blockOfHash, blockBytesOf } from './chain-rpc.js';
import { openArenaIndex, syncArenaIndex, indexServesCensus, displayHash } from './arena-index.js';
import { spentHoldsOf, startedIn, startsAmong } from './slash-starts.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { chainBeacon, storeBeaconKeep } from './beacon-source.js';
import { pruneCensusKept } from './census-kept-prune.js';
import { lightningFromEnv } from './node-start.js';
import { stakeLocksFromEnv } from './stake-lock-port.js';
import { fundingFromEnv } from './funding.js';
import { checkRuleSwitches } from './server.js';
import { bondsInReach } from './slash-start-run.js';
import { bondMinDefaultSats } from '../../arena-protocol/src/census-median.js';
import { startNode } from './node-start.js';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { resolve as resolvePath } from 'node:path';
import { hostsFromEnv, hostsReader } from './hosts.js';
import { statSync, readFileSync, existsSync, writeFileSync, rmSync, renameSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { syncCreatesPerDay } from './sync-service.js';   // kanban #6053
import { oprfKeyPair } from '../../arena-client/src/sync-crypto.js';   // kanban #3994
import { advertInTransaction } from '../../arena-protocol/src/census.js';
import { readAdvertUpdate } from '../../arena-protocol/src/advert-update.js';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { votesInBlock, outpointInBlock } from '../../arena-protocol/src/ballot-chain.js';
import { feeItemsInBlock } from '../../arena-protocol/src/fee-signal-chain.js';
import { departuresInBlock } from '../../arena-protocol/src/absence.js';
import { chainHashReader } from './ballot-tally.js';
import { keptViews } from './views-kept.js';
import { networkOf } from '../../arena-protocol/src/constants.js';
import { censusOfView, censusReplacer, censusReviver, censusEvidenceOf, warmCensusView } from './roster.js';
import { schnorr } from './schnorr.js';
import { createCensusKeyScan } from './census-key-chain.js';
import { CensusKeyStore } from './census-key-store.js';
import { createCensusKeyPoster, createFeeCoin } from './census-key-anchor.js';
import { censusKeyContract, standingKeysName } from '../../arena-protocol/src/census-key.js';
import { censusKeyFirstHeight, genesisFor } from '../../arena-protocol/src/genesis.js';
import { censusHoldsSpent, keysOfHolds } from '../../arena-protocol/src/census-key-held.js';
import { holdClocksOf } from '../../arena-protocol/src/slash-presig.js';
import { tweakPoint } from './curve.js';
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { clocksFor } from '../../arena-protocol/src/federation-slash.js';
import { censusFirstBlock, chainCensusContract } from '../../arena-protocol/src/census.js';
import { inForceCensusContract } from './in-force-read.js';   // kanban #5939
import { HOSTING_VERSION, HOSTING_DAY_MS } from '../../arena-protocol/src/hosting-standing.js';
import { anchorHeight, DUTY_ANCHOR_BACK_MS } from '../../arena-protocol/src/duty.js';
import { bondsOf } from '../../arena-protocol/src/abandoned-slash.js';
import { readSeriesLines } from './series-line.js';
import { TEST_DONATION_SET_REGTEST, TEST_DONATION_SET_TESTNET4, TEST_DONATION_SET_TESTNET4_BEFORE_SERIES_GENESIS } from '../../arena-protocol/src/test-donation-sets.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { installFetchRoutes } from './fetch-routes.js';
import { viewReadQueue, viewReadsAtOnce } from './view-read-queue.js';
import { readDurableJson, writeDurableJson } from './durable-json.js';
import { serviceLog } from './log-level.js';
import { defaultDbPath } from './db-path.js';
import { createMemoryRelease } from './memory-release.js';
// THE SEAT'S OWN FETCHES ROUTED AND CAPPED, before anything is asked of a peer (fetch-routes.js)
{ const f = installFetchRoutes(process.env); console.log(`[fetch] ${f.routes} route(s), at most ${f.maxPerOrigin} request(s) in flight per origin (${f.chainMax} to each of ${f.chainLanes} chain source(s)), ${f.timeoutMs} ms timeout, idle connections kept ${f.keepAliveMs} ms`); }
// HOW MUCH THE SEAT LOGS (kanban #693, 2026-10-26: "add a --debug and --verbose flag that shows more info on what its doing, what is going
// wrong etc"): ARENA_LOG_LEVEL - arena.conf log_level becomes it (run.js) - read once, here. info: as always. verbose: its failed requests
// and the settings that shaped its start; debug: every request it makes and answers, and every program it runs with its exit code
const seatLog = serviceLog({ env: process.env, tag: 'log' });
seatLog.tag('log').env(['ARENA_BITCOIND_URL', 'ARENA_BITCOIND_COOKIE', 'ARENA_LNCLI', 'ARENA_LND_DIR', 'ARENA_LND_RPC', 'ARENA_LND_NETWORK', 'ARENA_STAKE_LOCK_BIN',
  'ARENA_FEDERATION_CLIENT_DIR', 'ARENA_FEDIMINTD', 'ARENA_FOUNDING', 'ARENA_APPS', 'ARENA_DONATION_NETWORK', 'ARENA_BIND', 'ARENA_TLS_CERT', 'ARENA_CLOSE_AT_END', 'ARENA_CENSUS_EXPLORERS', 'ARENA_PRICE_FEED'],
  'the settings that decide how this seat starts (chain, Lightning, custody, apps, network, address)');

// EVERY SEAT NAMES ITS NETWORK (kanban #5012), before anything is opened: with none it started, and refused at its first tag, hours in
if (!process.env.ARENA_DONATION_NETWORK) { console.error('ARENA_DONATION_NETWORK names the network this seat runs on: set it to testnet4 or regtest'); process.exit(2); }

const port = Number(process.argv[2] || 8080);
// kanban #4854 (prepub H-07): no database named -> one outside the repository, unless an existing ./round.db is kept where it is (db-path.js)
const path = (() => {
  const d = defaultDbPath({ arg: process.argv[3], env: process.env, cwd: process.cwd(), home: homedir(), exists: existsSync });
  if (d.dir) mkdirSync(d.dir, { recursive: true, mode: 0o700 });
  if (!process.argv[3]) console.log(`[db] no database named: ${d.path}${d.kept ? ' (the one already in this directory, kept)' : ''}`);
  return d.path;
})();
const host = process.env.ARENA_BIND || '127.0.0.1';
const url = process.env.ARENA_BITCOIND_URL || '';
const cookiePath = process.env.ARENA_BITCOIND_COOKIE || '';
if (Boolean(url) !== Boolean(cookiePath)) {
  console.error('ARENA_BITCOIND_URL and ARENA_BITCOIND_COOKIE go together: set both, or neither');
  process.exit(2);
}
// THE CHAIN AS A LIST (kanban #3971, spec §25A.6): ARENA_BITCOIND_URL may name several sources, the operator's own Bitcoin Core first; reads
// fall through them (chain-rpc.js chainSources). The wallet and the guardian are the FIRST source's alone: a wallet is the operator's own
const ownChain = chainSources(url, cookiePath)[0] || { url: '', cookiePath: '' };

// LIGHTNING COMES FROM FOUR SETTINGS, ALL OR NONE - ARENA_LNCLI, ARENA_LND_DIR, ARENA_LND_RPC,
// ARENA_LND_NETWORK - parsed in `node-start.js` (lightningFromEnv). It is used to READ an invoice (what the federation's
// LNv2 invoice commits to) and nothing else. It no longer holds stakes, and there is no start-up ask
// about a stake died inside a settle: the hold invoice was the withdrawn Lightning custody's, and the custody field has one
// value, FEDERATION (§23.6, RULED 2026-09-22 22:59).
const ln = lightningFromEnv(process.env);
// AND THE ROUND'S FEDERATION, when this node takes stake-lock rounds (23.1
// step 5): ARENA_STAKE_LOCK_BIN and ARENA_FEDERATION_CLIENT_DIR, both or neither.
const fed = stakeLocksFromEnv(process.env);
if (!fed.ok) { console.error(fed.why); process.exit(2); }
if (!ln.ok) {
  console.error(ln.why);
  process.exit(2);
}

// REGTEST TEST SWITCHES, REFUSED ANYWHERE ELSE (kanban #1044 B1 phase 4): the named claim's offences (test-named-offence.js) and regtest's own
// NAMED_CLAIM_HEIGHT (arena-lock.js). A seat started with either on another network does not start.
{
  try { checkRuleSwitches(process.env); }
  catch (e) { console.error(e.message); process.exit(2); }
  const { namedOffenceSwitch } = await import('./test-named-offence.js');
  const { namedClaimHeightOverride } = await import('../../arena-protocol/src/arena-lock.js');
  for (const check of [namedOffenceSwitch, namedClaimHeightOverride]) {
    try { const on = check(process.env); if (on !== null) console.log(`[test] ${check.name}: ${JSON.stringify(on)} (regtest only)`); }
    catch (e) { console.error(e.message); process.exit(2); }
  }
}
const lowestBondMinSats = BigInt(process.env.ARENA_LOWEST_BOND_MIN_SATS || bondMinDefaultSats(process.env.ARENA_DONATION_NETWORK));
const db = openStore(path);
// THE GAMES THIS NODE HOSTS (§0A.4): the registration modules ARENA_APPS names, each exporting GAME -
// a manifest as its developer signed it with the dev client (public bytes only), the cores installed for it, its replay
// page. The node verifies the signature and refuses a manifest that does not stand (plugins.js); it holds no developer
// key and never signs a game. NONE BY DEFAULT: the engine names no app. The installer names the apps a node ships with (its apps
// step, every app selected; apps= in arena.conf, kanban #569).
const apps = [];
// A TREE THAT HOLDS ONLY ITS APPS' PINS (kanban #575: bitcoin-arena no longer carries the apps, a release neither): an ARENA_APPS file that
// is not there is fetched at its pin first (app-fetch.js), the checked files kept in .apps/ of this tree; a seat that cannot get them stops
{
  const named = (process.env.ARENA_APPS || '').split(',').map((x) => x.trim()).filter(Boolean);
  if (named.some((at) => !existsSync(resolvePath(at)))) {
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const { ensureApps } = await import('./app-fetch.js');
    const r = await ensureApps({ release: root, home: process.env.ARENA_HOME || resolvePath(root, '.apps'), log: (l) => console.log(`[apps] ${l}`) });
    if (!r.ok) { console.error(`[apps] the apps could not be fetched: ${r.why}`); process.exit(3); }
  }
}
for (const at of (process.env.ARENA_APPS || '').split(',').map((x) => x.trim()).filter(Boolean)) {
  const m = await import(pathToFileURL(resolvePath(at)).href);
  if (!m.GAME) throw new Error(`ARENA_APPS names ${at}, which exports no GAME`);
  apps.push(m.GAME);
}
// AND THE GAMES ITS OWNER INSTALLED FROM OTHER SEATS (plugin-package.js): each package checked again -
// manifest, donation set, every file's hash, the scan - before it is loaded; a refused one is said and left out
const pluginsDir = process.env.ARENA_PLUGINS_DIR || `${path}.plugins`;
let lateInstalled = [];
{
  const { loadInstalled } = await import('./plugin-package.js');
  const { verifyEd25519 } = await import('./ed25519.js');
  // kanban #3679, ruled in #3706: a superseded version with no open round, no series naming it, every round final and settled and 24 h
  // past is left unloaded (still hosted; its cores load when a round, replay, re-run, objection or re-verify first reaches it)
  const { idleVersions } = await import('./version-idle.js');
  const seriesGameIds = () => { try { return new Set(process.env.ARENA_SERIES_FILE ? readSeriesFile(process.env.ARENA_SERIES_FILE).map((t) => toHexId(t.gameId)) : []); } catch { return null; } };
  const keepUnloaded = (ids) => { const named = seriesGameIds(); if (!named) return []; const r = idleVersions(db, ids, { seriesGameIds: named });
    for (const [id, why] of r.why) console.log(`[games] ${id.slice(0, 16)} stays loaded: ${why}`); return r.idle; };
  const got = await loadInstalled(pluginsDir, { verify: verifyEd25519, keepUnloaded });
  for (const r of got.refused) console.error(`[games] installed game refused: ${r.dir}: ${r.why}`);
  lateInstalled = got.refused.filter((r) => r.late);   // kanban #7586
  if (got.unloaded.length) console.log(`[games] ${got.unloaded.length} superseded version(s) kept, unloaded until needed: ${got.unloaded.map((x) => x.slice(0, 16)).join(', ')}`);
  for (const g of got.registrations) if (!apps.some((x) => Buffer.from(x.gameId).equals(Buffer.from(g.gameId)))) apps.push(g);
}
console.log(`[games] hosting ${apps.length ? apps.map((g) => g.name).join(', ') : 'none (ARENA_APPS names no game)'}`);
// WHAT THIS DAEMON FUNDS (M3.3-31): the paying rounds its operator names, and
// entries into them - off by default, so an unnamed round is still 402.
// THE OWNER'S KEY AND CLAIM CODE (owner.js): two files beside the database, the code readable by the operator only
// A crash in a write never unclaims the node (kanban #1630): written atomically with a .bak (durable-json.js); an owner.json that
// does not parse is read from its .bak, and with none the node refuses to start - it never mints a new claim code over an owner.
const ownerFiles = { store: {
  read: () => readDurableJson(`${path}.owner.json`, null),
  write: (o) => writeDurableJson(`${path}.owner.json`, o),
  writeCode: (code) => { if (code) writeFileSync(`${path}.owner-claim`, code + '\n', { mode: 0o600 }); else rmSync(`${path}.owner-claim`, { force: true }); },

  // the claim file's full path, said on the owner page while the node has no owner (kanban #550, 2026-10-20: "show the complete path")
  codePath: resolvePath(`${path}.owner-claim`),
} };
// THE OPERATOR UI'S TOKENS (spec §27A.7.7): kept as hashes beside the database; the first-start pairing URI written
// beside it too, readable by the operator only, as the claim code is. The endpoint is the node's public one (ARENA_WSS_<port>)
const operatorFiles = {
  store: {
    // the same for the tokens (kanban #1630): a torn file never drops every paired operator UI
    read: () => readDurableJson(`${path}.operator-tokens.json`, []),
    write: (l) => writeDurableJson(`${path}.operator-tokens.json`, l),
  },
  writePairing: (uri) => writeFileSync(`${path}.operator-pairing`, uri + '\n', { mode: 0o600 }),
  // the pairing file's full path: the log names it, never the URI in it (kanban #4855, prepub H-08)
  pairingPath: resolvePath(`${path}.operator-pairing`),
  endpoint: (process.env[`ARENA_WSS_${port}`] || `http://${host}:${port}`).replace(/^ws(s?):/, 'http$1:'),
};
// THE SYNC SERVICE'S OPRF KEY (kanban #3994, spec §24C.1): a seed of its own in <store>.sync-key (0600), never in the store - a stolen
// database without it opens no record. Made once at the first start; ARENA_SYNC=0 runs no sync service (the node still lists the others).
const syncOption = (() => {
  if (process.env.ARENA_SYNC === '0') return null;
  const keyFile = process.env.ARENA_SYNC_KEY_FILE || `${path}.sync-key`;
  try {
    if (!existsSync(keyFile)) writeFileSync(keyFile, Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(32))).toString('hex') + '\n', { mode: 0o600, flag: 'wx' });
    const seed = String(readFileSync(keyFile, 'utf8')).trim();
    if (!/^[0-9a-f]{64}$/.test(seed)) throw new Error(`${keyFile} is not 32 bytes hex`);
    return { oprf: oprfKeyPair({ seed: new Uint8Array(Buffer.from(seed, 'hex')) }), limits: { createsPerAddressDay: syncCreatesPerDay(process.env.ARENA_SYNC_CREATES_PER_DAY, process.env.ARENA_DONATION_NETWORK) } };
  } catch (e) { console.error(`[sync] no sync service: ${e.message}`); return null; }
})();
const options = { port, host, publicEndpoint: process.env[`ARENA_WSS_${port}`] || null, sync: syncOption, funded: fundingFromEnv(process.env), plugins: apps, owner: ownerFiles, operator: operatorFiles, pluginsDir, lateInstalled, ...(fed.given ? { stakeLocks: fed.stakeLocks } : {}) };
if (ln.given) options.lightning = ln.lightning;
// HOSTING STANDING (§25B.6, protocol 41, kanban #3982): the seat's hosting book (server.js opens it on this node's store) answers whether a hosting
// root stands; every census of a round of 41 this process derives - the roster's and the duty poster's - asks it through this holder. Until the
// book is open a census of 41 is "not yet", never derived without the filter. The day: the UTC day, or a regtest devnet's ARENA_DUTY_DAY_MS.
const hostingDayMs = process.env.ARENA_DONATION_NETWORK === 'regtest' && Number(process.env.ARENA_DUTY_DAY_MS) > 0 ? Number(process.env.ARENA_DUTY_DAY_MS) : HOSTING_DAY_MS;
const hostingHolder = { book: null, dayMs: hostingDayMs,
  verdict(root, how) { return this.book ? this.book.verdict(root, how) : { ok: false, notYet: true, why: 'the hosting book is not open yet' }; } };
if (process.env.ARENA_CLOSE_AT_END === '1') options.closeAtEnd = true;
// THE COMMITTEE'S PRICE FEED (§11): read BTC/USD every 5 s and lead / sign the attested price samples
if (process.env.ARENA_PRICE_FEED === '1') options.priceFeed = true;
// THE DAY LEVEL (kanban #3988): this seat reads and signs the day candles of the day rounds it sits on - with the feed, or on its own
if (process.env.ARENA_PRICE_FEED === '1' || process.env.ARENA_DAY_LEVEL === '1') options.dayLevel = true;
{
  const net = process.env.ARENA_DONATION_NETWORK;
  // NO MAINNET SEAT BEFORE THE MAINNET SWITCH-ON (kanban #5364 review): a seat on a test network's database could spend on mainnet for
  // a saved test vote. The chain and tag plumbing below already takes mainnet; the switch-on takes out this line.
  if (net === 'mainnet') { console.error('mainnet seats start only after the mainnet switch-on (kanban #5364)'); process.exit(2); }
  if (net && net !== 'regtest' && net !== 'testnet4') { console.error(`ARENA_DONATION_NETWORK is regtest or testnet4, not ${net}`); process.exit(2); }
  // testnet4 also holds the set series 3cfbe516 names, under the old id (PICK B, arena-protocol/src/old-series.js)
  // AND TESTNET4'S SET WITH REAL RECIPIENTS (LNURL-0822, serial 2): for the contracts that name it; a contract names its set
  // by id (22A), so the rounds already written keep theirs
  // AND, FROM ITS valid_from (154965), TESTNET4'S SET OF KEYS (serial 3; 2026-10-03, FEDERATION.md "Donations in the
// federation"): every round whose census reaches it names it; the rounds already written keep the set they named
// ON REGTEST THE KEY SET WHEN ASKED: ARENA_REGTEST_DONATION_SET=keys - a market whose own game set pays keys
// (the Up/Down test market) settles only beside a protocol set that pays keys too ("never one of each"); every other
// regtest tool keeps the LNURL set
// THE CHAIN THIS SEAT READS, as its network's genesis names it (the network store takes no package for another chain; serve names
// the tag switch's network from it, kanban #5364)
if (net) options.chain = `bitcoin-${net}`;
if (process.env.ARENA_FEDERATION_INVITE) options.federationInvite = process.env.ARENA_FEDERATION_INVITE.trim();
// mainnet has no test donation set (kanban #5364)
if (net === 'regtest' || net === 'testnet4') options.donationSets = net === 'regtest' ? (process.env.ARENA_REGTEST_DONATION_SET === 'keys' ? [TEST_DONATION_SET_KEYS_REGTEST] : [TEST_DONATION_SET_REGTEST]) : [TESTNET4_DONATION_SET_KEYS, TESTNET4_DONATION_SET, TEST_DONATION_SET_TESTNET4, TEST_DONATION_SET_TESTNET4_BEFORE_SERIES_GENESIS];
// ON REGTEST A SET THE TEST SIGNED ITSELF (kanban #1346): ARENA_REGTEST_EXTRA_DONATION_SET=<file of hex body || 64-byte signature> - a set the regtest
// donation authority signed (a contribution agreement's set), beside the one above; the in-force rule (serial, valid_from) picks between them
if (net === 'regtest' && process.env.ARENA_REGTEST_EXTRA_DONATION_SET) {
  const { decodeDonationSetBody } = await import('../../arena-protocol/src/authority.js');
  const b = fromHex(readFileSync(process.env.ARENA_REGTEST_EXTRA_DONATION_SET, 'utf8').trim());
  options.donationSets = [...(options.donationSets || []), { ...decodeDonationSetBody(b.slice(0, -64)), signature: b.slice(-64) }];
}
}
// ONE SERIES A LINE (series-line.js): its template, hex; then count=N, cut=N, and for a grid series grid and period=N.
function readSeriesFile(path) { return readSeriesLines(readFileSync(path, 'utf8')); }   // a declaration: the start reads it before this line (kanban #3679)
function toHexId(b) { return Buffer.from(b).toString('hex'); }
// THE OPERATOR'S REFUSE-ROUNDS FILE: round ids this node refuses at every door, read again when it changes
if (process.env.ARENA_REFUSE_ROUNDS_FILE) options.refuseRoundsFile = process.env.ARENA_REFUSE_ROUNDS_FILE;
if (process.env.ARENA_SERIES_FILE) {
  const path = process.env.ARENA_SERIES_FILE;
  try { options.series = readSeriesFile(path); } catch (e) { console.error(`ARENA_SERIES_FILE: a line is not a series: ${e.message}`); process.exit(2); }
  // A SERIES ADDED TO THE FILE IS TAKEN WITHOUT A RESTART (2026-10-02: "find out the reason for the restarts and
  // find a way to recover from them"): the 82/90 waiter restarted the seven seats one at a time, 10 min apart, after each
  // day's series - one restarted between a player's join and the round's start lost his session and his run went FORFEIT
  // (round 798ebc79, seat 1, 11:45:56Z), one restarted inside the objection window never signed FINAL (seat 2). The file is
  // read again when it changes; the series writer pass takes what is new.
  let seen = (() => { try { return statSync(path).mtimeMs; } catch { return null; } })();
  // kanban #5830: ARENA_SERIES_EVERY_MS (regtest, devnet) looks at the file that often instead of once a minute
  if (/^\d{3,6}$/.test(process.env.ARENA_SERIES_EVERY_MS || '')) options.seriesEveryMs = Number(process.env.ARENA_SERIES_EVERY_MS);
  options.seriesReload = () => {
    let m; try { m = statSync(path).mtimeMs; } catch { return null; }
    if (m === seen) return null;
    const read = readSeriesFile(path);
    seen = m;
    return read;
  };
}
// THE GRID SERIES POSTED TO THIS SEAT (POST /series), kept beside its store so a restart holds them again
options.gridSeriesFile = process.env.ARENA_GRID_SERIES_FILE || `${path}.grid-series`;
// AN ENTRY NEW TO THIS SEAT IS TAKEN UNTIL ITS ROUND'S ENTRY CLOSE + 15 s (kanban #1216, round.js ENTRY_CLOSE_GRACE_MS), every game
options.entryCloseGraceMs = [undefined, ''].includes(process.env.ARENA_ENTRY_CLOSE_GRACE_MS) ? Number(ENTRY_CLOSE_GRACE_MS) : Number(process.env.ARENA_ENTRY_CLOSE_GRACE_MS);   // "0" is a zero grace (regtest)
// WHERE THE OTHER SIGNER NODES ANSWER, as the operator knows it (serve's `peers`; ORDER-2116, measured on the free pair):
// with none named, a node finds its peers off the round's census - the bond adverts at its census height - and a seat
// whose address moved since answers there no more. The free pair's nodes run as their own units (2026-10-01) and
// lost the peers the 2-of-2 launcher handed them: 44 runs sat at 1 of 2 FINAL signatures. Comma-separated base URLs.
// WHAT THIS NODE HOSTS (2026-10-03 22:50): node 1 gateway A + LND 1, node 2 gateway B + LND 2 - read for its /dashboard
// A DEV CLIENT BESIDE THIS NODE: its directory, read for the dashboard (never its key)
if (process.env.ARENA_DEV_CLIENT_DIR) options.devClientDir = process.env.ARENA_DEV_CLIENT_DIR;
// THE GAME DEVELOPERS' KEYS ITS OWNER INSTALLS (kanban #582): beside the store, readable by the node only - it signs their apps' new splits
options.appDevKeysDir = process.env.ARENA_APP_KEYS_DIR || `${path}.app-keys`;
// THE DEV CLIENTS THE OWNER SETS UP ON THE OWNER PAGE: run by this node, one directory each beside its database. A new
// client takes the seats, invites and gateways this node knows - from a template donor.json (ARENA_DEV_TEMPLATE, else the client
// beside it), else from ARENA_DEV_SEATS
// and ARENA_DEV_INVITES_FROM - and the page's lock client from ARENA_DEV_WASM_PKG; without that the owner page says it runs none.
if (process.env.ARENA_DEV_WASM_PKG) {
  const beside = (() => { try { return JSON.parse(readFileSync(process.env.ARENA_DEV_TEMPLATE || `${process.env.ARENA_DEV_CLIENT_DIR}/donor.json`, 'utf8')); } catch { return {}; } })();
  const list = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
  const { createDevClients } = await import('./dev-clients.js');
  const { newKey, keyFromSecret } = await import('../../arena-donor/src/donor.js');
  options.devClients = createDevClients({
    root: process.env.ARENA_DEV_CLIENTS_ROOT || `${path}.dev-clients`,
    donorBin: fileURLToPath(new URL('../../arena-donor/bin/arena-donor.mjs', import.meta.url)),
    defaults: { wasmPkg: process.env.ARENA_DEV_WASM_PKG,
      seats: list(process.env.ARENA_DEV_SEATS).length ? list(process.env.ARENA_DEV_SEATS) : (beside.seats || []),
      invitesFrom: list(process.env.ARENA_DEV_INVITES_FROM).length ? list(process.env.ARENA_DEV_INVITES_FROM) : (beside.invitesFrom || []),
      invites: beside.invites || {}, gateways: beside.gateways || [] },
    keys: { newKey, keyFromSecret }, log: (l) => console.log(l),
  });
  options.devClients.startAll();
  for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => { try { options.devClients.stopAll(); } catch { /* stopping */ } });
}
{ const hc = hostsFromEnv(); if (hc) { options.hosts = hostsReader(hc).start(); console.log(`hosts: ${hc.lnd ? 'LND ' + hc.lnd.rest : 'no LND'}, ${hc.gateway ? 'gateway ' + hc.gateway.name + ' ' + hc.gateway.base : 'no gateway'}`); } }
if (process.env.ARENA_PEERS) options.peers = process.env.ARENA_PEERS.split(',').map((s) => s.trim()).filter(Boolean);
if (process.env.ARENA_ATTACH_PROOF_DIR) {
  const dir = process.env.ARENA_ATTACH_PROOF_DIR;
  options.headerBytes = () => { try { return new Uint8Array(readFileSync(`${dir}/headers.bin`)); } catch { return null; } };
  options.bondProof = () => { try { return JSON.parse(readFileSync(`${dir}/bond.json`, 'utf8')); } catch { return null; } };
  // THIS NODE'S ADVERTISEMENT: the newest it posted - an update's, when the operator put the update
  // transaction beside the bond as advert-update.json ({ hex }) - else the one its bond committed to. serve() holds its
  // hosted_games to ARENA_APPS and refuses to start on an advertised game it does not host.
  try {
    const update = existsSync(`${dir}/advert-update.json`) ? JSON.parse(readFileSync(`${dir}/advert-update.json`, 'utf8')) : null;
    const read = update && update.hex ? readAdvertUpdate(fromHex(update.hex), { network: process.env.ARENA_DONATION_NETWORK || 'regtest' }) : null;
    const bond = options.bondProof();
    const advert = read && read.ok ? read.advert : (bond && bond.hex ? advertInTransaction(fromHex(bond.hex)) : null);
    if (advert) options.ownAdvert = advert;
  } catch (e) { console.error(`[games] cannot read this node's advertisement: ${e.message}`); }
}
if (url) {
  const call = bitcoindRpc({ url, cookiePath });
  const pendingCall = Object.assign((method, params) => call(method, params, { label: 'pending' }), { batch: call.batch });
  // GET /headers KEPT UP WITH THE CHAIN: the attach proof's headers.bin was written once (to 156046 on
  // 2026-10-11), and a client that builds a committee itself needs headers past each round's beacon. The file stays the
  // start - it begins at the network's anchor - and every new block's header is appended from this node's bitcoind,
  // read every 30 s; a header that does not link to the one before stops the append (a reorg is read again next time).
  if (process.env.ARENA_ATTACH_PROOF_DIR) {
    const dir = process.env.ARENA_ATTACH_PROOF_DIR;
    let live = null, liveTip = null;
    const startOf = () => { try { return new Uint8Array(readFileSync(`${dir}/headers.bin`)); } catch { return null; } };
    const extend = async () => {
      const base = live || startOf();
      if (!base || base.length % 80 !== 0 || !base.length) return;
      try {
        const firstHash = Buffer.from(blockHashOf(base.subarray(0, 80))).reverse().toString('hex');
        const firstHeight = Number((await call('getblockheader', [firstHash])).height);
        const have = firstHeight + base.length / 80 - 1;
        const tip = Number(await call('getblockcount'));
        // A REORGANISED CHAIN IS FOLLOWED (kanban #631, measured 2026-10-26 00:4xZ: every seat's /headers ended at 2026-10-25 08:32Z,
        // block 00000000749b of the branch the chain left - the kept file held that branch, so each 30 s read found the next header
        // not linking, dropped to the file and stopped again; no client could build a 10-26 round's committee, "no beacon"): the held
        // headers are cut back to the last one this node's chain still holds at its height, and extended from there
        const hashAt = (i) => Buffer.from(blockHashOf(base.subarray(i * 80, i * 80 + 80))).reverse().toString('hex');
        const onChain = async (i) => (await call('getblockhash', [firstHeight + i])) === hashAt(i);
        let keep = base.length / 80;
        if (!(await onChain(Math.min(keep, tip - firstHeight + 1) - 1))) {
          let i = Math.min(keep, tip - firstHeight + 1) - 1;
          const floor = Math.max(0, i - 2000);
          while (i > floor && !(await onChain(i))) i--;
          keep = i + 1;
          const cut = base.subarray(0, keep * 80);
          console.log(`[headers] the chain reorganised: ${base.length / 80 - keep} held header(s) left, ${keep} kept, to height ${firstHeight + keep - 1}`);
          writeFileSync(`${dir}/headers.bin.tmp`, cut);
          renameSync(`${dir}/headers.bin.tmp`, `${dir}/headers.bin`);
          live = new Uint8Array(cut); liveTip = firstHeight + keep - 1;
          return;
        }
        if (tip <= have) { live = base; liveTip = have; return; }
        const parts = [base];
        let prev = blockHashOf(base.subarray(base.length - 80));
        for (let h = have + 1; h <= tip && h <= have + 2000; h++) {
          const hdr = Buffer.from(await call('getblockheader', [await call('getblockhash', [h]), false]), 'hex');
          if (!Buffer.from(hdr.subarray(4, 36)).equals(Buffer.from(prev))) { live = null; return; }
          parts.push(new Uint8Array(hdr)); prev = blockHashOf(new Uint8Array(hdr));
        }
        live = new Uint8Array(Buffer.concat(parts)); liveTip = have + parts.length - 1;
        // AND KEPT, so the next start reads only what is new (kanban #576, measured 2026-10-23: the file still ended at 156,046,
        // so every restart read ~1,350 headers again, two RPC calls each): written whole - a temporary file, then a rename -
        // once 144 new headers are held, not on every 30 s read
        const onFile = (startOf() || new Uint8Array()).length / 80;
        if (live.length / 80 - onFile >= 144) {
          writeFileSync(`${dir}/headers.bin.tmp`, live);
          renameSync(`${dir}/headers.bin.tmp`, `${dir}/headers.bin`);
          console.log(`[headers] kept ${live.length / 80} headers to height ${liveTip}`);
        }
      } catch (e) { console.error(`[headers] not extended: ${e.message}`); }
    };
    extend();
    const t = setInterval(() => { extend(); }, 30000); if (t.unref) t.unref();
    options.headerBytes = () => live || startOf();
    void liveTip;
  }
  // A 400-header window, as the 2-of-2 tool reads one: the rule refuses a
  // window that does not reach back before a round's committee_time.
  // AND EACH ROUND'S BEACON KEPT ACROSS A RESTART in this store, checked against the chain before it is used (kanban #6008, beacon-source.js)
  const beacon = chainBeacon({ call, window: 400, keep: storeBeaconKeep(db) });
  // THE BEACON OF EVERY ROUND THIS STORE STILL OWES A PAYOUT ON, read before
  // the daemon starts: the start-up sweep asks it whose turn it is, and the
  // other readers of a beacon ask synchronously.
  // AND ITS CENSUS BLOCKS, for the same reason: the roster reads a view
  // synchronously, and the signer nodes' addresses are in it.
  // view key -> the view, bounded (kanban #5215: one view per round's committee time, never let go, filled the 2 GB heap in hours)
  const views = keptViews();
  const blocksKept = blockCache();             // block hash -> its one parsed copy, shared by every view
  let blocksFailedAtMs = 0;                    // when a block read last failed: every block reader rests a minute after it (below)
  // kanban #5830: ARENA_BLOCK_REST_MS (regtest, devnet) sets that minute
  const blockRestMs = /^\d{3,6}$/.test(process.env.ARENA_BLOCK_REST_MS || '') ? Number(process.env.ARENA_BLOCK_REST_MS) : 60000;
  // THE ARENA INDEX (kanban #925 part 2, spec ruling #1101 A: "Every network reads every unspent bond since its first block ... the index
  // is a seat's cache: reorg-safe, rebuildable and persisted"). With ARENA_ARENA_INDEX=1 the seat keeps, in its own store, every header
  // from its network's first census block and every Bitcoin Arena transaction with its merkle branch (arena-index.js), reads each new
  // block once into it (sharing blocksKept), and a census from the height its network's whole rule starts at (indexServesCensus:
  // testnet4 158,226, regtest 0) reads the index's proven partial view instead of every whole block since the first one. Off, or below
  // that height, or while the index has not reached the view's top, or with the index's block at that top not bitcoind's: whole blocks,
  // as before - the census is the same either way (arena-index-census.test.js, tools/arena-index-regtest.mjs).
  const indexNet = process.env.ARENA_DONATION_NETWORK;
  const arenaIndex = process.env.ARENA_ARENA_INDEX === '1' && (indexNet === 'regtest' || indexNet === 'testnet4') ? openArenaIndex({ db, network: indexNet }) : null;
  if (arenaIndex) {
    let syncing = false;
    const syncIndex = async () => {
      // and the index rests the minute after a failed block read, as every other block reader does
      if (syncing || Date.now() - blocksFailedAtMs < blockRestMs) return;
      syncing = true;
      try {
        const got = await syncArenaIndex(arenaIndex, call, { cache: blocksKept, maxBlocks: 288 }).catch((e) => { blocksFailedAtMs = Date.now(); throw e; });
        if (got.added > 1 || got.rolledBackFrom !== null || got.rebuilt)
          console.log(`[index] ${got.rebuilt ? 'rebuilt, ' : ''}${got.rolledBackFrom !== null ? `rolled back from ${got.rolledBackFrom}, ` : ''}${got.added} block(s) read, to ${got.top} of ${got.tip}`);
      } catch (e) { console.error(`[index] not synced: ${e.message}`); } finally { syncing = false; }
    };
    syncIndex();
    const t = setInterval(syncIndex, Number(process.env.ARENA_ARENA_INDEX_EVERY_MS || 5000)); if (t.unref) t.unref();
  }
  let indexServed = false;           // said once, the first time a census reads the index
  /** The blocks a census at `censusHeight` reads, up to `to`: the index's proven partial view where it serves (above), else whole blocks. */
  const censusBlocks = async (networkId, censusHeight, to) => {
    const net = networkOf(networkId);
    const from = censusFirstBlock(censusHeight, net);
    if (arenaIndex && net === arenaIndex.network && indexServesCensus(net, censusHeight) && from >= arenaIndex.firstHeight) {
      const top = arenaIndex.top();
      const held = top && top.height >= to ? arenaIndex.headerAt(to) : null;
      if (held && String(await call('getblockhash', [to])) === displayHash(held.hash)) {
        try {
          const view = arenaIndex.viewOf(from, to);
          view.topHash = displayHash(held.hash);   // the block at `to` this view was read under (kanban #1841: chainCensusKept checks it)
          if (!indexServed) { indexServed = true; console.log(`[index] the census at ${censusHeight} read from the index: ${from}-${to}, ${view.blocks.reduce((n, b) => n + b.transactions.length, 0)} transaction(s) kept`); }
          return view;
        } catch (e) { console.error(`[index] census ${censusHeight} reads whole blocks: ${e.message}`); }
      }
    }
    return sharedBlocksOver(call, from, to, { cache: blocksKept });
  };
  // THE TRANSACTIONS OF A SLASH START'S SHAPE IN THE BLOCKS `from`..`to` (kanban #6134, slash-starts.js): a seat lists the starts it missed off its own chain, so no peer names one to it.
  // Out of the index where it serves a census of those heights and holds them under bitcoind's own block at `to`: it keeps every spend of a bond, so this is one query. Else out of whole
  // blocks, from blocksKept or read into it, resting the minute after a failed block read as every block reader does. Throws where the blocks are not to be had. Its own failed read gives
  // the other readers no minute of rest: a seat on a pruned node, which fails here at every asking, must not hold its own census reads up by it. And it rests for the very blocks that
  // failed alone: a read of other blocks, newer ones or fewer of the same, is tried at once.
  let startsFailed = null;             // { atMs, error, from, to }: this reader's last failed block read
  const slashStartsIn = async (from, to) => {
    if (arenaIndex && indexServesCensus(arenaIndex.network, from) && from >= arenaIndex.firstHeight) {
      const top = arenaIndex.top(), held = top && top.height >= to ? arenaIndex.headerAt(to) : null;
      const kept = held && String(await call('getblockhash', [to])) === displayHash(held.hash) ? arenaIndex.range(from, to, { check: false }) : null;
      if (kept && kept.ok) return startsAmong(kept.transactions.filter((t) => t.kinds.includes('spend')));
    }
    if (startsFailed && startsFailed.from === from && startsFailed.to === to && Date.now() - startsFailed.atMs < blockRestMs) throw startsFailed.error;
    if (Date.now() - blocksFailedAtMs < blockRestMs) throw new Error('a block read failed less than a minute ago');
    const view = await blocksOver(call, from, to, { cache: blocksKept }).catch((error) => { startsFailed = { atMs: Date.now(), error, from, to }; throw error; });
    return startsAmong(view.blocks.flatMap((b, i) => b.transactions.map((raw) => ({ height: from + i, raw }))));
  };
  // THE CHAIN'S CENSUS AT A HEIGHT, KEPT ACROSS A RESTART (2026-10-20: "the bonds take a long time to show up, if they show up at all";
  // measured all day: a restarted seat read 2,017 blocks again for every census height it was asked - minutes under load, while its
  // federation records, gateway operators and bonds waited): the census a height gives, kept in this node's store (census_kept, as the
  // roster keeps a round's), keyed by the network, the height and that block's hash - another block at the height is another key, never
  // a stale answer, at any depth. Three days kept; one derivation in flight per key.
  const chainCensusInFlight = new Map();
  let censusKeyScan = null;                    // this node's forward scan of "ARN" 'K', set below on a network that names a first height
  // A BLOCK READ THAT FAILED HOLDS EVERY CENSUS READ FOR A MINUTE, as it holds the round's view (below): the records' first gathering
  // 45 s after start read the whole census window from a bitcoind whose block reads had just failed (main-process (c), since f554a896).
  // (blocksFailedAtMs is declared beside blocksKept, above: the index's first pass runs before this line)
  // `hold` false (the duty poster, #702): read even within a minute of another failed block read - measured on seat 4 2026-10-26 11:43Z, old
  // rounds' views timing out every few seconds held every census read, so the day's anchor census was never read and the node had no duty
  // order. One census a day, read once and kept; a read that fails is said and asked again at the next pass
  // `also(view)`: what a kind keeps beside its census, read off the same view (kanban #6134: a second read of the window for it would cost what the first did)
  const chainCensusKept = async (kind, networkIdHex, height, contract, { hold = true, hosting = true, also = null } = {}) => {
    const hash = String(await call('getblockhash', [height]));
    // the first block in the key (kanban #820): a census kept from the old window is not this one
    // AND THE CENSUS KEYS IT READS (kanban #1041 answer 4): a census kept before a key's anchor was read holds that key's bonds out. A key at or below this height is
    // another census, and with none the key is as it was
    const standingKeys = censusKeyScan ? censusKeyScan.standing() : null;
    const keysName = standingKeysName(standingKeys, height);
    const key = `chain:${kind}:${networkIdHex}:${height}:${hash}:from${censusFirstBlock(height, networkOf(contract.networkId))}${keysName ? `:keys${keysName}` : ''}`;
    try { const row = db.prepare('SELECT body FROM census_kept WHERE key = ?').get(key); if (row) return JSON.parse(row.body, censusReviver); } catch { /* derived below */ }
    if (chainCensusInFlight.has(key)) return chainCensusInFlight.get(key);
    if (hold && Date.now() - blocksFailedAtMs < blockRestMs) return { ok: false, why: 'a block read failed less than a minute ago: read again after it' };
    const p = (async () => {
      // a kept hash from a branch the chain left is dropped and the view read once more (censusWithFreshHashes, kanban #495)
      let viewRead = null;               // the view the census was derived from (the last read; kanban #1841 below)
      const read = async () => {
        try { viewRead = await censusBlocks(contract.networkId, height, height); }
        catch (e) { blocksFailedAtMs = Date.now(); throw e; }
        await warmCensusView(viewRead, networkOf(contract.networkId));   // kanban #4063: its blocks read in slices, not in the census's one hold
        return viewRead;
      };
      const derive = (view) => { const c = censusOfView(view, contract, { standingKeys, hosting: hosting ? hostingHolder : null }); return c.ok && also ? { ...c, ...also(view, c) } : c; };
      const census = await censusWithFreshHashes({ read, derive, cache: blocksKept });
      // A REORG DURING THE READ IS NOT KEPT UNDER THE KEY'S HASH (kanban #1841): the key's hash is read first, the walk takes minutes
      // and reads the top heights last - a chain that moved to another branch meanwhile derived that branch's census, and kept under
      // the old block's hash it was answered for three days once the chain went back to it. The census height is read again, and the
      // view's own block there must be the key's block (the one the cache holds under that hash; a view the index served names its
      // top hash, censusBlocks); otherwise nothing is kept: read again
      // BY THE HASH THE VIEW READ IT UNDER, NOT BY THE CACHE (kanban #2191, #1489 a44 refute 95): the check passed whenever the cache did
      // not hold the key's block (a restart, or evicted) - a chain going A -> B -> A during the walk re-read A's hash at the end, the view
      // was all branch B, and B's census was kept under A's hash for three days (two seats, one ballot, two censuses: invariant #786).
      // blocksOver names the hash each block came under; the census height's must be the key's, whatever the cache holds
      // A FAILED READ IS NOT A REORG (kanban #3084, feedback #364): the census height's hash is asked up to twice; a read that still fails says so
      let tipHash = null, readWhy = null;
      if (census.ok) for (let tries = 0; tries < 2 && tipHash === null; tries++) { try { tipHash = String(await call('getblockhash', [height])); } catch (e) { readWhy = String((e && e.message) || e).slice(0, 160); } }
      if (census.ok && tipHash === null) return { ok: false, why: `the census height's block hash could not be read (${readWhy}): read again` };
      if (census.ok) {
        let same = false;
        try {
          const at = viewRead && viewRead.blocks ? height - viewRead.firstHeight : -1;
          const atHeight = at >= 0 ? viewRead.blocks[at] : undefined;
          const atHash = at >= 0 && Array.isArray(viewRead.hashes) ? viewRead.hashes[at] : undefined;
          // a view the index served names its top hash (2.0); a view read block by block names each block's hash (kanban #2191)
          const viewsBlock = viewRead && typeof viewRead.topHash === 'string' ? viewRead.topHash === hash : atHash === hash;
          same = tipHash === hash && atHeight !== undefined && viewsBlock;
        } catch { same = false; }
        if (!same) return { ok: false, why: 'the chain reorganised during this census read: read again' };
      }
      if (census.ok) {
        try {
          db.prepare('INSERT OR REPLACE INTO census_kept (key, body, kept_ms) VALUES (?, ?, ?)').run(key, JSON.stringify(census, censusReplacer), Date.now());
          pruneCensusKept(db, 'chain:', Date.now() - 3 * 86400000);   // kanban #6104: reads the rows that go, not every census kept
        } catch { /* in memory only */ }
      }
      return census;
    })().finally(() => chainCensusInFlight.delete(key));
    chainCensusInFlight.set(key, p);
    return p;
  };
  // THE CHAIN'S OWN CENSUS AT A HEIGHT, ONE READ FOR EVERYTHING THAT NAMES NO ROUND (census.js chainCensusContract, kanban #1063, #1064). A summed one is kept under its own kind: a census kept as
  // 'ballot' applied the floor per output, which is the right answer below the network's point and only there
  const chainRead = (networkIdHex, height, opts) => {
    const contract = chainCensusContract({ networkId: fromHex(networkIdHex), height, bondMinSats: lowestBondMinSats });
    return chainCensusKept(contract.sumsBonds ? 'sum' : 'ballot', networkIdHex, height, contract, opts);
  };
  const reading = new Map();                   // view key -> its one read in flight
  // A VIEW NOT HELD YET IS READ THROUGH THIS QUEUE (kanban #5530, view-read-queue.js): ARENA_VIEW_READS_AT_ONCE (4) at a time, nearest now first
  const viewReads = viewReadQueue({ max: viewReadsAtOnce(process.env) });
  // round id hex -> the view key it was asked under; bounded as the views (kanban #5215) - a key let go is read again from the round's stored contract
  const keyOfRound = keptViews({ max: 65536 });
  const viewFailed = new Map();                // view key -> { atMs, why } of its last failed read
  // THE VIEWS NOT ASKED FOR IN VIEW_IDLE_MS ARE LET GO (kanban #5215), and a failed read's minute of rest is forgotten once it is over
  { const t = setInterval(() => {
    views.sweep(); keyOfRound.sweep();
    for (const [k, f] of viewFailed) if (Date.now() - f.atMs >= blockRestMs) viewFailed.delete(k);
  }, 60000); if (t.unref) t.unref(); }
  // UP TO THE BEACON, AND AS DEEP PAST IT AS THE ROUND ASKS. The beacon comes
  // after the census height in the normal order, and the roster checks the
  // seed block against this same view - at the round's own confirmation depth.
  // Measured: stopping at the census height, "no block in this view is after
  // this round's committee time"; stopping at the beacon, "the block that
  // seeds this round is 1 deep and this round asks for 6". Never past the tip.
  const VIEW_REREAD_MS = 10000;
  const VIEW_RECHECK_MS = VIEW_REREAD_MS;   // kanban #4147: a complete view's last block compared with the chain's, at most this often
  // ...and the tip asked once for all views at most every 5 s (kanban #4147: one getblockcount per view per pass would scale with the views)
  // A FAILED ASK IS NOT KEPT (kanban #5936): kept 5 s, one failure of bitcoind was every view's answer for those 5 s
  let tipSeen = null;
  const sharedTip = () => {
    if (tipSeen && Date.now() - tipSeen.atMs < 5000) return tipSeen.p;
    const seen = tipSeen = { atMs: Date.now(), p: call('getblockcount').then(Number) };
    seen.p.catch(() => { if (tipSeen === seen) tipSeen = null; });   // an older ask's failure leaves a newer one
    return seen.p;
  };
  const toHexMain = (b) => Buffer.from(b).toString('hex');
  const viewOf = async (contract) => {
    // A TIP BELOW THE FIRST BLOCK THIS CENSUS READS IS NO VIEW YET (kanban #5936 round 2, a seat still syncing): for the testnet4
    // census 158226 at tip 156035 the read ran 156036..156035 and gave a view of no blocks, kept as the round's view - "a chain
    // view is at least one block", a 409, and a view no later read could extend (it links new blocks to its last one). No view
    // is kept, the round has "no chain view" (the 202 of a round posted ahead), and the next ask reads again.
    // The exact tip is asked again after the beacon's refresh: a chain that dropped below the first block in between is no view
    // yet either (kanban #5936 round 3, from its review: shared tip 984, then 983, gave the same view of no blocks)
    const first = censusFirstBlock(contract.censusHeight, networkOf(contract.networkId));
    const notYet = () => Object.assign(new Error('this chain has not reached the first block that census reads'), { notYet: true });
    // a failed shared ask fails no view: "not known to be too low", the exact tip is asked below
    if (await sharedTip().catch(() => Infinity) < first) throw notYet();
    const seen = await beacon.refresh(contract);
    const tip = Number(await call('getblockcount'));
    if (tip < first) throw notYet();
    const deep = seen.ok ? seen.height + contract.censusConfirmations - 1 : 0;
    const to = Math.min(tip, Math.max(contract.censusHeight, deep));
    // a view that does not link - a kept hash from a branch the chain left - is read once more with fresh hashes (kanban #576)
    const view = await viewWithFreshHashes({ read: () => censusBlocks(contract.networkId, contract.censusHeight, to), cache: blocksKept });
    // kanban #4063: what every census of this view reads of its blocks, read now in slices - the census itself then holds the loop ~50 ms
    await warmCensusView(view, networkOf(contract.networkId));
    // SHORT OF THE BEACON'S DEPTH, a view is read again later (ORDER-2116, measured on the free pair 2026-10-01: a round
    // posted 15 min ahead was read before its beacon existed, kept for good, and never drew a committee - "no block in
    // this view is after this round's committee time"; no free round posted ahead was joinable).
    // AND SHORT OF THE CENSUS HEIGHT (kanban #5936): a view that reached its beacon's depth below the census height was kept
    // as complete, so its round's census could never be read - "that chain ends at height 38, before this round's census
    // height 40" until a restart.
    if (view && typeof view === 'object') {
      Object.defineProperty(view, 'shortOfBeacon', { value: !(seen.ok && tip >= deep) || tip < contract.censusHeight, enumerable: false });
      Object.defineProperty(view, 'readAtMs', { value: Date.now(), enumerable: false, writable: true });
      Object.defineProperty(view, 'tipAtRead', { value: tip, enumerable: false });
    }
    return view;
  };
  // (No census is read ahead for rounds owing an on-chain pool payout: that payout is gone with the withdrawn custody -
  // §23.6, RULED 2026-09-25. A round's view is read the first time it is asked for, below.)
  Object.assign(options, {
    // THE BALLOT'S PROPOSALS: a deposit read from the block its proposer names - getrawtransaction with a block hash
    // needs no txindex - and that block's height, only while it is on this bitcoind's main chain. The lowest bracket's bond_min
    // is the rounds' floor until the 27A.2 median is built (testnet4's rounds name 50 000 sat): ARENA_LOWEST_BOND_MIN_SATS.
    ballot: {
      confirmedTx: async (txid, blockHash) => {
        try {
          const head = await call('getblockheader', [blockHash]);
          if (!head || !(Number(head.confirmations) >= 1)) return null;
          const hex = await call('getrawtransaction', [txid, false, blockHash]);
          return { raw: fromHex(String(hex)), height: Number(head.height) };
        } catch { return null; }
      },
      // a block's height from its header alone (kanban #2670: POST /proposal checks the proposer's bond there before the block is read)
      blockHeightOf: async (blockHash) => { try { const head = await call('getblockheader', [blockHash]); return head && Number(head.confirmations) >= 1 ? Number(head.height) : null; } catch { return null; } },
      lowestBondMinSats,
      // AND THE TALLY'S READS OF THIS SEAT'S OWN CHAIN (ballot-tally.js, §27A.7.3): the tip; the vote outputs of one block, read
      // raw and kept as votes only (the tally asks each height once); and the bonds
      // active at a proposal's publication height, each with its amount - derived as a round's census is (roster.js censusOfView),
      // at the version the proposal is written in, every bond at or above the lowest bracket's bond_min, one confirmation deep at
      // that height. ARENA_BALLOT_EVERY_MS: how often it counts (10 s by default).
      tipHeight: async () => Number(await call('getblockcount')),
      // the block at a height by its hash - the tally holds a count to the hashes it read (a reorg is followed); null above the tip
      blockHashAt: async (height) => { try { return String(await call('getblockhash', [height])); } catch { return null; } },
      // kanban #4455: a block's time (ms) - an early reseat takes effect only at a block at or past its activation (read off the chain, not a clock)
      blockTimeAt: async (height) => { try { const head = await call('getblockheader', [String(await call('getblockhash', [height]))]); return Number(head.time) * 1000; } catch { return null; } },
      // AND THE SAME READ FOR THE TALLY, WITH ITS THREE ANSWERS (kanban #1152): the hash; null only when the height is above
      // the tip (bitcoind's -8 "Block height out of range", or a tip below it); and an RPC that did not answer THROWS - a work
      // queue that is full, a timeout, a reindex is no reorg, and the tally skips that pass instead of forgetting anything
      chainHashAt: chainHashReader(call),
      votesAt: async (height, hash) => {
        const raw = fromHex(String(await call('getblock', [hash || await call('getblockhash', [height]), 0])));
        return votesInBlock(raw, height);
      },
      // A FEE PROPOSAL'S SIGNALS AND DEVELOPER APPROVALS IN ONE BLOCK (kanban #1283, RULED #1277 B): the same read, their OP_RETURN payloads
      feeItemsAt: async (height, hash) => {
        const raw = fromHex(String(await call('getblock', [hash || await call('getblockhash', [height]), 0])));
        return feeItemsInBlock(raw, height);
      },
      // WHETHER THE ONE BLOCK A GATEWAY'S CLAIM NAMES HOLDS ITS PEG-IN (§23A.3a, kanban #999): null while that block is not read
      outpointAt: async (height, outpoint) => {
        let hash; try { hash = await call('getblockhash', [height]); } catch { return null; }
        return outpointInBlock(fromHex(String(await call('getblock', [hash, 0]))), outpoint);
      },
      // AND THE DEPARTURE NOTICES ANCHORED IN A BLOCK (kanban #2612): the whole notice is in its anchor, so each seat reads them off its chain.
      // ITS READS LABELLED 'departure' (the request id), AND SWITCHED OFF BY ARENA_DEPARTURE_SCAN=0 (kanban #3541; on by default): without
      // departuresAt server.js starts no scan - a test that counts the chain view's block reads runs without it
      ...(process.env.ARENA_DEPARTURE_SCAN === '0' ? {} : {
        departuresAt: async (height, hash) => {
          const raw = fromHex(String(await call('getblock', [hash || await call('getblockhash', [height], { label: 'departure' }), 0], { label: 'departure' })));
          return departuresInBlock(raw, height);
        },
        departureHashAt: async (height) => { try { return String(await call('getblockhash', [height], { label: 'departure' })); } catch { return null; } },
      }),
      censusAt: async (networkIdHex, height) => {
        const census = await chainRead(networkIdHex, height);
        if (!census.ok) { console.error(`[ballot] no census at ${height}: ${census.why}`); return null; }
        // each bond's confirmation height and CLTV maturity: the funding vote's age (rules 1, 2) and lock (rule 1), §27A.9.5
        return census.entries.map((e) => ({ pubkey: e.pubkey, outpoint: `${Buffer.from(e.txid).toString('hex')}:${e.vout}`, bondSats: e.bondSats,
          height: Number.isInteger(e.height) ? e.height : null, maturity: e.advert && Number.isInteger(e.advert.bondMaturityHeight) ? e.advert.bondMaturityHeight : null,
          // kanban #2741: the scalars each node declares (proposal_deposit_sats prices a proposal, its bond-weighted median - proposals.js)
          ...(e.advert && e.advert.declares ? { advert: { declares: e.advert.declares } } : {}),
          // kanban #4089: the versions each node lists, for the version in force at a proposal's publication (#3921 capital share)
          ...(e.advert && Array.isArray(e.advert.protocolVersions) ? { protocolVersions: [...e.advert.protocolVersions] } : {}) }));
      },
      // THE WHOLE CENSUS AT A HEIGHT, ADVERTS AND ALL: a founding's trigger height is the chain's, not any round's - the
      // seats' newest rounds name census heights days back, and their views end at those rounds' beacons (measured live 2026-10-15:
      // B1's newest round names 156538, node 15's 156388, so B7's notice at 156644 never found its beacon or census and no founding
      // started). The same derivation and window as censusAt above, every entry whole (the draw reads guardian_capable,
      // guardian_endpoint, operator and guardian_of).
      censusEntriesAt: async (networkIdHex, height) => {
        const census = await chainRead(networkIdHex, height);
        if (!census.ok) { console.error(`[founding] no census at ${height}: ${census.why}`); return null; }
        return census.entries;
      },
      // THE ROUND CENSUS AT A HEIGHT, FOR THE VERSION IN FORCE THERE (kanban #5939, in-force-read.js): the census a round with that census
      // height is seated from - the network's depth rule, read at the version every build speaks, no floor of its own - derived as the
      // roster derives a round's and kept as every chain census is. The one census every rule reads the version in force from; the
      // chain census above (lowest version, default bond_min per output) counts bonds no round is seated from and decides no version.
      roundCensusEntriesAt: async (networkIdHex, height) => {
        const contract = inForceCensusContract({ networkId: fromHex(networkIdHex), height });
        if (!contract) return null;
        const census = await chainCensusKept('inforce', networkIdHex, height, contract);
        if (!census.ok) { console.error(`[in-force] no round census at ${height}: ${census.why}`); return null; }
        return census.entries;
      },
      // WHAT ENDED THE BONDS THAT CENSUS DROPPED (§23A.5, kanban #1054): the same census, its exclusions that name a spend. A federation record reads a guardian's spent bond from it
      censusSpendsAt: async (networkIdHex, height) => {
        const census = await chainRead(networkIdHex, height);
        return census.ok ? (census.excluded || []).filter((x) => x.spentBy) : null;
      },
      // AND EVERY OUTPUT THAT CENSUS READ, THE UNDER-THE-FLOOR ONES AMONG THEM (§23A.5, kanban #1059): what a guardian's ABANDONED row left is slashed
      censusBondsAt: async (networkIdHex, height) => {
        const census = await chainRead(networkIdHex, height);
        return census.ok ? bondsOf(census) : null;
      },
      everyMs: Number(process.env.ARENA_BALLOT_EVERY_MS || 10000),
    },
    // THE CHAIN'S TIP, for the settlement's takeover order (M3.3-19) and a lock's expiry, as the launcher gave its nodes
    chainTip: async () => Number(await call('getblockcount')),
    // A RAW TRANSACTION CHECKED, THEN BROADCAST (the owner's bond withdrawal): testmempoolaccept first - a bridge
    // in Electrum mode serves none, and its Electrum server refuses an invalid transaction itself
    chainSend: async (hex) => {
      let r = null;
      try { [r] = await call('testmempoolaccept', [[hex]]); } catch (e) { if (!/not served in Electrum mode/.test(e.message)) throw e; }
      if (r && !r.allowed) throw new Error(`the mempool refuses it: ${r['reject-reason']}`);
      return String(await call('sendrawtransaction', [hex]));
    },
    // THE LEAST THIS NODE RELAYS NOW, sat/vB (kanban #7706): its own setting, or its full mempool's; null in Electrum mode
    chainRelayFloor: async () => { try { const m = await call('getmempoolinfo'), v = Math.max(Number(m.mempoolminfee) || 0, Number(m.minrelaytxfee) || 0) ; return v > 0 ? Math.round(v * 1e8) / 1000 : null; } catch { return null; } },
    // A LIQUIDITY PROVIDER'S COIN, UNSPENT AND CONFIRMED (§23A.10: a guardian counts only coins its own chain shows)
    chainTxOut: async (txid, vout) => { const o = await call('gettxout', [txid, vout, false]); return o ? { sats: BigInt(Math.round(Number(o.value) * 1e8)), script: o.scriptPubKey.hex, confirmations: Number(o.confirmations) || 0 } : null; },
    // THE TRANSACTIONS OF A BLOCK, by id (GET /pending finds which recent block holds a publication - no txindex needed)
    chainBlockTxids: async (h) => (await call('getblock', [await call('getblockhash', [h]), 1])).tx,
    // AND WHETHER ONE WAITS IN THIS NODE'S MEMPOOL
    chainInMempool: async (txid) => { try { await call('getmempoolentry', [txid]); return true; } catch { return false; } },
    // THE NETWORK'S TRANSACTIONS ON THEIR WAY (2026-10-20: "Make sure that both show the same number of transactions at all
    // times"): this node's mempool, a transaction in it, its unconfirmed ancestors, and the last blocks' transactions - GET /pending
    // lists from them every transaction that pays the bond marker (bonds, advert updates) with the parents it waits on
    chainMempoolIds: async () => (await call('getrawmempool', [])).map(String),
    chainRawTx: async (txid) => fromHex(String(await call('getrawtransaction', [txid]))),
    // HOW DEEP A TRANSACTION IS ON THIS NODE'S CHAIN (kanban #1093 part 2: an unbacked spend is a mark 6 deep): confirmations, 0 in the mempool, null unknown (needs -txindex for a spent one)
    chainTxConfirmations: async (txid) => { try { const t = await call('getrawtransaction', [txid, true]); return t ? Number(t.confirmations || 0) : null; } catch { return null; } },
    // THE TRANSACTION THAT SPENT AN OUTPUT (kanban #1108, the reserve spend watch): the blocks from..to read whole (verbosity 2), first spender
    chainSpenderOf: async (txid, vout, from, to) => {
      for (let h = Number(from); h <= Number(to); h++) {
        const b = await call('getblock', [await call('getblockhash', [h]), 2]);
        for (const t of b.tx || []) if ((t.vin || []).some((i) => i.txid === txid && Number(i.vout) === Number(vout))) return { txid: String(t.txid), height: h, hash: String(b.hash) };   // its block's hash: the spend is held to it (kanban #1176)
      }
      return null;
    },
    chainMempoolAncestors: async (txid) => { try { return (await call('getmempoolancestors', [txid])).map(String); } catch { return []; } },
    // AND THE MINUTE AFTER A FAILED BLOCK READ (f554a896): the waiting list reads no block in it - its pass says the list is partial
    // this time - and a failed read starts it (main-process.test.js (c): this list read 12 blocks inside the minute since b7c6a3263)
    // (its block reads labelled 'pending', the request id - kanban #3541: a test's bitcoind tells them from the chain view's; a batch keeps its numbered ids)
    chainRecentBlocks: async (from, to) => {
      if (Date.now() - blocksFailedAtMs < blockRestMs) throw new Error('a block read failed less than a minute ago: read again after it');
      let v;
      try { v = await blocksOver(pendingCall, from, to, { cache: blocksKept }); } catch (e) { blocksFailedAtMs = Date.now(); throw e; }
      return v.blocks.map((b, i) => ({ height: from + i, transactions: b.transactions }));
    },
    // THE CHAIN'S TIPS NEAR THE TOP (2026-10-20, "Mining view mismatch, what is true": the seats followed our own block at 157,133
    // while the public explorer followed another miner's of the same work): the active tip, and every other tip within 12 blocks of it
    // with its work against the active one's and the height it forks from - a tie is decided by the next block, not by this node
    chainTips: async () => {
      const best = String(await call('getbestblockhash'));
      const work = async (h) => BigInt('0x' + (await call('getblockheader', [h])).chainwork);
      const bestWork = await work(best);
      const top = (await call('getblockheader', [best])).height;
      const rivals = [];
      for (const t of await call('getchaintips', [])) {
        if (t.status === 'active' || t.height < top - 12 || !['valid-fork', 'valid-headers', 'headers-only'].includes(t.status)) continue;
        const w = await work(t.hash);
        rivals.push({ hash: t.hash, height: t.height, status: t.status, forkHeight: t.height - t.branchlen, work: w === bestWork ? 'same' : w > bestWork ? 'more' : 'less' });
      }
      return { hash: best, height: top, rivals };
    },
    // THE CHAIN'S MEDIAN TIME AT A HEIGHT: a funding signal's active window, read alike by every seat
    blockTimeAt: async (h) => Number((await call('getblockheader', [await call('getblockhash', [h])])).mediantime) * 1000,
    // AND ITS OWN HEADER TIME: when a funding signal period ended, alike for every seat (kanban #1410)
    blockHeaderTimeAt: async (h) => Number((await call('getblockheader', [await call('getblockhash', [h])])).time) * 1000,
    // ONE VIEW PER WHAT IT DEPENDS ON - census height, committee_time, confirmation depth - NOT PER ROUND, AND ONE READ
    // OF IT IN FLIGHT (2026-09-30, measured on testnet4): a node holding series 3cfbe516 lists ~508 rounds that
    // all name the same census and beacon, and a view read per round id - ~100 blocks each, re-asked on every listing
    // while unread - flooded the testnet4 bitcoind from seven nodes: "Too many open files" at 07:10Z, the daemon
    // restarted, and the LNDs on it shut down. A round asked by id alone answers from the key it was read under.
    chainFor: ({ contract, roundIdBytes } = {}) => {
      const rid = roundIdBytes ? Buffer.from(roundIdBytes).toString('hex') : null;
      // A ROUND ASKED BY ID ALONE AFTER A RESTART (2026-10-02: "find a way to recover from them"): the id -> view key
      // map lives in memory, so a seat restarted inside a round's objection window answered "no chain view for that round",
      // could not say who is bonded, gathered no FINAL signature and kept none - seat 2 stayed PROVISIONALLY_FINAL on round
      // 798ebc79 while the other six signed FINAL 7 of 7. The round's own contract is in the store: its key is read from it.
      if (!contract && rid && !keyOfRound.has(rid)) {
        try {
          const row = db.prepare('SELECT contract FROM rounds WHERE round_id = ?').get(Buffer.from(rid, 'hex'));
          if (row) contract = decodeRoundContract(new Uint8Array(row.contract));
        } catch { contract = undefined; }
      }
      const key = contract ? `${contract.censusHeight}:${contract.committeeTimeMs}:${contract.censusConfirmations}` : rid && keyOfRound.get(rid);
      if (!key) return undefined;
      if (rid && contract) keyOfRound.set(rid, key);
      if (views.has(key)) {
        const had = views.get(key);
        // the one held is answered meanwhile; a fresh read replaces it once it lands
        if (had && had.shortOfBeacon && contract && !reading.has(key) && Date.now() - had.readAtMs >= VIEW_REREAD_MS)
          // and only once the beacon is on the chain at the round's depth - one header asked per tip, the beacon read once
          // the tip's median time has passed committee_time; a view is many blocks, and re-reading it on every new block
          // held 46 RPC calls open per node on the free pair (measured 2026-10-01).
          reading.set(key, (async () => {
            had.readAtMs = Date.now();
            const tip = Number(await call('getblockcount'));
            if (tip === had.tipAtRead) return;
            let seen = beacon.for({ contract });
            if (!seen) {
              const head = await call('getblockheader', [await call('getblockhash', [tip])]);
              if (!(BigInt(head.mediantime) * 1000n > BigInt(contract.committeeTimeMs))) return;
              const read = await beacon.refresh(contract);
              if (!read.ok) return;
              seen = read;
            }
            if (tip < seen.height + contract.censusConfirmations - 1) return;
            // EXTENDED, NOT READ AGAIN: the blocks after the held view's end are appended (a whole view is ~2000 blocks
            // past the census lookback; ten rounds re-reading theirs on the 10 s clock finished minutes after their entry
            // closed, measured). A first new block that does not link to the held tip - a reorganised chain - reads the
            // whole view again.
            const to = Math.min(tip, Math.max(contract.censusHeight, seen.height + contract.censusConfirmations - 1));
            const blocks = await blocksReadOn(call, had, to, { cache: blocksKept });
            if (!blocks) { views.set(key, await viewOf(contract)); return; }
            const view = { ...had, blocks };
            Object.defineProperty(view, 'shortOfBeacon', { value: tip < contract.censusHeight, enumerable: false });
            Object.defineProperty(view, 'readAtMs', { value: Date.now(), enumerable: false, writable: true });
            Object.defineProperty(view, 'tipAtRead', { value: tip, enumerable: false });
            views.set(key, view);
          })().catch(() => {}).finally(() => reading.delete(key)));
        // A COMPLETE VIEW IS TIED TO THE CHAIN IT WAS READ FROM (kanban #4147, audit #4138 q90-reorg-gossip-2): once at its beacon's depth it was
        // never read again, so a reorg past the beacon left this seat checking the new branch's beacon against the old branch's view - GET
        // /committee answered 409 "that beacon carries a hash block 36 does not have" until a restart. Once a new tip shows (asked at most every
        // VIEW_RECHECK_MS), the chain's block at the view's last height is compared with the view's: another one reads the whole view again.
        else if (had && !had.shortOfBeacon && contract && !reading.has(key) && Array.isArray(had.blocks) && had.blocks.length
          && Date.now() - (had.checkedAtMs || had.readAtMs || 0) >= VIEW_RECHECK_MS)
          reading.set(key, (async () => {
            had.checkedAtMs = Date.now();
            const tip = await sharedTip();
            if (tip === (had.tipChecked ?? had.tipAtRead)) return;
            had.tipChecked = tip;
            const lastAt = had.firstHeight + had.blocks.length - 1;
            const onChain = String(await call('getblockhash', [lastAt]));
            if (onChain === toHexMain(Buffer.from(blockHashOf(had.blocks[had.blocks.length - 1].header)).reverse())) return;
            console.log(`[chain] view ${key}: block ${lastAt} is another on the chain now (a reorganisation) - read again (kanban #4147)`);
            views.set(key, await viewOf(contract));
          })().catch(() => {}).finally(() => reading.delete(key)));
        return had;
      }
      // A READ THAT FAILED IS SAID ONCE AND TRIED AGAIN A MINUTE LATER, not on every pass (2026-10-02, the load): the
      // error was dropped, so every close and verify pass over a round whose view would not read - on all seven testnet4
      // seats, rounds from days back and today's alike - read ~2,100 blocks from bitcoind again, and the seat said only
      // "no chain view for that round".
      const failed = viewFailed.get(key);
      if (failed && Date.now() - failed.atMs < blockRestMs) return undefined;
      // kanban #5530: through the read queue - a few at a time, the round whose committee time is nearest now first
      if (contract && !reading.has(key))
        reading.set(key, viewReads.run(() => viewOf(contract), Number(contract.committeeTimeMs)).then((v) => { views.set(key, v); viewFailed.delete(key); })
          .catch((e) => {
            if (e && e.notYet) return;   // not a failed read: nothing is said, and no block read rests for it
            const why = String((e && e.message) || e);
            if (!failed || failed.why !== why) console.error(`[chain] view ${key} did not read: ${why}`);
            viewFailed.set(key, { atMs: Date.now(), why }); blocksFailedAtMs = Date.now();
          })
          .finally(() => reading.delete(key)));
      return undefined;
    },
    // THE CHAIN A §13A/§13C WINDOW IS READ ON, AND THE TIP A POSTING OR RE-RUN NAMES: one header view that follows the tip
    // (src/tip-view.js). The round's census view above stops at its beacon's depth, and answered for these too - measured
    // on testnet4, series round fbd8294e: agreed and posted by all 7, never final, never settled.
    windowChain: tipHeaderView({ call, log: (s) => console.log(s) }),
    // A round seen for the first time is read now and answered from then on.
    randomnessFor: (q) => {
      const got = beacon.for(q);
      if (!got && q && q.contract) beacon.refresh(q.contract).catch(() => {});
      return got;
    },
  });
  // THE CENSUS AT A HOSTING TEST DAY'S ANCHOR (§25B.6, kanban #3982): the first block whose median time is past the day's start less 3 h (a regtest
  // devnet's day: less D/8, as its duty anchors), read at 41 twice - without the hosting filter (the subjects: a node without standing is tested and
  // comes back) and with it (the probers: a node without standing tests nobody). Kept per day once found.
  {
    const net = process.env.ARENA_DONATION_NETWORK;
    const nid = net === 'testnet4' ? NETWORK_ID_TESTNET4 : net === 'regtest' ? NETWORK_ID_REGTEST : null;
    const anchors = new Map();
    const backMs = hostingDayMs === HOSTING_DAY_MS ? DUTY_ANCHOR_BACK_MS : hostingDayMs / 8;
    // confirmations the anchor block needs before it is taken (kanban #4577): 6, as a round's census; a regtest devnet's tip (no natural reorgs)
    const anchorDepth = net === 'regtest' ? 1 : 6;
    options.hosting = { holder: hostingHolder, dayMs: hostingDayMs, networkIdHex: nid ? toHexMain(nid) : null,
      anchorCensus: async (day) => {
        if (!nid) return { ok: false, why: 'this node names no network' };
        // A REORG MOVES THE ANCHOR (kanban #4577): the anchor was taken from the tip at 0 confirmations and kept for good, with no block hash -
        // a 1-block reorg on testnet4 left this seat on a stale anchor (an attest of tomorrow, handed at the right minute, made it read it), and
        // the honest hosting root was refused here for good. The anchor is taken only HOSTING_ANCHOR_DEPTH blocks deep now, and kept with its
        // block hash: read again when the chain no longer has that block at that height.
        let kept = anchors.get(day), h;
        if (kept && String(await call('getblockhash', [kept.h])) !== kept.hash) { anchors.delete(day); kept = undefined; }
        if (kept === undefined) {
          const tip = Number(await call('getblockcount'));
          const mtpAt = async (x) => Number((await call('getblockheader', [await call('getblockhash', [x])])).mediantime);
          h = await anchorHeight(day, { mtpAt, tip, low: Math.max(0, tip - 4 * 2016), slotMs: hostingDayMs, backMs });
          if (h === null) return { ok: false, why: `the anchor block of day ${day} is not mined yet` };
          if (tip - h + 1 < anchorDepth) return { ok: false, notYet: true, why: `the anchor block of day ${day} (${h}) is not ${anchorDepth} blocks deep yet` };
          kept = { h, hash: String(await call('getblockhash', [h])) };
          anchors.set(day, kept);
          if (anchors.size > 16) anchors.delete(anchors.keys().next().value);
        }
        h = kept.h;
        const contract = { ...chainCensusContract({ networkId: nid, height: h, bondMinSats: lowestBondMinSats }), protocolVersion: HOSTING_VERSION };
        const subjects = await chainCensusKept('hosting-subjects', toHexMain(nid), h, contract, { hold: false, hosting: false });
        if (!subjects.ok) return { ok: false, why: subjects.why };
        const probers = await chainCensusKept('hosting-probers', toHexMain(nid), h, contract, { hold: false, hosting: true });
        if (!probers.ok) return { ok: false, notYet: !!probers.notYet, why: probers.why };
        return { ok: true, anchor: h, anchorHash: kept.hash, subjects: subjects.entries, probers: probers.entries };
      } };
  }
  // THE NODE POSTS THE ROUNDS ITSELF (kanban #702, 2026-10-26: "The round runners must be an integrated part of the node. Who decides what
  // round is posted today? There is something in the spec"): the spec's day duty (duty-poster.js) on this node's own chain, census and
  // Bitcoin Core wallet - arena.conf duty_post (auto: while the wallet holds confirmed coins), duty_wallet, duty_fee_rate, duty_max_fee_rate
  {
    const { createDutyPoster } = await import('./duty-poster.js');
    const { nodeIdentity } = await import('./store.js');
    const { NETWORK_ID_TESTNET4, NETWORK_ID_REGTEST } = await import('../../arena-protocol/src/genesis-ids.js');
    const net = process.env.ARENA_DONATION_NETWORK;
    const nid = net === 'testnet4' ? NETWORK_ID_TESTNET4 : net === 'regtest' ? NETWORK_ID_REGTEST : null;
    options.duty = createDutyPoster({ call, walletCall: (name) => bitcoindRpc({ url: `${ownChain.url.replace(/(?<!\/)\/+$/, '')}/wallet/${encodeURIComponent(name)}`, cookiePath: ownChain.cookiePath }),
      networkIdHex: () => (nid ? toHexMain(nid) : null),
      // THE CENSUS AT A HEIGHT AS EVERY NODE DERIVES IT (the ballot's, the founding's), not held back by another view's failed block read
      censusEntriesAt: async (networkIdHex, height) => {
        const census = await chainRead(networkIdHex, height, { hold: false });
        if (!census.ok) throw new Error(census.why);
        return census.entries;
      },
      // A ROUND'S CENSUS, AS THE SEATS DERIVE IT: kept per its depth, floor and protocol (each changes who is in it)
      dutyCensus: (c) => chainCensusKept(`duty:${c.censusConfirmations}:${c.bondMinSats}:${c.protocolVersion}`, toHexMain(c.networkId), Number(c.censusHeight), c, { hold: false }),
      chainBlocks: (from, to) => blocksOver(call, from, to, { cache: blocksKept }), dir: `${path}.duty`, env: process.env, nodeSecret: nodeIdentity(db).secret });
  }
  // THE CENSUS KEY ON THIS NODE'S OWN CHAIN (5A.3B, kanban #972, #1041): the forward scan of "ARN" 'K' and what a run reads. Nothing runs on a network that names no first height,
  // and no template-3 bond counts there. ARENA_CENSUS_KEY_FIRST_HEIGHT is regtest's alone: a harness names its own, a live network's is the release's.
  {
    const net = process.env.ARENA_DONATION_NETWORK;
    // `off`: no census key on this regtest seat - a harness testing something else, whose reads the key's own would mix with (main-process.test.js (c))
    const keyFirst = process.env.ARENA_CENSUS_KEY_FIRST_HEIGHT;
    const here = net === 'regtest' && keyFirst === 'off' ? null : net === 'regtest' && keyFirst ? Number(keyFirst) : net ? censusKeyFirstHeight(net) : null;
    if (Number.isInteger(here)) {
      const networkId = net === 'testnet4' ? NETWORK_ID_TESTNET4 : NETWORK_ID_REGTEST;
      const { censusConfirmations } = genesisFor(net);
      const { foundingWindow } = clocksFor(net).clocks;
      // CENSUS KEY 0, REGTEST'S ALONE (kanban #1050): mainnet's stands in its genesis. A harness names one here, with this seat's founder shares, as ARENA_CENSUS_KEY_FIRST_HEIGHT names a height
      const zero = net === 'regtest' && process.env.ARENA_CENSUS_KEY_0 ? JSON.parse(readFileSync(process.env.ARENA_CENSUS_KEY_0, 'utf8')) : null;
      const censusKey0 = zero ? { publicKey: fromHex(zero.publicKey), holders: zero.holders.map(fromHex), threshold: zero.threshold } : null;
      if (zero && zero.held && !new CensusKeyStore(db).held(censusKey0.publicKey, 0)) new CensusKeyStore(db).keepHeld({ publicKey: censusKey0.publicKey, epoch: 0, runId: fromHex(zero.held.runId), record: new Uint8Array(0),
        negated: zero.held.negated, shares: new Map(zero.held.shares.map(([x, v]) => [x, BigInt(`0x${v}`)])), commitments: zero.held.commitments.map(fromHex) });
      const blockHashAt = async (height) => { try { return String(await call('getblockhash', [height])); } catch { return null; } };
      const tipHeight = async () => Number(await call('getblockcount'));
      const clocks = holdClocksOf(networkId);
      // UNDER A KIND OF ITS OWN: a census an older build kept says nothing of the keys its spent holds name. ONE WALK FOR THE KEYS AND FOR THE STARTS (`heldStarts`, kanban #6134): a
      // census kept under this kind before it carried the starts has no such field, which slash-starts.js spentHoldsOf reads as not known, never as none
      const keyCensusRead = (height) => chainCensusKept('censuskey-held', toHexMain(networkId), height, censusKeyContract({ networkId, network: net, height, censusConfirmations }),
        { hold: false, also: (view, { entries }) => { const spent = censusHoldsSpent(view, { entries, height, network: net, clocks, tweakPoint }); return { heldKeys: keysOfHolds(spent), heldStarts: spent }; } });
      const keyCensusAt = async (height) => {
        const census = await keyCensusRead(height);
        if (!census.ok) console.error(`[census-key] no census at ${height}: ${census.why}`);
        return census.ok ? census : null;
      };
      const censusEntriesAt = async (height) => { const census = await keyCensusAt(height); return census ? census.entries : null; };
      const censusBondsAt = async (height) => { const census = await keyCensusAt(height); return census ? bondsInReach(census) : null; };   // kanban #7187
      // THE STARTED BONDS OF THAT CENSUS, ALSO THOSE IT LEFT OUT FOR WHAT THEIR NODES SAY (kanban #6134, slash-starts.js startedIn): the same census, read for the bond
      const censusStartedAt = async (height) => { const census = await keyCensusAt(height); return census ? startedIn(census) : null; };
      const censusNamedAt = async (height) => { const census = await keyCensusAt(height); return census ? { ...census.heldKeys, ...census.namedKeys } : null; };
      // THE SLASHES STILL OPEN AT THAT CENSUS, BY THEIR STARTS (kanban #6134, slash-starts.js spentHoldsOf): what a seat with no row of one finds it by. Those under a census key
      // that stands alone: a stranger's start under a key of his own is none
      const censusSpentAt = async (height) => { const census = await keyCensusAt(height); return census ? spentHoldsOf(census, censusKeyScan.standing()) : null; };
      censusKeyScan = createCensusKeyScan({ store: new CensusKeyStore(db), network: net, networkId, firstHeight: here, foundingWindow, censusConfirmations, censusKey0, tipHeight, blockHashAt,
        // THE VIEWS' BLOCKS, AND THEIR MINUTE AFTER A FAILED READ (kanban #925 part 2): the scan takes a block from blocksKept or reads it into it, and reads none
        // within a minute of a failed block read, as every census read holds (blocksFailedAtMs); since regtest's scan starts at block 0 (645f4f62a) it read every
        // block a second time beside the views, and through their minute of rest (main-process.test.js (a), (c), (d))
        blockAt: async (hash) => {
          if (!blocksKept.get(hash) && Date.now() - blocksFailedAtMs < blockRestMs) throw new Error('a block read failed less than a minute ago: read again after it');
          try { return blockBytesOf(await blockOfHash(call, hash, { cache: blocksKept })); } catch (e) { blocksFailedAtMs = Date.now(); throw e; }
        }, censusEntriesAt, censusNamedAt, verify: (sg, m, k) => { try { return schnorr.verify(sg, m, k); } catch { return false; } },
        log: (l) => console.log(l) });
      const wallets = (name) => bitcoindRpc({ url: `${ownChain.url.replace(/(?<!\/)\/+$/, '')}/wallet/${encodeURIComponent(name)}`, cookiePath: ownChain.cookiePath });
      // THE CENSUS OF A KEY, AS EVIDENCE A PAGE CHECKS (kanban #1048): each read a whole census' proofs, so the last few are kept, by height and that height's block
      const evidenceKept = new Map();
      const censusEvidenceAt = async (height) => {
        const name = `${height}:${await blockHashAt(height)}:${standingKeysName(censusKeyScan.standing(), height)}`;
        if (evidenceKept.has(name)) return evidenceKept.get(name);
        const census = await keyCensusRead(height);
        if (!census.ok) return census;
        const got = censusEvidenceOf(census, await censusBlocks(networkId, height, height));
        if (got.ok) { evidenceKept.set(name, got); if (evidenceKept.size > 8) evidenceKept.delete(evidenceKept.keys().next().value); }
        return got;
      };
      options.censusKey = { scan: censusKeyScan, network: net, networkId, firstHeight: here, foundingWindow, censusConfirmations, tipHeight, blockHashAt, censusEntriesAt, censusEvidenceAt, startsIn: slashStartsIn,
        rawTxAt: async (height, txid) => fromHex(String(await call('getrawtransaction', [txid, 0, await blockHashAt(height)]))), censusBondsAt, censusStartedAt, censusSpentAt,
        // WHAT EACH INPUT OF A TRANSACTION IN THAT BLOCK SPENT, [{ value, script }] (kanban #6134): the block's own record of it, which a node keeps beside every block it has, so it
        // needs no transaction index and the spent coin may be of any age. Null for an input the node names no previous output of (Bitcoin Core before 25 names none)
        prevoutsAt: async (height, txid) => (await call('getrawtransaction', [txid, 2, await blockHashAt(height)])).vin
          .map((i) => (i.prevout ? { value: BigInt(Math.round(Number(i.prevout.value) * 1e8)), script: fromHex(String(i.prevout.scriptPubKey.hex)) } : null)),
        post: createCensusKeyPoster({ call, walletCall: wallets, env: process.env }), feeCoin: createFeeCoin({ call, walletCall: wallets, env: process.env }), everyMs: Number(process.env.ARENA_CENSUS_KEY_EVERY_MS || 10000) };
    }
  }
  // A HELD SERIES' VIEWS ARE READ AT START (TWO-GAMES-1407, measured on testnet4 2026-09-30 12:37Z): the first paying
  // POST /round after a restart was refused by every node - "this node has no chain view for that round, so it cannot
  // say who is bonded" - because the old series' bonding is read at its own census height (OLD_TESTNET4_SERIES_BOND_HEIGHT),
  // a view key nothing had asked for yet, and chainFor answers no view while a read is in flight. The deposit had landed
  // and its lock was made; the join was dropped. Both keys of each held series are asked for now, so they are read before
  // the first player's round is.
  for (const c of options.series || []) {
    options.chainFor({ contract: c });
    if (c.seriesId instanceof Uint8Array && isOldTestnet4Id(c.networkId) && isOldTestnet4Series(c.seriesId))
      options.chainFor({ contract: { ...c, censusHeight: OLD_TESTNET4_SERIES_BOND_HEIGHT } });
  }
}
// THE NODE, AND ITS GUARDIAN WHEN IT HOLDS A GUARDIAN KEY (node-start.js; §23A.2, RULED 2026-09-26 22:54 and
// 2026-09-27): nothing here is guardian config - whether this node is a guardian is the key beside its store, and the
// network, bitcoind, data, ports and public endpoint are all read off what this node already has (guardian.js).
// WSS FROM THE NODE ITSELF (spec §25.3,: "every node serving players needs a valid certificate ... Node software
// SHOULD make certificate provisioning a first-class setup step"): ARENA_TLS_CERT and ARENA_TLS_KEY, PEM files as
// tools/tls-setup.sh writes them - the node answers https and wss on its port. The files are read again every hour, so a
// renewed certificate is taken without a restart.
const tlsFiles = process.env.ARENA_TLS_CERT && process.env.ARENA_TLS_KEY ? { cert: process.env.ARENA_TLS_CERT, key: process.env.ARENA_TLS_KEY } : null;
if (tlsFiles) {
  try { options.tls = { cert: readFileSync(tlsFiles.cert), key: readFileSync(tlsFiles.key) }; }
  catch (e) { console.error(`ARENA_TLS_CERT / ARENA_TLS_KEY: ${e.message}`); process.exit(2); }
}
// THE GUARDIAN'S OWN BITCOIN CORE (kanban #635): while an installer node reads the chain through its Electrum bridge (its Bitcoin Core
// still syncing), its guardian reads that Core directly - ARENA_GUARDIAN_BITCOIND_URL / _COOKIE, else the node's own chain
const gUrl = process.env.ARENA_GUARDIAN_BITCOIND_URL || ownChain.url, gCookie = process.env.ARENA_GUARDIAN_BITCOIND_COOKIE || ownChain.cookiePath;
// V8'S KEPT PAGES GIVEN BACK (kanban #5953, memory-release.js): one memory-reducing GC when the start is over, then hourly; ARENA_MEMORY_RELEASE=0 stops it
let whoIsIn = () => null;   // set once the node runs: it waits while a paid player would feel it (kanban #6654)
const memoryRelease = process.env.ARENA_MEMORY_RELEASE === '0' ? null : createMemoryRelease({ busy: () => whoIsIn() });
if (memoryRelease) options.onStartDone = () => { memoryRelease.startDone(); };
const node = await startNode({ db, path }, options,
  { bitcoindUrl: gUrl, cookiePath: gCookie, call: gUrl ? bitcoindRpc({ url: gUrl, cookiePath: gCookie }) : null });
if (typeof node.paidPlayersInTheWay === 'function') whoIsIn = node.paidPlayersInTheWay;
// AND STOPS WITH IT: a signal closes the node, and its close() stops its guardian - never one without the other.
let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    if (stopping) return;
    stopping = true;
    if (memoryRelease) memoryRelease.close();
    await node.close().catch(() => {});
    process.exit(0);
  });
}
if (tlsFiles && node.http && typeof node.http.setSecureContext === 'function') {
  const renew = setInterval(() => {
    try { node.http.setSecureContext({ cert: readFileSync(tlsFiles.cert), key: readFileSync(tlsFiles.key) }); }
    catch (e) { console.error(`ARENA_TLS: the certificate was not read again: ${e.message}`); }
  }, 3600000);
  renew.unref();
}
console.log(`arena-node on ${tlsFiles ? 'https' : 'http'}://${host}:${node.port}  (${path})${url ? `, chain ${url}` : ''}`
  + `${ln.given ? `, lnd ${ln.rpc} (${ln.network})` : ''}`);
// AT debug, EVERY REQUEST THE SEAT ANSWERS: method, path (its query left out: a link can carry a token), status, time
if (seatLog.debugOn && node.http && typeof node.http.on === 'function') {
  const req = seatLog.tag('request');
  node.http.on('request', (rq, rs) => { const t0 = performance.now(); rs.once('finish', () => req.debug(`${rq.method} ${String(rq.url || '').split('?')[0]} -> ${rs.statusCode} in ${req.since(t0)}`)); });
}
