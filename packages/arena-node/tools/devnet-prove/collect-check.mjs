// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A SETTLED DEVNET ROUND OWES ONE TEST PLAYER, LOOKED AT AND COLLECTED AS THE WALLET FRAME DOES IT - NO BROWSER (kanban #5949).
// A framed entry (protocol 42, pocket mode) is paid to a round key only the wallet frame holds; the frame's collect is two calls of the client
// library: lookOwed without a wallet, then collectIntoPlayerWallet. This script makes the same two calls in node with a devnet test player's
// 12 words, against the devnet's seats and federation, and prints what each answered. It turns "the winner saw no payout" from a 45-minute
// browser round into a one-minute check, and it is the check to run on a candidate tree before any browser proof:
//
//   ROUND=<64 hex round id> WORDS="<the test player's 12 words>" INVITE=<file with the devnet federation's invite> \
//   node collect-check.mjs [look|collect]        (default look: nothing is spent)
//
// Environment: DEVNET_BASE_PORT (9000) and DEVNET_TLS_OFFSET (100) as devnet-plan.mjs; NODE_EXTRA_CA_CERTS = the devnet CA when the seats are
// behind the TLS fronts; FM_WS_API_CONNECT_OVERRIDES as the devnet sets it when the guardians are named at wss; ORDER (0) the entry's order
// number; WORK (a new directory) keeps the node-side wallet's storage. `collect` moves devnet money: what the round owed that key is redeemed
// into a wallet file under WORK, so a browser of the same test player will find it gone. Only for a devnet's test wallets, never a real phrase.
//
// Exit code 0: (look) the look answered; (collect) something owed was collected, or the look was final with nothing owed. 1 otherwise.
import { readFileSync, copyFileSync, existsSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { seedFromPhrase } from '../../../arena-client/src/bip39.js';
import { lookOwed, collectIntoPlayerWallet, owedToLine } from '../../../arena-client/src/page-lock.js';
import { playerFor } from '../../../arena-client/src/join.js';
import { pageCurve } from '../../../arena-client/src/page-curve.js';
import { decodeRoundContract, roundId } from '../../../arena-protocol/src/contracts.js';
import { refundKeyOf } from '../../../arena-protocol/src/stake-lock.js';
import { toHex } from '../../../arena-protocol/src/hash.js';

const env = process.env, MODE = process.argv[2] || 'look';
const fail = (why) => { console.error(`collect-check: ${why}`); process.exit(1); };
if (!/^[0-9a-f]{64}$/.test(String(env.ROUND || ''))) fail('ROUND is the round id, 64 hex');
if (MODE !== 'look' && MODE !== 'collect') fail('the mode is look or collect');
const got = seedFromPhrase(env.WORDS || ''); if (!got.ok) fail(`WORDS: ${got.why}`);
const BASE = Number(env.DEVNET_BASE_PORT || 9000), TLS = env.DEVNET_TLS_OFFSET === '0' ? 0 : Number(env.DEVNET_TLS_OFFSET || 100);
const seats = (env.SEATS ? env.SEATS.split(',') : [0, 1, 2, 3, 4, 5, 6].map((i) => `${TLS ? 'https' : 'http'}://127.0.0.1:${BASE + 100 + 10 * i + TLS}`));
const ORDER = Number(env.ORDER || 0);
const say = (k, v) => console.log(`${k}: ${typeof v === 'string' ? v : JSON.stringify(v, (key, x) => (typeof x === 'bigint' ? String(x) : x instanceof Uint8Array ? toHex(x) : key === 'client' ? undefined : x))}`);

const answer = await fetch(`${seats[0]}/round?id=${env.ROUND}`);
if (!answer.ok) fail(`${seats[0]} holds no such round (${answer.status})`);
const contract = decodeRoundContract(new Uint8Array(await answer.arrayBuffer())), rid = roundId(contract);
if (toHex(rid) !== env.ROUND) fail('the seat answered another round');
// the round as the wallet frame holds it: the decoded contract and its id, nothing the lobby adds
const round = { ...contract, id: rid };
const mine = toHex(refundKeyOf(playerFor(round, { seed: got.seed, curve: pageCurve, order: ORDER }).pubkey));
say('round', `${env.ROUND.slice(0, 16)} protocol ${contract.protocolVersion}, lock span ${contract.stakeExpiryBlocks} blocks, ${seats.length} seats asked`);
say('this player\'s round key (order ' + ORDER + ')', mine);

// 1. the seats' settlement, as each holds it
const settled = await Promise.all(seats.map(async (s) => { try { const j = await (await fetch(`${s}/lock-settlement?round=${env.ROUND}`)).json(); return j; } catch (e) { return { state: `no answer: ${e.message}` }; } }));
const accepted = settled.filter((j) => j && j.state === 'ACCEPTED' && j.moved);
say('settlement', `${accepted.length} of ${seats.length} seats ACCEPTED${accepted[0] ? `, transaction ${accepted[0].txid.slice(0, 16)}, pool ${accepted[0].moved.poolMsat} msat` : ` (${settled.map((j) => j && j.state).join(', ')})`}`);
if (accepted[0]) {
  const q = accepted[0].moved.payouts.map((p, i) => ({ ...p, at: i })).filter((p) => p.kind === 'qualifier');
  say('qualifier payouts', q.map((p) => `${p.msat} msat to ${p.pk.slice(0, 12)} at output ${p.at}${p.pk === mine ? ' (this player)' : ''}`).join('; ') || 'none');
}

// 2. the frame's look: no wallet, the seats' word alone
const WORK = env.WORK || join(tmpdir(), `collect-check-${process.pid}`);
mkdirSync(WORK, { recursive: true, mode: 0o700 });
const file = join(WORK, 'storage.json'), kv = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
const write = () => { writeFileSync(`${file}.tmp`, JSON.stringify(kv), { mode: 0o600 }); renameSync(`${file}.tmp`, file); };
const storage = { getItem: (k) => (Object.prototype.hasOwnProperty.call(kv, k) ? kv[k] : null), setItem: (k, v) => { kv[k] = String(v); write(); },
  removeItem: (k) => { delete kv[k]; write(); }, key: (i) => Object.keys(kv)[i] ?? null, get length() { return Object.keys(kv).length; } };
const look = await lookOwed({ round, roundId: rid, seed: got.seed, curve: pageCurve, nodes: seats, storage, order: ORDER, LockClient: null });
say('look', `payout ${look.payout.state}${look.payoutMsat > 0n ? ` ${look.payoutMsat} msat` : ''} | stake ${look.stake.state} | final ${look.final} | "${owedToLine(look)}"`);
if (MODE === 'look') process.exit(0);

// 3. the frame's collect: the player wallet of the round's federation, the payout redeemed into it
if (!env.INVITE || !existsSync(env.INVITE)) fail('INVITE is a file with the federation\'s invite code');
if (typeof globalThis.window === 'undefined') globalThis.window = globalThis;
const dist = new URL('../../../arena-client/dist/', import.meta.url).pathname, esm = join(WORK, 'lock-client.mjs');
copyFileSync(`${dist}blwp_lock_client.js`, esm);
const wasm = await import(esm);
await wasm.default({ module_or_path: readFileSync(`${dist}blwp_lock_client_bg.wasm`) });
const t0 = Date.now();
let r;
try {
  r = await collectIntoPlayerWallet({ look, round, roundId: rid, invite: readFileSync(env.INVITE, 'utf8').replace(/["\s]/g, ''), seed: got.seed, curve: pageCurve,
    LockClient: wasm.LockClient, storage, nodes: seats, order: ORDER });
} catch (e) { say('collect', `THREW after ${Date.now() - t0} ms: ${(e && e.message) || e}`); process.exit(1); }
say('collect', `${r.collected ? 'collected' : 'not collected'} after ${Date.now() - t0} ms, credited ${r.creditedMsat} msat${r.why ? ` (${r.why})` : ''}`);
if (r.got && r.got.payout) say('payout redeem', { ok: r.got.payout.ok, amountMsat: r.got.payout.amountMsat, outIdx: r.got.payout.outIdx, accepted: r.got.payout.accepted, stored_before: r.got.payout.stored_before, stored_after: r.got.payout.stored_after, why: r.got.payout.why });
process.exit(r.collected || (look.final && look.owedMsat === 0n) ? 0 : 1);
