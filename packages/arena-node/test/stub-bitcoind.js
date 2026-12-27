// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The bitcoind an arbiter run in a test reads: the arbitration service's tests share it.
import { createServer } from 'node:http';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { chainOf } from '../../arena-protocol/tools/chainview.js';

export const COINBASE = fromHex(`01000000010000000000000000000000000000000000000000000000000000000000000000ffffffff0151ffffffff0100000000000000000151${'00'.repeat(4)}`);
/** How long before the fixture's clock the blocks were that these bitcoinds have pruned: longer than this set's slashes are looked for. */
const PRUNED_S = 40 * 24 * 3600;

/** A bitcoind that answers what the service asks, off the fixture's own chain; its tip is the census height, so a LOOKBACK of 20 stays on that chain. */
export async function stubBitcoind(seen, tip, committeeSec, { unspentSats = null, spent = false } = {}) {
  // THE SAME BLOCKS, EACH WITH THE COINBASE A REAL ONE HAS: the fixture's are bare, and a block read off a bitcoind is refused without one.
  // A fixture mined with it (bondedChainSlot's `coinbase`) keeps its headers, so the beacon here is the one its players seeded their runs on
  const view = chainOf(seen.blocks.map((b) => ({ transactions: b.transactions[0] === COINBASE ? b.transactions : [COINBASE, ...b.transactions] })), seen.firstHeight, { timeOf: (at) => committeeSec + Math.max(0, at - 10) });
  const compact = (n) => (n < 0xfd ? [n] : [0xfd, n & 255, n >> 8]);
  const hashAt = (h) => h.toString(16).padStart(64, '0');
  const outputs = new Map();
  for (const b of view.blocks) for (const raw of b.transactions) { const t = parseTransaction(raw); outputs.set(toHex([...t.txid].reverse()), t); }
  const sent = [];
  const answers = {
    getblockcount: () => tip,
    getbestblockhash: () => hashAt(tip),
    getblockchaininfo: () => ({ pruneheight: view.firstHeight }),
    getblockhash: ([h]) => hashAt(h),
    getblockheader: ([hash, verbose = true]) => (verbose ? { mediantime: parseInt(hash, 16) < view.firstHeight ? committeeSec - PRUNED_S : committeeSec } : toHex(view.blocks[parseInt(hash, 16) - view.firstHeight].header)),
    getblock: ([hash]) => { const b = view.blocks[parseInt(hash, 16) - view.firstHeight]; return toHex(Uint8Array.from([...b.header, ...compact(b.transactions.length), ...b.transactions.flatMap((t) => [...t])])); },
    gettxout: ([txid, vout]) => { const o = !spent && outputs.has(txid) ? outputs.get(txid).outputs[vout] : null; if (!o) return null; return { value: Number(unspentSats ?? o.value) / 1e8, scriptPubKey: { hex: toHex(o.script) } }; },
    testmempoolaccept: () => [{ allowed: true }],
    // the arbiter reads a transaction's txid off bitcoind before it records and broadcasts it (arbiter.js txidOf, since f15c4d73e, kanban #1232)
    decoderawtransaction: ([hex]) => { const t = parseTransaction(fromHex(hex)); return { txid: toHex([...t.txid].reverse()) }; },
    sendrawtransaction: ([hex]) => { sent.push(hex); return 'cd'.repeat(32); },
  };
  const server = createServer((req, res) => {
    let body = ''; req.on('data', (d) => { body += d; });
    req.on('end', () => { const asked = JSON.parse(body), said = ({ method, params, id }) => ({ id, result: answers[method](params), error: null }); res.end(JSON.stringify(Array.isArray(asked) ? asked.map(said) : said(asked))); });
  });
  server.keepAliveTimeout = 120000;   // a service busy replaying sends its next call on the same connection seconds later
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, sent, close: () => new Promise((r) => server.close(r)) };
}

/**
 * A bitcoind whose chain moves, for a service run several times over one bond: `seen`'s blocks up to its census height, then what is sent and mined. It takes a
 * transaction only while its inputs are unspent, answers batches, and gives a mined block the median time `mine` says, not its header's (the headers keep the
 * fixture's clock, so the round's beacon stays). `watch(method, params, 'before' | 'after')` is called around each call; true: that call gets no answer,
 * 'cut': nor does its connection stay open.
 * `refuses(raw)` true keeps a transaction out of the mempool; `reads` counts by height how often a whole block was asked for.
 */
