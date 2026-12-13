// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A NODE WITHOUT ITS OWN BITCOIN CORE (ruling 4: the Electrum option, since testnet4 Electrum servers exist). The seat
// reads its chain through bitcoind's JSON-RPC (arena-node/src/chain-rpc.js) and needs whole blocks - a census is read from the bonds
// and adverts in them - which an Electrum server does not serve. This bridge answers the seat's calls on 127.0.0.1:
//
//   headers  from the Electrum server: each linked to its parent and its proof of work checked against its own bits, which may name
//            no target easier than testnet4's limit (kanban #4731)
//   blocks   from Esplora (mempool.space's testnet4 API): kept only when the 80 bytes hash to the header's block, the
//            transactions hash to its merkle root and their witnesses to the coinbase's witness commitment (BIP141) - Esplora
//            cannot hand over a byte the header does not commit to (measured: a flipped witness byte passed the merkle root alone)
//   txs      from the Electrum server, kept only when they hash to the txid asked for
//
// The calls answered: getblockchaininfo, getblockcount, getblockhash, getblockheader (verbose and not), getblock (raw), getrawtransaction
// (raw, with a block hash). A wallet call is refused by name: a seat that funds rounds or posts bonds needs a Bitcoin Core of its own.
// Blocks are kept on disk (a census window of 2,016 testnet4 blocks measured 2026-10-18: ~25 MB) so a restart reads none again.
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, statSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { electrumSession, TESTNET4_GENESIS } from './chain-test.js';

// OURS FIRST (kanban #656): the Arena's block API (tools/chain-api.mjs on its public-chain testnet4 node), then mempool.space - each
// block checked against its header whichever answers
export const ARENA_ESPLORA = 'https://tn4.bitcoinarena.io/esplora';
export const ESPLORA_TESTNET4 = 'https://mempool.space/testnet4/api';
export const ESPLORAS_TESTNET4 = Object.freeze([ARENA_ESPLORA, ESPLORA_TESTNET4]);
export const BLOCK_CACHE_BYTES = 200 * 1048576;

const sha256d = (b) => createHash('sha256').update(createHash('sha256').update(b).digest()).digest();
const display = (b) => Buffer.from(b).reverse().toString('hex');

const targetOf = (bits) => { const exp = bits >>> 24, mant = BigInt(bits & 0x007fffff); return exp <= 3 ? mant >> BigInt(8 * (3 - exp)) : mant << BigInt(8 * (exp - 3)); };
// TESTNET4'S PROOF-OF-WORK LIMIT (kanban #4731): bits 0x1d00ffff, the easiest target a testnet4 block may name (the 20-minute rule's too)
export const TESTNET4_POW_LIMIT = targetOf(0x1d00ffff);

/** The proof of work of an 80-byte header: its hash, as a number, at or below the target its bits name. */
export function powOk(header) {
  const target = targetOf(header.readUInt32LE(72));
  return BigInt('0x' + display(sha256d(header))) <= target;
}

/** A transaction's txid (witness stripped), its wtxid (all of it), whether it has witnesses, its coinbase witness, and its end. */
export function readTx(buf, at) {
  const start = at;
  const varint = () => { const f = buf[at]; if (f < 0xfd) { at += 1; return f; } if (f === 0xfd) { const v = buf.readUInt16LE(at + 1); at += 3; return v; }
    if (f === 0xfe) { const v = buf.readUInt32LE(at + 1); at += 5; return v; } const v = Number(buf.readBigUInt64LE(at + 1)); at += 9; return v; };
  at += 4;
  const segwit = buf[at] === 0 && buf[at + 1] === 1;
  if (segwit) at += 2;
  const insStart = at;
  const nIn = varint();
  for (let i = 0; i < nIn; i++) { at += 36; const l = varint(); at += l + 4; }
  const nOut = varint();
  for (let i = 0; i < nOut; i++) { at += 8; const l = varint(); at += l; }
  const ioEnd = at;
  const outs = [];
  { let o = insStart; const vi = () => { const f = buf[o]; if (f < 0xfd) { o += 1; return f; } if (f === 0xfd) { const v = buf.readUInt16LE(o + 1); o += 3; return v; } const v = buf.readUInt32LE(o + 1); o += 5; return v; };
    const ni = vi(); for (let i = 0; i < ni; i++) { o += 36; const l = vi(); o += l + 4; }
    const no = vi(); for (let i = 0; i < no; i++) { o += 8; const l = vi(); outs.push(buf.subarray(o, o + l)); o += l; } }
  const firstWitness = [];
  if (segwit) for (let i = 0; i < nIn; i++) { const n = varint(); for (let k = 0; k < n; k++) { const l = varint(); if (i === 0) firstWitness.push(buf.subarray(at, at + l)); at += l; } }
  at += 4;
  const stripped = segwit ? Buffer.concat([buf.subarray(start, start + 4), buf.subarray(insStart, ioEnd), buf.subarray(at - 4, at)]) : buf.subarray(start, at);
  return { txid: sha256d(stripped), wtxid: sha256d(buf.subarray(start, at)), segwit, outs, firstWitness, end: at };
}

