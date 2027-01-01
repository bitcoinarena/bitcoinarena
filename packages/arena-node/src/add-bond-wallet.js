// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ADD TO BOND FROM A BOND WALLET (kanban #553, 2026-10-20: "Add bond needs to be posted from within the interface"): a seat set up
// by hand has no installer home (no arena.conf, no installer wallet), so the owner page could only tell its owner to run a command. Such a
// seat names the Bitcoin Core wallet its bonds were paid from - ARENA_BOND_CLI, a bitcoin-cli command line with its -datadir and
// -rpcwallet - and the owner page adds to its bond as on an installed node: a SECOND bond output beside the first (protocol 19 counts both
// as one), its body the seat's own newest advertisement (tools/testnet4-add-bond.mjs, kanban #544), funded from that wallet.
//
//   ARENA_BOND_CLI="/path/bitcoin-cli -datadir=/path -rpcwallet=bonds"   (or the same with commas)
//
// Without `post` it builds both transactions and checks them with testmempoolaccept; with it, broadcasts them.
import { execFileSync, execFile } from 'node:child_process';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { advertInTransaction } from '../../arena-protocol/src/census.js';
import { recognizeBond } from '../../arena-protocol/src/chain.js';
import { advertisedVersions } from '../../arena-protocol/src/constants.js';
import { BOND_TEMPLATE_V2, BOND_TEMPLATE_V3 } from '../../arena-protocol/src/bond-script.js';
import { NO_CENSUS_KEY_READ, readsTemplate3Only } from '../../arena-protocol/src/genesis.js';
import { bondSetFor } from './curve.js';
import { regtest } from './bond-wallet-rpc.js';   // kanban #4984: was a dynamic import of tools/regtest-bond.mjs, three times

const CARRIER_FEE = 3000n;
/** WHAT ADDING COSTS BESIDE THE AMOUNT (kanban #553: the page says "send N sat", worked out): the bond output's dust (330), the carrier's fee and
 *  what it keeps for the bond transaction (1,000), and about 500 sat for the funding transaction at 2 sat/vB. */
export const ADD_OVERHEAD_SATS = 330n + CARRIER_FEE + 1000n + 500n;
const MIN_ADD = 1000n;
/** A TEMPLATE-3 BOND'S UPDATE (5A.3B, kanban #1053), funded by the bond's own funding transaction: the marker, its fee and a little change. */
const PRESIG_CARRIER_SATS = 3000n;
/** The bond wallet's command line from the environment, or null: { cli(...args) -> stdout, wallet }. */
export function bondCliFrom(env = process.env) {
  // words apart by spaces or commas (a launcher that passes its settings as one space-split list writes them with commas)
  const words = String(env.ARENA_BOND_CLI || '').trim().split(/[\s,]+/).filter(Boolean);
  if (!words.length) return null;
  const [bin, ...base] = words;
  const w = base.find((x) => x.startsWith('-rpcwallet='));
  return { cli: (...a) => execFileSync(bin, [...base, ...a], { encoding: 'utf8', maxBuffer: 256 << 20 }).trim(), wallet: w ? w.slice('-rpcwallet='.length) : null };
}

/**
 * THE PLAN, AND WITH `post` THE TWO TRANSACTIONS SENT. { ok, plan: { addSats, bondSats, totalSats, fees: { total }, maturity, lock: { estimatedMs },
 * countsAfter }, bond?: { txid } } or { ok: false, why }. `blockMs` the chain's block interval, for the time estimate only.
 * `censusKey` the newest standing census key on a network that has one: the new output is then template 3 and names it (5A.3B), with its slash_presig in an update sent beside it, since
 * such a bond counts only with that presig. The funding transaction pays both carriers, so the two are one step.
 */
/**
 * ONE OWNER ACTION SENT, NOT TWO (kanban #1374, audit 2 #1204 FED-C4 / INSTALLER-DOORS-15; #1165 fixed only the installer's path): what a post is about to
 * broadcast is kept first (`journal.keep(kind, record)`, the seat's store), and the same request again - its key, or with no key the same amount or roles
 * within SAME_ACTION_MS - while that transaction is not confirmed answers the one kept and broadcasts its bytes again, in place of funding a second.
 */
