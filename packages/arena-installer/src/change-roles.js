// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN INSTALLED NODE CHANGES ITS ROLES FROM ITS OWNER PAGE (kanban #563, 2026-10-21: "configure every role and service one by one
// ... on installed nodes too"): an advertisement update of its bond paid from the node's own wallet - the one the wizard funded - the
// advertisement rebuilt from the node's state as the bond and the custody agent build it (its endpoint, payout key, guardian endpoint,
// guardian seats and emergency key kept), with the roles asked and a new timestamp. Before this, POST /owner/roles answered 501 on every
// installed node ("changes its roles with the installer ... until its wallet is wired here").
//
// The advertisement's roles are game, verify, settlement and relay; the installer's state names game / verify as one role ('verify').
// Custody is not switched here: it needs Lightning, a gateway and a guardian set up (or handed over), not an advertisement alone - the
// installer's custody step adds it, and a guardian leaves with LEAVE. Answers { ok, plan } / { ok, plan, update } or { ok: false, why }.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { schnorr } from '@noble/curves/secp256k1.js';
import { walletOf, payoutKeyOf, coinsOf, broadcast, txSeen } from './wallet.js';
import { onchainAction, resumeOpen } from './onchain-action.js';
import { advertFor, advertRoles, buildAdvertUpdate, EMERGENCY_IN_ADVERT, NEXTBLOCK_GAME_ID, MARKER_SATS, ADVERT_RESERVE_SATS, advertiseUpToOf } from './bond.js';
import { emergencyOf } from './seed.js';
import { nodeState, guardianSetupOf } from './state.js';
import { setInConf } from '../../arena-node/src/arena-conf.js';
import { fromHex, toHex, sha256 } from '../../arena-protocol/src/hash.js';
import { SUPPORTED_PROTOCOL_VERSIONS, advertisedVersions } from '../../arena-protocol/src/constants.js';

export const ADVERT_ROLES = Object.freeze(['game', 'verify', 'settlement', 'relay', 'audit']);

/** The installer's roles for the advertisement roles asked: game or verify is its one 'verify'; custody and liquidity as they were. */
export function stateRolesFor(asked, had) {
  const want = new Set(asked);
  const out = [];
  if (want.has('game') || want.has('verify')) out.push('verify');
  if (want.has('settlement')) out.push('settlement');
  if (want.has('relay')) out.push('relay');
  if (want.has('audit')) out.push('audit');
  for (const keep of ['custody', 'liquidity']) if ((had || []).includes(keep)) out.push(keep);
  return out;
}

/** How long a sent roles update is said as pending while the census does not carry it: past this it was dropped or overtaken (kanban #4043). */
export const ROLES_PENDING_MS = 24 * 3600 * 1000;
const sameRoles = (a, b) => JSON.stringify([...new Set(a || [])].sort()) === JSON.stringify([...new Set(b || [])].sort());

/**
 * A ROLES UPDATE SENT THAT THE CENSUS DOES NOT CARRY YET (kanban #4043): state.rolesUpdate while `advertised` (this node's census row,
 * { roles, custody }) names other roles than it asked, and not older than ROLES_PENDING_MS. { txid, after, atMs } or null.
 */
export function rolesPendingOf(s, advertised, nowMs = Date.now()) {
  const u = s && s.rolesUpdate;
  if (!u || !u.txid || !u.after || !Array.isArray(u.after.roles)) return null;
  if (advertised && sameRoles(advertised.roles, u.after.roles)) return null;
  if (!(Number(u.atMs) > nowMs - ROLES_PENDING_MS)) return null;
  return { txid: u.txid, after: { roles: [...u.after.roles].sort(), custody: !!u.after.custody }, atMs: Number(u.atMs) };
}

