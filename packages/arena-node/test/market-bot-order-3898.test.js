// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3898: A PAID UP OR DOWN ORDER PLACED WITH tools/market-bot.mjs ON THE 2.0 DEVNET. #3981 made devnet.mjs open a paid Up or Down window
// (/open-paid?game=btc-updown-15m) and settled plain picks there; an order of the bot never reached a seat's book, for three reasons of the bot:
//  1. ITS FEE. On 2.0 no compiled table knows a game (§25A.2, kanban #3967): the market's fee is its signed manifest's, held from the seats'
//     GET /games. The bot held none, so join.js feeBpsForRound read the round (protocol 40, of a game unknown to it) as a protocol-27 game
//     round and charged its whole 10 % - every seat refused the order on its fee (#3981 met the same with tn4-rps-paid MARKET=1).
//  2. ITS ENTRY PROOF (kanban #3824, ENTRY_PROOF_VERSION 40): a 2.0 seat takes an entry of a round of protocol 40 or later only with the session
//     key's signature over the entry id. The bot sent none.
//  3. ITS BOT MARK: every order was told to the LIVE explorer (mark-bot.mjs) by the admin code - a devnet's regtest entries too.
// The order here is built by the bot's own code (tools/market-order.mjs: holdMarkets, orderSplit, orderEntry) for the devnet's own Up or Down
// app (packages/btc-updown, the DEVNET_APPS module) at the devnet's market round shape (devnet.mjs fieldsOf for a market, protocol 40), and
// handed to a seat's real entry door (Round.enter, as POST /entry does with the x-arena-entry-proof header).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { Round } from '../src/round.js';
import { openStore } from '../src/store.js';
import { feldmanGroup } from '../src/curve.js';
import { GAME as UPDOWN } from '../../btc-updown/plugin/btc-updown.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { encodeManifest } from '../../arena-protocol/src/manifest.js';
import { dealHandout, encodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { heldGame, clearHeldGames } from '../../arena-protocol/src/game-registry.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { ENTRY_PROOF_HEADER, entryProofFromHeader } from '../../arena-protocol/src/entry-proof.js';
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { TICK } from '../../arena-protocol/src/order-book.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { returnAskDigest } from '../../arena-protocol/src/return-ask.js';
import { feeBpsForRound, playerFor } from '../../arena-client/src/join.js';
import { holdMarkets, orderSplit, orderEntry, marksLive } from '../tools/market-order.mjs';

const b32 = (n) => new Uint8Array(32).fill(n);
const rand = (n) => Uint8Array.from({ length: n }, () => Math.floor(Math.random() * 256));
const PERIOD = BigInt(UPDOWN.manifest.roundPeriodMs);
const CLOSE = 1788201000000n - (1788201000000n % PERIOD) + PERIOD;   // a grid point: the window's end, its entry close
// THE DEVNET'S PAID MARKET ROUND (devnet.mjs /open-paid?game=btc-updown-15m: no core, no config, no run, protocol 40, its entry close on the grid)
const ROUND = {
  networkId: NETWORK_ID_REGTEST, protocolVersion: 40, gameId: UPDOWN.gameId, simCoreHash: new Uint8Array(32), configHash: new Uint8Array(32), blockTicks: 0,
  censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 1900, publicationRelays: [], donationSetId: b32(0xd0), censusHeight: 900, censusRoot: b32(2),
  committeeTimeMs: CLOSE - PERIOD - 400000n, randomnessRule: 'bitcoin-block-hash', bondMinSats: 100000n, exposureReference: 12451840, corridorHalfWidth: 3014656,
  spawnFreeRadius: 1441792, timeFloor: 16384, timeCeil: 98304, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [],
  startTimeMs: CLOSE - PERIOD - 60000n, entryCloseMs: CLOSE, stakeMsat: 10000000n,
  marketKind: 'book',   // kanban #4410: a market round at 40 names its kind - Up or Down is a book
};
const RID = roundId(ROUND);
// the seats' GET /games, as server.js answers it: each hosted game's id, name and signed manifest
const seats = (games) => ({ nodes: ['http://seat-1.test', 'http://seat-2.test'], fetcher: async (u) => {
  if (!String(u).endsWith('/games')) return new Response('no', { status: 404 });
  return new Response(JSON.stringify({ node: toHex(b32(9)), games: games.map((g) => ({ id: toHex(g.gameId), name: g.name, attested: true, manifest: toHex(encodeManifest(g.manifest)) })) }),
    { status: 200, headers: { 'content-type': 'application/json' } });
} });

// one order of the bot's ladder: Down at 48 cents, 100 shares, its stake by the market's own rate (book-bot.js stakeFor)
const orderOf = async (split, stakeMsat, signers) => {
  const preimage = (() => { for (;;) { const s = rand(32); const v = scalarFrom32(s); if (v > 0n && v < FIELD) return s; } })();
  const player = ed25519.getPublicKey(rand(32));
  const e = rand(32);
  const dealt = await dealHandout({ preimage, signerNodes: signers, roundId: RID, playerPubkey: player, ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e),
    coefficients: Array.from({ length: 4 }, () => scalarFrom32(rand(32)) % FIELD), needed: 5, curve: feldmanGroup });
  return { dealt, made: orderEntry({ rid: RID, c: ROUND, player, session: ed25519.utils.randomSecretKey(), preimage, rung: { outcome: 1, price: 48n * TICK, stakeMsat }, split,
    handout: dealt.handout, entryFields: { stakeLockOutpoint: { txid: rand(32), outIdx: 0n }, feeLockOutpoint: { txid: rand(32), outIdx: 1n }, feePreimage: rand(32) },
    claimKeyRef: b32(0x64) }) };
};