export const SAME_ACTION_MS = 30 * 60_000;
const rebroadcast = (cli, hexes) => { for (const h of hexes) { try { cli('sendrawtransaction', h); } catch { /* in the mempool or mined already */ } } };
// THE KEPT ACTION'S TRANSACTION IS REALLY THERE (audit 6, kanban #1423): the journal is written before the broadcast (#1374), so a broadcast that threw
// left a row for a transaction no node holds, and the same ask answered "already" with nothing sent. After the rebroadcast it must be in this node's
// mempool or mined (`confirmed`); else the row is stale and the action is built again
// ONLY "NOT FOUND" IS "NOT THERE" (audit 6 re-check N8, kanban #1426): a busy or restarting bitcoind's error read as missing, and the same add was built
// and sent a second time; any other error answers "already" - the safe side, the kept bytes were re-sent above
const notFound = (e) => /not in mempool|No such mempool|No such mempool or blockchain transaction|Invalid or non-wallet transaction id|-5\b/i.test(`${e && e.message} ${e && e.stderr}`);
const txThere = (cli, txid, confirmed = false) => { if (confirmed) return true;
  try { cli('getmempoolentry', txid); return true; } catch (e) { if (!notFound(e)) return true; }
  try { const t = JSON.parse(cli('gettransaction', txid)); return Number(t.confirmations) > 0; } catch (e) { return !notFound(e); } };
// THE ADVERTISEMENT IN FORCE IS THE NEWEST ONE SENT, NOT ONLY THE NEWEST MINED (state audit 2026-11-12, kanban #2182): newestUpdateOf reads mined
// markers only, so while the owner's roles change sat in the mempool the seat's own check (advert-self -> guardianOfFromWallet) built its update from
// the advertisement before it - old roles, guardian-capable again - and sent it after: the census reads the one mined last, the owner's change was
// undone on the chain and asked again answered "already". Every update of a hand-set seat is built on top of the newest one sent while that is
// unconfirmed: the one sent in this process (`sentUpdates`), and the owner's roles change kept in owner_actions (`ownerRoles`, read by the advert
// worker, which has its own module); the roles door refuses while advert-self's own update (`waitFor`) is unconfirmed.
const sentUpdates = new Map();   // `${bond txid}:${vout}` -> { txid, advert } of the update this process sent last
const inMempool = (cli, txid) => { if (!txid) return false; try { cli('getmempoolentry', String(txid)); return true; } catch (e) { return !notFound(e); } };
function advertInForce(cli, rt, bond, ownerRoles = null) {
  const at = `${bond.txid}:${bond.vout}`;
  const mined = (rt.newestUpdateOf(bond) || {}).advert || bond.advert;
  const sent = sentUpdates.get(at);
  if (sent && inMempool(cli, sent.txid)) return sent.advert;
  const r = ownerRoles, a = r && r.plan && r.plan.after;
  if (a && Array.isArray(a.roles) && r.plan.bond === at && inMempool(cli, r.txid))
    return { ...mined, roles: [...a.roles], guardianCapable: !!a.custody, ...(a.custody ? {} : { guardianEndpoint: '' }) };
  return mined;
}
const sameAction = (was, { key, what, nowMs }) => !!was && (key ? was.key === key : (!was.key && was.what === what && nowMs - Number(was.atMs || 0) < SAME_ACTION_MS));

/** The advertisement's fields that describe its bond output, not what the node offers. */
const OF_THE_OUTPUT = ['bondScriptTemplateVersion', 'bondMaturityHeight', 'censusKey', 'ownerPubkey', 'slashPresig'];
/**
 * THE ADVERTISEMENT IN FORCE, READ AS THE CENSUS READS IT (kanban #1836; census.js newestPerNode, protocol 19): of the node's bond outputs
 * (`bondsOf` records, each with its own newest update as `advert`), the one whose advertisement is newest - its update's height, else the
 * output's own; an update before an output's own body at the same height, then the larger txid. bondsOf()[0] is the newest OUTPUT by
 * height: with an output added beside the first (kanban #544) and the step-out update posted on the largest, it was the added one's stale
 * body that each of the seat's own posts (its check, roles, add to bond) built on - serving = true, and the stepped-out node was back in
 * every census, never asked. Answers the record, or null for none.
 */