// `advertised`: this node's row of the census ({ roles, custody }, the seat's ownAdvertNow) - what it has (kanban #4043). The change is
// planned against it, or against an update sent and not yet carried; state.json's roles only when the seat reads no census row
export async function changeRolesOnNode({ home, release, roles, custody, post = false, chainKit = { coinsOf, broadcast, seen: txSeen }, state = null, guardianOf = null, nowMs = Date.now(), advertised = null }) {
  const st = state || nodeState(home);
  await resumeOpen(st, { chainKit });   // an action of the wallet sent before and not recorded: finished first (kanban #1165)
  const s = st.read();
  const asked = [...new Set((roles || []).map(String))];
  const bad = asked.filter((r) => !ADVERT_ROLES.includes(r));
  if (bad.length) return { ok: false, why: `${bad.join(', ')}: not a role an advertisement names (${ADVERT_ROLES.join(', ')})` };
  const had = s.roles || [];
  const custodyNow = had.includes('custody');
  if (custody !== undefined && !!custody !== custodyNow) {
    return { ok: false, why: custodyNow ? 'custody is left with LEAVE on this page: the guardian hands its seat over first' : 'custody needs Lightning, a gateway and a guardian: add it with the installer\'s custody step' };
  }
  if (!s.bond || !s.bond.txid) return { ok: false, why: 'this node has no bond whose advertisement could be updated: post its bond first' };
  const next = stateRolesFor(asked, had);
  const pending = rolesPendingOf(s, advertised, nowMs);
  const before = { roles: pending ? pending.after.roles : advertised && Array.isArray(advertised.roles) ? [...new Set(advertised.roles)].sort() : advertRoles(had).sort(), custody: custodyNow };
  const after = { roles: advertRoles(next).sort(), custody: custodyNow };
  // relay alone (always named, 2026-10-26) serves no round: a node needs another role or custody
  if (!after.roles.filter((r) => r !== 'relay').length && !custodyNow) return { ok: false, why: 'a node with no role at all serves nothing: keep at least one' };
  if (JSON.stringify(before.roles) === JSON.stringify(after.roles)) {
    if (pending) return { ok: false, why: `that change is sent already (${pending.txid.slice(0, 16)}…): the census carries it about 6 blocks after it is mined`, pending };
    // the census is what the node has: state.json saying otherwise (an update that never counted) is set back to it, so the next games or
    // address update does not advertise roles the owner never sees
    if (post && advertised && !sameRoles(advertRoles(had), after.roles)) confRolesOf(st, st.save({ roles: next }).roles);
    return { ok: false, why: 'those are the roles this node already advertises' };
  }
  const planOf = (s2, u) => ({ before, after, bond: `${s2.bond.txid}:${s2.bond.vout || 0}`, feeSats: String(u.fees.funding + u.fees.update), countsAfter: 6 });
  if (!post) {
    const built = await advertUpdateOf({ st, s, release, roles: next, guardianOf, nowMs, chainKit });
    return built.ok ? { ok: true, plan: planOf(s, built.update) } : built;
  }
  // AN ON-CHAIN ACTION (kanban #1165, onchain-action.js): built on the state and coins as they are once any open action is through, written
  // before it is sent; the roles recorded with it when it is
  // the key names what it changes from too, and a done one answers again only within ROLES_PENDING_MS (kanban #4043): the same change asked
  // once more after an update the census never carried is sent again, not answered with the old txid while nothing changes
  const r = await onchainAction({ state: st, kind: 'roles', key: JSON.stringify(advertised ? { before, after } : after), sameWithinMs: advertised ? ROLES_PENDING_MS : 0, nowMs: () => nowMs, chainKit,
    build: async (s2) => {
      if (!s2.bond || s2.bond.txid !== s.bond.txid) return { ok: false, why: 'the bond changed meanwhile: ask again' };
      const built = await advertUpdateOf({ st, s: s2, release, roles: next, guardianOf, nowMs, chainKit });
      if (!built.ok) return built;
      const u = built.update;
      // the owner's own choice of the audit role stands from now on: no later update adds it again (auditGrantDue)
      return { ok: true, tip: built.tip, txs: [{ name: 'funding', hex: u.funding.hex }, { name: 'update', hex: u.update.hex }],
        ops: [{ op: 'set', key: 'roles', value: next }, { op: 'set', key: 'auditGranted', value: true }, { op: 'set', key: 'rolesUpdate', value: { txid: u.update.txid, advertId: u.advertId, before, after, atMs: nowMs } },
          ...(s2.reach && s2.reach.url ? [{ op: 'set', key: 'advertEndpoint', value: s2.reach.url }] : [])],   // kanban #3565: the address it names too
        result: { plan: planOf(s2, u), txid: u.update.txid } };
    } });
  if (!r.ok) return r;
  confRolesOf(st, st.read().roles);
  return { ok: true, plan: r.result.plan, update: { txid: r.result.txid } };
}

/**
 * ARENA.CONF NAMES THE ROLES STATE.JSON NOW HAS (kanban #5407): a roles change from the owner page recorded the new roles in state.json and
 * the advertisement only, and `bitcoinarena status` (node-services.js, from arena.conf's roles key) kept showing the install-time roles.
 * Only the roles key is set, every other key and comment of the file as it is; a node with no arena.conf is left alone.
 */
