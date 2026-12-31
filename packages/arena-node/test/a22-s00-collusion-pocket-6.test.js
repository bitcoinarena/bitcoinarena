// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// a22 s00-collusion-pocket 6: THE REAL WALLET PAGE (wallet-page.js) AGAINST TWO COLLUDING SEATS: A hosts the lobby page, B is one other bonded
// node. A's page asks pocket.fund for a round contract the two made up: the real census root, any stake, and `nodes` = [B] alone. The frame
// checks only that B is in the draw, never that `nodes` is the drawn committee, and takes the ticket's threshold from `nodes`: 1 of 1.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { chainOf, FIRST_TIME, SPACING } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { advertId } from '../../arena-protocol/src/advert.js';
import { encodeRoundContract, decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { deriveCensus } from '../../arena-protocol/src/census.js';
import { committeeFromChain } from '../../arena-protocol/src/client-committee.js';
import { pocketTicketFromJson, pocketTicketId, pocketTicketToJson } from '../../arena-protocol/src/pocket.js';
import { keyFor, bondFor } from './curve.js';
import { bondSetFor } from '../src/curve.js';
import { contractFor } from './window-fixture.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { keepAgreedChain, agreedChainKey } from '../../arena-client/src/headers.js';

{ const real = globalThis.setInterval; globalThis.setInterval = (...x) => { const t = real(...x); t.unref(); return t; }; }   // the frame's own look runs as long as its tab: not the test
const b32 = (n) => new Uint8Array(32).fill(n), NODES = Array.from({ length: 12 }, (_, i) => i + 1), A = 1, B = 2;
const HEIGHT = 24, TIP = 36;
const advertOf = (n) => ({ nodePubkey: keyFor(n), operatorId: `operator-${n}`, protocolVersions: [40, 41, 42], roles: ['game', 'verify', 'settlement'], hostedGames: [NEXTBLOCK_GAME_ID],
  endpoint: `ws://node${n}`, region: 'eu-west', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0, bondTxid: new Uint8Array(32),
  bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], timestamp: 1788700000000n });
const bonds = NODES.map((n) => bondTransaction(advertOf(n), { signature: schnorr.sign(advertId(advertOf(n)), b32(n)), previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(keyFor(n)) }));
const blocks = Array.from({ length: TIP + 1 }, (_, h) => ({ transactions: h >= 1 && h <= bonds.length ? [bonds[h - 1]] : [] }));
const view = chainOf(blocks, 0), headers = view.blocks.map((b) => b.header);
const byTxid = new Map(bonds.map((raw) => [toHex(parseTransaction(raw).txid), raw]));
const CLOSE = BigInt(Date.now() + 600000);
const rawContract = (over) => ({ ...contractFor([keyFor(B)], 600000n, ['http://x']), networkId: NETWORK_ID_REGTEST, protocolVersion: 42, gameVerifySlots: 7, settlementSlots: 7, censusConfirmations: 6,
  censusHeight: HEIGHT, committeeTimeMs: BigInt(FIRST_TIME + 19 * SPACING) * 1000n, entryCloseMs: CLOSE, startTimeMs: CLOSE + 60500n, ...over });
const STAKE = 2_000_000_000n;   // 2,000,000 sat; every bond here is a small fraction of it