export async function movingBitcoind(seen, committeeSec, { bondSats, mineOnSend = false }) {
  const { firstHeight } = seen, SPENDABLE = 21;
  const bodies = seen.blocks.slice(0, SPENDABLE).map((b) => b.transactions);
  const clock = bodies.map(() => committeeSec);
  const idOf = (raw) => toHex([...parseTransaction(raw).txid].reverse());
  const inputOf = (x) => `${toHex([...x.previousTxid].reverse())}:${x.previousVout}`;
  const mempool = new Map(), sent = [];
  let view, index;
  const read = () => {
    view = chainOf(bodies.map((transactions) => ({ transactions })), firstHeight, { timeOf: (at) => committeeSec + Math.max(0, at - 10) });
    index = { at: new Map(), spent: new Map() };
    bodies.forEach((raws, i) => { for (const raw of raws) { const id = idOf(raw); index.at.set(id, { raw, height: firstHeight + i }); if (i >= SPENDABLE) for (const x of parseTransaction(raw).inputs) index.spent.set(inputOf(x), id); } });
  };
  read();
  const tip = () => firstHeight + bodies.length - 1;
  const hashAt = (h) => h.toString(16).padStart(64, '0'), heightOf = (hash) => parseInt(hash, 16);
  const pooled = (outpoint) => [...mempool].find(([, raw]) => parseTransaction(raw).inputs.some((x) => inputOf(x) === outpoint))?.[0];
  const output = (txid, vout, withMempool) => {
    const mined = index.at.get(txid), raw = mined?.raw || (withMempool ? mempool.get(txid) : null), key = `${txid}:${vout}`;
    const o = raw && parseTransaction(raw).outputs[vout];
    if (!o || o.script[0] === 0x6a || index.spent.has(key) || (withMempool && pooled(key))) return null;
    // the fixture's bonds are too small for the losses of the round
    return { value: Number(mined && mined.height < firstHeight + SPENDABLE ? bondSats : o.value) / 1e8, scriptPubKey: { hex: toHex(o.script) }, confirmations: mined ? tip() - mined.height + 1 : 0 };
  };
  const compact = (n) => (n < 0xfd ? [n] : [0xfd, n & 255, n >> 8]);
  const refusal = (raw) => {
    if (mempool.has(idOf(raw))) return 'txn-already-in-mempool';
    if (chain.refuses(raw)) return 'min relay fee not met';
    for (const x of parseTransaction(raw).inputs) {
      if (pooled(inputOf(x))) return 'txn-mempool-conflict';
      if (!output(...inputOf(x).split(':'), true)) return 'missing-inputs';
    }
    return null;
  };
  const chain = {
    sent, watch: () => false, refuses: () => false, reads: new Map(),
    /** `n` blocks, the first with `theirs` (another miner's) and what the mempool holds beside them; `afterS`: how far the median time moves with the first */
    mine(n = 1, { afterS = 0, theirs = [] } = {}) {
      const taken = new Set(theirs.flatMap((raw) => parseTransaction(raw).inputs.map(inputOf)));
      for (const [id, raw] of mempool) if (parseTransaction(raw).inputs.some((x) => taken.has(inputOf(x)))) mempool.delete(id);
      for (let i = 0; i < n; i++) { bodies.push([COINBASE, ...(i ? [] : theirs), ...mempool.values()]); mempool.clear(); clock.push(clock.at(-1) + (i ? 0 : afterS)); }
      read();
    },
    /** what no block took is gone from here; answers its bytes, which a peer may still hold */
    forget() { const gone = [...mempool.values()]; mempool.clear(); return gone; },
    isSent: (txid) => sent.some((raw) => idOf(raw) === txid),
  };
  const answers = {
    getblockcount: tip,
    getbestblockhash: () => hashAt(tip()),
    getblockchaininfo: () => ({ pruneheight: firstHeight }),
    getblockhash: ([h]) => hashAt(h),
    getblockheader: ([hash, verbose = true]) => { const i = heightOf(hash) - firstHeight; return verbose ? { height: heightOf(hash), mediantime: clock[i] ?? committeeSec - PRUNED_S } : toHex(view.blocks[i].header); },
    getblock: ([hash, verbosity]) => {
      const b = view.blocks[heightOf(hash) - firstHeight];
      if (verbosity !== 1) chain.reads.set(heightOf(hash), (chain.reads.get(heightOf(hash)) || 0) + 1);
      return verbosity === 1 ? { tx: b.transactions.map(idOf) } : toHex(Uint8Array.from([...b.header, ...compact(b.transactions.length), ...b.transactions.flatMap((t) => [...t])]));
    },
    gettxout: ([txid, vout, withMempool = true]) => output(txid, vout, withMempool),
    getrawtransaction: ([txid]) => { const raw = mempool.get(txid); if (!raw) throw new Error('No such mempool transaction'); return toHex(raw); },
    gettxspendingprevout: ([list]) => list.map((x) => { const by = pooled(`${x.txid}:${x.vout}`); return { txid: x.txid, vout: x.vout, ...(by ? { spendingtxid: by } : {}) }; }),
    testmempoolaccept: ([[hex]]) => { const raw = fromHex(hex), why = refusal(raw); return [{ txid: idOf(raw), allowed: !why, ...(why ? { 'reject-reason': why } : {}) }]; },
    decoderawtransaction: ([hex]) => ({ txid: idOf(fromHex(hex)) }),
    sendrawtransaction: ([hex]) => {
      const raw = fromHex(hex), why = refusal(raw);
      if (why) throw new Error(why);
      mempool.set(idOf(raw), raw); sent.push(raw);
      if (mineOnSend) chain.mine();
      return idOf(raw);
    },
    // an address of the stand-in stake-lock tool is 32 bytes of hex
    validateaddress: ([address]) => ({ isvalid: true, scriptPubKey: `5120${address}` }),
  };
  const answer = ({ method, params, id }) => {
    try {
      if (!answers[method]) throw new Error(`the stand-in has no ${method}`);
      return { id, result: answers[method](params), error: null };
    } catch (e) { return { id, result: null, error: { code: -5, message: e.message } }; }
  };
  const server = createServer((req, res) => {
    let body = ''; req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const asked = JSON.parse(body), one = !Array.isArray(asked) && asked;
      const lost = (when) => { const how = one && chain.watch(one.method, one.params, when); if (how === 'cut') req.socket.destroy(); return how; };
      if (lost('before')) return;
      const said = one ? answer(one) : asked.map(answer);
      if (lost('after')) return;
      res.end(JSON.stringify(said));
    });
  });
  server.keepAliveTimeout = 120000;
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  chain.url = `http://127.0.0.1:${server.address().port}`;
  chain.close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  return chain;
}
