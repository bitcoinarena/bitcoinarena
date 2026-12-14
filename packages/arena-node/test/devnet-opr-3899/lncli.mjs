// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3899: A STAND-IN lncli for the devnet Orange Pill Run harness's test - the calls the harness and opr-invoices.mjs make, answered as an
// lnd answers them, for two lnds (lnd-a, lnd-b: the basename of --lnddir) sharing one state file. STUB_LN_PREFIX is the invoice's prefix
// (a regtest lnd's is lnbcrt, a testnet one's lntb), STUB_LN_NETWORK the network getinfo names. Not a Lightning node: no route, no HTLC.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { basename } from 'node:path';
import { randomBytes } from 'node:crypto';

const file = process.env.STUB_STATE;
const load = () => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return { invoices: [] }; } };
const save = (s) => { writeFileSync(`${file}.${process.pid}`, JSON.stringify(s)); renameSync(`${file}.${process.pid}`, file); };
const args = process.argv.slice(2);
const opt = (n) => { const a = args.find((x) => x.startsWith(`--${n}=`)); return a ? a.slice(n.length + 3) : null; };
const node = basename(opt('lnddir') || '');
const rest = args.filter((x) => !/^--(lnddir|rpcserver|network)=/.test(x));
const [cmd, ...a] = rest;
const pub = (n) => (n === 'lnd-a' ? '02' + 'a'.repeat(64) : '03' + 'b'.repeat(64));
const out = (o) => { process.stdout.write(JSON.stringify(o, null, 1) + '\n'); process.exit(0); };
const die = (m) => { process.stderr.write(`[lncli] ${m}\n`); process.exit(1); };
if (!['lnd-a', 'lnd-b'].includes(node)) die('unknown lnd');
if (opt('network') !== 'regtest') die(`the stand-in runs regtest only, not ${opt('network')}`);
const s = load();
const now = () => Math.floor(Date.now() / 1000);
switch (cmd) {
  case 'getinfo': out({ identity_pubkey: pub(node), synced_to_chain: true, chains: [{ chain: 'bitcoin', network: process.env.STUB_LN_NETWORK || 'regtest' }] });
  case 'listchannels': out({ channels: node === 'lnd-b' ? [{ remote_pubkey: pub('lnd-a'), active: true, capacity: '5000000' }] : [{ remote_pubkey: pub('lnd-b'), active: true, capacity: '5000000' }] });
  case 'addinvoice': {
    const o = (n) => { const x = a.find((y) => y.startsWith(`--${n}=`)); return x ? x.slice(n.length + 3) : null; };
    const hash = randomBytes(32).toString('hex'), sats = Number(o('amt'));
    const inv = { node, hash, sats, memo: o('memo') || '', expiry: Number(o('expiry') || 3600), created: now(), state: 'OPEN', paidMsat: 0, settle: 0,
      req: `${process.env.STUB_LN_PREFIX || 'lnbcrt'}${sats * 10}n1p${hash}` };
    s.invoices.push(inv); save(s);
    out({ r_hash: hash, payment_request: inv.req, add_index: String(s.invoices.length) });
  }
  case 'lookupinvoice': {
    const v = s.invoices.find((x) => x.node === node && x.hash === a[0]);
    if (!v) die('unable to locate invoice');
    out({ r_hash: v.hash, memo: v.memo, state: v.state, amt_paid_msat: String(v.paidMsat), amt_paid_sat: String(v.paidMsat / 1000), settle_date: String(v.settle) });
  }
  case 'listinvoices': out({ invoices: s.invoices.filter((x) => x.node === node).map((v) => ({ memo: v.memo, state: v.state, amt_paid_sat: String(v.paidMsat / 1000), r_hash: v.hash })) });
  case 'payinvoice': {
    const req = a.filter((x) => !x.startsWith('-'))[0];
    const v = s.invoices.find((x) => x.req === req);
    if (!v) die('no route to the payee');
    if (v.node === node) die('self-payment');
    if (v.state !== 'OPEN') die(`invoice is ${v.state}`);
    if (now() > v.created + v.expiry) die('invoice expired');
    v.state = 'SETTLED'; v.paidMsat = v.sats * 1000; v.settle = now(); save(s);
    process.stdout.write(JSON.stringify({ payment_hash: v.hash, status: 'IN_FLIGHT' }) + '\n' + JSON.stringify({ payment_hash: v.hash, status: 'SUCCEEDED', value_sat: String(v.sats) }) + '\n');
    process.exit(0);
  }
  default: die(`unknown command ${cmd}`);
}
