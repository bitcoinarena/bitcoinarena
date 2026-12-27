// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// a22 n10-seat-served: the world of slash-escrow-run.test.js (real keys, real sighashes, one small chain), with `serve(k, path, body)`: what seat k's door says
// instead of its honest answer, and `doors` { hex: (start) => body }: a seat that has no run here and only answers GET /slash-release.
import { DatabaseSync } from 'node:sqlite';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { holdOutputKey, slashStartLeaf } from '../../arena-protocol/src/bond-script.js';
import { arbitrationCommitment } from '../../arena-protocol/src/arbitration-tx.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { tweakPoint } from '../src/curve.js';
import { createCensusSigner } from '../src/census-sign.js';
import { censusKeyWork } from '../src/census-key-work.js';
import { createSlashRelease } from '../src/slash-release-run.js';

const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const tag = (n) => taggedHash('ARENA/test/EscrowRun', Uint8Array.of(n));
const toScalar = (b) => BigInt(`0x${toHex(b)}`) % N;
const THRESHOLD = 4;
const dealt = (() => {
  let a0 = toScalar(tag(1));
  if (secp256k1.getPublicKey(tag(1), true)[0] === 3) a0 = N - a0;
  const co = [a0, toScalar(tag(2)), toScalar(tag(3)), toScalar(tag(4))];
  return { publicKey: schnorr.getPublicKey(tag(1)), share: (x) => co.reduce((sum, c, i) => (sum + c * BigInt(x) ** BigInt(i)) % N, 0n) };
})();
export const census = { key: dealt.publicKey, hex: toHex(dealt.publicKey) };
const person = (n) => { const secret = tag(100 + n); return { secret, key: schnorr.getPublicKey(secret), hex: toHex(schnorr.getPublicKey(secret)) }; };
export const b32 = (n) => new Uint8Array(32).fill(n);
const display = (internal) => toHex([...internal].reverse());

export const clocks = { holdBlocks: 1, returnBlocks: 36, fallbackBlocks: 24 };
export const A = [1, 2, 3, 4].map(person), B = [5, 6, 7, 8].map(person);
const panels = { panelA: A.map((p) => p.key), panelB: B.map((p) => p.key) };
export const accused = person(40), seat = person(41), others = [person(50), person(51), person(52), person(53)];
export const LAYOUT = [[accused, [1, 2]], [seat, [3, 4]], [others[0], [5]], [others[1], [6]], [others[2], [7]], [others[3], [8]]];
export const BOND = 1_000_000n, START_HEIGHT = 400;
const MATURITY = 600, SLASH_HEIGHT = 399;
const proofBytes = Uint8Array.from([5, 5, 5]);
const proofId = taggedHash('ARENA/v1/SlashProof', proofBytes);
export const roundId = b32(0x53);
const bond = { txid: b32(0x91), vout: 1 };
const feeCoin = { txid: b32(0x92), vout: 0, value: 700n, script: fromHex(`5120${'93'.repeat(32)}`) };
export const player = person(60);
export const fedA = 'fa'.repeat(32), fedB = 'fb'.repeat(32);
export const reserveKey = (fid) => Uint8Array.from([0x02, ...fromHex(fid)]);
const fed = (id, reserve) => ({ federation: id, status: 'OPEN', reserveKey: toHex(reserveKey(id)), reserveSats: String(reserve), exposureCapSats: '1000000' });
export const ROOMY = [fed(fedA, 100000), fed(fedB, 500000)], FULL = [fed(fedA, 800000), fed(fedB, 800000)];
const contract = { federationId: fromHex(fedA), slashRemainder: 'SPLIT', minScore: 1, censusHeight: 300 };
export const LOSS = 300_000_000n;
const advert = { bondScriptTemplateVersion: 3, censusKey: census.key, ownerPubkey: accused.key, bondMaturityHeight: MATURITY };
const scriptOfAddress = (address) => fromHex(`5120${toHex(taggedHash('ARENA/test/Address', new TextEncoder().encode(address)))}`);
export const hold = holdOutputKey({ ownerKey: accused.key, censusKey: census.key, ...panels, bondMaturity: MATURITY, ...clocks }, { tweakPoint });
export const panelWho = [...A, ...B].map((p) => ({ p }));