/** Do a raw block's 80 bytes hash to `hash` and its transactions to the header's merkle root? */
export function blockMatches(raw, hash) {
  if (raw.length < 81 || display(sha256d(raw.subarray(0, 80))) !== hash) return false;
  let at = 80;
  const f = raw[at];
  let n; if (f < 0xfd) { n = f; at += 1; } else if (f === 0xfd) { n = raw.readUInt16LE(at + 1); at += 3; } else { n = raw.readUInt32LE(at + 1); at += 5; }
  const txs = [];
  for (let i = 0; i < n; i++) { const t = readTx(raw, at); txs.push(t); at = t.end; }
  if (at !== raw.length || !txs.length) return false;
  if (Buffer.compare(merkleRoot(txs.map((t) => t.txid)), raw.subarray(36, 68)) !== 0) return false;
  // THE WITNESSES (BIP141): with any in the block, the coinbase's last aa21a9ed output names sha256d(witness root || reserved value)
  if (!txs.some((t) => t.segwit)) return true;
  const commit = [...txs[0].outs].reverse().find((o) => o.length >= 38 && o[0] === 0x6a && o[1] === 0x24 && o.readUInt32BE(2) === 0xaa21a9ed);
  if (!commit || txs[0].firstWitness.length !== 1 || txs[0].firstWitness[0].length !== 32) return false;
  const root = merkleRoot([Buffer.alloc(32), ...txs.slice(1).map((t) => t.wtxid)]);
  return Buffer.compare(sha256d(Buffer.concat([root, txs[0].firstWitness[0]])), commit.subarray(6, 38)) === 0;
}
const merkleRoot = (hashes) => {
  let level = hashes;
  while (level.length > 1) {
    if (level.length % 2) level = [...level, level[level.length - 1]];
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(sha256d(Buffer.concat([level[i], level[i + 1]])));
    level = next;
  }
  return level[0];
};

/**
 * The bridge. `electrum`: { host, port, tls }. `home`: where the cookie and the block cache live. Injectables for the tests:
 * `session` (an Electrum session factory), `fetcher` (Esplora). Answers { listen(port), close(), call(method, params) }.
 */