test('#3898 market-bot: an Up or Down order on the 2.0 devnet pays the market\'s own fee from its signed manifest and carries its entry proof - a seat takes it', async () => {
  clearHeldGames();
  const STAKE = 4_900_000n;   // 100 shares at 48 c and the market's 1 %, about what stakeFor makes
  // BEFORE THE SEATS' MANIFESTS ARE HELD: the bot's old rate (feeBpsForRound of a round unknown to it) is a game round's 10 %, and the bot's
  // order split now refuses to guess any rate
  const oldBps = feeBpsForRound({ ...ROUND, orderStakeMsat: STAKE });
  assert.notEqual(oldBps, 100, 'precondition: unheld, the page code does not know the market\'s rate');
  assert.throws(() => orderSplit(ROUND, STAKE), /no seat served the signed manifest/);

  // HELD FROM THE SEATS' GET /games (games.js fetchGames: its id and its developer's signature checked)
  const got = await holdMarkets({ ...seats([UPDOWN]), game: 'btc-updown-15m' });
  assert.deepEqual(got.held, [toHex(UPDOWN.gameId)], `the seats' Up or Down manifest is held: ${JSON.stringify(got.refused)}`);
  assert.ok(heldGame(UPDOWN.gameId), 'the manifest is in the registry the page code reads');
  const split = orderSplit(ROUND, STAKE);
  const terms = UPDOWN.manifest.marketTerms;
  assert.equal(split.feeBps, terms.nodeFeeBps + terms.donationBps, 'the market\'s node fee and donation together');
  assert.equal(split.feeMsat, entryFeeMsat(STAKE, split.feeBps));
  assert.equal(split.donationMsat, 0n);

  // A SEAT'S REAL ENTRY DOOR (Round.enter, as POST /entry hands it the x-arena-entry-proof header)
  const clock = { ms: Number(CLOSE - PERIOD / 2n) };   // inside the market window
  const round = new Round(openStore(':memory:'), () => clock.ms, { plugins: [UPDOWN] });
  round.db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)').run(RID, encodeRoundContract(ROUND), 1);
  const signers = Array.from({ length: 7 }, (_, k) => feldmanGroup.pointX(b32(0x21 + k)));
  const enter = ({ dealt, made }, proof) => {
    round.rememberHandout({ id: handoutId(dealt.handout), roundId: RID, bytes: encodeHandout(dealt.handout) });
    try { round.enter(made.entry, { proof }); return 'taken'; } catch (e) { return e.message; }
  };
  const bot = await orderOf(split, STAKE, signers);
  const proof = entryProofFromHeader(bot.made.headers[ENTRY_PROOF_HEADER]);
  assert.ok(proof, 'the order carries its entry proof in the header POST /entry reads');
  // what the bot sent before: the rate it guessed, and no proof - each alone refused
  const guessed = await orderOf({ ...split, feeMsat: entryFeeMsat(STAKE, oldBps) }, STAKE, signers);
  const saidGuessed = enter(guessed, entryProofFromHeader(guessed.made.headers[ENTRY_PROOF_HEADER]));
  assert.notEqual(saidGuessed, 'taken', 'an order charged the guessed rate is refused');
  const noProof = await orderOf(split, STAKE, signers);
  assert.match(enter(noProof, null), /entry proof/, 'an order of a protocol-40 round without its entry proof is refused');
  // and the bot's order is taken, with its pick and its limit
  assert.equal(enter(bot, proof), 'taken', 'the seat takes the bot\'s order');
  const held = round.entriesOf(RID).find((r) => toHex(r.entryId) === toHex(bot.made.eid));
  assert.ok(held, 'the order is held under its id');
  assert.equal(held.entry.pick, 1);
  assert.equal(BigInt(held.entry.limitPrice), 48n * TICK);
  console.log('  FACTS #3898:', JSON.stringify({ oldBps, feeBps: split.feeBps, guessed: saidGuessed.slice(0, 100), entry: toHex(bot.made.eid).slice(0, 16) }));
  clearHeldGames();
});