export function inForceOf(bonds) {
  // THE CENSUS'S OWN TIE RULE (kanban #2190, audit44 refute of #1836): two updates of the node in ONE block are ordered by their POSITION in
  // the block (census.js newestPerNode, advert-update.js newestUpdates: the later one wins) - regtest-bond newestUpdateOf carries it as
  // updatedBy.position. Before, every update was position 0 and the larger txid decided: the operator's step-out mined after the seat's own
  // check in one block was read as "not in force", and the seat's next post put the node back in every census. The txid tie compares the
  // INTERNAL byte order (what parseTransaction computes and the census compares), not bitcoind's display hex.
  // AN UPDATE WHOSE POSITION IS NOT KNOWN (a record from an older reader): the order in its block cannot be read here, so of two such
  // updates at one height the one that steps the node out wins - an unknown order never puts a stepped-out node back in unasked.
  const internalHex = (h) => (/^[0-9a-f]{64}$/i.test(String(h || '')) ? String(h).toLowerCase().match(/../g).reverse().join('') : String(h || '').toLowerCase());
  const later = (c, best) => {
    if (c.height !== best.height) return c.height > best.height;
    if (c.pos !== null && best.pos !== null && c.pos !== best.pos) return c.pos > best.pos;
    if (c.pos === null || best.pos === null) {
      if (c.own !== best.own) return !c.own;   // an update beats an output's own body in one block (the census's -1)
      const co = c.b.advert && c.b.advert.serving === false, bo = best.b.advert && best.b.advert.serving === false;
      if (co !== bo) return co;
    }
    return c.tie > best.tie;
  };
  // ONLY THE NEWEST BODY IS IN FORCE (kanban #2426): a body the node signed before, re-posted by anyone as an update of one of its outputs,
  // is older than the newest the node signed - so of the outputs, only those whose advertisement carries the highest signed timestamp
  // are read (all, when a record carries none)
  const tsOf = (a) => { try { return a && a.timestamp !== undefined && a.timestamp !== null ? BigInt(a.timestamp) : null; } catch { return null; } };
  // A BODY THE NODE DID NOT SIGN IS NEVER IN FORCE HERE (kanban #3016, audit census r1-1): a record whose creation body does not verify under
  // the node key (`signed: false`, regtest-bond bondsOf) and that no signed update replaced is left out while any other record stands - every
  // update, re-bond and roles change is built on what inForceOf answers, and signed with the node key
  const signedOf = (b) => !!b.updatedBy || b.signed !== false;
  const any = (bonds || []).filter(Boolean);
  const signed = any.some(signedOf) ? any.filter(signedOf) : [];
  // AN OUTPUT THE CENSUS DOES NOT COUNT IS NOT BUILT ON (kanban #8450): a copy of the node's signed advertisement on an output whose maturity is
  // short (`counts: false`, bondsOf) is left out while a counting record stands, with or without an update over it - the census reads no update
  // there. A record without the field counts.
  const countsOf = (b) => b.counts !== false;
  const all = signed.some(countsOf) ? signed.filter(countsOf) : signed;
  const stamps = all.map((b) => tsOf(b.advert));
  const top = stamps.every((t) => t !== null) && stamps.length ? stamps.reduce((m, t) => (t > m ? t : m)) : null;
  const newest = top === null ? all : all.filter((x, i) => stamps[i] === top);
  // A COPY IS NEVER OLDER THAN WHAT IT COPIES (kanban #8450), read as the census reads it (advert-update.js newestUpdates): of the counting
  // outputs' bodies with that one timestamp, an output's own body decides only where none of them, own or update, stands in an earlier block,
  // and an update is none where an own body of that timestamp stands in its block or before. Two updates keep their order below
  const ownBody = (b) => top !== null && !b.updatedBy && b.counts !== false;
  const at = (b) => (b.updatedBy ? b.updatedBy.height : b.height);
  const first = Math.min(...newest.map(at)), firstOwn = Math.min(...newest.filter(ownBody).map(at));
  let best = null;
  for (const b of newest.filter((x) => (ownBody(x) ? at(x) === first : at(x) < firstOwn))) {
    const c = b.updatedBy
      ? { b, own: false, height: b.updatedBy.height, pos: Number.isInteger(b.updatedBy.position) ? b.updatedBy.position : null, tie: internalHex(b.updatedBy.txid) }
      : { b, own: true, height: b.height, pos: -1, tie: internalHex(b.txid) };
    if (!best || later(c, best)) best = c;
  }
  if (!best) return null;
  // THE OUTPUT THE CENSUS COUNTS, THE NEWEST BODY THE NODE SIGNED (kanban #8450): a bond not counted yet (its slash_presig not mined) may carry a newer
  // advertisement of the node. The next update hangs on the counting output, but is built on that body: built on the older one it would
  // undo, under a newer timestamp, a role dropped or a step-out. What belongs to an output stays the counting output's
  const ahead = signed.filter((b) => b.counts === false && tsOf(b.advert) !== null).sort((a, b) => (tsOf(a.advert) < tsOf(b.advert) ? 1 : -1))[0];
  if (top === null || !ahead || best.b === ahead || tsOf(ahead.advert) <= top) return best.b;
  const own = {};
  for (const k of OF_THE_OUTPUT) own[k] = best.b.advert[k];
  return { ...best.b, advert: { ...ahead.advert, ...own } };
}

