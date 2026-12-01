// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3899: A STAND-IN bitcoin-cli for the devnet Orange Pill Run harness's test - the calls the harness and opr-chain.mjs make (wallets,
// mining, an OP_RETURN post funded, signed, sent and confirmed), on a chain kept in one state file. STUB_CHAIN is the chain it names.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';

const file = process.env.STUB_STATE;
const load = () => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return { height: 101, wallets: { devnet: { btc: 50, addrs: [] } }, txs: [] }; } };
const save = (s) => { writeFileSync(`${file}.${process.pid}`, JSON.stringify(s)); renameSync(`${file}.${process.pid}`, file); };
const args = process.argv.slice(2);
const wallet = (args.find((x) => x.startsWith('-rpcwallet=')) || '').slice(11) || null;
const rest = args.filter((x) => !x.startsWith('-'));
const [cmd, ...a] = rest;
const s = load();
const out = (o) => { process.stdout.write((typeof o === 'string' ? o : JSON.stringify(o)) + '\n'); process.exit(0); };
const die = (m) => { process.stderr.write(`error: ${m}\n`); process.exit(1); };
const W = () => { if (!wallet || !s.wallets[wallet] || !s.wallets[wallet].loaded) die(`Requested wallet does not exist or is not loaded: ${wallet}`); return s.wallets[wallet]; };
if (s.wallets.devnet) s.wallets.devnet.loaded = true;
const named = (k) => { const x = a.find((y) => y.startsWith(`${k}=`)); return x ? x.slice(k.length + 1) : null; };
switch (cmd) {
  case 'getblockchaininfo': out({ chain: process.env.STUB_CHAIN || 'regtest', blocks: s.height });
  case 'listwallets': out(Object.keys(s.wallets).filter((k) => s.wallets[k].loaded));
  case 'createwallet': if (s.wallets[a[0]]) die('Database already exists.'); s.wallets[a[0]] = { btc: 0, addrs: [], loaded: true }; save(s); out({ name: a[0] });
  case 'loadwallet': if (!s.wallets[a[0]]) die('Wallet file not found'); s.wallets[a[0]].loaded = true; save(s); out({ name: a[0] });
  case 'getbalance': out(String(W().btc));
  case 'getnewaddress': { const w = W(); const ad = `bcrt1q${randomBytes(19).toString('hex')}`; w.addrs.push(ad); save(s); out(ad); }
  case 'sendtoaddress': {
    const w = W(), amt = Number(a[1]); if (w.btc < amt) die('Insufficient funds');
    w.btc -= amt; const to = Object.values(s.wallets).find((x) => x.addrs.includes(a[0])); if (to) to.btc += amt;
    const txid = randomBytes(32).toString('hex'); s.txs.push({ txid, height: null, data: null }); save(s); out(txid);
  }
  case 'generatetoaddress': { const n = Number(a[0]); s.height += n; for (const t of s.txs) if (t.height == null) t.height = s.height - n + 1; save(s); out(Array.from({ length: n }, () => randomBytes(32).toString('hex'))); }
  case 'createrawtransaction': { const outs = JSON.parse(a[1]); out(`raw${outs[0].data}`); }
  case 'fundrawtransaction': { W(); const hex = named('hexstring'); out({ hex: `${hex}:funded`, fee: 0.000003, changepos: 1 }); }
  case 'signrawtransactionwithwallet': W(); out({ hex: `${a[0]}:signed`, complete: true });
  case 'sendrawtransaction': {
    const m = /^raw([0-9a-f]*):funded:signed$/.exec(a[0]); if (!m) die('TX decode failed');
    const txid = createHash('sha256').update(a[0] + s.txs.length).digest('hex'); s.txs.push({ txid, height: null, data: m[1] }); save(s); out(txid);
  }
  case 'gettransaction': { const t = s.txs.find((x) => x.txid === a[0]); if (!t) die('Invalid or non-wallet transaction id');
    out({ txid: t.txid, confirmations: t.height == null ? 0 : s.height - t.height + 1, ...(t.height == null ? {} : { blockheight: t.height }) }); }
  case 'getrawtransaction': { const t = s.txs.find((x) => x.txid === a[0]); if (!t) die('No such mempool or blockchain transaction');
    const len = (t.data || '').length / 2;
    out({ txid: t.txid, vout: [{ n: 0, value: 0, scriptPubKey: { type: 'nulldata', hex: `6a${len <= 75 ? '' : '4c'}${len.toString(16).padStart(2, '0')}${t.data || ''}` } }] }); }
  default: die(`Method not found (${cmd})`);
}