test('a22-6 the wallet page funds no pocket on the word of one colluding seat named alone by a made-up round', async () => {
  const asRead = decodeRoundContract(encodeRoundContract(rawContract({ stakeMsat: STAKE })));
  const census = deriveCensus(view, { contract: asRead, bond: bondSetFor('regtest'), resolve: (e) => { const raw = byTxid.get(toHex(e.txid)); return raw ? { transaction: raw } : null; } });
  assert.equal(census.ok, true, census.why);
  const evidence = bonds.map((raw) => ({ transaction: toHex(raw), branch: [], position: 0 }));
  // the two pick a stake whose draw holds B (9 of 12 are drawn: a try or two)
  let c = null;
  for (let i = 0; i < 40 && !c; i++) {
    const x = decodeRoundContract(encodeRoundContract(rawContract({ stakeMsat: STAKE + BigInt(i) * 1000n, censusRoot: census.root })));
    const d = committeeFromChain({ contract: x, roundId: roundId(x), headers, firstHeight: 0, evidence, bond: bondSetFor('regtest'), verify: (s, m, k) => schnorr.verify(s, m, k) });
    assert.equal(d.ok, true, d.why);
    assert.ok(d.drawn.settlement.length >= 7, 'the real draw is a whole committee');
    if ([...d.drawn.game, ...d.drawn.settlement].some((k) => toHex(k) === toHex(keyFor(B)))) c = x;
  }
  assert.ok(c, 'B is drawn');
  keepAgreedChain(agreedChainKey(NETWORK_ID_REGTEST), { ok: true, headers, anchor: blockHashOf(headers[0]) });   // the honest headers, agreed as ever

  const bHex = toHex(keyFor(B)), asked = [];
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url)), n = Number(/^node(\d+)$/.exec(u.hostname)[1]);
    asked.push(`${n}${u.pathname}`);
    const json = (o) => new Response(JSON.stringify(o), { status: 200 });
    if (u.pathname === '/census' && (n === A || n === B)) return json({ entries: evidence });   // the true census; the honest seats hold no such round
    if (u.pathname === '/pocket-ticket' && n === B) { const t = pocketTicketFromJson(JSON.parse(init.body).ticket), id = pocketTicketId(t);
      return json({ ok: true, ticket: pocketTicketToJson(t), id: toHex(id), seat: bHex, sig: toHex(schnorr.sign(id, b32(B))) }); }
    return new Response(u.pathname === '/seating' ? 'no seating certificate' : 'this seat holds no such round', { status: 404 });
  };
  const SELF = 'https://login.example', HOST = `http://node${A}`, store = new Map(), listeners = [], said = [];
  const parent = { postMessage: (m) => said.push(m) }, set = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  set('location', { origin: SELF, href: `${SELF}/wallet.html`, ancestorOrigins: [HOST] });
  set('localStorage', { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { store.set(k, String(v)); }, removeItem: () => {} });
  set('document', { cookie: '', referrer: '', addEventListener: () => {} });
  set('window', { parent, top: { opener: null }, addEventListener: (t, f) => { if (t === 'message') listeners.push(f); } });
  const page = await import('../../arena-client/src/wallet-page.js');
  const wallet = { sent: 0n };
  page.useFrameHooks({ openWallet: async () => ({ balanceMsat: async () => '5000000000', sendEcash: async (m) => { wallet.sent += BigInt(m); return JSON.stringify({ ecash: `notes:${m}` }); }, receiveEcash: async () => '{}' }) });
  await new Promise((r) => setTimeout(r, 50));
  const tell = async (ev) => { for (const f of listeners) await f(ev); };
  await tell({ origin: SELF, source: null, data: { proto: 'arena-wallet/1', t: 'paired', seed: '09'.repeat(32), nodes: NODES.map((n) => ({ node: toHex(keyFor(n)), endpoint: `http://node${n}` })) } });
  await tell({ origin: HOST, source: parent, data: { proto: 'arena-wallet/1', id: 'f1', ask: 'pocket.fund', args: { contract: toHex(encodeRoundContract(c)), needMsat: String(STAKE), session: 'ab'.repeat(32), order: 0 } } });
  const reply = said.find((m) => m.id === 'f1');
  assert.ok(reply, 'the frame answered');
  console.log(`[a22-6] frame answered ok=${reply.ok} why=${reply.why || ''}; seats asked for a ticket: ${asked.filter((x) => /pocket-ticket/.test(x)).join(', ') || 'none'}`);
  assert.equal(wallet.sent, 0n, `the main wallet sent ${wallet.sent} msat to the hoster page on ${reply.ticket ? reply.ticket.sigs.length : 0} signature of a made-up round`);
});