export async function addBondFromWallet({ cli, wallet, network = 'testnet4', secret, pubkey, addSats, post = false, blockMs = 600000, now = Date.now(), censusKey = null, key = null, journal = null, waitFor = null }) {
  // A NETWORK THAT READS TEMPLATE 3 ONLY NEVER FALLS BACK (5A.3B, kanban #1065): no key read, no bond
  if (!censusKey && readsTemplate3Only(network)) return { ok: false, why: NO_CENSUS_KEY_READ };
  let add; try { add = BigInt(String(addSats)); } catch { return { ok: false, why: 'name the sat to add as a whole number' }; }
  if (add < MIN_ADD) return { ok: false, why: `add at least ${MIN_ADD} sat` };
  const rt = regtest(cli, { network, wallet: wallet || 'arena' });
  const bonds = rt.bondsOf(secret);
  // A STRANGER'S UNSIGNED DUST IS NO BOND (kanban #3178, #3182, #3198, #3207, refute of #3016): inForceOf answers null when no record is the node's, and
  // that is the same answer as no bond at all - before, newest.advert threw a TypeError. The sum counts only outputs the node signed.
  const inForce = inForceOf(bonds);
  if (!bonds.length || !inForce) return { ok: false, why: 'this node has no confirmed bond to add to yet' };
  const bondSats = bonds.filter((b) => b.signed !== false).reduce((a, b) => a + BigInt(b.sats), 0n);
  // THE SAME ADD ASKED AGAIN (kanban #1374): the one sent before, while its bond is not confirmed yet
  if (post && journal) {
    const was = journal.last('add-bond');
    if (sameAction(was, { key, what: String(add), nowMs: now }) && !bonds.some((b) => b.txid === was.bondTxid)) {
      rebroadcast(cli, was.hexes || []);
      if (txThere(cli, was.bondTxid)) return { ok: true, plan: was.plan, bond: was.bond, already: true };
      // never sent (kanban #1423): built and sent anew below
    }
  }
  // THE ADDED OUTPUT CARRIES THE NEWEST ADVERTISEMENT SENT (state audit sm1-node-1, kanban #3815, gap in #2182): its body came from inForceOf -
  // mined markers only - with a new timestamp, so an Add to bond sent while the owner's roles change (custody off, a role dropped) sat in the
  // mempool put the old roles and guardian_capable back under a newer timestamp; mined a block later, the census read it and the owner's change
  // was undone, "already" for 30 min. Built on advertInForce as the roles door and the seat's own check are; refused while the seat's own
  // advertisement update (.advert-self.json, `waitFor`) is unconfirmed, as the roles door is
  if (waitFor && inMempool(cli, waitFor)) return { ok: false, why: `this node's own advertisement update ${String(waitFor).slice(0, 16)} is not confirmed yet: add to the bond once it is mined` };
  const newest = { ...inForce, advert: advertInForce(cli, rt, inForce, journal ? journal.last('roles') : null) };   // in force as the census reads it (kanban #1836), not bonds[0]
  // kanban #3929: arena.conf advertise_up_to (ARENA_ADVERTISE_UP_TO in the seat) holds the newest back - none above it is listed
  const allowed = new Set(advertisedVersions(process.env.ARENA_ADVERTISE_UP_TO));
  const cap = Math.max(...allowed);
  const versions = [...new Set([...(newest.advert.protocolVersions || []), ...allowed])].filter((v) => v <= cap).sort((a, b) => a - b);
  const bondAdvert = { ...newest.advert, protocolVersions: versions };
  const template = censusKey ? BOND_TEMPLATE_V3 : BOND_TEMPLATE_V2;
  // only its length matters here: postBond sets the same template, height and census key
  const presig = censusKey ? rt.presigCarrier({ ...bondAdvert, bondScriptTemplateVersion: BOND_TEMPLATE_V3, bondMaturityHeight: 1, censusKey }) : null;
  const addressOf = (spk) => JSON.parse(cli('decodescript', toHex(spk))).address;
  let fundingHex = null, fundingFee = 0n, made, fundingDecoded = null;
  try { made = rt.postBond(secret, { advert: bondAdvert, bondSats: add, template, censusKey, utxo: (spk) => {
    const address = addressOf(spk);
    const value = add + 330n + CARRIER_FEE + 1000n;
    const outputs = [{ [address]: Number(value) / 1e8 }, ...(presig ? [{ [addressOf(presig.spk)]: Number(PRESIG_CARRIER_SATS) / 1e8 }] : [])];
    let funded;
    try { funded = JSON.parse(cli('-named', 'walletcreatefundedpsbt', 'inputs=[]', `outputs=${JSON.stringify(outputs)}`,
      `options=${JSON.stringify({ include_unsafe: true, fee_rate: 2 })}`)); }
    catch (e) {
      if (!/Insufficient funds/i.test(String(e.stderr || e.message))) throw e;
      const have = walletOf(cli).spendableSats;
      throw Object.assign(new Error(`the bond wallet holds ${have} sat that can be spent, and adding ${add} sat needs about ${value + 500n + (presig ? PRESIG_CARRIER_SATS : 0n)} sat: top it up first`), { plain: true });
    }
    fundingFee = BigInt(Math.round(Number(funded.fee) * 1e8));
    const final = JSON.parse(cli('finalizepsbt', JSON.parse(cli('walletprocesspsbt', funded.psbt)).psbt));
    if (!final.complete) throw new Error('the bond wallet did not sign the funding transaction');
    fundingHex = final.hex;
    const d = JSON.parse(cli('decoderawtransaction', fundingHex));
    fundingDecoded = d;
    return { txid: d.txid, vout: d.vout.find((o) => o.scriptPubKey.hex === toHex(spk)).n, value };
  } }); } catch (e) { if (e.plain) return { ok: false, why: e.message }; throw e; }
  const update = presig ? rt.postBondPresig(secret, made, { carrier: presig,
    utxo: { txid: fundingDecoded.txid, vout: fundingDecoded.vout.find((o) => o.scriptPubKey.hex === toHex(presig.spk)).n, value: PRESIG_CARRIER_SATS } }) : null;
  const tx = parseTransaction(fromHex(made.hex));
  const advert = advertInTransaction(tx);
  if (!advert || toHex(advert.nodePubkey) !== toHex(pubkey) || advert.operatorId !== newest.advert.operatorId)
    return { ok: false, why: 'the added bond does not read back as this node\'s advertisement; nothing was sent' };
  const seen = recognizeBond(tx, 0, advert, { network, bond: bondSetFor(network) });
  if (!seen.ok) return { ok: false, why: `the added bond would not be recognised (${seen.why}); nothing was sent` };
  const sends = [fundingHex, made.hex, ...(update ? [update.hex] : [])];
  const accept = JSON.parse(cli('testmempoolaccept', JSON.stringify(sends)));
  if (!accept.every((a) => a.allowed)) return { ok: false, why: `the network would refuse it (${accept.map((a) => a['reject-reason']).filter(Boolean).join(', ')}); nothing was sent` };
  const tip = Number(cli('getblockcount'));
  // the added output's own fee is the carrier's, beside the 1,000 sat the carrier output keeps for the bond transaction
  const plan = { addSats: String(add), bondSats: String(bondSats), totalSats: String(bondSats + add), fees: { total: String(fundingFee + CARRIER_FEE + (update ? PRESIG_CARRIER_SATS : 0n)) }, template,
    maturity: made.maturity, lock: { estimatedMs: now + Math.max(0, made.maturity - tip) * blockMs }, countsAfter: 6 };
  if (!post) return { ok: true, plan };
  const bond = { txid: made.txid, ...(update ? { presigUpdate: update.txid } : {}) };
  // KEPT BEFORE IT IS SENT (kanban #1374): a lost answer, a restart or a second click finds it
  if (journal) journal.keep('add-bond', { key, what: String(add), atMs: now, hexes: sends, bondTxid: made.txid, bond, plan });
  for (const hex of sends) cli('sendrawtransaction', hex);
  return { ok: true, plan, bond };
}