test('#3898 market-bot: a devnet order is never told to the live explorer', () => {
  assert.equal(marksLive(ROUND), false, 'a regtest round');
  assert.equal(marksLive({ ...ROUND, networkId: NETWORK_ID_TESTNET4 }), true, 'a testnet4 round is still marked bot');
});

test('#3898 market-bot.mjs places its orders through market-order.mjs: the held manifest\'s rate, the entry proof, no devnet bot mark', () => {
  const src = readFileSync(new URL('../tools/market-bot.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /feeBpsForRound\(/, 'the bot no longer guesses the rate from the page code alone');
  assert.match(src, /const split = orderSplit\(c, rung\.stakeMsat\)/, 'the order split is the held market\'s');
  assert.match(src, /orderEntry\(\{/, 'the entry is built by orderEntry');
  assert.match(src, /\/entry`, \{ method: 'POST', body: encodeEntryContract\(entry\), headers: proofHeaders/, 'POST /entry carries the entry proof');
  assert.match(src, /if \(marksLive\(c\)\) markBot\(/, 'a devnet order is not marked at the live explorer');
  assert.match(src, /await holdManifestsOf\(windows\)/, 'the seats\' manifests are held before a window is quoted');
});

// page-lock.js stood in for: the look finds something owed, the collect asks for the signature as the page's own does (askerOf) and writes
// what came of it to `out`
const here = (p) => new URL(p, import.meta.url).href;
const pageLockStub = (out, lockId) => `import { writeFileSync } from 'node:fs';
import { returnAsker } from '${here('../../arena-client/src/lock-return.js')}';
import { playerFor } from '${here('../../arena-client/src/join.js')}';
const b = (n) => new Uint8Array(32).fill(n), pk = (n) => Uint8Array.from([2, ...b(n)]);
const lock = { outpoint: { txid: b(0x11), outIdx: 0n }, fields: { paymentImage: { kind: 'hash', bytes: b(0x12) }, amountMsat: 1000n, claimPk: pk(0x13), refundPk: pk(0x14), expiration: 2000 } };
export const saveLock = () => {};
export const lookOwed = async () => ({ final: false, payoutMsat: 1000n, stakeMsat: 0n, refundMsat: 0n });
export async function collectOwed({ round, roundId, seed, curve, order }) {
  let said;
  try {
    const player = playerFor({ ...round, id: roundId }, { seed, curve, order });
    const ask = returnAsker({ round, roundId, player, curve, own: async () => [lock], held: async () => false, locks: null });
    said = { signature: await ask.sign('${lockId}', lock) };
  } catch (e) { said = { error: e.message }; }
  writeFileSync(${JSON.stringify(out)}, JSON.stringify(said));
}\n`;

// kanban #8605: WHAT AN ORDER WON IS SIGNED FOR WITH THE CURVE THE BOT HANDS TO collectOwed (lock-return.js sign, curve.signSchnorr). The
// bot itself runs one pass (ONCE) with a due order; only page-lock.js is stood in for, by one that takes that curve and lets the real
// returnAsker sign with it. The seats, the wallet's wasm and the app's pricing are stubs.
test('#8605 market-bot: the curve its collect pass hands to collectOwed signs the ask for the stake back, under the order\'s own key', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-collect-8605-'));
  const put = (name, text) => { writeFileSync(join(dir, name), text); return join(dir, name); };
  const seed = b32(0x5e), out = join(dir, 'asked.json');
  const lock = { outpoint: { txid: b32(0x11), outIdx: 0n }, fields: { paymentImage: { kind: 'hash', bytes: b32(0x12) }, amountMsat: 1000n, claimPk: Uint8Array.from([2, ...b32(0x13)]), refundPk: Uint8Array.from([2, ...b32(0x14)]), expiration: 2000 } };
  const lockId = toHex(b32(0x22));
  put('seed.hex', toHex(seed));
  put('orders.json', JSON.stringify([{ round: toHex(RID), order: 3, windowEndMs: Number(CLOSE) }]));
  put('invite.txt', 'fed1stub');
  put('book-bot.mjs', 'export const fairUp = () => 0.5, quoteLadder = () => [], stakeFor = () => 0n;\n');
  put('blwp_lock_client_bg.wasm', '');
  put('blwp_lock_client.js', `export default async () => {};
export class LockClient { static federationIdOf() { return '${toHex(b32(7))}'; } static async join() { return new LockClient(); } static async open() { return new LockClient(); }
  async balanceMsat() { return 0n; } }\n`);
  const pageLock = put('page-lock-stub.mjs', pageLockStub(out, lockId));
  const preload = put('preload.mjs', `import { registerHooks } from 'node:module';
registerHooks({ resolve: (spec, ctx, next) => (spec.endsWith('/arena-client/src/page-lock.js') && String(ctx.parentURL).endsWith('/tools/market-bot.mjs')
  ? { url: ${JSON.stringify(new URL(`file://${pageLock}`).href)}, shortCircuit: true } : next(spec, ctx)) });
globalThis.fetch = async (u) => (String(u).includes('/round?id=')
  ? new Response(Buffer.from('${toHex(encodeRoundContract(ROUND))}', 'hex')) : new Response('no', { status: 404 }));\n`);
  const ran = spawnSync(process.execPath, ['--import', preload, fileURLToPath(new URL('../tools/market-bot.mjs', import.meta.url))], {
    encoding: 'utf8', timeout: 60000,
    env: { PATH: process.env.PATH, TMPDIR: dir, ONCE: '1', NODES: 'http://seat-1.test', BOOK_BOT: join(dir, 'book-bot.mjs'), BOT_DIR: dir, INVITE_FILE: join(dir, 'invite.txt'), WASM_PKG: dir },
  });
  assert.ok(existsSync(out), `the bot's collect pass reached collectOwed:\n${ran.stdout}${ran.stderr}`);
  const said = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(said.error, undefined, 'signing with the bot\'s curve');
  // the key the order was placed under (playerFor at placing) is the one whose signature the guardians get
  const { pubkey } = playerFor({ ...ROUND, id: RID }, { seed, curve: feldmanGroup, order: 3 });
  const digest = returnAskDigest({ networkId: ROUND.networkId, roundId: RID, lockId: fromHex(lockId), outpoint: lock.outpoint, fields: lock.fields });
  assert.ok(said.signature && schnorr.verify(fromHex(said.signature), digest, pubkey), 'the ask is signed by the order\'s own key');
});

// kanban #8605, the second place: the order tool (arena-order.mjs collectOrder, which polymarket-adapter.mjs runs) collects the same way
test('#8605 arena-order: the curve collectOrder hands to collectOwed signs the ask for the stake back, under the order\'s own key', () => {
  const dir = mkdtempSync(join(tmpdir(), 'order-collect-8605-'));
  const put = (name, text) => { writeFileSync(join(dir, name), text); return join(dir, name); };
  const seed = b32(0x5e), out = join(dir, 'asked.json');
  const lockId = toHex(b32(0x22));
  const pageLock = put('page-lock-stub.mjs', pageLockStub(out, lockId));
  const preload = put('preload.mjs', `import { registerHooks } from 'node:module';
registerHooks({ resolve: (spec, ctx, next) => (spec.endsWith('/arena-client/src/page-lock.js') && String(ctx.parentURL).endsWith('/tools/arena-order.mjs')
  ? { url: ${JSON.stringify(new URL(`file://${pageLock}`).href)}, shortCircuit: true } : next(spec, ctx)) });\n`);
  const tool = put('collect.mjs', `import { collectOrder } from '${here('../tools/arena-order.mjs')}';
import { decodeRoundContract, roundId } from '${here('../../arena-protocol/src/contracts.js')}';
const c = decodeRoundContract(Buffer.from('${toHex(encodeRoundContract(ROUND))}', 'hex'));
await collectOrder({ nodes: [], roundHex: '${toHex(RID)}', orderIndex: 3, kept: new Map([['${toHex(RID)}:round', { c, rid: roundId(c) }]]),
  wallet: { invite: 'fed1stub', seed: new Uint8Array(32).fill(0x5e), LockClient: null, storage: null, lc: {} } });\n`);
  const ran = spawnSync(process.execPath, ['--import', preload, tool], { encoding: 'utf8', timeout: 60000, env: { PATH: process.env.PATH, TMPDIR: dir } });
  assert.ok(existsSync(out), `collectOrder reached collectOwed:\n${ran.stdout}${ran.stderr}`);
  const said = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(said.error, undefined, 'signing with the order tool\'s curve');
  const { pubkey } = playerFor({ ...ROUND, id: RID }, { seed, curve: feldmanGroup, order: 3 });
  const digest = returnAskDigest({ networkId: ROUND.networkId, roundId: RID, lockId: fromHex(lockId), outpoint: { txid: b32(0x11), outIdx: 0n },
    fields: { paymentImage: { kind: 'hash', bytes: b32(0x12) }, amountMsat: 1000n, claimPk: Uint8Array.from([2, ...b32(0x13)]), refundPk: Uint8Array.from([2, ...b32(0x14)]), expiration: 2000 } });
  assert.ok(said.signature && schnorr.verify(fromHex(said.signature), digest, pubkey), 'the ask is signed by the order\'s own key');
});