function confRolesOf(st, roles) {
  if (!Array.isArray(roles) || !st.exists || !st.exists('arena.conf')) return;
  const text = readFileSync(st.path('arena.conf'), 'utf8');
  const next = setInConf(text, 'roles', roles.join(','));
  if (next !== text) st.writeSecret('arena.conf', next);
}

/**
 * THE NODE'S ADVERTISEMENT, REBUILT AND PUT IN AN UPDATE OF ITS BOND (shared by the roles change and the hosted games' refresh): its
 * endpoint, payout key, guardian endpoint and seats, emergency key and hosted games as the state says, `roles` and `hostedGames` as
 * asked, a new timestamp; paid from the node's own wallet. Answers { ok, update } (buildAdvertUpdate's) or { ok: false, why }.
 */
// STEPPED OUT STAYS STEPPED OUT (kanban #3932): every update names serving as state.json says (`serving` false after a step-out), so a roles,
// games or address update never brings a stepped-out node back by the way; setServing below is the one that changes it
async function advertUpdateOf({ st, s, release, roles, hostedGames = s.hostedGames, guardianOf = null, nowMs = Date.now(), chainKit, serving = s.serving !== false }) {
  const seedHex = st.readSecret('seed.hex');
  if (!seedHex) return { ok: false, why: 'the wallet seed is not in this node\'s home' };
  const seed = fromHex(seedHex);
  const db = new DatabaseSync(st.path('node.db'), { readOnly: true });
  let nodeSecret;
  try { nodeSecret = new Uint8Array(db.prepare('SELECT secret FROM identity WHERE one = 0').get().secret); } finally { db.close(); }
  let softwareHash; try { softwareHash = sha256(readFileSync(join(release, 'COMMIT'))); } catch { softwareHash = new Uint8Array(32); }
  // the guardian seats it names now: the custody agent's published one (its guardian's directory), else none
  let seats = guardianOf;
  if (!seats) {
    seats = [];
    if ((s.custody || {}).guardianOf) {
      try { const { guardianOfEntry } = await import('./custody-agent.js'); const g = guardianOfEntry(st.path('node.db.guardian'));
        if (g) seats = [{ federationId: fromHex(g.federationId), guardianKey: fromHex(g.guardianKey) }]; } catch { /* none to repeat */ }
    }
  }
  const advert = advertFor({ advertiseUpTo: advertiseUpToOf(st.home), hostedGames, hostGroup: s.hostGroup, nodeKey: schnorr.getPublicKey(nodeSecret), operatorId: `op-${s.owner.pubkey.slice(0, 12)}`, roles, endpoint: s.reach.url,
    payoutPubkey: payoutKeyOf(seed), maturity: s.bond.maturity, softwareHash, guardianEndpoint: (guardianSetupOf(s, { release }) || {}).endpoint || null, nowMs,
    ...(s.bond.censusKey ? { censusKey: fromHex(s.bond.censusKey) } : {}),
    emergencyPubkey: EMERGENCY_IN_ADVERT ? fromHex(emergencyOf(seed).pubkey) : null, guardianOf: seats });
  if (serving === false) advert.serving = false;
  const w = walletOf(seed);
  const { tip, coins } = await chainKit.coinsOf(s.chain, w.spk);
  let u;
  try { u = buildAdvertUpdate({ wallet: w, nodeSecret, coins, bond: { txid: s.bond.txid, vout: s.bond.vout || 0 }, advert }); }
  catch (e) { return { ok: false, why: e.message }; }
  return { ok: true, update: u, tip };
}

/**
 * THE NEWEST GAMES AND PROTOCOLS IN THE ADVERTISEMENT (2026-10-25: "Make sure the installer and the nodes use the newest versions of games and
 * protocols"): an update can bring app versions the node's advertisement does not name yet, and the census draws a node only for the
 * games it names. The node's chosen apps in `release` (apps.js hostedGameIdsOf), against what it advertises (state hostedGames, else
 * Next Block's first version, as every installer node named before): the same - nothing to do; else an advertisement update naming
 * them, from the node's wallet. Answers { ok, unchanged } / { ok, plan } / { ok, plan, update } or { ok: false, why }.
 */
/** Whether an update adds the audit role: the node plays and checks rounds, does not audit, and was never given it (auditGranted). */
export const auditGrantDue = (s) => !!s && (s.roles || []).includes('verify') && !(s.roles || []).includes('audit') && !s.auditGranted;
// kanban #4364: the hold between two paid games-only advertisement updates (advert-self.js READ_AGAIN_MS, #3831)
export const GAMES_UPDATE_HOLD_MS = 6 * 3600000;

