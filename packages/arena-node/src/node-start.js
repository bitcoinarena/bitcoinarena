// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A NODE STARTS, AND RUNS A GUARDIAN ONLY IF IT HOLDS A GUARDIAN KEY (spec §23A.2, one node is one guardian; the owner
// 2026-09-27: "a launcher-started node runs a guardian only when it is one of the four testnet nodes that already hold
// a guardian key ... Starting a node is not enough. Holding that node's guardian key is the test").
//
// The key is what a completed key ceremony leaves beside the node's store: <store>.guardian/private.json (this
// guardian's own keys) and <store>.guardian/consensus.json (the federation it guards). Both there and both parse: the
// node starts its guardian (guardian.js, everything derived) and serves with it; its GET /guardian then says so. Either
// missing: no guardian is started and no directory is made - the node answers {guardian: false}. main.js and the
// launcher start every node through here, so whether a node is a guardian is decided by the node, never by a launcher.
//: with ARENA_FOUNDING=1 a node without the files starts its guardian in setup mode, so it can be drawn; and a
// guardian seated first in a successor runs a second one, the guardian-next (guardiansToStart below).
import { readFileSync, existsSync, renameSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { toHex } from '../../arena-protocol/src/hash.js';
import { join } from 'node:path';
import { serve } from './server.js';
import { startGuardian, guardianPorts, cookieFingerprint } from './guardian.js';
import { serviceSettings } from './service-settings.js';
import { nodeIdentity } from './store.js';

/** Whether the node on this store holds a guardian key: both ceremony files beside it, both parsing (`dir` '.guardian-next' for the second). */
export function holdsGuardianKey(storePath, dir = '.guardian') {
  if (!storePath || storePath === ':memory:') return false;
  const at = `${storePath}${dir}`;
  try {
    JSON.parse(readFileSync(join(at, 'private.json'), 'utf8'));
    JSON.parse(readFileSync(join(at, 'consensus.json'), 'utf8'));
    return true;
  } catch { return false; }
}

/**
 * WHAT A FINISHED KEY GENERATION LEAVES IN A GUARDIAN'S DIRECTORY (kanban #1177): any one of these files there and the guardian guards (or
 * guarded) a federation - its directory is never set aside for a fresh setup, whatever its setup API answers or fails to answer.
 */
export const CEREMONY_FILES = Object.freeze(['private.json', 'consensus.json', 'client.json', 'invite-code']);
export const holdsCeremonyFiles = (dir) => !!dir && CEREMONY_FILES.some((f) => existsSync(join(dir, f)));

/**
 * WHICH GUARDIANS A NODE STARTS, from its store and its environment:
 *
 *   own    its ceremony files held: the guardian, as always. None held and ARENA_FOUNDING=1: the guardian in SETUP MODE (fedimintd on
 *          an empty <store>.guardian/, same ports, binary and endpoint) - the node can then be drawn in a founding and take part
 *          through the setup API (founding-seat.js). Once its DKG is done the same fedimintd runs the federation and the files are
 *          there, so the node serves it at once, and starts it as a keyed guardian from the next start on. Neither: no guardian
 *          and no directory, as before.
 *   next   the guardian-next (<store>.guardian-next/, ports +5000..+8000, /guardian-next): only beside a keyed own guardian, and
 *          only when its own ceremony files are held (a founded successor runs on every start) or ARENA_FOUNDING=1 and
 *          ARENA_FOUNDING_NEXT=1 (the operator of a guardian seated first in its federation's successor sets it; it waits in setup).
 */
export function guardiansToStart(storePath, env = process.env) {
  const keyed = holdsGuardianKey(storePath);
  const founding = env.ARENA_FOUNDING === '1' && !!storePath && storePath !== ':memory:';
  const own = keyed ? 'keyed' : founding ? 'setup' : null;
  const nextKeyed = keyed && holdsGuardianKey(storePath, '.guardian-next');
  const next = nextKeyed ? 'keyed' : keyed && founding && env.ARENA_FOUNDING_NEXT === '1' ? 'setup' : null;
  return { own, next };
}

/**
 * Start one node on its store: its guardian first when it holds a key (or in setup mode, guardiansToStart), its guardian-next when
 * it runs one, then the node, served with them. `store` is `{ db, path }`; `options` are serve()'s; `chain` is what the guardian
 * reads the chain with - `{ bitcoindUrl, cookiePath, call, env, tailscale, log }`, the node's own settings. The returned node's
 * close() stops all of them.
 */
export async function startNode({ db, path }, options = {}, chain = {}) {
  const none = { running: false, stop: async () => {} };
  let guardian = none, next = none;
  let plan = guardiansToStart(path, chain.env || process.env);
  // the node's key names its guardians' P2P port, the one every node carries to it (p2p-tunnel.js, kanban #562)
  let nodeKey = null; try { nodeKey = nodeIdentity(db).pubkey; } catch { nodeKey = null; }
  // a guardian waiting in setup is kept across a restart of its node (guardian.js pidfileUnits, kanban #495): its local params live in its memory
  const start = (slot) => startGuardian({ nodePort: options.port, host: options.host || '127.0.0.1', storePath: path, slot, nodeKey,
    keep: (slot === 'next' ? plan.next : plan.own) === 'setup',
    bitcoindUrl: chain.bitcoindUrl, cookiePath: chain.cookiePath, call: chain.call,
    ...(chain.env ? { env: chain.env } : {}), ...(chain.tailscale !== undefined ? { tailscale: chain.tailscale } : {}),
    ...(chain.log ? { log: chain.log } : {}), ...(chain.chainWaitMs ? { chainWaitMs: chain.chainWaitMs } : {}) });
  // STARTED WITH THE NODE UNLESS THE OWNER TURNED IT OFF (kanban #563: the owner page's "at boot" switch, kept in the node's store)
  const settings = serviceSettings(db);
  // WANTED UNLESS THE OWNER STOPPED IT (kanban #2336): a keyed guardian whose start met a bitcoind that did not answer for its minute of
  // tries (a reboot: Core still loading its block index; a Core restart while fedimintd exited) was left `running: false`, and nothing
  // ever asked again - the node served on without its guardian until restarted by hand. A wanted slot that does not run is started
  // again by exitWatch below; only the owner's stop (or the "at boot" switch off) clears it.
  // kanban #3814: and not while the owner's Stop stands - it is kept in the store (service-settings.js), so a seat restart (an auto
  // update, a crash, "restart node") no longer starts a guardian the owner stopped; only the owner's Start clears it.
  const wanted = { guardian: !!plan.own && settings.atBoot('guardian') && !settings.stoppedByOwner('guardian'), next: !!plan.next && settings.atBoot('guardian-next') };
  if (wanted.guardian) guardian = await start('guardian');
  // THE GUARDIAN-NEXT BY ITS OWN WANT (kanban #4100): it was started only beside a running own guardian, so the owner's kept Stop of the OLD
  // federation's guardian (#3814) took the successor's guardian-next down for good at the next restart. It still waits for a wanted own
  // guardian (started first); when the own one is not wanted (stopped by its owner, or none), the next starts on its own
  const nextMayRun = () => guardian.running || !wanted.guardian;
  if (plan.next && nextMayRun() && settings.atBoot('guardian-next')) {
    try { next = await start('next'); } catch (e) { await guardian.stop(); throw e; }
  }
  // ONE MOVE AT A TIME PER SLOT (kanban #1580, state audit 2026-11-12): a slot's handle was read before `await start(...)` (startGuardian
  // waits on bitcoind, up to a minute) and written after it, so two owner Starts at once both saw "not running" and both spawned fedimintd
  // on the one data dir (the first ran on untracked - no Stop and no close ever ended it), and a Stop during a Start answered ok and the
  // Start then set the guardian running. Every move of a slot's handle - the owner's start / stop / retire / freshSetup, the cookie and
  // exit watches, the node's close - now runs on that slot's own promise chain: a second Start finds the first one's guardian running,
  // a Stop waits for the Start before it and stops what it started. Once the node is closed nothing starts a guardian again.
  const chains = { guardian: Promise.resolve(), next: Promise.resolve() };
  const serial = (slot, fn) => { const r = chains[slot].then(fn, fn); chains[slot] = r.catch(() => {}); return r; };
  let closed = false;
  const stopBoth = async () => {
    try { await serial('next', async () => { const g = next; next = none; await g.stop(); }); }
    finally { await serial('guardian', async () => { const g = guardian; guardian = none; await g.stop(); }); }
  };
  const as = (g, setup) => ({ apiPort: g.apiPort, p2pPort: g.p2pPort, endpoint: g.endpoint, dataDir: g.dataDir, ...(setup ? { setup: true } : {}) });
  let node, control = null;
  try {
    node = await serve(db, {
      // kanban #1485 + #1742: the slowest lock measured at the seats (2.7 s); the door keeps 1.5x of it, so a live node refuses a head-to-head handout under
      // 4.05 s before the close - above the page's own 4 s floor, so it stands alone for a page whose clock runs slow (serve() defaults to 0 for the fixtures' 1.5 s windows)
      h2hHandoutLeadMs: 2700,
      ...options,
      ...(guardian.running ? { guardian: as(guardian, plan.own === 'setup') } : plan.own ? { guardian: { ...as({ apiPort: guardianPorts(options.port).api, p2pPort: guardianPorts(options.port).p2p }, plan.own === 'setup'), stopped: true } } : {}),
      ...(next.running ? { guardianNext: as(next, plan.next === 'setup') } : {}),
      // THE GUARDIAN STARTED AND STOPPED FROM THE OWNER PAGE (kanban #563): the node runs it, so the node starts and stops it - a node
      // without a guardian key and no setup to wait in has none to start
      guardianControl: control = {
        has: () => !!plan.own,
        running: () => !!guardian.running,
        stop: () => serial('guardian', async () => { wanted.guardian = false; settings.setStoppedByOwner('guardian', true); if (!guardian.running) return { ok: true }; await (guardian.halt || guardian.stop)(); guardian = none; return { ok: true }; }),
        start: () => serial('guardian', async () => {
          if (!plan.own) return { ok: false, why: 'this node holds no guardian key and waits in no setup: it runs no guardian' };
          if (closed) return { ok: false, why: 'the node is closed' };
          wanted.guardian = true; settings.setStoppedByOwner('guardian', false);   // kanban #3814: the owner's Start clears the kept Stop
          if (guardian.running) return { ok: true };
          guardian = await start('guardian');
          return guardian.running ? { ok: true } : { ok: false, why: guardian.why || 'the guardian did not start' };
        }),
        // A SETUP FROM A FOUNDING THAT WENT VOID, STARTED AGAIN (kanban #495, measured 2026-10-21: node 6's guardian had taken its local
        // params in the voided founding e8741283 and refused the next founding's - "Local parameters have already been set" - so its
        // code never came): only a guardian in setup mode (no federation key yet: nothing is lost), stopped, its setup database set
        // aside beside it (database.void-<time>, kept), and started again in a fresh setup. The founding asks it once (founding.js).
        retire: () => serial('guardian', async () => {
          const dir = guardian.dataDir || `${path}.guardian`;
          if (!existsSync(dir)) return { ok: false, why: 'this node holds no guardian directory' };
          if (guardian.running) await (guardian.halt || guardian.stop)();
          guardian = none;
          const kept = `${dir}.retired-${new Date().toISOString().replace(/[:.]/g, '-')}`;
          renameSync(dir, kept);
          plan = guardiansToStart(path, chain.env || process.env);
          if (plan.own !== 'setup') return { ok: true, kept, setup: false, why: 'the guardian was set aside; this node waits in no setup (ARENA_FOUNDING is not 1)' };
          if (closed) return { ok: false, kept, why: 'the node is closed' };
          // kanban #4098: the owner's kept Stop (#3814) holds here too - the old guardian is set aside, no setup guardian is started over it
          if (settings.stoppedByOwner('guardian')) return { ok: true, kept, setup: false, why: 'the guardian was set aside; its owner stopped it, so no setup guardian is started (the owner\'s Start does)' };
          guardian = await start('guardian');
          return guardian.running ? { ok: true, kept, setup: true } : { ok: false, kept, why: guardian.why || 'the guardian in setup did not start' };
        }),
        // ITS GUARDIAN'S DIRECTORY, also while it does not run (kanban #2336: server.js arms the retire check from it, not only from a running guardian)
        dir: () => guardian.dataDir || `${path}.guardian`,
        // WHAT THE NODE ITSELF KNOWS OF ITS GUARDIAN (kanban #1177, founding-seat.js GUARDIAN): its ceremony files held, and whether its process runs
        local: async () => {
          const dir = guardian.dataDir || `${path}.guardian`;
          let alive = false;
          if (guardian.running) { try { alive = typeof guardian.alive === 'function' ? !!(await guardian.alive()) : null; } catch { alive = null; } }
          return { keyed: holdsGuardianKey(path) || holdsCeremonyFiles(dir), alive };
        },
        freshSetup: () => serial('guardian', async () => {
          // READ AGAIN AT THE MOMENT IT WOULD MOVE ANYTHING (kanban #1177): a node that started in setup and finished its DKG in this process still
          // had plan.own === 'setup' from its start; its guardian's database was set aside on a founding's misreading. The key files decide, now.
          const dir = guardian.dataDir || `${path}.guardian`;
          const now = guardiansToStart(path, chain.env || process.env);
          if (now.own === 'keyed' || holdsCeremonyFiles(dir)) return { ok: false, why: 'this guardian holds a federation\'s key files: its setup is never started again' };
          if (plan.own !== 'setup' || now.own !== 'setup') return { ok: false, why: 'only a guardian waiting in setup starts its setup again' };
          // kanban #4098 (state audit): the owner's kept Stop (#3814) holds against a founding too - a guardian its owner stopped is not
          // started in a fresh setup (the node then takes no part in the founding), nothing is moved; only the owner's Start clears it
          if (settings.stoppedByOwner('guardian')) return { ok: false, stoppedByOwner: true, why: 'its owner stopped this guardian: no fresh setup is started until the owner starts it again' };
          // also a guardian that already exited (kanban #495, 2026-10-22: after a key generation's checksum failure the guardians stopped)
          if (guardian.running) await (guardian.halt || guardian.stop)();
          guardian = none;   // a kept guardian really stops here (its stop leaves it running)
          const db = join(dir, 'database');
          let kept = null;
          if (existsSync(db)) { kept = `${db}.void-${new Date().toISOString().replace(/[:.]/g, '-')}`; renameSync(db, kept); }
          if (closed) return { ok: false, why: 'the node is closed', kept };
          guardian = await start('guardian');
          return guardian.running ? { ok: true, kept } : { ok: false, why: guardian.why || 'the guardian did not start again', kept };
        }),
      },
      serviceSettings: settings });
  } catch (e) { await stopBoth(); throw e; }
  // A RETIRED FEDERATION'S GUARDIAN SET ASIDE (kanban #577, federation-retire.js): once its record stands CLOSED with no successor, the
  // guardian's directory - its federation key - is kept beside the store (<store>.guardian.retired-<time>), and the node starts a guardian
  // in setup on an empty directory, so the next founding can draw it

  // A NEW BITCOIND COOKIE RESTARTS THE GUARDIANS (kanban #577, guardian.js cookieFingerprint): fedimintd read the old secret once and would
  // run without bitcoin RPC until restarted by hand; every 30 s the cookie's fingerprint is compared with the one each guardian started with
  const cookieWatch = chain.cookiePath ? setInterval(async () => {
    const now = cookieFingerprint(chain.cookiePath);
    if (!now) return;
    for (const slot of ['guardian', 'next']) await serial(slot, async () => {
      const g = slot === 'guardian' ? guardian : next;
      if (closed || !g.running || !g.cookieSha || g.cookieSha === now) return;
      try {
        await (g.halt || g.stop)();
        if (slot === 'guardian') guardian = none; else next = none;
        const fresh = await start(slot);
        if (slot === 'guardian') guardian = fresh.running ? fresh : none; else next = fresh.running ? fresh : none;
        (chain.log || console.log)(`[guardian] bitcoind wrote a new cookie: the ${slot === 'guardian' ? 'guardian' : 'guardian-next'} was started again with it${fresh.running ? '' : ` - and did not start: ${fresh.why}`}`);
      } catch (e) { (chain.log || console.log)(`[guardian] the ${slot} could not be started again on the new cookie: ${e.message}`); }
    });
  }, Number((chain.env || process.env).ARENA_COOKIE_WATCH_MS || 30000)) : null;
  if (cookieWatch && cookieWatch.unref) cookieWatch.unref();
  // A GUARDIAN THAT EXITED IS STARTED AGAIN (kanban #577, measured 10-29 on the seven installed inst577 nodes, 2026.1.9.11): fedimintd exits
  // by itself on "Consensus session timed out" (e2f42eea, session 892, 10-28 07:09Z) and nothing started it again - all ten guardians of the
  // federation stayed down for 17 h and every seat observed its halt. Every 30 s a guardian the node runs whose process is gone is started
  // again, at most once a minute per slot. And a WANTED guardian that does not run at all (kanban #2336: its start, at boot or here, gave
  // up on a bitcoind that did not answer) is started again the same way, until it runs or its owner stops it; the guardian-next once
  // the own guardian runs.
  const startedAgainAt = { guardian: 0, next: 0 };
  const starting = { guardian: false, next: false };
  const exitWatch = setInterval(async () => {
    for (const slot of ['guardian', 'next']) await serial(slot, async () => {
      const g = slot === 'guardian' ? guardian : next;
      if (closed || starting[slot] || Date.now() - startedAgainAt[slot] < (chain.restartAfterMs || 60000)) return;
      if (g.running) {
        if (typeof g.alive !== 'function') return;
        let up = true; try { up = await g.alive(); } catch { up = true; }
        if (up) return;
      } else if (!wanted[slot] || !(slot === 'guardian' ? plan.own : plan.next && nextMayRun())) return;   // kanban #4100
      startedAgainAt[slot] = Date.now();
      starting[slot] = true;
      try {
        const fresh = await start(slot);
        if (closed || (slot === 'guardian' ? guardian : next) !== g || (!g.running && (!wanted[slot] || !(slot === 'guardian' ? plan.own : plan.next)))) { if (fresh.running) await (fresh.halt || fresh.stop)(); return; }   // stopped or replaced meanwhile
        if (slot === 'guardian') guardian = fresh.running ? fresh : none; else next = fresh.running ? fresh : none;
        (chain.log || console.log)(`[guardian] the ${slot === 'guardian' ? 'guardian' : 'guardian-next'} ${g.running ? 'had exited' : 'was not running'}: started again${fresh.running ? '' : ` - and did not start: ${fresh.why}`}`);
      } catch (e) { (chain.log || console.log)(`[guardian] the ${slot} could not be started again after it exited: ${e.message}`); } finally { starting[slot] = false; }
    });
  }, Number((chain.env || process.env).ARENA_GUARDIAN_EXIT_WATCH_MS || 30000));
  if (exitWatch.unref) exitWatch.unref();
  // ITS GUARDIAN'S CONTROLS, for a launcher or a test to call as the node does (kanban #1177)
  node.guardianControl = control;
  const closeNode = node.close;
  node.close = async () => { closed = true; if (cookieWatch) clearInterval(cookieWatch); clearInterval(exitWatch); try { await closeNode(); } finally { await stopBoth(); } };
  node.guardianRunning = guardian.running;
  node.guardianSetup = guardian.running && plan.own === 'setup';
  node.guardianNextRunning = next.running;
  // what runs beside the node, for a launcher or a rehearsal to name: { pid, apiPort, dataDir, endpoint, setup } of each
  const seen = (g, setup) => (g.running ? { pid: g.pid || null, apiPort: g.apiPort, dataDir: g.dataDir, endpoint: g.endpoint, setup: !!setup, ...(g.unit ? { unit: g.unit } : {}) } : null);
  node.guardians = { own: seen(guardian, plan.own === 'setup'), next: seen(next, plan.next === 'setup') };
  return node;
}

// ---- THE NODE'S LND, READ FROM ITS ENVIRONMENT (moved here from lnd-port.js and lnd-settings.js, the Lightning-hold cut, the owner
// 2026-10-03: those two files are gone; main.js and tools/round-2of2.mjs read the node's Lightning settings from here) ----

// A READ-ONLY WINDOW ONTO A REAL LIGHTNING NODE: IT DECODES AN INVOICE, AND NOTHING ELSE.
//
// This file used to be the port a signer node's custody drove - issue a hold invoice on the hash an
// entry named, look it up, settle it with a preimage, cancel it - and its own header said what that was:
// "SINGLE-NODE CUSTODY, NOT §23.5. One `lncli`, one macaroon, one operator who could run every one of
// these commands by hand." That custody is the withdrawn Lightning custody, and it does not exist (§23.6, RULED 2026-09-22
// 22:59): the custody field has one value, FEDERATION. Issuing, looking up, settling, cancelling and
// paying are gone with it, and so is the table mapping lnd's invoice states onto 23.2's.
//
// WHAT IS LEFT, AND NEITHER IS CUSTODY:
//
//   decode    `/federation-invoice` must say which hash and amount the federation's LNv2 invoice carries
//             before a player commits to them, read off the invoice rather than the federation's word.
//             `decodepayreq` is local and read-only.
//   invoice   an ORDINARY invoice (`addinvoice`, no hold), which the donation recipients a launcher binds
//             mint to be paid a §22A donation. No stake is in it; money arrives and stays. This was cut with
//             the rest at first and restored: the caller is a tool, not `src/`, and only `src/` was checked.

/**
 * @param {object} o
 * @param {string} o.lncli    path to the lncli binary
 * @param {string[]} o.args   the flags that name ONE node: --lnddir, --rpcserver, --network
 * @param {number} o.timeoutMs
 */
export function lndPort({ lncli, args = [], timeoutMs = 60000, expirySeconds = 3600, run = null }) {
  const call = run || ((argv) => new Promise((resolve, reject) => {
    execFile(lncli, [...args, ...argv], { timeout: timeoutMs, maxBuffer: 8 << 20 },
      (err, stdout, stderr) => {
        if (err) reject(new Error(`lncli ${argv[0]} refused: ${(stderr || err.message).trim()}`));
        else resolve(stdout);
      });
  }));
  const json = async (argv) => {
    const out = await call(argv);
    try { return JSON.parse(out); } catch { throw new Error(`lncli ${argv[0]} did not answer JSON: ${out.slice(0, 200)}`); }
  };

  return {
    // AN ORDINARY INVOICE FOR A DONATION RECIPIENT (§22A), described by the LNURL metadata's hash.
    async invoice({ amountMsat, descriptionHash, expirySeconds: expiry = expirySeconds }) {
      const made = await json(['addinvoice', '--amt_msat', String(amountMsat),
        '--description_hash', toHex(descriptionHash), '--expiry', String(expiry)]);
      return { request: made.payment_request, paymentHash: Buffer.from(String(made.r_hash), 'hex') };
    },

    // READ AN INVOICE THIS NODE DID NOT MAKE: a federation round's invoice comes from the federation
    // (invoice first, 2026-09-11), and the node has to say which hash and amount it carries
    // before a player commits to them.
    async decode({ request }) {
      const d = await json(['decodepayreq', String(request)]);
      return { paymentHash: Buffer.from(d.payment_hash, 'hex'), amountMsat: BigInt(d.num_msat || 0) };
    },
  };
}

// WHERE A LAUNCHER LEARNS ITS LIGHTNING NODE, AND THE ONE PLACE IT IS PARSED.
//
// Four settings, all or none:
//
//     ARENA_LNCLI         the lncli binary
//     ARENA_LND_DIR       the lnd's own directory (its admin macaroon is found there)
//     ARENA_LND_RPC       its gRPC address, e.g. 127.0.0.1:10009
//     ARENA_LND_NETWORK   testnet4 or regtest - never mainnet here
//
// And one more, on its own:
//
//     ARENA_LND_GATEWAYS  the operator's deposit gateways, `lnddir@rpc` separated by commas
//
// §23.6 wants at least two gateways on any paying round, and `gatewaysAreIndependent` counts what the
// operator's own nodes reported - it cannot count a node nobody named. Measured on the Daily: with the
// gate live and no way to name a second node, the regtest preflight fell back to the one lnd it holds
// stakes on and EVERY paying round was refused, "1 of 1 gateways can actually receive; the round needs 2",
// two a minute, for as long as the keeper tried. Unset, that is still what happens - naming none is not a
// way to be waved through, it is a round that does not open.
//
// Measured before any launcher read them (tools/custody-restart-lnd.mjs): a
// custodian killed inside a settle and restarted as src/main.js left the stake
// ACTING whatever lnd said, because no launch path handed a daemon its
// Lightning node. Every launcher reads them through this, so a second one
// cannot quietly accept half a node or a network the first refuses.
//
// WHAT THIS LIGHTNING NODE IS FOR NOW: READING AN INVOICE, AND NOTHING ELSE (§23.6, RULED 2026-09-22
// 22:59). `/federation-invoice` decodes the federation's LNv2 invoice with it. It holds no stake: the
// hold invoice, the preflight that asked whether this lnd could receive a round's stakes, the gateways
// that preflight counted and the block pace that sized an HTLC were all the withdrawn Lightning custody's, and are gone.

// The networks a round may run on here. The lnd is checked against them because an invoice read off
// the wrong network would name an amount on a chain the round is not on.
const PLAYABLE = ['testnet4', 'regtest'];

export const LND_SETTINGS = ['ARENA_LNCLI', 'ARENA_LND_DIR', 'ARENA_LND_RPC', 'ARENA_LND_NETWORK'];

/**
 * @returns {{ ok: true, given: false } | { ok: true, given: true, lightning, rpc, network } |
 *   { ok: false, why: string }}
 */
export function lightningFromEnv(env) {
  const lnd = Object.fromEntries(LND_SETTINGS.map((k) => [k, env[k] || '']));
  const given = LND_SETTINGS.filter((k) => lnd[k]);
  if (!given.length) return { ok: true, given: false };
  if (given.length !== LND_SETTINGS.length)
    return { ok: false, why: 'ARENA_LNCLI, ARENA_LND_DIR, ARENA_LND_RPC and ARENA_LND_NETWORK go together: '
      + `set all four, or none (missing: ${LND_SETTINGS.filter((k) => !lnd[k]).join(', ')})` };
  if (!PLAYABLE.includes(lnd.ARENA_LND_NETWORK))
    return { ok: false, why: `${lnd.ARENA_LND_NETWORK} is not a network a round may run on here `
      + `(${PLAYABLE.join(', ')})` };
  return {
    ok: true, given: true, rpc: lnd.ARENA_LND_RPC, network: lnd.ARENA_LND_NETWORK,
    lightning: lndPort({ lncli: lnd.ARENA_LNCLI, args: [`--lnddir=${lnd.ARENA_LND_DIR}`,
      `--rpcserver=${lnd.ARENA_LND_RPC}`, `--network=${lnd.ARENA_LND_NETWORK}`] }),
  };
}
