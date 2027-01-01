// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A stranger copies the node's own signed advertisement into a later 330-sat output to its bond key. The census does not count that
// output (its maturity is short), but the seat's wallet reader (bond-wallet-rpc.js bondsOf) does, and the seat posts its updates on it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { advertId } from '../../arena-protocol/src/advert.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { readAdvertUpdate, newestUpdates } from '../../arena-protocol/src/advert-update.js';
import { bondTransaction, advertUpdateTransaction } from '../../arena-protocol/tools/bond.js';
import { newestPerNode } from '../../arena-protocol/src/census.js';
import { signBondPresig } from '../../arena-protocol/src/slash-presig.js';
import { regtest } from '../src/bond-wallet-rpc.js';
import { chainOf } from '../../arena-protocol/tools/chainview.js';
import { bondOutputKey, bondInternalKey, bond3OutputKey, maturityStands, maturityHeightFor } from '../../arena-protocol/src/bond-script.js';
import { bondMarker, PROTOCOL_VERSION } from '../../arena-protocol/src/constants.js';
import { genesisFor } from '../../arena-protocol/src/genesis.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { censusOfView } from '../src/roster.js';
import { tweakPoint, combine } from '../src/curve.js';
import { guardianOfFromWallet, inForceOf } from '../src/add-bond-wallet.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const SECRET = b32(0x11), NODE = schnorr.getPublicKey(SECRET);
const NEW_GAME = b32(0x47);
const g = genesisFor('regtest');
const MATURITY = maturityHeightFor(149, 'regtest');   // the node's real bond, confirmed at 150
const OUT = bondOutputKey({ nodeKey: NODE, arbitrationKeys: g.arbitrationKeys, arbitrationK: g.arbitrationK, bondMaturity: MATURITY,
  internalKey: bondInternalKey({ nodeKey: NODE, arbitrationKeys: g.arbitrationKeys }, { combine }).internalKey }, { tweakPoint, combine }).outputKey;
const advert = {
  nodePubkey: NODE, operatorId: 'op', protocolVersions: [PROTOCOL_VERSION], hostedGames: [NEXTBLOCK_GAME_ID], roles: ['game', 'verify', 'settlement'],
  endpoint: 'wss://node.example', region: 'eu-west', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0,
  bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 2, bondMaturityHeight: MATURITY, payoutPubkey: b32(3), guardianOf: [],
  guardianCapable: false, guardianEndpoint: '', timestamp: 1788700000000n,
};
const signature = schnorr.sign(advertId(advert), SECRET);   // public: it stands in the witness of the node's own bond transaction
const real = bondTransaction(advert, { signature, outputKey: OUT, value: 100000, previousTxid: b32(0xa1) });
// the stranger: the same body, the same signature, the same output key, 330 sat, confirmed 50 blocks later
const copy = bondTransaction(advert, { signature, outputKey: OUT, value: 330, previousTxid: b32(0xee) });
const disp = (raw) => toHex(Uint8Array.from(parseTransaction(raw).txid).reverse());