export async function refreshHostedGames({ home, release, post = false, chainKit = { coinsOf, broadcast, seen: txSeen }, state = null, nowMs = Date.now() }) {
  const st = state || nodeState(home);
  await resumeOpen(st, { chainKit });   // kanban #1165
  const s = st.read();
  const { appsIn, chosenApps, hostedGameIdsOf, releaseGamesBeforeBond, pluginsDirOf } = await import('./apps.js');
  const apps = appsIn(release);
  // THE RELEASE'S APPS AND THE GAMES THE NODE INSTALLED ITSELF (kanban #3068 follow-up: rock-paper-scissors v6-v11 reach an installer node
  // as installed packages, and an advertisement of the release's apps alone never named them) - the list the seat hosts
  const refused = [];
  let now = await hostedGameIdsOf(release, chosenApps(s, apps), apps, { pluginsDir: pluginsDirOf(st), refused });
  // NO BOND YET: THE GAMES ARE STILL WRITTEN DOWN (kanban #3068, measured 2026-11-20 on a live installer node: updated 1.9.27 -> 1.9.28 before
  // its bond, this returned early and state kept the install-time list; the bond posted later (add-bond.js buildBond takes state.hostedGames)
  // advertised 35 games without rock-paper-scissors v6-v11 and nextblock v7, so the node was never drawn for them). Nothing on chain - the
  // bond, when it is posted, names these.
  if (!s.bond || !s.bond.txid) {
    await releaseGamesBeforeBond(st, release);   // kanban #3089: the same write the first bond makes (add-bond.js firstBondOnNode)
    return { ok: false, why: 'no bond yet: its advertisement will name the games when it is posted', ...(now.length ? { hostedGames: now.length } : {}) };
  }
  if (!now.length) return { ok: false, why: 'this release hosts no game of the node\'s apps' };
  const had = [...new Set(s.hostedGames && s.hostedGames.length ? s.hostedGames : [toHex(NEXTBLOCK_GAME_ID)])].sort();
  // AN INSTALLED PACKAGE REFUSED THIS ONCE IS NOT A GAME THE NODE STOPPED HOSTING: a check that failed (a trial with no verdict yet, a file
  // being written) must not cost a transaction that drops the game and another that names it again - its advertised games stay named
  // kanban #4718: ONLY THE REFUSED PACKAGES' OWN GAMES - merging back all of `had` let one package refused at every pass (a hostile author's
  // version left on disk) freeze the advertisement: a game removed, switched off or dropped by a release was never advertised away (#4460).
  // A refused package keeps the game its directory names (node.db.plugins/<game id>) if the advertisement named it; when the whole directory
  // could not be read (no game id), the advertised games whose package directory is still there stay
  if (refused.length) {
    const pd = pluginsDirOf(st);
    const keep = new Set();
    for (const r of refused) {
      const id = basename(String((r && r.dir) || ''));
      if (/^[0-9a-f]{64}$/.test(id)) { if (had.includes(id)) keep.add(id); }
      else if (pd) for (const g of had) if (/^[0-9a-f]{64}$/.test(g) && existsSync(join(pd, g))) keep.add(g);
    }
    now = [...new Set([...now, ...keep])].sort();
  }
  // AND THE NEWEST PROTOCOLS: an advertisement declares the protocol versions its release spoke when it was posted (state advertProtocols;
  // unknown for a node bonded before it was kept); a release that speaks more is declared with the same update
  const protocols = advertisedVersions(advertiseUpToOf(st.home), SUPPORTED_PROTOCOL_VERSIONS);   // kanban #3929: arena.conf advertise_up_to holds the newest back
  const protocolsHad = Array.isArray(s.advertProtocols) ? s.advertProtocols : null;
  const sameProtocols = !!protocolsHad && JSON.stringify(protocolsHad) === JSON.stringify(protocols);
  // THE AUDIT ROLE AT UPDATE (spec §13A.1, RULED 2026-10-27: "wer verify hatte vor einem Update bekommt automatisch die neue Rolle"): a node
  // that plays and checks rounds and does not audit yet gets `audit` with this update - once (auditGranted), so an owner who turns it off
  // later keeps it off; a node without verify gets nothing added
  const roles = s.roles || [];
  const grantAudit = auditGrantDue(s);
  const rolesNow = grantAudit ? [...roles, 'audit'] : roles;
  if (JSON.stringify(had) === JSON.stringify(now) && sameProtocols && !grantAudit) { if (post) await noteUnpaid({ st, kind: 'games', nowMs }); return { ok: true, unchanged: true }; }
  // A GAMES-ONLY CHANGE WAITS 6 H AFTER THE LAST PAID GAMES UPDATE (kanban #4364, audit #4138 census a10-1-1, gap in #3831): auto-update takes every
  // new version a developer signs, and this paid one update per version at once (1.1-1.8k sat each, one an hour if the developer signs one an hour)
  // until the wallet was empty. As advert-self.js ownAdvertDue (#3831): the next one is posted once GAMES_UPDATE_HOLD_MS passed, naming every change since.
  const lastGames = s.gamesUpdate && s.gamesUpdate.txid ? Number(s.gamesUpdate.atMs || 0) : null;
  // ONLY A CHANGE THAT DROPS NO GAME WAITS (kanban #4460): the hold pools paid updates for ADDED versions; a game the seat no longer hosts (an app
  // switched off, a version a release dropped) left in the advert keeps the census drawing this node for rounds its seat refuses - it goes at once
  const dropsNone = had.every((g) => now.includes(g));
  if (post && sameProtocols && !grantAudit && dropsNone && lastGames !== null && nowMs - lastGames < GAMES_UPDATE_HOLD_MS)
    return { ok: true, held: true, why: `a games update was paid ${Math.round((nowMs - lastGames) / 60000)} min ago: the next waits ${Math.round(GAMES_UPDATE_HOLD_MS / 3600000)} h after it` };
  const planOf = (u) => ({ before: had.length, after: now.length, added: now.filter((g) => !had.includes(g)).length, protocols: Math.max(...protocols), protocolsBefore: protocolsHad ? Math.max(...protocolsHad) : null,
    ...(grantAudit ? { auditAdded: true } : {}), feeSats: String(u.fees.funding + u.fees.update), countsAfter: 6 });
  if (!post) {
    const built = await advertUpdateOf({ st, s, release, roles: rolesNow, hostedGames: now, nowMs, chainKit });
    return built.ok ? { ok: true, plan: planOf(built.update) } : built;
  }
  // AN ON-CHAIN ACTION (kanban #1165): written before it is sent, finished at the next ask (the update after the next), never sent twice
  const r = await onchainAction({ state: st, kind: 'games', key: JSON.stringify({ now, protocols, rolesNow }), chainKit,
    build: async (s2) => {
      if (!s2.bond || s2.bond.txid !== s.bond.txid) return { ok: false, why: 'the bond changed meanwhile: ask again' };
      // THE ROLES AS THEY ARE WHEN IT IS BUILT (kanban #2181): s2's, not the outer read's - a roles change the owner page finished while
      // the new release's apps were loading (DONE, state.json roles = the new ones) would else be advertised away by this later update;
      // 2.0: with the audit role granted at this update (§13A.1) as rolesNow has it
      const built = await advertUpdateOf({ st, s: s2, release, roles: auditGrantDue(s2) ? [...(s2.roles || []), 'audit'] : (s2.roles || []), hostedGames: now, nowMs, chainKit });
      if (!built.ok) return built;
      const u = built.update;
      return { ok: true, tip: built.tip, txs: [{ name: 'funding', hex: u.funding.hex }, { name: 'update', hex: u.update.hex }],
        ops: [{ op: 'set', key: 'hostedGames', value: now }, { op: 'set', key: 'advertProtocols', value: protocols }, ...(grantAudit ? [{ op: 'set', key: 'roles', value: rolesNow }, { op: 'set', key: 'auditGranted', value: true }] : []),
          ...(s2.reach && s2.reach.url ? [{ op: 'set', key: 'advertEndpoint', value: s2.reach.url }] : []),   // kanban #3565
          { op: 'set', key: 'gamesUpdate', value: { txid: u.update.txid, advertId: u.advertId, before: had.length, after: now.length, protocols: Math.max(...protocols), atMs: nowMs } }],
        result: { plan: planOf(u), txid: u.update.txid } };
    } });
  if (!r.ok) { await noteUnpaid({ st, home, release, chainKit, why: r.why, kind: 'games', plan: { before: had.length, after: now.length, protocols: Math.max(...protocols) }, nowMs }); return r; }
  await noteUnpaid({ st, kind: 'games', nowMs });
  return { ok: true, plan: r.result.plan, update: { txid: r.result.txid } };
}