/** THE BOND WALLET'S COINS: what it can spend now and what is still confirming, in sat. */
export function walletOf(cli) {
  const b = JSON.parse(cli('getbalances')).mine || {};
  const sat = (x) => BigInt(Math.round(Number(x || 0) * 1e8));
  return { spendableSats: sat(b.trusted), confirmingSats: sat(b.untrusted_pending) + sat(b.immature) };
}
/**
 * THE BOND WALLET'S COINS FOR THE PUBLIC GET /owner/bond (kanban #4881): that route needs no owner signature, so a stranger could ask
 * it in a loop and each ask ran `getbalances` with execFileSync - a child process per request and the seat's whole thread held while
 * bitcoind answered (as /faucet was, #2664/#2755). Read here with async execFile, bounded in time (10 s) and output, at most one read
 * in flight, its answer (or its error) kept for WALLET_VIEW_MS: however often it is asked, the CLI runs at most once per interval.
 */
export const WALLET_VIEW_MS = 60_000;
let walletView = null;   // { key, atMs, value?, error?, pending? }
export function walletOfCached(env = process.env, nowMs = Date.now()) {
  const words = String(env.ARENA_BOND_CLI || '').trim().split(/[\s,]+/).filter(Boolean);
  if (!words.length) return Promise.reject(new Error('no bond wallet (ARENA_BOND_CLI)'));
  const key = words.join(' ');
  if (walletView && walletView.key === key) {
    if (walletView.pending) return walletView.pending;
    if (nowMs - walletView.atMs < WALLET_VIEW_MS) return walletView.error ? Promise.reject(walletView.error) : Promise.resolve(walletView.value);
  }
  const [bin, ...base] = words;
  const view = { key, atMs: nowMs };
  view.pending = new Promise((resolve, reject) => {
    execFile(bin, [...base, 'getbalances'], { encoding: 'utf8', timeout: 10_000, maxBuffer: 1 << 20 }, (err, out) => {
      try { if (err) throw err; view.value = walletOf(() => String(out).trim()); resolve(view.value); } catch (e) { view.error = e; reject(e); }
      view.atMs = Date.now(); view.pending = null;
    });
  });
  walletView = view;
  return view.pending;
}
/** A NEW ADDRESS of the bond wallet, to top it up (bech32m). */
export const walletAddress = (cli) => cli('getnewaddress', 'add-bond', 'bech32m');