test('kanban #8450: a copied signed advertisement on a stranger\'s output does not draw the seat\'s next update away from its counted bond', async () => {
  const chain = new Map([[disp(real), { raw: real, height: 150 }], [disp(copy), { raw: copy, height: 200 }]]);
  const sent = [];
  let carrierSpk = null;
  const cli = (m0, ...a0) => {
    const [m, ...a] = m0 === '-named' ? a0 : [m0, ...a0];
    switch (m) {
      case 'listwallets': return '["arena"]';
      case 'getblockcount': return '215';
      case 'getblockhash': return `hash-${a[0]}`;
      case 'getblock': return JSON.stringify({ tx: [...chain.entries()].filter(([, t]) => `hash-${t.height}` === a[0]).map(([id]) => id) });
      case 'getrawtransaction': { const t = chain.get(a[0]); if (!t) throw new Error('No such mempool or blockchain transaction'); return toHex(t.raw); }
      case 'gettxout': { const o = parseTransaction(chain.get(a[0]).raw).outputs[Number(a[1])]; return JSON.stringify({ value: Number(o.value) / 1e8, scriptPubKey: { hex: toHex(o.script) } }); }
      case 'getmempoolentry': throw new Error('Transaction not in mempool');
      case 'decodescript': carrierSpk = a[0]; return JSON.stringify({ address: 'bcrt1pcarrier' });
      case 'walletcreatefundedpsbt': return JSON.stringify({ psbt: 'p', fee: 0.00001 });
      case 'walletprocesspsbt': return JSON.stringify({ psbt: 'p' });
      case 'finalizepsbt': return JSON.stringify({ complete: true, hex: '00ff' });
      case 'decoderawtransaction':
        if (a[0] === '00ff') return JSON.stringify({ txid: 'cc'.repeat(32), vout: [{ n: 0, scriptPubKey: { hex: carrierSpk } }] });
        return JSON.stringify({ txid: disp(fromHex(a[0])) });
      case 'getnewaddress': return 'bcrt1qchange';
      case 'getaddressinfo': return JSON.stringify({ scriptPubKey: `0014${'00'.repeat(20)}` });
      case 'testmempoolaccept': return JSON.stringify(JSON.parse(a[0]).map(() => ({ allowed: true })));
      case 'sendrawtransaction': sent.push(a[0]); return 'ok';
      default: throw new Error(`fake bitcoind: no ${m}`);
    }
  };
  const markerSpk = `raw(5120${toHex(bondMarker('regtest'))})`;
  const scan = (d) => ({ success: true, unspents: d.includes(markerSpk)
    ? [...chain.entries()].map(([txid, t]) => ({ txid, vout: parseTransaction(t.raw).outputs.findIndex((o) => toHex(o.script) === markerSpk.slice(4, -1)), height: t.height, amount: 330 / 1e8 }))
    : [] });

  // what the census says of the two outputs
  assert.equal(maturityStands(advert, 150, 'regtest').ok, true);
  assert.equal(maturityStands(advert, 200, 'regtest').ok, false, 'the stranger\'s output is short of its maturity');

  // the seat's own check: a new game version to announce
  const ask = () => guardianOfFromWallet({ cli, network: 'regtest', secret: SECRET, guardianOf: [], hostedGames: [NEW_GAME], post: true, keep: true, scan });
  const r = await ask();
  assert.equal(r.ok, true, r.why);
  const updateHex = sent.find((h) => h !== '00ff');
  const read = readAdvertUpdate(fromHex(updateHex), { network: 'regtest' });
  const on = `${toHex(Uint8Array.from(read.bondTxid).reverse())}:${read.bondVout}`;
  console.log(`# update posted on ${on === `${disp(copy)}:0` ? 'the STRANGER\'s 330-sat output' : on === `${disp(real)}:0` ? 'the node\'s own bond' : on}`);

  // the update is mined; the census of a later height, derived by the seats' own code
  chain.set(disp(fromHex(updateHex)), { raw: fromHex(updateHex), height: 210 });
  const plain = (n) => serializeSpend({ inputs: [{ txid: b32(0xe0), vout: n, sequence: 0xffffffff }],
    outputs: [{ value: 5000n, script: Uint8Array.from([0x00, 0x14, ...new Uint8Array(20).fill(n & 0xff)]) }], witnesses: [[new Uint8Array(64)]] });
  const blocks = [];
  for (let h = 0; h <= 230; h++) blocks.push({ transactions: [plain(h), ...[...chain.values()].filter((t) => t.height === h).map((t) => t.raw)] });
  const census = censusOfView(chainOf(blocks, 0), { gameId: NEXTBLOCK_GAME_ID, bondMinSats: 50000n, protocolVersion: PROTOCOL_VERSION,
    censusHeight: 220, censusConfirmations: 6, networkId: NETWORK_ID_REGTEST }, { network: 'regtest' });
  assert.equal(census.ok, true, census.why);
  const mine = census.entries.find((e) => toHex(e.pubkey) === toHex(NODE));
  assert.ok(mine, 'the node is in the census');
  const games = (mine.advert.hostedGames || []).map(toHex);
  const again = await ask();
  console.log(`# census entries of the node: ${census.entries.length}, names the new game: ${games.includes(toHex(NEW_GAME))}; the seat's next check answers ${again.same ? 'same (nothing to post)' : JSON.stringify(again.ok)}`);
  assert.ok(games.includes(toHex(NEW_GAME)), 'the census never reads the new game the seat announced: its update stands on the stranger\'s output');
});