/** The wallet could not pay the advertisement update: buildAdvertUpdate's two answers on too few coins (kanban #3936). */
export const isUnpaid = (why) => /the wallet holds (\d+ sat: an advertisement update needs at least|no coins for the advertisement update)/.test(String(why || ''));

/**
 * AN ADVERTISEMENT UPDATE THE NODE WALLET CANNOT PAY IS KEPT IN THE STATE (kanban #3936, measured 2026-11-28 on an outside node: the update
 * naming a release's new games failed at every games check on an empty wallet, the node stayed out of ~90 % of the rounds, and only the
 * auto-update log said so). `why` an unpaid answer: state.advertUnpaid { kind, sinceMs, atMs, haveSats, needSats, sendSats, deposit, why,
 * plan } - what GET /owner/standing turns into the owner page's red banner, with the address and the amount. Any other answer of the same
 * kind (sent, unchanged, another reason) clears it; the seat's games check every 30 min (advert-refresh.js, kanban #3965) is the retry, and it runs every 5 min
 * while this is set, so funds that arrive are used within minutes.
 */
export async function noteUnpaid({ st, home = null, release = null, chainKit, why = null, kind, plan = null, nowMs = Date.now() }) {
  const had = st.read().advertUnpaid;
  if (!isUnpaid(why)) { if (had && had.kind === kind) st.save({ advertUnpaid: null }); return null; }
  let fee = null;
  try { fee = await advertFeeCheck({ home, release, chainKit, state: st, nowMs }); } catch { fee = null; }
  const m = /holds (\d+) sat: an advertisement update needs at least (\d+) sat/.exec(String(why));
  const haveSats = fee && fee.ok ? fee.haveSats : m ? m[1] : '0';
  const needSats = fee && fee.ok && !fee.enough ? fee.needSats : m ? m[2] : null;
  let deposit = fee && fee.deposit ? fee.deposit : null;
  if (!deposit) { try { deposit = walletOf(fromHex(st.readSecret('seed.hex'))).address; } catch { deposit = null; } }
  const sendSats = needSats === null ? null : String(BigInt(needSats) > BigInt(haveSats) ? BigInt(needSats) - BigInt(haveSats) : 0n);
  const value = { kind, sinceMs: had && had.kind === kind ? had.sinceMs : nowMs, atMs: nowMs, haveSats: String(haveSats), needSats, sendSats,
    // what to send for this update and the next ones too: the bond's fee reserve (bond.js ADVERT_RESERVE_SATS), never less than this one needs
    suggestSats: String(ADVERT_RESERVE_SATS > BigInt(sendSats || 0) ? ADVERT_RESERVE_SATS : BigInt(sendSats || 0)), deposit, why: String(why), plan };
  st.save({ advertUnpaid: value });
  return value;
}