function startOf() {
  const tx = { version: 2, locktime: 0, inputs: [{ txid: bond.txid, vout: bond.vout, sequence: 0xfffffffd }, { txid: feeCoin.txid, vout: 0, sequence: 0xfffffffd }],
    outputs: [{ value: BOND, script: hold.script }, arbitrationCommitment(proofId, SLASH_HEIGHT, new TextEncoder().encode('arena'))] };
  const raw = serializeSpend({ ...tx, witnesses: [[new Uint8Array(64), new Uint8Array(65), slashStartLeaf(accused.key, census.key), new Uint8Array(65)], [new Uint8Array(64), new Uint8Array(34), new Uint8Array(33)]] });
  return { raw, txid: parseTransaction(raw).txid, hex: display(parseTransaction(raw).txid) };
}
const feeFunding = serializeSpend({ version: 2, locktime: 0, inputs: [{ txid: b32(9), vout: 0, sequence: 0 }], outputs: [{ value: 700n, script: feeCoin.script }], witnesses: [[new Uint8Array(64)]] });

function chain(tip) {
  const utxo = new Map(), mempool = [], raws = new Map();
  const c = {
    tip,
    add(txidHex, vout, value, script, height) { utxo.set(`${txidHex}:${vout}`, { sats: value, script: toHex(script), height }); },
    txOut: async (txid, vout) => { const o = utxo.get(`${txid}:${vout}`); return o ? { sats: o.sats, script: o.script, confirmations: c.tip - o.height + 1 } : null; },
    rawTx: async (txid) => raws.get(txid) || null,
    send: async (hex) => {
      const tx = parseTransaction(fromHex(hex)), txid = display(tx.txid);
      if (mempool.some((m) => m.txid === txid) || utxo.has(`${txid}:0`) || utxo.has(`${txid}:1`)) throw new Error('txn-already-in-mempool');
      for (const i of tx.inputs) {
        const name = `${display(i.previousTxid)}:${i.previousVout}`, o = utxo.get(name);
        if (!o) throw new Error('bad-txns-inputs-missingorspent');
        if (mempool.some((m) => m.spends.includes(name))) throw new Error('txn-mempool-conflict');
        if (!(i.sequence & 0x80000000) && c.tip + 1 - o.height < (i.sequence & 0xffff)) throw new Error('non-BIP68-final');
      }
      mempool.push({ txid, tx, hex, spends: tx.inputs.map((i) => `${display(i.previousTxid)}:${i.previousVout}`) });
      return txid;
    },
    mine() {
      c.tip += 1;
      for (const m of mempool.splice(0)) {
        for (const s of m.spends) utxo.delete(s);
        m.tx.outputs.forEach((o, i) => { if (o.script[0] !== 0x6a) utxo.set(`${m.txid}:${i}`, { sats: o.value, script: toHex(o.script), height: c.tip }); });
        raws.set(m.txid, fromHex(m.hex));
        c.mined.push(m);
      }
    },
    mined: [], mempool,
  };
  return c;
}