export function createBridge({ electrum, fallbacks = [], home, esplora = ESPLORAS_TESTNET4, session = electrumSession, fetcher = fetch, cacheBytes = BLOCK_CACHE_BYTES, log = () => {} }) {
  // THE OTHER SERVERS WHEN ONE FAILS (kanban #639, the owner's playtest 2026-10-25: "if the selected electrum server errors, nothing can be
  // done. there are no options besides retry"): the saved server first, then each known one in turn; a call that fails moves the next
  // call to the next server, and every block is still checked against its header, whoever serves it
  const servers = [electrum, ...fallbacks.filter((x) => !(x.host === electrum.host && x.port === electrum.port))];
  let at = 0;
  const current = () => servers[at % servers.length];
  const blocksDir = join(home, 'bridge-blocks');
  mkdirSync(blocksDir, { recursive: true });
  const headers = new Map();       // height -> { hash, header (Buffer) }
  const heightOf = new Map();      // hash -> height
  let tip = null, s = null, opening = null, sAt = 0;
  const conn = async () => {
    if (s) return s;
    if (!opening) { const tried = at; opening = session({ ...current(), timeoutMs: 20000 }).then((x) => { s = x; sAt = tried; opening = null; return x; }, (e) => { opening = null; e.at = tried; throw e; }); }
    return opening;
  };
  // ONE FAILURE MOVES ON ONCE (the owner's playtest 2026-10-25: the bridge said "blackie.c3-soft.com:57010 failed (mempool.space:40002 did
  // not answer in 20000 ms)" - every call waiting on one failed server moved the bridge on, so one timeout skipped servers never tried):
  // only the first failure of the server in use moves to the next one; the others waiting on it just fail with it
  const ask = async (method, params) => {
    let used = at;
    try { const x = await conn(); used = sAt; return await x.call(method, params); }
    catch (e) {
      if (Number.isInteger(e.at)) used = e.at;
      const failed = servers[used % servers.length];
      if (used === at) {
        if (s) { try { s.close(); } catch { /* gone */ } } s = null;
        if (servers.length > 1) { at += 1; log(`[bridge] ${failed.host}:${failed.port} failed (${e.message}); next: ${current().host}:${current().port}`); }
      }
      throw new Error(`the Electrum server ${failed.host}:${failed.port}: ${e.message}`);
    }
  };
  const putHeader = (height, header) => {
    const hash = display(sha256d(header));
    if (height === 0 && hash !== TESTNET4_GENESIS) throw new Error('the Electrum server is not on testnet4');
    if (height > 0 && !powOk(header)) throw new Error(`header ${height} fails its own proof of work`);
    // NO WORK WRITTEN DOWN, NO HEIGHT MADE UP (kanban #4731): one Electrum server served a tip header with bits 0x207fffff (about one hash
    // mines it) at any height it named, and the seat's tip, best hash and the real headers it held followed. A header naming a target
    // easier than testnet4's limit is refused, and so is one whose parent the bridge holds at another height than the one below it
    const bits = header.readUInt32LE(72), mant = bits & 0x00ffffff;
    if (height > 0 && (!mant || mant & 0x00800000 || targetOf(bits) > TESTNET4_POW_LIMIT)) throw new Error(`header ${height} names a target easier than testnet4 allows`);
    const prevHeight = heightOf.get(display(header.subarray(4, 36)));
    if (height > 0 && prevHeight !== undefined && prevHeight !== height - 1) throw new Error(`header ${height} links to block ${prevHeight}: the Electrum server named a height its chain does not reach`);
    const parent = headers.get(height - 1);
    if (parent && display(header.subarray(4, 36)) !== parent.hash) { for (const h of [...headers.keys()]) if (h >= height - 1) { heightOf.delete(headers.get(h).hash); headers.delete(h); } }
    headers.set(height, { hash, header }); heightOf.set(hash, height);
    return hash;
  };
  const headerAt = async (height) => {
    const had = headers.get(height);
    if (had && tip !== null && height <= tip - 12) return had;   // deep: kept; near the tip: asked again (a reorg is followed)
    const hex = await ask('blockchain.block.header', [height]);
    putHeader(height, Buffer.from(hex, 'hex'));
    return headers.get(height);
  };
  // the tip moves only once its header is taken (kanban #4731: a refused header left its height behind as the tip)
  const tipNow = async () => {
    const t = await ask('blockchain.headers.subscribe', []);
    if (!t || !Number.isInteger(t.height) || t.height < 0 || typeof t.hex !== 'string' || t.hex.length !== 160) throw new Error('the Electrum server sent no tip header');
    putHeader(t.height, Buffer.from(t.hex, 'hex')); tip = t.height; return t.height;
  };
  // each block API in turn until one answers 200 (a string is one API, as before)
  const esploras = Array.isArray(esplora) ? esplora : [esplora];
  const fromEsplora = async (route, ms) => {
    for (const base of esploras) {
      try { const r = await fetcher(`${base}${route}`, { signal: AbortSignal.timeout(ms) }); if (r.status === 200) return r; } catch { /* the next one */ }
    }
    return null;
  };
  const heightOfHash = async (hash) => {
    if (heightOf.has(hash)) return heightOf.get(hash);
    const r = await fromEsplora(`/block/${hash}/status`, 15000);
    const st = r ? await r.json().catch(() => null) : null;
    if (!st || !st.in_best_chain || !Number.isInteger(st.height)) throw Object.assign(new Error('Block not found'), { code: -5 });
    const h = await headerAt(st.height);
    if (h.hash !== hash) throw Object.assign(new Error('Block not found'), { code: -5 });   // the header source decides, not Esplora
    return st.height;
  };
  const medianTime = async (height) => {
    const times = [];
    for (let h = height; h > height - 11 && h >= 0; h--) times.push((await headerAt(h)).header.readUInt32LE(68));
    times.sort((a, b) => a - b);
    return times[Math.floor(times.length / 2)];
  };
  const blockFile = (hash) => join(blocksDir, `${hash}.bin`);
  const trimCache = () => {
    const files = readdirSync(blocksDir).map((f) => { const st = statSync(join(blocksDir, f)); return { f, size: st.size, t: st.mtimeMs }; }).sort((a, b) => a.t - b.t);
    let total = files.reduce((a, x) => a + x.size, 0);
    for (const x of files) { if (total <= cacheBytes) break; rmSync(join(blocksDir, x.f), { force: true }); total -= x.size; }
  };
  let writes = 0;
  const rawBlock = async (hash) => {
    if (existsSync(blockFile(hash))) return readFileSync(blockFile(hash));
    await heightOfHash(hash);                          // the header source knows this block on its best chain
    const r = await fromEsplora(`/block/${hash}/raw`, 30000);
    if (!r) throw new Error(`no block API answered for block ${hash}`);
    const raw = Buffer.from(await r.arrayBuffer());
    if (!blockMatches(raw, hash)) throw new Error(`Esplora's block ${hash} does not match its header`);
    writeFileSync(blockFile(hash), raw);
    if (++writes % 200 === 0) trimCache();
    return raw;
  };

  const METHODS = {
    getblockchaininfo: async () => { const h = await tipNow(); return { chain: 'testnet4', blocks: h, headers: h, bestblockhash: headers.get(h).hash, initialblockdownload: false, pruned: false, bridge: `electrum ${electrum.host}:${electrum.port}` }; },
    getblockcount: async () => tipNow(),
    // what every chain view asks first (arena-node chain-rpc.js bestOf): without it a node in Electrum mode read no view and listed no round (kanban #808)
    getbestblockhash: async () => { const h = await tipNow(); return headers.get(h).hash; },
    getblockhash: async ([height]) => {
      if (tip === null) await tipNow();
      if (!Number.isInteger(height) || height < 0 || height > tip) throw Object.assign(new Error('Block height out of range'), { code: -8 });
      return (await headerAt(height)).hash;
    },
    getblockheader: async ([hash, verbose = true]) => {
      const height = await heightOfHash(hash);
      const { header } = await headerAt(height);
      if (verbose === false) return header.toString('hex');
      if (tip === null || height > tip) await tipNow();
      return { hash, height, confirmations: tip - height + 1, version: header.readInt32LE(0), merkleroot: display(header.subarray(36, 68)), time: header.readUInt32LE(68),
        mediantime: await medianTime(height), bits: header.readUInt32LE(72).toString(16).padStart(8, '0'), nonce: header.readUInt32LE(76),
        previousblockhash: height ? display(header.subarray(4, 36)) : undefined };
    },
    getblock: async ([hash, verbosity = 1]) => {
      if (verbosity !== 0) throw Object.assign(new Error('the chain bridge serves raw blocks only (verbosity 0)'), { code: -32601 });
      return (await rawBlock(hash)).toString('hex');
    },
    // THE OWNER'S BOND WITHDRAWAL is sent through the Electrum server, which refuses an invalid one itself
    sendrawtransaction: async ([hex]) => String(await ask('blockchain.transaction.broadcast', [String(hex)])),
    getrawtransaction: async ([txid, verbose = false]) => {
      if (verbose) throw Object.assign(new Error('the chain bridge serves raw transactions only'), { code: -32601 });
      const hex = await ask('blockchain.transaction.get', [txid, false]);
      const raw = Buffer.from(hex, 'hex');
      if (display(readTx(raw, 0).txid) !== txid) throw new Error(`the Electrum server's transaction ${txid} does not hash to it`);
      return hex;
    },
  };

  async function call(method, params = []) {
    const m = METHODS[method];
    if (!m) throw Object.assign(new Error(`${method} is not served in Electrum mode: a seat that funds rounds or posts bonds needs its own Bitcoin Core`), { code: -32601 });
    return m(params);
  }

  // THE COOKIE: what main.js reads (ARENA_BITCOIND_COOKIE), new at every start, the user's only
  const cookiePath = join(home, 'bridge.cookie');
  const cookie = `__cookie__:${randomBytes(24).toString('hex')}`;
  writeFileSync(cookiePath, cookie + '\n', { mode: 0o600 });
  const server = http.createServer((req, res) => {
    let b = ''; req.setEncoding('utf8'); req.on('data', (d) => { b += d; if (b.length > 1e6) req.destroy(); });
    req.on('end', async () => {
      if (req.headers.authorization !== `Basic ${Buffer.from(cookie).toString('base64')}`) { res.writeHead(401); return res.end(); }
      const one = async (q) => {
        const id = q && q.id !== undefined ? q.id : null;
        try { return { result: await call(q.method, q.params || []), error: null, id }; }
        catch (e) { log(`[bridge] ${e.message}`); return { result: null, error: { code: e.code || -1, message: e.message }, id }; }
      };
      let out;
      try {
        const q = JSON.parse(b);
        // A BATCH IS ANSWERED CALL BY CALL (kanban #3083, feedback #363): chain-rpc.js call.batch (#1968) sends JSON-RPC arrays for the census
        // block and header reads; read as one object, the whole batch was refused ("undefined is not served") and an Electrum-mode node never
        // read a census. Each call is answered in order with its own id, one at a time (the Electrum server is asked no faster than before).
        if (Array.isArray(q)) { out = []; for (const c of q) out.push(await one(c)); }
        else out = await one(q);
      } catch (e) { out = { result: null, error: { code: -32700, message: e.message }, id: null }; log(`[bridge] ${e.message}`); }
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(out));
    });
  });
  // KANBAN #3084 (feedback #364): Node's 5 s keep-alive closed the seat's pooled connection between the census walk's reads, and the next
  // call on it failed; the seat keeps its connections longer than that, so the bridge does too
  server.keepAliveTimeout = 65000; server.headersTimeout = 66000;
  return {
    call, cookiePath,
    listen: (port) => new Promise((ok) => server.listen(port, '127.0.0.1', () => ok(server.address().port))),
    close: () => { server.close(); if (s) s.close(); },
  };
}
