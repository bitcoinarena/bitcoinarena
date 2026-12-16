#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// SERVED_FOREIGN_FILE, END TO END ON A PRIVATE REGTEST (kanban #4894). Never testnet4, never a live seat. Eight nodes bond (template 3 under
// census key 0, dealt among nodes 1..4, 3 of 4) and six run as real `src/main.js`. Node 5 is the bad node: its /site/a.js serves other bytes,
// signed as every page file is (ARENA_DEVNET_FOREIGN_FILE, regtest only). A browser's part is played by the login page's own code
// (verify-page.js createEvidenceBook) over the node's real answer: the tuple is checked and reported to the other seats; from there nothing
// here signs. Each step is timed; block counts are given for testnet4 and mainnet wall time.
//
//   node tools/served-file-regtest.mjs          (from packages/arena-node; SFF_DIR, SFF_BASE_PORT, BITCOIN_BIN)
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, createHash, generateKeyPairSync, sign as edSign } from 'node:crypto';
import { mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { schnorr } from '@noble/curves/secp256k1.js';
import { regtest } from './regtest-bond.mjs';
import { openStore, nodeIdentity } from '../src/store.js';
import { CensusDkg } from '../src/dkg.js';
import { feldmanGroup } from '../src/curve.js';
import { censusOfView } from '../src/roster.js';
import { pageHashesText } from '../src/app-bundle.js';
import * as pubs from '../../arena-installer/src/release-publishers.js';
import { censusKey0Shares } from '../../arena-protocol/src/census-key.js';
import { founderRun } from '../../arena-protocol/src/census-dkg.js';
import { SUPPORTED_PROTOCOL_VERSIONS, TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { encodeRoundContract, decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { holdClocksOf } from '../../arena-protocol/src/slash-presig.js';
import { BOND_TEMPLATE_V3 } from '../../arena-protocol/src/bond-script.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { arbitrationCommitmentIn } from '../../arena-protocol/src/arbitration-tx.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { servedFileStands, readSlashMark, SERVED_FILE_HEADER } from '../../arena-protocol/src/served-file.js';
import { createEvidenceBook } from '../../arena-client/src/verify-page.js';
import { NEXTBLOCK, TRUCK_CORE_HASH, TRUCK_CONFIG_HASH } from '../../nextblock/plugin/nextblock.js';
import { RUN_82_TICKS } from './round-2of2.mjs';
import { CENSUS_KEY_VERSION } from '../../arena-protocol/src/constants.js';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { pocketTicketId } from '../../arena-protocol/src/pocket.js';
import { slashClaimDigest } from '../../arena-protocol/src/served-file.js';
import { fromHex, taggedHash } from '../../arena-protocol/src/hash.js';
import { tweakPoint } from '../src/curve.js';

const env = process.env;
const BIN = env.BITCOIN_BIN || '/srv/arena/bitcoin-31.1/bin';
const BASE = Number(env.SFF_BASE_PORT || 29140), RPC = BASE, P2P = BASE + 1;
const dir = mkdtempSync(join(env.SFF_DIR || '/tmp', 'served-file-regtest-'));
const RT = join(dir, 'chain');
mkdirSync(RT); mkdirSync(join(dir, 'app'));
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const NODES = 8, FIRST = 100000, BAD = 4, REPORTER_SEATS = [5, 0, 1, 2, 3], RUN = [0, 1, 2, 3, 4, 5];
const ports = Array.from({ length: NODES }, (_, i) => BASE + 10 + i);
const stores = ports.map((_, i) => join(dir, `seat-${i + 1}.db`));
const url = (i) => `http://127.0.0.1:${ports[i]}`;
const rpcWords = ['-regtest', `-datadir=${RT}`, `-rpcport=${RPC}`];
const cli = (...a) => execFileSync(join(BIN, 'bitcoin-cli'), [...rpcWords, ...(['listwallets', 'loadwallet', 'createwallet', 'getblockcount', 'stop'].includes(a[0]) ? [] : ['-rpcwallet=arena']), ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const sha = (b) => createHash('sha256').update(b).digest('hex');

let wrong = 0;
const ask = (label, ok, said = '') => { if (!ok) wrong += 1; console.log(`#4894 ${ok ? 'as expected' : 'WRONG      '} | ${label}${said === '' ? '' : ` | ${said}`}`); };
const T0 = Date.now(); const times = [];
const step = (what, sinceMs, blocks = null) => { const ms = Date.now() - sinceMs; times.push({ what, ms, blocks }); console.log(`#4894 TIME ${what}: ${ms} ms${blocks === null ? '' : `, ${blocks} block(s)`}`); };

// THE RELEASE the bad node serves under: a publisher of three keys, two sign; every seat trusts it (ARENA_PAGE_CHECK_PUBLISHERS, regtest)
const keys = [0, 1, 2].map(() => generateKeyPairSync('ed25519'));
const raw = keys.map((k) => toHex(k.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)));
const entry = pubs.entryOf({ name: 'SFF devnet publisher', genesis: { threshold: 2, keys: raw }, sources: [] });
writeFileSync(join(dir, 'trust.json'), JSON.stringify({ format: pubs.PUBLISHERS_FORMAT, follow: entry.id, auto_update: false, publishers: [entry] }));
const FILES = { 'index.html': '<!doctype html><title>lobby</title>', 'a.js': 'console.log("the signed file")', 'verify-sw.js': 'self.x = 1' };
for (const [p, b] of Object.entries(FILES)) writeFileSync(join(dir, 'app', p), b);
const list = pageHashesText({ csp: "default-src 'self'", files: FILES });
writeFileSync(join(dir, 'app', 'PAGE-SHA256SUMS'), list);
const sums = Buffer.from(`${sha(Buffer.from(list))}  PAGE-SHA256SUMS\n`);
writeFileSync(join(dir, 'app', 'SHA256SUMS'), sums);
const sigs = keys.slice(0, 2).map((k, i) => `${raw[i]} ${edSign(null, sums, k.privateKey).toString('base64')}`).join('\n') + '\n';
writeFileSync(join(dir, 'app', 'SHA256SUMS.sigs'), sigs);

const kids = new Map();
function startSeat(i) {
  const log = openSync(`${stores[i]}.log`, 'a');
  kids.set(i, spawn('nice', ['-n', '15', process.execPath, 'src/main.js', String(ports[i]), stores[i]], { cwd: new URL('..', import.meta.url).pathname, stdio: ['ignore', log, log],
    env: { ...env, ARENA_BITCOIND_URL: `http://127.0.0.1:${RPC}`, ARENA_BITCOIND_COOKIE: `${RT}/regtest/.cookie`, ARENA_DONATION_NETWORK: 'regtest', ARENA_FUND_FREE_ROUNDS: '1',
      ARENA_CENSUS_KEY_FIRST_HEIGHT: String(FIRST), ARENA_CENSUS_KEY_0: join(dir, `key0-${i}.json`), ARENA_CENSUS_KEY_EVERY_MS: '1500', ARENA_SLASH_FILE_STEP_MS: '500',
      ARENA_BOND_CLI: [join(BIN, 'bitcoin-cli'), ...rpcWords, '-rpcwallet=arena'].join(','), ARENA_DUTY_POST: 'on', ARENA_DUTY_WALLET: 'arena', ARENA_DUTY_APPS: 'none', ARENA_PAGE_CHECK: '0',
      ARENA_APP_DIR: join(dir, 'app'), ARENA_PAGE_CHECK_PUBLISHERS: join(dir, 'trust.json'), ARENA_SERVED_FILE_VERSION_IN_FORCE: String(TWO_ZERO_VERSION), ARENA_SERVED_FILE_GOSSIP_MS: '2000',
      ...(i === BAD ? { ARENA_DEVNET_FOREIGN_FILE: 'a.js' } : {}),
      ARENA_APPS: new URL('../../nextblock/plugin/nextblock.js', import.meta.url).pathname } }));
}
const up = async (i) => { for (let t = 0; t < 120; t++) { try { if ((await fetch(`${url(i)}/identity`, { signal: AbortSignal.timeout(3000) })).ok) return; } catch { /* not yet */ } await wait(500); } throw new Error(`seat ${i + 1} did not come up`); };
const until = async (what, fn, tries = 120, everyMs = 1000) => { let last = ''; for (let t = 0; t < tries; t++) { try { const got = await fn(); if (got) return got; } catch (e) { last = e.message; } await wait(everyMs); } throw new Error(`never: ${what} ${last}`); };
const stopAll = async () => { for (const k of kids.values()) k.kill('SIGTERM'); await wait(2000); try { cli('stop'); } catch { /* gone */ } await wait(1500); };

try {
  spawn(join(BIN, 'bitcoind'), ['-regtest', `-datadir=${RT}`, `-rpcport=${RPC}`, `-port=${P2P}`, '-listen=0', '-listenonion=0', '-txindex=1', '-fallbackfee=0.0001', '-server=1'], { stdio: 'ignore' });
  for (let t = 0; t < 60; t++) { try { cli('listwallets'); break; } catch { await wait(500); } }
  try { cli('createwallet', 'arena'); } catch { /* there */ }
  const rt = regtest(cli);
  rt.mine(250);
  const ids = stores.map((s) => { const db = openStore(s); const id = nodeIdentity(db); db.close(); return id; });
  const pub = ids.map((id) => schnorr.getPublicKey(id.secret));
  // KEY 0 among nodes 1..4
  const founders = [0, 1, 2, 3].map((i) => ({ secret: ids[i].secret, key: pub[i] }));
  const run = founderRun(censusKey0Shares({ holders: founders.map((f) => f.key), threshold: 3 }));
  const dkgs = founders.map((f) => new CensusDkg({ key: f.key, secret: f.secret, run, curve: feldmanGroup, random: (n) => new Uint8Array(randomBytes(n)) }));
  const deals = []; for (const d of dkgs) deals.push((await d.deal()).bytes);
  for (const d of dkgs) for (const b of deals) await d.accept(b);
  for (const d of dkgs) d.check();
  const said = dkgs.map((d) => d.statement()); const made = dkgs.map((d) => d.finish(said));
  const key0 = made[0].groupPublicKey.subarray(1), key = toHex(key0);
  const genesis = { publicKey: key, holders: founders.map((f) => toHex(f.key)), threshold: 3 };
  for (let i = 0; i < NODES; i++) { const m = i < 4 ? made[i] : null; writeFileSync(join(dir, `key0-${i}.json`), JSON.stringify({ ...genesis, ...(m ? { held: { runId: toHex(run.runId), negated: !!m.negated, shares: [...m.shares].map(([x, v]) => [x, v.toString(16)]), commitments: m.commitments.map(toHex) } } : {}) })); }
  for (let i = 0; i < NODES; i++) {
    const p = rt.postBond(ids[i].secret, { endpoint: `ws://127.0.0.1:${ports[i]}`, bondSats: 100000n, fundBtc: '0.02', protocolVersions: [...SUPPORTED_PROTOCOL_VERSIONS], operatorId: `op${i}`, slackBlocks: 12, template: BOND_TEMPLATE_V3, censusKey: key0 });
    rt.include([p.hex, rt.postBondPresig(ids[i].secret, p).hex]);
  }
  rt.mine(3);
  const base = { networkId: NETWORK_ID_REGTEST, configHash: new Uint8Array(32), censusConfirmations: 1, gameVerifySlots: 7, settlementSlots: 7, gameId: new Uint8Array(32), simCoreHash: new Uint8Array(32), randomnessRule: 'bitcoin-block-hash',
    objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example/sff'],
    donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 0, censusRoot: new Uint8Array(32), stakeMsat: 0n, bondMinSats: 50000n, blockTicks: 82, exposureReference: 1000,
    corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, protocolVersion: TWO_ZERO_VERSION, nodes: [], committeeTimeMs: 1n, startTimeMs: 2n, entryCloseMs: 2n };
  const standing = { network: 'regtest', standingKeys: [{ epoch: 0, publicKey: key0, height: 0 }] };
  const censusAt = (h) => censusOfView(rt.blocksFrom(0, h), decodeRoundContract(encodeRoundContract({ ...base, censusHeight: h })), standing);
  const c0 = censusAt(rt.height());
  ask('the bad node counts in the census before', c0.ok && c0.entries.some((e) => toHex(e.pubkey) === toHex(pub[BAD])), c0.ok ? `${c0.entries.length} entries` : c0.why);

  for (const i of RUN) startSeat(i);
  for (const i of RUN) await up(i);
  const mining = { on: true }; (async () => { while (mining.on) { try { rt.mine(1); } catch { /* busy */ } await wait(1500); } })();
  await wait(8000); mining.on = false; await wait(2000);
  console.log(`#4894 ${RUN.length} seats up at height ${rt.height()}`);

  // 0. A ROUND THE BAD NODE HOSTS A PLAYER'S POCKET FOR: its seats (holders 1..4 and node 6) name it; the pocket ticket is signed by them as
  // POST /pocket-ticket signs it - here by their own keys, because a federation-less regtest has no paid round of 40 for the door to sign on
  const H0 = rt.height(), now0 = BigInt(Date.now());
  const seatIdx = [0, 1, 2, 3, 5];
  const rbase = { networkId: NETWORK_ID_REGTEST, configHash: TRUCK_CONFIG_HASH, censusConfirmations: 1, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK.gameId, simCoreHash: TRUCK_CORE_HASH, randomnessRule: 'bitcoin-block-hash',
    objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example/sff'],
    donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: H0, censusRoot: new Uint8Array(32), stakeMsat: 0n, bondMinSats: 50000n, blockTicks: RUN_82_TICKS, exposureReference: 1000,
    corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, protocolVersion: CENSUS_KEY_VERSION, nodes: seatIdx.map((i) => pub[i]),
    committeeTimeMs: now0 + 5000n, startTimeMs: now0 + 900000n, entryCloseMs: now0 + 900000n };
  const rcen = censusOfView(rt.blocksFrom(0, H0), decodeRoundContract(encodeRoundContract(rbase)), standing);
  const rbody = encodeRoundContract({ ...rbase, censusRoot: rcen.root });
  const rid = toHex(roundId(decodeRoundContract(rbody)));
  const posted = await Promise.all(RUN.map((i) => fetch(`${url(i)}/round`, { method: 'POST', body: rbody, signal: AbortSignal.timeout(30000) }).then(async (x) => `${x.status}${x.ok ? '' : ` ${(await x.text()).slice(0, 120)}`}`, (e) => `error ${e.message}`)));
  console.log(`#4894 the round ${rid.slice(0, 16)} posted: ${posted.join(' | ')}`);
  const playerSecret = Uint8Array.from(taggedHash('ARENA/test/SffPlayer', Uint8Array.of(1)));
  const player = toHex(schnorr.getPublicKey(playerSecret));
  const ticket = { hoster: toHex(pub[BAD]), round: rid, player, amountMsat: '50000000', expiryMs: String(rbase.entryCloseMs) };
  const tid = pocketTicketId({ hoster: pub[BAD], round: fromHex(rid), player: fromHex(player), amountMsat: 50000000n, expiryMs: rbase.entryCloseMs });
  // the seats as the seat stores the round (its seated nodes), each that is not the hoster signing as POST /pocket-ticket would
  const held = decodeRoundContract(new Uint8Array(await (await fetch(`${url(0)}/round?id=${rid}`)).arrayBuffer()));
  const signers = held.nodes.map((k) => pub.findIndex((p) => toHex(p) === toHex(k))).filter((i) => i >= 0 && i !== BAD);
  console.log(`#4894 the round's seats: ${held.nodes.length}, signing the pocket ticket: ${signers.length}`);
  const ticketSigs = signers.map((i) => ({ seat: toHex(pub[i]), sig: toHex(schnorr.sign(tid, ids[i].secret)) }));
  const payTo = toHex(Uint8Array.from([0x51, 0x20, ...tweakPoint(fromHex(player), taggedHash('TapTweak', fromHex(player))).outputKey]));

  // 1. THE BROWSER NOTICES: the bad node's own answer, its signature checked as the login page checks it
  let t = Date.now();
  const r = await fetch(`${url(BAD)}/site/a.js`);
  const body = Buffer.from(await r.arrayBuffer());
  const st = servedFileStands(r.headers.get(SERVED_FILE_HEADER), { origin: url(BAD), path: '/site/a.js', bodyHash: sha(body), node: pub[BAD], nowMs: Date.now(), verify: (s, m, k) => schnorr.verify(s, m, k) });
  ask('the bad node signs the changed file it serves', st.ok && sha(body) !== sha(Buffer.from(FILES['a.js'])), st.why || `sha256 ${sha(body).slice(0, 16)}`);
  step('1 the page notices (fetch + signature + hash)', t);

  // 2. REPORTED AT ONCE to several seats, never the accused, until one holds it
  t = Date.now();
  const mem = new Map();
  const book = createEvidenceBook({ kv: { get: async (k) => mem.get(k), put: async (k, v) => { mem.set(k, v); } } });
  const item = { tuple: st.tuple, sums: sums.toString(), sigs, pageHashes: list };
  await book.add(item);
  const rep = await book.report(item, [url(BAD), ...REPORTER_SEATS.map(url)]);
  ask('a seat holds the offence', rep.confirmed, `held by ${rep.by.length} of ${rep.asked} seats asked`);
  step('2 evidence held by an honest seat', t);

  // 3. THE START: a seat files it, the holders judge it themselves and sign with FROST, Bitcoin takes it - with the SLASH mark
  t = Date.now();
  const bond = c0.entries.find((e) => toHex(e.pubkey) === toHex(pub[BAD]));
  const started = await until('the start in the mempool', async () => {
    for (const x of JSON.parse(cli('getrawmempool'))) { const tx = parseTransaction(Buffer.from(cli('getrawtransaction', x), 'hex')); if (tx.inputs.some((i) => toHex(i.previousTxid) === toHex(bond.txid) && i.previousVout === bond.vout)) return { x, tx }; }
    return null;
  }, 180);
  step('3 slash decided and the start broadcast (filer + FROST of key 0)', t);
  const mark = readSlashMark(arbitrationCommitmentIn(started.tx.outputs).hint);
  ask('the start carries the SLASH mark naming the bad node', !!mark && toHex(mark.key) === toHex(pub[BAD]));
  t = Date.now();
  rt.mine(1);
  const startHeight = rt.height();
  ask('Bitcoin took it', JSON.parse(cli('getrawtransaction', started.x, '1')).confirmations === 1);
  step('4 start confirmed', t, 1);

  // THE PLAYER CLAIMS ITS STAKE at once, to every seat, with its pocket ticket and its key's signature over (slash, payout)
  t = Date.now();
  const claimSig = toHex(schnorr.sign(slashClaimDigest({ slashId: rep.proof, payTo }), playerSecret));
  const claimed = await until('the seats take the claim', async () => {
    const got = await Promise.all(REPORTER_SEATS.map((i) => fetch(`${url(i)}/slash-claim`, { method: 'POST', body: JSON.stringify({ slash: rep.proof, ticket, sigs: ticketSigs, payTo, sig: claimSig }) })
      .then(async (x) => ({ ok: x.ok, why: x.ok ? '' : (await x.json().catch(() => ({}))).why }))));
    const n = got.filter((g) => g.ok).length;
    if (n < REPORTER_SEATS.length) console.log(`#4894 claim: ${n} of ${REPORTER_SEATS.length} - ${got.map((g) => g.why).filter(Boolean)[0] || ''}`);
    return n === REPORTER_SEATS.length ? n : null;
  }, 60, 2000);
  ask('every honest seat holds the player\'s claim', claimed === REPORTER_SEATS.length);
  step('5 claim held at every seat', t);

  // 5. THE CENSUS BAR at 6 deep, read off the chain
  t = Date.now();
  rt.mine(4);
  const before = censusAt(startHeight + 4);
  ask('5 deep: not barred yet (the hold still counts)', before.ok && before.entries.some((e) => toHex(e.pubkey) === toHex(pub[BAD])));
  rt.mine(1);
  const barred = censusAt(rt.height());
  ask('6 deep: every census leaves the bad node out', barred.ok && !barred.entries.some((e) => toHex(e.pubkey) === toHex(pub[BAD])) && barred.excluded.some((e) => e.step === 'barred'));
  step('5 census bar (6 deep)', t, 5);

  // 6. THE FALLBACK: the hold leaves for the escrow after slash_fallback_blocks
  t = Date.now();
  const clocks = holdClocksOf(NETWORK_ID_REGTEST);
  rt.mine(Math.max(0, startHeight + clocks.fallbackBlocks - rt.height()));
  const fallback = await until('the fallback in the mempool', async () => {
    for (const x of JSON.parse(cli('getrawmempool'))) { const d = JSON.parse(cli('getrawtransaction', x, '1')); if (d.vin.some((v) => v.txid === started.x && v.vout === 0)) return { x, d }; }
    rt.mine(1); return null;
  }, 180, 2000);
  rt.mine(1);
  const toPlayer = fallback.d.vout.find((v) => v.scriptPubKey.hex === payTo);
  ask('the fallback out of the hold pays the known claim itself, the rest to the escrow', JSON.parse(cli('getrawtransaction', fallback.x, '1')).confirmations === 1 && !!toPlayer && Math.round(toPlayer.value * 1e8) === 50000,
    `${fallback.d.vout.length} outputs, ${toPlayer ? Math.round(toPlayer.value * 1e8) : 0} sat to the player`);
  step('6 fallback confirmed: the player\'s stake paid back in it', t, rt.height() - startHeight);
  console.log(`#4894 clocks: hold ${clocks.holdBlocks}, fallback ${clocks.fallbackBlocks}, return ${clocks.returnBlocks} blocks (regtest)`);

  // 7. A LATER CLAIM takes the escrow path: a second player's pocket ticket, claimed after the fallback, paid once the escrow's leaf opens
  t = Date.now();
  const p2 = Uint8Array.from(taggedHash('ARENA/test/SffPlayer', Uint8Array.of(2))), player2 = toHex(schnorr.getPublicKey(p2));
  const ticket2 = { ...ticket, player: player2, amountMsat: '20000000' };
  const tid2 = pocketTicketId({ hoster: pub[BAD], round: fromHex(rid), player: fromHex(player2), amountMsat: 20000000n, expiryMs: rbase.entryCloseMs });
  const held2 = decodeRoundContract(new Uint8Array(await (await fetch(`${url(0)}/round?id=${rid}`)).arrayBuffer()));
  const signers2 = held2.nodes.map((k) => pub.findIndex((x) => toHex(x) === toHex(k))).filter((i) => i >= 0 && i !== BAD);
  const sigs2 = signers2.map((i) => ({ seat: toHex(pub[i]), sig: toHex(schnorr.sign(tid2, ids[i].secret)) }));
  const payTo2 = toHex(Uint8Array.from([0x51, 0x20, ...tweakPoint(fromHex(player2), taggedHash('TapTweak', fromHex(player2))).outputKey]));
  const sig2 = toHex(schnorr.sign(slashClaimDigest({ slashId: rep.proof, payTo: payTo2 }), p2));
  const took2 = await Promise.all(REPORTER_SEATS.map((i) => fetch(`${url(i)}/slash-claim`, { method: 'POST', body: JSON.stringify({ slash: rep.proof, ticket: ticket2, sigs: sigs2, payTo: payTo2, sig: sig2 }) })
    .then(async (x) => { if (!x.ok) console.log(`#4894 later claim at seat ${i + 1}: ${(await x.json().catch(() => ({}))).why}`); return x.ok; })));
  ask('every seat takes the later claim', took2.every(Boolean));
  const fallbackHeight = rt.height();
  // in the mempool, or already in one of the last blocks this loop mined
  const findPay = (script) => {
    const ids = [...JSON.parse(cli('getrawmempool'))];
    const tip = rt.height();
    for (let h = tip; h > tip - 3; h--) ids.push(...JSON.parse(cli('getblock', cli('getblockhash', String(h)), '1')).tx);
    for (const x of ids) { const d = JSON.parse(cli('getrawtransaction', x, '1')); const o = d.vout.find((v) => v.scriptPubKey.hex === script); if (o) return { x, d, sats: Math.round(o.value * 1e8) }; }
    return null;
  };
  const paid = await until('the later stake paid back from the escrow', async () => { const f = findPay(payTo2); if (f) return f; rt.mine(1); return null; }, 240, 1500);
  if (!(JSON.parse(cli('getrawtransaction', paid.x, '1')).confirmations >= 1)) rt.mine(1);
  ask('the later player is paid its stake from the escrow', paid.sats === 20000 && JSON.parse(cli('getrawtransaction', paid.x, '1')).confirmations >= 1 && !paid.d.vout.some((v) => v.scriptPubKey.hex === payTo),
    `${paid.sats} sat, the first player not paid twice, tx ${paid.x.slice(0, 16)}`);
  ask('the payout names the slash it pays', paid.d.vout[0].scriptPubKey.hex.includes(`41524e02${rep.proof}`));
  step('7 a later claim paid from the escrow (its leaf\'s CSV) confirmed', t, rt.height() - fallbackHeight);
} catch (e) { wrong += 1; console.error(`#4894 stopped: ${e.stack}`); }
console.log(`#4894 logs and chain in ${dir}`);
console.log(JSON.stringify({ totalMs: Date.now() - T0, times }));
await stopAll();
console.log(wrong ? `#4894 ${wrong} wrong` : '#4894 all as expected');
process.exit(wrong ? 1 : 0);
