// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT'S GATEWAY CLAIM, RENEWED FROM ITS LND (spec §23A.9): what the installer's custody agent does every hour (custody-agent.js step 4),
// for a seat that stands for a gateway outside the installer - its claim file (ARENA_GATEWAY_CLAIM_FILE, served at GET /gateway-claim)
// signed again by the node key from the LND's own figures. Measured 2026-10-19 ~22:00Z: the live seat's claim was signed once by hand
// (10-18 18:47Z) with outsideInboundSats 0, so its gateway stayed "not eligible: inbound liquidity from outside the federation 0" although
// the liquidity providers had opened 143,060 sat of inbound to it since.
//
//   node tools/seat-gateway-claim.mjs --lnd <lnd dir> --rest <host:port> --key <node key file> --federation <hex> --gateway-url <url ending />
//       --out <claim file> [--lightning-addr host:port] [--members <seat url>,...]
//       [--peg-in <sat> | --gateway-cli <path> --gateway-addr <url> --gateway-password <file>]
//       [--peg-in-pending <txid>:<vout>,... --bitcoin-rpc <url> --bitcoin-cookie <file>]
//       [--network <testnet4|regtest|mainnet>]   the network the claim is signed on (its tag point, its LND's chain dir; default testnet4)
//       [--bitcoin-rpc <url> --bitcoin-cookie <file>]   each outpoint's height, once the network has a
//                                                 seating rules epoch (§23A.3a): read from the gateway's own chain. Without them an
//                                                 outpoint names none and counts nothing from that epoch on
//       [--peg-in-outpoints <txid>:<vout>,...]   the gateway's peg-ins into this federation, signed in the claim: the guardians count
//                                                 each that is one of the federation's own coins as its proved peg-in (§23A.3a);
//                                                 without it, with --gateway-cli, the gateway's own confirmed deposits (payment-log)
//
// The peg-in is the gateway's own e-cash in the federation (what it pegged in), read from its gatewayd (`gateway-cli info`) when
// --gateway-cli is named - measured 22:0xZ: gateway A held 248,999 sat in federation A while the hand-signed claim said 0.
//
// PEG-INS STILL CONFIRMING (kanban #552, 2026-10-20: "display the pending gateways that still have pegins confirming (along with
// their confirmation)"): --peg-in-pending names the outputs paid to the gateway's peg-in addresses in this federation; each one not yet
// final is listed in the claim's `pending` with its confirmations and the federation's finality (its client config's finality_delay, read
// from the gatewayd). `pending` is what the operator states, beside the signed fields and not under the signature (the claim's format
// stays as it is): a page shows it as stated, and the seating counts only the e-cash the gateway holds.
//
// Inbound from OUTSIDE the federation counts the public, active channels whose peer is not one of the federation's own gateways' LND
// (the Lightning keys the other guardians' claims name, read at --members): the ring's channels do not take deposits from the wider network.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import https from 'node:https';
import { schnorr } from '@noble/curves/secp256k1.js';
import { signGatewayClaim, checkGatewayClaim, pegInItemsWithHeights, gatewayLnProofMessage, checkGatewayLnProof } from '../../arena-protocol/src/gateway-claim.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';

