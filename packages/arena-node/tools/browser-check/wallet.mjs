// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A made-up player wallet: the module the page loads as its lock client asks this process for every answer. No federation, no money.
import { createServer } from 'node:http';
import { sha256, toHex } from '../../../arena-protocol/src/hash.js';

const CALLS = ['balanceMsat', 'withdrawableMsat', 'issuingMsat', 'feeRule', 'lockCostMsat', 'pendingOutputs', 'gateways', 'lockSubmit',
  'lockAccepted', 'lockStatus', 'recoverStuck', 'scanDeposits', 'tweakFilter', 'tweaksReady', 'depositFor', 'receive', 'awaitReceive'];
const moduleOf = (url, federation) => `const ask = async (name, args) => { const r = await fetch(${JSON.stringify(url)} + '/' + name, { method: 'POST', body: JSON.stringify(args) }); const j = await r.json(); if (j.why) throw new Error(j.why); return j.said; };
export class LockClient {
  static async join() { await ask('open', []); return new LockClient(); }
  static federationIdOf() { return ${JSON.stringify(federation)}; }
  static lockAllowanceMsat() { return '0'; }
  free() {}
${CALLS.map((c) => `  ${c}(...args) { return ask('${c}', args); }`).join('\n')}
}
export default async function init() {}
`;

export async function standUpWallet({ balanceSats, federation, opens = true }) {
  const made = []; let balance = BigInt(balanceSats) * 1000n, count = 0, open;
  const opened = opens ? null : new Promise((ok) => { open = ok; });
  const idOf = (what) => toHex(sha256(new TextEncoder().encode(what)));
  const said = {
    open: () => opened,
    balanceMsat: () => String(balance), withdrawableMsat: () => String(balance), issuingMsat: () => '0', pendingOutputs: () => '[]', gateways: () => '[]',
    receive: () => JSON.stringify({ invoice: `lnbcrt1${idOf(`made-up invoice ${++count}`)}`, operation: String(count) }), awaitReceive: () => new Promise(() => {}),   // an invoice nobody pays
    feeRule: () => JSON.stringify({ fee_ppm: 0, fee_base_msat: 0 }), lockCostMsat: (msat) => String(msat),
    lockSubmit: (point, stakeMsat, feeHash, feeMsat, claimPk, refundPk, delta, donations) => {
      const txid = idOf(`made-up lock ${++count}`), rows = [['stake', stakeMsat], ...(BigInt(feeMsat) > 0n ? [['fee', feeMsat]] : []), ...JSON.parse(donations || '[]').map((d) => ['donation', d.msat])];
      const outputs = rows.map(([role, msat], i) => ({ role, out_idx: i, amount_msat: String(msat), computed_contract_id: idOf(`${txid} ${i}`), computed_expiration: 1000 + delta }));
      balance -= outputs.reduce((sum, o) => sum + BigInt(o.amount_msat), 0n);
      made.push({ txid, outputs }); return JSON.stringify({ txid, outputs });
    },
    lockStatus: (txid, outIdx) => { const o = made.find((l) => l.txid === txid)?.outputs[outIdx]; return JSON.stringify({ block_count: 1000, stored: o ? { contract_id: o.computed_contract_id, blocks_left: 144 } : null }); },
    lockAccepted: (json) => { const { txid, outputs } = JSON.parse(json);
      const held = (role) => outputs.filter((o) => o.role === role).map((o) => ({ ...o, txid, ids_match: true, stored_contract_id: o.computed_contract_id }));
      return JSON.stringify({ stake: held('stake')[0], fee: held('fee')[0] || null, donations: held('donation') }); },
  };
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const name = req.url.slice(1); let out;
    try { if (!said[name]) throw new Error(`the made-up wallet knows no ${name}`); out = { said: await said[name](...JSON.parse(Buffer.concat(chunks).toString())) }; } catch (e) { out = { why: e.message }; }
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); res.end(JSON.stringify(out));
  });
  await new Promise((ok, no) => server.once('error', no).listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { open, source: moduleOf(url, federation), made, close: () => { server.closeAllConnections(); server.close(); } };
}