// kanban #8450: which record inForceOf picks, over records as bondsOf answers them.
const rec = (txid, height, ts, more = {}) => ({ txid: txid.repeat(32), vout: 0, height, signed: true, counts: true,
  advert: { timestamp: ts, serving: true }, bondAdvert: { timestamp: ts }, ...more });
const upd = (height, txid = 'dd') => ({ updatedBy: { txid: txid.repeat(32), height, position: 1 } });
const both = (a, b) => { const x = inForceOf([a, b]), y = inForceOf([b, a]); assert.deepEqual(x, y, 'the order of the records decides nothing'); return x; };

test('#8450: the node\'s re-bond, with a newer body, is in force over its first bond', () => {
  const first = rec('aa', 150, 1n), again = rec('bb', 200, 2n);
  assert.equal(both(first, again), again);
});

test('#8450: of two bodies of one timestamp that both count, the earlier confirmed one is in force', () => {
  const own = rec('aa', 150, 1n), copy = rec('bb', 153, 1n);
  assert.equal(both(own, copy), own);
});

test('#8450: two copies that both count change nothing', () => {
  const own = rec('aa', 150, 1n), c1 = rec('bb', 153, 1n), c2 = rec('cc', 154, 1n);
  for (const order of [[own, c1, c2], [c2, c1, own], [c1, own, c2]]) assert.equal(inForceOf(order), own);
});

test('#8450: an update that replays another output\'s own body is none, as in the census: the own body before it is in force', () => {
  const own = rec('aa', 150, 2n), replay = rec('bb', 100, 2n, { bondAdvert: { timestamp: 1n }, ...upd(160) }), copy = rec('cc', 165, 2n);
  for (const order of [[own, replay, copy], [copy, replay, own], [replay, copy, own], [own, copy, replay], [copy, own, replay]])
    assert.equal(inForceOf(order), own);
});

test('#8450: a copy of the node\'s update made inside the maturity slack is not in force over the output that update stands on', () => {
  const own = rec('aa', 100, 2n, { bondAdvert: { timestamp: 1n }, ...upd(101) }), copy = rec('bb', 103, 2n);
  assert.equal(both(own, copy), own);
});

test('#8450: the output of a record the census does not count is left out, with or without an update over it; a newer body on it is kept', () => {
  const own = rec('aa', 150, 1n), stray = rec('bb', 200, 2n, { counts: false, ...upd(210) });
  const got = both(own, stray);
  assert.deepEqual([got.txid, got.height, got.advert.timestamp], [own.txid, 150, 2n]);
  assert.equal(both(own, rec('bb', 200, 1n, { counts: false })), own);
});

test('#8450: where no record counts, the one in force is the same as before; a record without the field counts', () => {
  const a = rec('aa', 150, 1n, { counts: false }), b = rec('bb', 200, 2n, { counts: false });
  assert.equal(both(a, b), b);
  const old = rec('cc', 100, 1n);
  delete old.counts;
  assert.equal(both(old, rec('dd', 200, 1n, { counts: false })), old);
});

test('#8450: where no record counts, copies are read as before; an unsigned record is never in force', () => {
  const own = rec('aa', 150, 1n, { counts: false }), copy = rec('bb', 200, 1n, { counts: false });
  assert.equal(both(own, copy), copy);
  assert.equal(both(rec('aa', 150, 1n, { counts: false }), rec('bb', 151, 9n, { signed: false })).txid, 'aa'.repeat(32));
});