/**
 * THE NODE'S NEW ADDRESS IN ITS ADVERTISEMENT (kanban #3565, an outside operator 2026-11-24: switched from a quick tunnel to Tailscale Funnel on
 * the owner page, and the census - which only an advertisement changes - named the dead trycloudflare address hours later): an update of its
 * bond naming `reach.url`, the roles, games and keys as they are, paid from the node's own wallet. Once per address (state advertEndpoint,
 * and the on-chain action's key). The census takes it 6 deep, at its next 6-block step: about CENSUS_TAKES_BLOCKS blocks after it is sent.
 * Answers { ok, unchanged } / { ok, plan } / { ok, plan, update } or { ok: false, why }.
 */
export async function refreshEndpoint({ home, release, post = false, chainKit = { coinsOf, broadcast, seen: txSeen }, state = null, nowMs = Date.now() }) {
  const st = state || nodeState(home);
  await resumeOpen(st, { chainKit });   // kanban #1165
  const s = st.read();
  if (!s.bond || !s.bond.txid) return { ok: false, why: 'no bond yet: its advertisement will name this address when it is posted' };
  const endpoint = s.reach && s.reach.url;
  if (!endpoint) return { ok: false, why: 'this node names no public address yet' };
  if (s.advertEndpoint === endpoint) return { ok: true, unchanged: true };
  const { CENSUS_TAKES_BLOCKS } = await import('./reach-follow.js');
  const planOf = (u) => ({ endpoint, before: s.advertEndpoint || null, feeSats: String(u.fees.funding + u.fees.update), countsAfter: CENSUS_TAKES_BLOCKS });
  if (!post) {
    const built = await advertUpdateOf({ st, s, release, roles: s.roles || [], nowMs, chainKit });
    return built.ok ? { ok: true, plan: planOf(built.update) } : built;
  }
  // kanban #4497: keyed by the address AND the one the newest advert names - a return to an earlier address after another advert named a
  // different one is a new update, not "already" (the last endpoint action's key was that earlier address)
  const r = await onchainAction({ state: st, kind: 'endpoint', key: `${endpoint}|${s.advertEndpoint || ''}`, chainKit,
    build: async (s2) => {
      if (!s2.bond || s2.bond.txid !== s.bond.txid) return { ok: false, why: 'the bond changed meanwhile: ask again' };
      if (!s2.reach || s2.reach.url !== endpoint) return { ok: false, why: 'the address changed meanwhile: ask again' };
      const built = await advertUpdateOf({ st, s: s2, release, roles: s2.roles || [], nowMs, chainKit });
      if (!built.ok) return built;
      const u = built.update;
      return { ok: true, tip: built.tip, txs: [{ name: 'funding', hex: u.funding.hex }, { name: 'update', hex: u.update.hex }],
        ops: [{ op: 'set', key: 'advertEndpoint', value: endpoint },
          { op: 'set', key: 'endpointUpdate', value: { txid: u.update.txid, advertId: u.advertId, endpoint, tip: built.tip ?? null, atMs: nowMs } }],
        result: { plan: planOf(u), txid: u.update.txid } };
    } });
  if (!r.ok) return r;
  if (r.already) { st.save({ advertEndpoint: endpoint }); return { ok: true, unchanged: true }; }
  return { ok: true, plan: r.result.plan, update: { txid: r.result.txid } };
}