/** WHAT AN ADVERTISEMENT CAN SAY THE NODE DOES (constants.js ROLES), and custody: its guardian_capable flag. */
export const ADVERT_ROLES = Object.freeze(['game', 'verify', 'settlement', 'relay', 'audit']);
const UPDATE_CARRIER_SATS = 3000n;
/**
 * THE NODE'S ROLES CHANGED FROM THE OWNER PAGE (kanban #553, 2026-10-20: "It also offers no options to setup the role of the node";
 * "I should be still able to setup the roles"): an advertisement update (§5A.2) of the node's newest bond - its advertisement as it stands,
 * with `roles` (a subset of ADVERT_ROLES) and `custody` (guardian_capable) as asked and a new timestamp - its carrier funded from the bond
 * wallet. No bond is spent and no maturity clock starts. Without `post` both transactions are built and checked (testmempoolaccept);
 * with it, sent. The census reads the new roles once the update is 6 deep.
 */
export async function changeRolesFromWallet({ cli, wallet, network = 'testnet4', secret, pubkey, roles, custody, post = false, key = null, journal = null, nowMs = Date.now(), waitFor = null }) {
  const want = [...new Set((roles || []).map(String))];
  const bad = want.filter((r) => !ADVERT_ROLES.includes(r));
  if (bad.length) return { ok: false, why: `${bad.join(', ')}: not a role an advertisement names (${ADVERT_ROLES.join(', ')})` };
  if (!want.length && !custody) return { ok: false, why: 'a node with no role at all serves nothing: keep at least one' };
  const rt = regtest(cli, { network, wallet: wallet || 'arena' });
  const bonds = rt.bondsOf(secret);
  const bond = inForceOf(bonds);   // the output whose advertisement is in force (kanban #1836), not bonds[0]
  // null: only records the node never signed (kanban #3178, #3182, #3198, #3207) - the same answer as no bond
  if (!bonds.length || !bond) return { ok: false, why: 'this node has no confirmed bond whose advertisement could be updated' };
  // kanban #2182: the seat's own update not mined yet - a change built now would drop the guardians or games it adds
  if (waitFor && inMempool(cli, waitFor)) return { ok: false, why: `this node's own advertisement update ${String(waitFor).slice(0, 16)} is not confirmed yet: change the roles once it is mined` };
  const now = advertInForce(cli, rt, bond, journal ? journal.last('roles') : null);
  const before = { roles: [...(now.roles || [])].sort(), custody: !!now.guardianCapable };
  const after = { roles: want.sort(), custody: custody === undefined ? before.custody : !!custody };
  // CUSTODY OFF NAMES NO GUARDIAN ENDPOINT (advert.js guardianRole: "a node that is not guardian-capable names no guardian_endpoint";
  // measured 2026-10-26, kanban #577: turning the n495 test nodes out of the founding draw was refused before anything was built)
  const advert = () => ({ ...now, roles: after.roles, guardianCapable: after.custody, ...(after.custody ? {} : { guardianEndpoint: '' }), timestamp: BigInt(Date.now()) });
  // THE SAME CHANGE ASKED AGAIN (kanban #1374): a confirmed one reads as "already advertises" above; one sent and not confirmed is answered, not paid twice
  if (post && journal) {
    const was = journal.last('roles');
    if (sameAction(was, { key, what: JSON.stringify(after), nowMs })) { rebroadcast(cli, was.hexes || []); if (txThere(cli, was.txid)) return { ok: true, plan: was.plan, update: { txid: was.txid }, already: true }; }
  }
  // asked before the "already advertises" answer (kanban #2182): the advertisement in force now includes the owner's own change still in the mempool
  if (JSON.stringify(before) === JSON.stringify(after)) return { ok: false, why: 'those are the roles this node already advertises' };
  let plan = null;
  const sent = sendUpdateFromWallet({ cli, rt, secret, bond, advert: advert(), post,
    keep: (hexes, txid, feeSats) => { if (journal) journal.keep('roles', { key, what: JSON.stringify(after), atMs: nowMs, hexes, txid,
      plan: { before, after, bond: `${bond.txid}:${bond.vout}`, feeSats, countsAfter: 6 } }); } });
  if (!sent.ok) return sent;
  plan = { before, after, bond: `${bond.txid}:${bond.vout}`, feeSats: sent.feeSats, countsAfter: 6 };
  return post ? { ok: true, plan, update: { txid: sent.txid } } : { ok: true, plan };
}