// WHAT THE SEAT'S WALLET READS of a chain of `txs` ([raw, height]): bondsOf itself, with a fake bitcoind
function walletOf(txs) {
  const chain = new Map(txs.map(([raw, height]) => [disp(raw), { raw, height }]));
  const out = (id, n) => parseTransaction(chain.get(id).raw).outputs[Number(n)];
  const cli = (m0, ...a0) => {
    const [m, ...a] = m0 === '-named' ? a0 : [m0, ...a0];
    switch (m) {
      case 'listwallets': return '["arena"]';
      case 'getblockcount': return '215';
      case 'getblockhash': return `hash-${a[0]}`;
      case 'getblock': return JSON.stringify({ tx: [...chain.entries()].filter(([, t]) => `hash-${t.height}` === a[0]).map(([id]) => id) });
      case 'getrawtransaction': return toHex(chain.get(a[0]).raw);
      case 'gettxout': return JSON.stringify({ value: Number(out(a[0], a[1]).value) / 1e8, scriptPubKey: { hex: toHex(out(a[0], a[1]).script) } });
      case 'getmempoolentry': throw new Error('Transaction not in mempool');
      default: throw new Error(`fake bitcoind: no ${m}`);
    }
  };
  const marker = `5120${toHex(bondMarker('regtest'))}`;
  const scan = (d) => ({ success: true, unspents: d.includes(`raw(${marker})`)
    ? [...chain.entries()].map(([txid, t]) => ({ txid, vout: parseTransaction(t.raw).outputs.findIndex((o) => toHex(o.script) === marker), height: t.height, amount: 330 / 1e8 }))
    : [] });
  return regtest(cli, { network: 'regtest', scan }).bondsOf(SECRET);
}
const updateOn = (bond, body, previousTxid = b32(0xac)) => advertUpdateTransaction(body, { bondTxid: parseTransaction(bond).txid, bondVout: 0,
  signature: schnorr.sign(advertId(body), SECRET), previousTxid });

test('kanban #8450: a template-3 bond counts with its slash_presig, and its copy inside the maturity slack, which no presig names, does not', () => {
  const body = { ...advert, bondScriptTemplateVersion: 3, censusKey: schnorr.getPublicKey(b32(0x22)), ownerPubkey: schnorr.getPublicKey(b32(0x33)) };
  const outputKey = bond3OutputKey({ nodeKey: NODE, ownerKey: body.ownerPubkey, censusKey: body.censusKey, bondMaturity: MATURITY }, { tweakPoint }).outputKey;
  const sig = schnorr.sign(advertId(body), SECRET);
  const bond = bondTransaction(body, { signature: sig, outputKey, value: 100000, previousTxid: b32(0xa1) });
  const dust = bondTransaction(body, { signature: sig, outputKey, value: 330, previousTxid: b32(0xee) });
  const out = parseTransaction(bond);
  const slashPresig = signBondPresig({ bond: { txid: out.txid, vout: 0, value: 100000n, script: out.outputs[0].script }, advert: body, network: 'regtest', tweakPoint,
    sign: (d) => schnorr.sign(d, SECRET) });
  const presig = updateOn(bond, { ...body, slashPresig, timestamp: body.timestamp + 1000n });
  assert.equal(maturityStands(body, 152, 'regtest').ok, true, 'the copy is inside the slack: its maturity alone does not keep it out');
  const bonds = walletOf([[bond, 150], [presig, 151], [dust, 152]]);
  const of = (raw) => bonds.find((b) => b.txid === disp(raw));
  assert.equal(of(bond).counts, true, 'the bond its presig names counts');
  assert.equal(of(dust).counts, false, 'the copy does not');
  assert.equal(inForceOf(bonds).txid, disp(bond));
});