export function world({ who, holders = [], tip, ports = () => true, federationsNow = () => FULL, federationsAt = () => FULL, deviant = [], losses = [[player, LOSS]], serve = (k, path, body) => body, doors = {} }) {
  const start = startOf();
  const c = chain(tip);
  c.add(start.hex, 0, BOND, hold.script, START_HEIGHT);
  const urlOf = (k) => `http://seat-${k}`;
  const seats = new Map(), paid = [], logs = [];
  // as over the wire: what a door says is JSON text, read by the asker
  const answer = (body, status = 200) => { const s = JSON.stringify(body); return { ok: status === 200, status, json: async () => JSON.parse(s), text: async () => s }; };
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url), k = u.host.slice(5), s = seats.get(k);
    if (!s && doors[k] && u.pathname === '/slash-release') return answer(doors[k](u.searchParams.get('start')));
    if (!s) return answer({ why: 'no such seat' }, 404);
    if (u.pathname === '/census-sign/commit') return answer(await s.signer.takeCommit(JSON.parse(init.body)));
    if (u.pathname === '/census-sign/share') return answer(await s.signer.takeShare(JSON.parse(init.body)));
    if (u.pathname === '/slash-release') return answer(serve(k, u.pathname, JSON.parse(JSON.stringify(s.run.served(u.searchParams.get('start'))))));
    if (u.pathname === '/slash-pegin') { try { return answer(await s.run.ownPegIn(u.searchParams.get('start'), u.searchParams.get('federation'), u.searchParams.get('use') || 'players')); } catch (e) { return answer({ why: e.message }, 409); } }
    const carriers = /^\/slash\/([0-9a-f]{64})\/carriers$/.exec(u.pathname);
    if (carriers && init.method === 'POST') { const t = await s.run.takeCarrierPegIn(carriers[1], JSON.parse(init.body)); return answer(t, t.ok ? 200 : t.status); }
    if (carriers) return answer(s.run.servedCarriers(carriers[1]));
    return answer({}, 404);
  };
  const live = { entries: [{ pubkey: accused.key, txid: bond.txid, vout: bond.vout, bondSats: String(BOND), script: fromHex(`5120${'94'.repeat(32)}`), hold: { txid: toHex(start.txid), vout: 0, height: START_HEIGHT }, advert },
    ...[seat, ...others, ...A, ...B].map((p, i) => ({ pubkey: p.key, txid: b32(10 + i), vout: 0, bondSats: String(BOND), advert }))] };
  const rawTx = async (txid) => (txid === start.hex ? start.raw : txid === display(feeCoin.txid) ? feeFunding : c.rawTx(txid));
  const holderList = holders.map(([p, xs]) => ({ key: p.hex, shares: xs.length }));
  c.claims = new Map();
  for (const { p, xs = [] } of who) {
    const shares = xs.length ? { shares: new Map(xs.map((x) => [x, dealt.share(x)])) } : null;
    let made = 0;
    const clients = new Map();
    const portOf = (fid) => {
      if (!clients.has(fid)) {
        let held = 0n;
        clients.set(fid, { peginAddress: async () => `addr-${p.hex}-${made++}`, peginClaim: async (address) => { const m = c.claims.get(address) ?? 0n; held += m; return { claimedMsat: m }; },
          ecashBalance: async () => held,
          payouts: async (list) => { held -= list.reduce((a, x) => a + x.msat, 0n) + 352n; paid.push({ carrier: p.hex, federation: fid, list }); return { txid: 'cc'.repeat(32), payouts: list.map((x, i) => ({ refundPk: x.key, outIdx: i, contractId: `c${i}` })) }; } });
      }
      return clients.get(fid);
    };
    const s = { db: new DatabaseSync(':memory:') };
    s.run = createSlashRelease({ key: p.key, secret: p.secret, networkId: NETWORK_ID_REGTEST, clocks, db: s.db, tweakPoint,
      tipHeight: async () => c.tip, entriesAtTip: async () => live.entries, rawTx, unspent: async (t, v) => !!(await c.txOut(t, v)), txOut: c.txOut,
      fetchProof: async () => proofBytes, judge: Object.assign(async () => ({ verdict: true, held: { offence: 'X' } }), { read: () => ({ ok: true, roundId, contract }) }),
      panelsOf: () => ({ ok: true, ...panels }), seatsOf: async () => [seat.hex],
      lossesFor: async () => ({ ok: true, losses: new Map(losses.map(([q, l]) => [q.hex, l])), entryIds: new Map(losses.map(([q], i) => [q.hex, b32(0x31 + i)])) }),
      federations: async () => (deviant.includes(p.hex) ? federationsNow().map((f) => ({ ...f, reserveSats: '0' })) : federationsNow()), federationsAt: async (h) => federationsAt(h),
      portFor: async (fid) => (ports(p) ? portOf(fid) : null), scriptOf: scriptOfAddress, reserveKeyOf: async (fid) => reserveKey(fid), keepReserveRow: () => {}, urlOf,
      heldKey: (k) => (shares && toHex(k) === census.hex ? shares : null), thresholdOf: (k) => (k === census.hex ? THRESHOLD : null), holdersOf: async (k) => (k === census.hex ? holderList : []),
      signer: () => s.signer, send: c.send, stepMs: 0, fetchFn, log: (l) => logs.push(l) });
    s.signer = createCensusSigner({ key: p.key, work: censusKeyWork, held: (k) => (shares && toHex(k) === census.hex ? shares : null), rosterOf: () => ({ total: 8, threshold: THRESHOLD }), check: (request) => s.run.checkOther(request) });
    seats.set(p.hex, s);
  }
  const passAll = async (list = who) => { const out = []; for (const { p } of list) out.push(...(await seats.get(p.hex).run.pass()).map((x) => ({ by: p.hex, ...x }))); return out; };
  /** Each output of `tx` to one of `p`'s peg-in addresses claims its value there. */
  const claimAll = (p, tx) => {
    let k = 0;
    for (let n = 0; n < 16; n++) { const address = `addr-${p.hex}-${n}`, script = toHex(scriptOfAddress(address)); const o = tx.outputs.find((x) => toHex(x.script) === script); if (o) { c.claims.set(address, o.value * 1000n); k++; } }
    return k;
  };
  return { c, seats, paid, logs, start, live, passAll, claimAll, run: (p) => seats.get(p.hex).run, db: (p) => seats.get(p.hex).db };
}