/**
 * CAN THE NODE WALLET PAY THE UPDATE? (kanban #3888, node operators 2026-11: an update failed again and again on an empty wallet and the page
 * said only "not posted"). The advertisement update naming `reach.url` built from the wallet's coins as refreshEndpoint would build it, nothing
 * sent. Answers { ok, enough: true, feeSats, haveSats, deposit } or { ok, enough: false, haveSats, needSats, deposit, why } - the amount the
 * update needs (the marker output and both fees) and the wallet's address to send it to; { ok: false, why } when it cannot be told.
 */
export async function advertFeeCheck({ home, release, chainKit = { coinsOf, broadcast, seen: txSeen }, state = null, nowMs = Date.now() }) {
  const st = state || nodeState(home);
  const s = st.read();
  if (!s.bond || !s.bond.txid || !s.reach || !s.reach.url) return { ok: false, why: 'no bond or no address to update yet' };
  const seedHex = st.readSecret('seed.hex');
  if (!seedHex) return { ok: false, why: 'the wallet seed is not in this node\'s home' };
  const deposit = walletOf(fromHex(seedHex)).address;
  let have = 0n;
  const counted = { ...chainKit, coinsOf: async (...a) => { const r = await chainKit.coinsOf(...a); have = (r.coins || []).reduce((n, c) => n + BigInt(c.sats), 0n); return r; } };
  const built = await advertUpdateOf({ st, s, release, roles: s.roles || [], nowMs, chainKit: counted });
  if (built.ok) return { ok: true, enough: true, feeSats: String(built.update.fees.funding + built.update.fees.update), haveSats: String(have), deposit };
  const short = /holds (\d+) sat: an advertisement update needs at least (\d+) sat/.exec(built.why || '');
  if (!short && !/holds no coins/.test(built.why || '')) return { ok: false, why: built.why };
  let need;
  if (short) need = BigInt(short[2]);
  else {   // an empty wallet: what the same update would need, built over one coin that stands in for a deposit
    const probe = await advertUpdateOf({ st, s, release, roles: s.roles || [], nowMs, chainKit: { ...chainKit, coinsOf: async () => ({ tip: null, coins: [{ txid: '00'.repeat(32), vout: 0, sats: 100000 }] }) } });
    need = probe.ok ? MARKER_SATS + probe.update.fees.funding + probe.update.fees.update : MARKER_SATS + 2000n;
  }
  const send = need > have ? need - have : 0n;
  return { ok: true, enough: false, haveSats: String(have), needSats: String(need), sendSats: String(send), deposit,
    why: `the node wallet holds ${have} sat, the advertisement update needs ${need} sat: send at least ${send} sat to ${deposit}` };
}