test('#8450: the newest signed body stands on a template-3 output whose slash_presig is not mined yet: the next update is not built on the older body', () => {
  const body = { ...advert, bondScriptTemplateVersion: 3, censusKey: schnorr.getPublicKey(b32(0x22)), ownerPubkey: schnorr.getPublicKey(b32(0x33)), serving: false, roles: ['verify'], timestamp: advert.timestamp + 2000n };
  const outputKey = bond3OutputKey({ nodeKey: NODE, ownerKey: body.ownerPubkey, censusKey: body.censusKey, bondMaturity: MATURITY }, { tweakPoint }).outputKey;
  const bond = bondTransaction(body, { signature: schnorr.sign(advertId(body), SECRET), outputKey, value: 100000, previousTxid: b32(0xa7) });
  const recs = walletOf([[real, 150], [bond, 151]]);
  const now = inForceOf(recs);
  assert.equal(recs.find((r) => r.txid === disp(bond)).counts, false, 'the census does not count the new bond yet');
  assert.equal(now.txid, disp(real), 'the update hangs on the output that counts');
  assert.deepEqual([now.advert.roles, now.advert.serving, now.advert.timestamp], [['verify'], false, body.timestamp], 'and is built on the newest body');
  assert.equal(now.advert.bondScriptTemplateVersion, advert.bondScriptTemplateVersion, 'what belongs to the output is the counting output\'s');
});

// THE CENSUS'S OWN ANSWER for the same chain: newestUpdates and newestPerNode (advert-update.js, census.js) - the output that decides and its body
function censusDecides(txs, bondsInIt) {
  const entries = bondsInIt.map(([raw, height, body]) => ({ txid: parseTransaction(raw).txid, vout: 0, height, advert: body, advertId: advertId(body), pubkey: NODE }));
  const blocks = [];
  for (let h = 0; h <= 170; h++) blocks.push({ transactions: txs.filter((t) => t[1] === h).map((t) => t[0]) });
  const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
  const signedOwn = new Set(entries.map((e) => `${Array.from(e.txid).join(',')}:0`));
  const updates = newestUpdates(chainOf(blocks, 0), entries, { atHeight: 170, network: 'regtest', verify, signedOwn });
  const d = [...newestPerNode(entries, updates, signedOwn).values()][0];
  const key = d.u ? [...updates].find(([, u]) => u === d.u)[0] : `${Array.from(d.own.txid).join(',')}:0`;
  const e = entries.find((x) => `${Array.from(x.txid).join(',')}:0` === key);
  return { txid: toHex(Uint8Array.from(e.txid).reverse()), body: toHex(advertId((d.u || d.own).advert)) };
}

test('kanban #8450: a replayed body moves neither the census nor the seat - the output and the advertisement in force are the same for both', () => {
  const next = { ...advert, hostedGames: [NEW_GAME], timestamp: advert.timestamp + 1000n };   // the node's own next advertisement
  const carrying = (body, previousTxid) => bondTransaction(body, { signature: schnorr.sign(advertId(body), SECRET), outputKey: OUT, value: 330, previousTxid });
  const cp = carrying(advert, b32(0xee)), cpNext = carrying(next, b32(0xef));
  const A = (h) => [real, h, advert];
  const cases = [
    ['a copy of the body in a later block', [A(150), [cp, 152, advert]], []],
    // the census orders two bodies of one block by txid: several copies, so that the node's own sorts above some and below others
    ...[0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6].map((n) => [`a copy in the same block (${n})`, [A(150), [carrying(advert, b32(n)), 150, advert]], []]),
    ['an update replayed on its own body, a copy after it', [A(150), [cp, 152, advert]], [[updateOn(real, advert), 151]]],
    ['an update replayed on the copy', [A(150), [cp, 152, advert]], [[updateOn(cp, advert), 153]]],
    ['an update before the copy of its body', [A(150), [cpNext, 152, next]], [[updateOn(real, next), 151]]],
    ['an update after the copy of its body', [A(150), [cpNext, 151, next]], [[updateOn(real, next), 152]]],
    ['an update in the block of the copy', [A(150), [cpNext, 151, next]], [[updateOn(real, next), 151]]],
  ];
  const got = [], want = [];
  for (const [name, outputs, updates] of cases) {
    for (const [, h, body] of outputs) assert.equal(maturityStands(body, h, 'regtest').ok, true, `${name}: every output counts`);
    const txs = [...outputs.map(([raw, h]) => [raw, h]), ...updates];
    const census = censusDecides(txs, outputs), seat = inForceOf(walletOf(txs));
    want.push({ name, ...census });
    got.push({ name, txid: seat.txid, body: toHex(advertId(seat.advert)) });
  }
  assert.deepEqual(got, want);
});