/** AN ADVERTISEMENT UPDATE OF `bond`, ITS CARRIER FUNDED FROM THE BOND WALLET: built, checked with testmempoolaccept, and with `post` sent. */
export function sendUpdateFromWallet({ cli, rt, secret, bond, advert, post, keep = () => {} }) {
  // the earliest update with a slash_presig counts, and a later one need not repeat it (5A.3B)
  const prepared = rt.prepareAdvertUpdate(secret, { ...advert, slashPresig: undefined });
  const address = JSON.parse(cli('decodescript', toHex(prepared.spk))).address;
  let funded;
  try { funded = JSON.parse(cli('-named', 'walletcreatefundedpsbt', 'inputs=[]', `outputs=${JSON.stringify([{ [address]: Number(UPDATE_CARRIER_SATS) / 1e8 }])}`,
    `options=${JSON.stringify({ include_unsafe: true, fee_rate: 2 })}`)); }
  catch (e) {
    if (!/Insufficient funds/i.test(String(e.stderr || e.message))) throw e;
    return { ok: false, why: `the bond wallet holds ${walletOf(cli).spendableSats} sat that can be spent, and the update needs about ${UPDATE_CARRIER_SATS + 500n} sat: top it up first` };
  }
  const final = JSON.parse(cli('finalizepsbt', JSON.parse(cli('walletprocesspsbt', funded.psbt)).psbt));
  if (!final.complete) return { ok: false, why: 'the bond wallet did not sign the funding transaction' };
  const d = JSON.parse(cli('decoderawtransaction', final.hex));
  const out = d.vout.find((o) => o.scriptPubKey.hex === toHex(prepared.spk));
  const update = rt.postAdvertUpdate(prepared, { txid: bond.txid, vout: bond.vout }, { utxo: { txid: d.txid, vout: out.n, value: UPDATE_CARRIER_SATS }, feeSats: 1200n });
  const accept = JSON.parse(cli('testmempoolaccept', JSON.stringify([final.hex, update.hex])));
  if (!accept.every((a) => a.allowed)) return { ok: false, why: `the network would refuse it (${accept.map((a) => a['reject-reason']).filter(Boolean).join(', ')}); nothing was sent` };
  const feeSats = String(BigInt(Math.round(Number(funded.fee) * 1e8)) + 1200n);
  if (!post) return { ok: true, feeSats };
  keep([final.hex, update.hex], update.txid, feeSats);   // kept before it is sent (kanban #1374)
  sentUpdates.set(`${bond.txid}:${bond.vout}`, { txid: update.txid, advert });   // the next update builds on it (kanban #2182)
  cli('sendrawtransaction', final.hex);
  cli('sendrawtransaction', update.hex);
  return { ok: true, feeSats, txid: update.txid };
}