/**
 * THE NODE WALLET AGAINST THE FEE RESERVE, BEFORE AN UPDATE FAILS (kanban #3965, the owner on the card 2026-11-28: warn before it fails): the
 * wallet's coins, what one advertisement update costs (advertFeeCheck: the marker output and both fees) and the reserve the bond leaves for
 * about five of them (bond.js ADVERT_RESERVE_SATS, kanban #3936). `level` 'short' (less than one update: the next one fails), 'low' (below the
 * reserve) or 'ok'; `sendSats` what brings it back to the reserve. Answers { ok, level, haveSats, oneSats, reserveSats, sendSats, deposit } or
 * advertFeeCheck's { ok: false, why }.
 */
export async function advertFunds({ home, release, chainKit = { coinsOf, broadcast, seen: txSeen }, state = null, nowMs = Date.now() }) {
  const f = await advertFeeCheck({ home, release, chainKit, state, nowMs });
  if (!f.ok) return f;
  const have = BigInt(f.haveSats);
  const one = f.enough ? MARKER_SATS + BigInt(f.feeSats) : BigInt(f.needSats);
  const reserve = ADVERT_RESERVE_SATS > one ? ADVERT_RESERVE_SATS : one;
  const level = have < one ? 'short' : have < reserve ? 'low' : 'ok';
  return { ok: true, level, haveSats: String(have), oneSats: String(one), reserveSats: String(reserve), sendSats: String(reserve > have ? reserve - have : 0n), deposit: f.deposit };
}

/**
 * STEP OUT UNTIL FIXED, AND BACK (kanban #3932, spec ruling 2026-11-28 on the card, §5A.3 ruled 2026-09-28): the existing advertisement update
 * with serving = false - the node leaves the census from its next step (not drawn, not absent, bond untouched) - and serving = true to come
 * back, each one transaction paid from the node wallet. `by` 'owner' | 'auto' (arena.conf auto_step_out). Without `post` only the plan:
 * { ok, plan: { serving, feeSats, haveSats } }; posted: { ok, plan, update: { txid } }; the same state already: { ok, unchanged }.
 */
export async function setServing({ home, release, serving, by = 'owner', post = false, chainKit = { coinsOf, broadcast, seen: txSeen }, state = null, nowMs = Date.now() }) {
  if (typeof serving !== 'boolean') return { ok: false, why: 'serving is true or false' };
  const st = state || nodeState(home);
  await resumeOpen(st, { chainKit });   // kanban #1165
  const s = st.read();
  if (!s.bond || !s.bond.txid) return { ok: false, why: 'no bond yet: a node without a bond is in no census to step out of' };
  if (!s.reach || !s.reach.url) return { ok: false, why: 'this node names no public address yet' };
  if ((s.serving !== false) === serving) return { ok: true, unchanged: true, serving };
  let have = 0n;
  const counted = { ...chainKit, coinsOf: async (...a) => { const r = await chainKit.coinsOf(...a); have = (r.coins || []).reduce((n, c) => n + BigInt(c.sats), 0n); return r; } };
  const planOf = (u) => ({ serving, feeSats: String(u.fees.funding + u.fees.update), haveSats: String(have) });
  if (!post) {
    const built = await advertUpdateOf({ st, s, release, roles: s.roles || [], nowMs, chainKit: counted, serving });
    return built.ok ? { ok: true, plan: planOf(built.update) } : built;
  }
  const changes = Array.isArray(s.servingLog) ? s.servingLog : [];
  const r = await onchainAction({ state: st, kind: 'serving', key: JSON.stringify({ serving, n: changes.length, bond: s.bond.txid }), chainKit: counted,
    build: async (s2) => {
      if (!s2.bond || s2.bond.txid !== s.bond.txid) return { ok: false, why: 'the bond changed meanwhile: ask again' };
      const built = await advertUpdateOf({ st, s: s2, release, roles: s2.roles || [], nowMs, chainKit: counted, serving });
      if (!built.ok) return built;
      const u = built.update;
      const log = [...(Array.isArray(s2.servingLog) ? s2.servingLog : []), { serving, by, txid: u.update.txid, atMs: nowMs }].slice(-20);
      return { ok: true, tip: built.tip, txs: [{ name: 'funding', hex: u.funding.hex }, { name: 'update', hex: u.update.hex }],
        ops: [{ op: 'set', key: 'serving', value: serving }, { op: 'set', key: 'servingBy', value: by }, { op: 'set', key: 'servingLog', value: log }],
        result: { plan: planOf(u), txid: u.update.txid } };
    } });
  if (!r.ok) return r;
  if (r.already) return { ok: true, unchanged: true, serving };
  return { ok: true, plan: r.result.plan, update: { txid: r.result.txid } };
}