const arg = (k, d = null) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
// THE TAG SWITCH'S NETWORK: the point of the network this tool runs on, its --network (spec ruling, kanban #5012 comment 15918)
const net = arg('network', 'testnet4');
setTagNetwork(net);
const need = (k) => { const v = arg(k); if (!v) { console.error(`--${k} is required`); process.exit(2); } return v; };
const lnd = need('lnd'), rest = need('rest'), out = need('out'), federationId = need('federation').toLowerCase(), gatewayUrl = need('gateway-url');
if (!/^https?:\/\/\S+\/$/.test(gatewayUrl)) { console.error('--gateway-url is the gateway\'s public address, ending in /'); process.exit(2); }
const [host, port] = rest.split(':');
const mac = readFileSync(`${lnd}/data/chain/bitcoin/${net}/admin.macaroon`).toString('hex');
const ca = readFileSync(`${lnd}/tls.cert`);
const get = (path) => new Promise((ok, no) => https.get({ host, port: Number(port), path, ca, headers: { 'Grpc-Metadata-macaroon': mac } }, (r) => {
  let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => { try { ok(JSON.parse(b)); } catch (e) { no(e); } });
}).on('error', no));
const post = (path, body) => new Promise((ok, no) => { const data = JSON.stringify(body);
  const q = https.request({ host, port: Number(port), path, method: 'POST', ca, headers: { 'Grpc-Metadata-macaroon': mac, 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, (r) => {
    let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => { try { ok(JSON.parse(b)); } catch (e) { no(e); } }); });
  q.on('error', no); q.end(data); });

const secret = Uint8Array.from(Buffer.from(readFileSync(need('key'), 'utf8').trim(), 'hex'));
const node = Buffer.from(schnorr.getPublicKey(secret)).toString('hex');
const info = await get('/v1/getinfo');
const channels = ((await get('/v1/channels')).channels || []).filter((c) => !c.private);
// the federation's own gateways: the Lightning keys its other guardians' claims name
const inside = new Set();
for (const base of String(arg('members', '')).split(',').map((x) => x.trim().replace(/\/+$/, '')).filter(Boolean)) {
  try {
    const r = await fetch(`${base}/gateway-claim`, { signal: AbortSignal.timeout(10000) });
    if (r.status !== 200) continue;
    const c = await r.json();
    if (c.node !== node && c.federationId === federationId && checkGatewayClaim(c, (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } }).ok) inside.add(c.lightningPubkey);
  } catch { /* that member said nothing this time */ }
}
let pegInSats = Number(arg('peg-in', 0));
if (arg('gateway-cli')) {
  const info = JSON.parse(execFileSync(arg('gateway-cli'), ['--address', need('gateway-addr'), '--rpcpassword', readFileSync(need('gateway-password'), 'utf8').trim(), 'info'],
    { encoding: 'utf8', timeout: 30000 }));
  const f = (info.federations || []).find((x) => String(x.federation_id).toLowerCase() === federationId);
  if (!f) { console.error('the gateway does not serve that federation'); process.exit(1); }
  pegInSats = Math.floor(Number(f.balance_msat || 0) / 1000);
}
// ITS PEG-IN OUTPOINTS (kanban #559/#543, §23A.3a "What counts as the peg-in"): named with --peg-in-outpoints, else read from the
// gateway's own client - each deposit it requested into this federation that confirmed (`payment-log`, deposit-confirmed); the
// guardians count those that are still the federation's coins
let pegInOutpoints = arg('peg-in-outpoints') ? String(arg('peg-in-outpoints')).split(',').map((x) => x.trim()).filter(Boolean) : [];
if (!pegInOutpoints.length && arg('gateway-cli')) {
  try {
    const log = JSON.parse(execFileSync(arg('gateway-cli'), ['--address', need('gateway-addr'), '--rpcpassword', readFileSync(need('gateway-password'), 'utf8').trim(), 'payment-log',
      '--federation-id', federationId, '--event-kinds', 'deposit-confirmed', '--pagination-size', '200'], { encoding: 'utf8', timeout: 30000 }));
    pegInOutpoints = [...new Set(log.filter((e) => e && e.payload && /^[0-9a-f]{64}$/.test(String(e.payload.txid)) && Number.isInteger(e.payload.out_idx))
      .map((e) => `${String(e.payload.txid).toLowerCase()}:${e.payload.out_idx}`))];
  } catch { pegInOutpoints = []; }   // a gatewayd without the log: the claim names none (nothing proved)
}
// ITS HEIGHTS, once the network has a rules epoch (kanban #999/#1026): each coin is unspent, so gettxout needs no index
if (pegInOutpoints.length) {
  const rpcOf = arg('bitcoin-rpc') && arg('bitcoin-cookie') ? async (method, params) => {
    const cookie = readFileSync(arg('bitcoin-cookie'), 'utf8').trim();
    return (await (await fetch(arg('bitcoin-rpc'), { method: 'POST', headers: { authorization: 'Basic ' + Buffer.from(cookie).toString('base64') },
      body: JSON.stringify({ jsonrpc: '1.0', id: 'arena', method, params }), signal: AbortSignal.timeout(15000) })).json()).result; } : null;
  let tip = null; try { tip = rpcOf ? Number(await rpcOf('getblockcount', [])) : null; } catch { tip = null; }
  pegInOutpoints = await pegInItemsWithHeights({ items: pegInOutpoints, network: net, tip, confirmationsOf: rpcOf
    ? async (o) => { const [txid, vout] = o.split(':'); const u = await rpcOf('gettxout', [txid, Number(vout), true]); return u ? Number(u.confirmations) : null; } : null });
}
const pegIns = [];
if (arg('peg-in-pending')) {
  const cookie = readFileSync(need('bitcoin-cookie'), 'utf8').trim();
  const rpc = async (method, params) => (await (await fetch(need('bitcoin-rpc'), { method: 'POST', headers: { authorization: 'Basic ' + Buffer.from(cookie).toString('base64') },
    body: JSON.stringify({ jsonrpc: '1.0', id: 'arena', method, params }), signal: AbortSignal.timeout(15000) })).json()).result;
  let finality = null;
  if (arg('gateway-cli')) {
    try {
      const cfg = JSON.parse(execFileSync(arg('gateway-cli'), ['--address', need('gateway-addr'), '--rpcpassword', readFileSync(need('gateway-password'), 'utf8').trim(), 'cfg', 'client-config'],
        { encoding: 'utf8', timeout: 30000 }));
      const mine = Object.entries(cfg.federations || cfg).find(([k]) => k.toLowerCase() === federationId);
      const m = mine && JSON.stringify(mine[1]).match(/"finality_delay":\s*(\d+)/);
      if (m) finality = Number(m[1]);
    } catch { finality = null; }
  }
  for (const o of String(arg('peg-in-pending')).split(',').map((x) => x.trim()).filter(Boolean)) {
    const [txid, vout] = o.split(':');
    const u = await rpc('gettxout', [txid, Number(vout), true]);
    if (!u) continue;   // spent (the federation claimed it) or unknown: nothing pending
    const confirmations = Number(u.confirmations || 0);
    if (finality != null && confirmations > finality) continue;   // final: it is in the e-cash now, or will be at the next claim
    pegIns.push({ txid, vout: Number(vout), sats: Math.round(Number(u.value) * 1e8), confirmations, finality });
  }
}
// THE LIGHTNING-KEY PROOF (spec §23A.9, kanban #3739): this LND signs (node key, federation, gateway URL) with its node key
let lightningProof = null;
try { const r = await post('/v1/signmessage', { msg: Buffer.from(gatewayLnProofMessage(node, federationId, gatewayUrl), 'utf8').toString('base64') }); lightningProof = r && r.signature ? String(r.signature) : null; }
catch { lightningProof = null; }
if (!lightningProof) console.error('LND did not sign the Lightning-key proof: the claim counts only until protocol 42 is in force (kanban #5109)');
const sum = (list, k) => list.reduce((a, c) => a + Number(c[k] || 0), 0);
const active = channels.filter((c) => c.active);
const outsideIn = sum(active.filter((c) => !inside.has(c.remote_pubkey)), 'remote_balance');
const claim = signGatewayClaim({ node, federationId, gatewayUrl, lightningPubkey: info.identity_pubkey, capacitySats: sum(channels, 'capacity'),
  pegInSats, atMs: Date.now(), inboundSats: sum(active, 'remote_balance'), outboundSats: sum(active, 'local_balance'),
  lightningAddr: arg('lightning-addr', ''), outsideInboundSats: outsideIn,
  ...(pegInOutpoints.length ? { pegInOutpoints } : {}), ...(lightningProof ? { lightningProof } : {}) }, (h) => schnorr.sign(h, secret));
const ok = checkGatewayClaim(claim, (s, m, k) => schnorr.verify(s, m, k));
if (!ok.ok) { console.error(`the claim does not check: ${ok.why}`); process.exit(1); }
if (lightningProof && !checkGatewayLnProof(claim, (sig, bit, d) => secp256k1.recoverPublicKey(Uint8Array.from([bit, ...sig]), d, { prehash: false })).ok)
  console.error('the Lightning-key proof does not check against this LND\'s key: the claim counts only until protocol 42 is in force');
writeFileSync(`${out}.tmp`, JSON.stringify(pegIns.length ? { ...claim, pending: { pegIns } } : claim, null, 2) + '\n');
renameSync(`${out}.tmp`, out);
console.log(`${new Date().toISOString()} gateway claim for ${node.slice(0, 16)}: ${active.length} active public channel(s), inbound ${claim.inboundSats} sat `
  + `(${claim.outsideInboundSats} from outside the federation, ${inside.size} member gateway(s) left out), outbound ${claim.outboundSats} sat, peg-in ${claim.pegInSats} sat`
  + (pegIns.length ? `, confirming: ${pegIns.map((p) => `${p.sats} sat ${p.confirmations}/${p.finality ?? '?'}`).join(', ')}` : ''));