/**
 * THE FEDERATIONS THIS NODE'S GUARDIANS SERVE, IN ITS ADVERTISEMENT (kanban #577, 2026-10-23: a founding's record lists the census nodes whose
 * advertisements name the federation, and a seat set up by hand had to have that update posted by hand - the step that kept e2f42eea's
 * founding from counting as hands-free): an advertisement update of the node's newest bond with guardian_of[] set to `guardianOf`
 * ([{ federationId, guardianKey }] as bytes - every federation one of its guardians runs), funded from the bond wallet as the roles are.
 * Answers { ok: false, same: true } when the advertisement says that already.
 */
/**
 * THE SEAT'S ADVERTISEMENT AFTER ITS OWN CHECK: `now` the advertisement in force; guardian_of as asked; the games hosted = those it names
 * and `hostedGames` (32-byte ids), sorted, none removed. Answers { same } when nothing would change, else { advert, before, after, addedGames }.
 */
// `servedOnly` (kanban #4019, ruling 12447): the games named are exactly `hostedGames` - the versions the seat serves (its GET /games listing) -
// so a version it no longer lists leaves the advertisement with the next update; a call naming no game keeps what is named
export function ownAdvertAfter(now, { guardianOf, hostedGames = null, servedOnly = false, nowMs = Date.now() }) {
  const key = (gs) => (gs || []).map((g) => `${toHex(g.federationId)}:${toHex(g.guardianKey)}`).sort().join(',');
  const before = key(now.guardianOf), after = key(guardianOf);
  const had = (now.hostedGames || []).map(toHex);
  const exact = servedOnly && Array.isArray(hostedGames) && hostedGames.length > 0;
  const games = [...new Set([...(exact ? [] : had), ...(hostedGames || []).map(toHex)])].sort();
  const addedGames = games.filter((g) => !had.includes(g)), droppedGames = had.filter((g) => !games.includes(g));
  if (before === after && !addedGames.length && !droppedGames.length) return { same: true };
  return { advert: { ...now, guardianOf: (guardianOf || []).map((g) => ({ federationId: g.federationId, guardianKey: g.guardianKey })),
    hostedGames: games.map((g) => fromHex(g)), timestamp: BigInt(nowMs) }, before, after, addedGames };
}

// AND THE GAMES IT HOSTS (kanban #685, measured 2026-10-27: the seats loaded Up/Down v24 and never announced it, so every v24 round drew only
// the 3 outside nodes that did and none could be seated): `hostedGames` (32-byte ids) are added to what the advertisement names - nothing is
// removed - in the same update as the guardians, so a new game version counts once that update does
// `keep`: the guardians the advertisement names stay, those in `guardianOf` added or their keys made current (a seat's own check, kanban #741:
// one read of the chain answers both the advertisement in force and the update, where the check read it twice); `scan` as regtest takes it
export async function guardianOfFromWallet({ cli, wallet, network = 'testnet4', secret, guardianOf, hostedGames = null, servedOnly = false, post = false, keep = false, scan = null, ownerRoles = null }) {
  const rt = regtest(cli, { network, wallet: wallet || 'arena', scan });
  const bonds = rt.bondsOf(secret);
  const bond = inForceOf(bonds);   // the output whose advertisement is in force (kanban #1836), not bonds[0]
  // null: only records the node never signed, a stranger's dust (kanban #3178, #3182, #3198, #3207) - the same answer as no bond, never a TypeError
  if (!bonds.length || !bond) return { ok: false, noBond: true, why: 'this node has no confirmed bond whose advertisement could be updated' };
  const now = advertInForce(cli, rt, bond, ownerRoles);   // the owner's roles change still in the mempool is kept (kanban #2182)
  if (keep) {
    const want = new Map(((now && now.guardianOf) || []).map((g) => [toHex(g.federationId), g]));
    for (const e of guardianOf || []) want.set(toHex(e.federationId), e);
    guardianOf = [...want.values()];
  }
  const next = ownAdvertAfter(now, { guardianOf, hostedGames, servedOnly });
  if (next.same) return { ok: false, same: true, why: 'the advertisement names these guardians and games already' };
  const { advert, before, after, addedGames } = next;
  const sent = sendUpdateFromWallet({ cli, rt, secret, bond, advert, post });
  if (!sent.ok) return sent;
  const plan = { before, after, addedGames, bond: `${bond.txid}:${bond.vout}`, feeSats: sent.feeSats, countsAfter: 6 };
  return post ? { ok: true, plan, update: { txid: sent.txid } } : { ok: true, plan };
}
