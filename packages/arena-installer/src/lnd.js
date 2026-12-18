// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// LIGHTNING FOR CUSTODY: LND, SET UP BY THE WIZARD ("Custody help: set up LND (create or connect), its wallet and
// the gateway, test it; or connect an existing LND"). Ruling 2: LND publishes a Windows build itself, so this part runs on all three.
//
//   install    LND v0.21.8-beta for this system from its GitHub release, checked against the SHA-256 its manifest names; the
//              manifest's signature was checked against roasbeef's key from the LND repo (scripts/keys/roasbeef.asc) on 2026-12-12
//   configure  <home>/lnd/lnd.conf: testnet4 on the node's own Bitcoin Core (RPC polling, its cookie - no ZMQ needed), RPC and REST on
//              127.0.0.1 only (REST on 10080: 8080 is often taken), peers on 9735, the wallet unlocked from a password file at start
//   wallet     created from the node's own 24 words (a BIP32 key under its own tag, so one written seed covers it), its password random
//              and kept 0600 beside it; LND's channel backup file is not in the seed (said on the page)
//   test       getinfo over REST with the admin macaroon: its key, block height and whether it is synced to the chain
//   connect    an LND that already runs: its REST address, admin macaroon (hex) and TLS certificate, tested the same way
import { port } from './instance.js';
import { lndTorLines } from './tor.js';
import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import https from 'node:https';
import { taggedHash } from '../../arena-protocol/src/hash.js';

export const LND_VERSION = 'v0.21.8-beta';
/** The release files and their SHA-256 (manifest-v0.21.8-beta.txt, signature by roasbeef - key A5B6 1896 952D 9FDA 83BC 054C DC42 612E 8923
 *  7182 - checked 2026-12-12). kanban #584 (the owner 2026-10-22): the first LND release built with Go 1.27.3 (CVE-2026-111943) was 0.21.5.
 *  kanban #4848 (pre-release audit D-03): no longer the pre-release v0.21.5-beta.rc1 - 0.21.6 mitigates a remotely exploitable Linux kernel
 *  use-after-free reached through Go's default MPTCP listeners; a node updated to this release moves its LND here too (update.js staleLnd). */
export const LND_FILES = Object.freeze({
  'linux-x64': { file: 'lnd-linux-amd64-v0.21.8-beta.tar.gz', sha256: '4910a14801e10164ca2ea67f5935e2486874331d56bbd0638a68c6158a8e82c9' },
  'linux-arm64': { file: 'lnd-linux-arm64-v0.21.8-beta.tar.gz', sha256: 'ff7dc069a0b04f20163fa8c5201753684403c31fa62426f0999f5bc115153bc1' },
  'darwin-x64': { file: 'lnd-darwin-amd64-v0.21.8-beta.tar.gz', sha256: '8074ff97f4f6ff3a8ec9c7b48300ccad9c7a0c7000f1924816b4ca9aec2fa952' },
  'darwin-arm64': { file: 'lnd-darwin-arm64-v0.21.8-beta.tar.gz', sha256: '7285680ddda27e6c640b4608d2ec089a1690ba6fd2cafa98e2a0964c4f0b2024' },
  'win32-x64': { file: 'lnd-windows-amd64-v0.21.8-beta.zip', sha256: '5da4ec92aa9aaa5a1ff8a48e11866dcc8b5e470c87576c34594bc08890e0e785' },
});
/** LND'S ENVIRONMENT AS A SERVICE (kanban #4848, audit D-03): no MPTCP - Go listens with multipath TCP by default, and LND's peer port may be
 *  open on 0.0.0.0; GODEBUG=multipathtcp=0 keeps the kernel's MPTCP code out of reach whatever the release. */
export const LND_VARS = Object.freeze({ GODEBUG: 'multipathtcp=0' });
/** LND's ports on this machine. */
export const LND_PORTS = Object.freeze({ rpc: port(10009), rest: port(10080), p2p: port(9735) });   // + ARENA_PORT_OFFSET (instance.js)
const LND_SEED_TAG = 'arena/lnd/v1';

const run = (cmd, args, opts = {}) => new Promise((resolve) => execFile(cmd, args, { timeout: 600000, ...opts }, (e, out, err) => resolve({ ok: !e, out: String(out), err: String(err) })));

/** Download and unpack LND for this system into <home>/lnd-bin, checked by SHA-256. Answers { ok, lnd, lncli, why }. */
export async function installLnd({ home, platform = process.platform, arch = process.arch, fetcher = fetch, sh = run }) {
  const f = LND_FILES[`${platform}-${arch}`];
  if (!f) return { ok: false, why: `no LND release for ${platform}-${arch}` };
  const dir = join(home, 'lnd-bin');
  mkdirSync(dir, { recursive: true });
  const sub = f.file.replace(/\.(tar\.gz|zip)$/, '');
  const exe = platform === 'win32' ? '.exe' : '';
  const lnd = join(dir, sub, `lnd${exe}`), lncli = join(dir, sub, `lncli${exe}`);
  // A HALF-UNPACKED LND IS NOT INSTALLED (kanban #4548): tar writes straight into <sub>, so an unpack cut short (disk full, reboot, a killed
  // update) left a truncated lnd that the next install/update took as 'already' and put into the custody node's LND service. Now 'already'
  // only when lncli is there too and the lnd binary runs and names the pinned version (also true of installs made before this check);
  // anything else is fetched, checked and unpacked again over it.
  if (existsSync(lnd) && existsSync(lncli)) {
    const v = await sh(lnd, ['--version'], { timeout: 30000 });
    if (v.ok && v.out.includes(LND_VERSION.replace(/^v/, ''))) return { ok: true, lnd, lncli, already: true };
  }
  const r = await fetcher(`https://github.com/lightningnetwork/lnd/releases/download/${LND_VERSION}/${f.file}`);
  if (r.status !== 200) return { ok: false, why: `github.com answered ${r.status} for ${f.file}` };
  const bytes = Buffer.from(await r.arrayBuffer());
  const sha = createHash('sha256').update(bytes).digest('hex');
  if (sha !== f.sha256) return { ok: false, why: `${f.file} is not the published file (sha256 ${sha.slice(0, 16)}, published ${f.sha256.slice(0, 16)})` };
  const archive = join(dir, f.file);
  writeFileSync(archive, bytes);
  const x = f.file.endsWith('.zip') ? await sh('tar', ['-xf', archive, '-C', dir]) : await sh('tar', ['-xzf', archive, '-C', dir]);
  if (!x.ok || !existsSync(lnd) || !existsSync(lncli)) return { ok: false, why: `unpacking ${f.file} failed: ${x.err.trim().slice(0, 200)}` };
  return { ok: true, lnd, lncli, sha256: sha };
}

/**
 * <home>/lnd and its lnd.conf for testnet4 on the node's Bitcoin Core. `chain`: the wizard's chain step ({ url, cookiePath } or
 * { url, user, password }). Answers { lnddir, conf, passwordFile, restUrl, tlsCert, macaroon }.
 */
export function configureLnd({ home, chain, alias = 'arena-node', ports = LND_PORTS, tor = null, externalIp = null, nat = false }) {
  const lnddir = join(home, 'lnd');
  mkdirSync(lnddir, { recursive: true, mode: 0o700 });
  const passwordFile = join(lnddir, 'wallet-password');
  if (!existsSync(passwordFile)) writeFileSync(passwordFile, randomBytes(24).toString('base64url'), { mode: 0o600 });
  const rpc = new URL(chain.url);
  const auth = chain.cookiePath ? [`bitcoind.rpccookie=${chain.cookiePath}`] : [`bitcoind.rpcuser=${chain.user}`, `bitcoind.rpcpass=${chain.password}`];
  const conf = [
    '; The Arena node\'s Lightning node, written by the installer.',
    // nat: LND asks the router (UPnP / NAT-PMP) to forward its peer port and announces the outside address - only when the wizard knows
    // neither: a node reached from outside announces externalip, one that is not runs Tor. LND STOPS when no router answers
    // (measured on the test host, rc.12: "unable to discover a NAT-PMP enabled device on the local network ... Shutting down"), so it is
    // never set beside Tor or an outside address - AND ONLY WHEN A ROUTER ANSWERED (`nat`, router-probe.js; kanban #730, measured 2026-10-29
    // in the Linux VM: no Tor, no outside address and no router, nat=true, and LND quit 20 s after every start). With none of the three
    // LND runs without it and dials out to its peers.
    // BEHIND TOR, ITS PEER PORT ON THIS MACHINE ONLY (the Windows VM 2026-10-19: listening on every network, lnd made Windows
    // Firewall ask to open it to public networks): inbound peers come through its onion, which Tor connects to locally (LND's own advice
    // for a Tor node, listen=localhost); a node reached from outside (externalip) or by its router (nat) listens on every interface
    '[Application Options]', `alias=${alias}`, `listen=${tor && !externalIp ? '127.0.0.1' : '0.0.0.0'}:${ports.p2p}`, ...(nat && !tor && !externalIp ? ['nat=true'] : []), ...(externalIp ? [`externalip=${externalIp}:${ports.p2p}`] : []), `rpclisten=127.0.0.1:${ports.rpc}`, `restlisten=127.0.0.1:${ports.rest}`,
    `wallet-unlock-password-file=${passwordFile}`, 'wallet-unlock-allow-create=true',
    '[Bitcoin]', 'bitcoin.active=true', 'bitcoin.testnet4=true', 'bitcoin.node=bitcoind',
    '[Bitcoind]', `bitcoind.rpchost=${rpc.hostname}:${rpc.port}`, ...auth, 'bitcoind.rpcpolling=true',
    // A BITCOIND RESTART DOES NOT STOP LND (kanban #577, measured 2026-10-23: the test host's bitcoind was restarted at 05:14Z and every LND on
    // it shut itself down five minutes later - "Health check: chain backend failed after 3 calls" - with exit status 0, which the service
    // manager does not restart (KeepAlive on failure only), so the gateways stood disconnected): the chain backend check off, LND waits
    // for bitcoind and goes on
    '[healthcheck]', 'healthcheck.chainbackend.attempts=0',
    ...(tor ? lndTorLines(tor) : []), '',
  ].join('\n');
  writeFileSync(join(lnddir, 'lnd.conf'), conf, { mode: 0o600 });
  return { lnddir, conf: join(lnddir, 'lnd.conf'), passwordFile, restUrl: `https://127.0.0.1:${ports.rest}`, tlsCert: join(lnddir, 'tls.cert'),
    macaroon: join(lnddir, 'data', 'chain', 'bitcoin', 'testnet4', 'admin.macaroon') };
}

/** The command line LND runs with (service.js installProgram makes it a service on each system). */
export const lndArgs = ({ lnd, lnddir }) => [lnd, `--lnddir=${lnddir}`, `--configfile=${join(lnddir, 'lnd.conf')}`];

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const base58check = (payload) => {
  const sum = createHash('sha256').update(createHash('sha256').update(payload).digest()).digest().subarray(0, 4);
  const b = Buffer.concat([payload, sum]);
  let n = BigInt('0x' + b.toString('hex')), s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const x of b) { if (x !== 0) break; s = '1' + s; }
  return s;
};

/** LND's wallet root from the node's seed: BIP32 master of a tagged hash of it, as a testnet tprv (LND's testnet4 runs on testnet keys). */
export const lndMasterKey = (seed) => bip32Master(taggedHash(LND_SEED_TAG, seed));
/** BIP32 master key of `entropy`, serialized as a testnet tprv (BIP32 test vector 1 in test/lnd.test.js). */
export function bip32Master(entropy) {
  const I = createHmac('sha512', 'Bitcoin seed').update(entropy).digest();
  const payload = Buffer.concat([Buffer.from('04358394', 'hex'), Buffer.alloc(1), Buffer.alloc(4), Buffer.alloc(4), I.subarray(32), Buffer.alloc(1), I.subarray(0, 32)]);
  return base58check(payload);
}

/** One REST call to LND (its own TLS certificate). Answers { status, json }. */
export function lndRest({ restUrl, tlsCertPem, macaroonHex, method = 'GET', path, body = null, timeoutMs = 15000, request = https.request }) {
  return new Promise((resolve) => {
    const u = new URL(path, restUrl);
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, ca: tlsCertPem, timeout: timeoutMs,
      headers: { ...(macaroonHex ? { 'Grpc-Metadata-macaroon': macaroonHex } : {}), ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) } }, (res) => {
      let t = ''; res.on('data', (c) => { t += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(t); } catch { json = { text: t.slice(0, 300) }; } resolve({ status: res.statusCode, json }); });
    });
    req.on('timeout', () => req.destroy(new Error(`LND did not answer in ${timeoutMs / 1000} s`)));
    req.on('error', (e) => resolve({ status: 0, json: { error: e.message } }));
    if (data) req.write(data);
    req.end();
  });
}

/** Create LND's wallet from the seed (once: LND waits for it on first start). Answers { ok, created, why }. */
export async function createLndWallet({ cfg, seed, nowMs = Date.now(), rest = lndRest }) {
  if (existsSync(cfg.macaroon)) return { ok: true, created: false };
  if (!existsSync(cfg.tlsCert)) return { ok: false, why: 'LND is starting (no TLS certificate yet)' };
  const password = readFileSync(cfg.passwordFile, 'utf8').trim();
  const r = await rest({ restUrl: cfg.restUrl, tlsCertPem: readFileSync(cfg.tlsCert), method: 'POST', path: '/v1/initwallet',
    body: { wallet_password: Buffer.from(password).toString('base64'), extended_master_key: lndMasterKey(seed), extended_master_key_birthday_timestamp: String(Math.floor(nowMs / 1000)) } });
  if (r.status === 200) return { ok: true, created: true };
  const why = (r.json && (r.json.message || r.json.error)) || `LND answered ${r.status}`;
  if (/already exists|wallet already/i.test(why)) return { ok: true, created: false };
  return { ok: false, why };
}

/**
 * LND, tested: getinfo with the admin macaroon. `cfg`: { restUrl, tlsCert (a path) or tlsCertPem, macaroon (a path) or macaroonHex }.
 * Answers { ok, pubkey, alias, blockHeight, syncedToChain, network, version, why }.
 */
export async function testLnd(cfg, { rest = lndRest } = {}) {
  let tlsCertPem, macaroonHex;
  try {
    tlsCertPem = cfg.tlsCertPem || readFileSync(cfg.tlsCert);
    macaroonHex = cfg.macaroonHex || (cfg.macaroonHexFile ? readFileSync(cfg.macaroonHexFile, 'utf8').trim() : readFileSync(cfg.macaroon).toString('hex'));
  } catch (e) { return { ok: false, why: `LND's certificate or macaroon is not there yet (${e.code || e.message})` }; }
  const r = await rest({ restUrl: cfg.restUrl, tlsCertPem, macaroonHex, path: '/v1/getinfo' });
  if (r.status !== 200) return { ok: false, why: (r.json && (r.json.message || r.json.error)) || `LND answered ${r.status}` };
  const g = r.json;
  const network = ((g.chains || [])[0] || {}).network || null;
  if (network && network !== 'testnet4') return { ok: false, why: `this LND runs on ${network}, not testnet4` };
  return { ok: true, pubkey: g.identity_pubkey, alias: g.alias, blockHeight: g.block_height, syncedToChain: Boolean(g.synced_to_chain), network, version: g.version,
    uris: g.uris || [] };
}

// CHANNELS FOR A GATEWAY SEAT (spec §23A.9: public channel capacity >= 200,000 sat on testnet4): LND's own on-chain wallet takes the
// deposit, then a channel to a peer the owner names. Each call reads LND's certificate and admin macaroon as testLnd does.
const credsOf = (cfg) => ({ restUrl: cfg.restUrl, tlsCertPem: cfg.tlsCertPem || readFileSync(cfg.tlsCert),
  macaroonHex: cfg.macaroonHex || (cfg.macaroonHexFile ? readFileSync(cfg.macaroonHexFile, 'utf8').trim() : readFileSync(cfg.macaroon).toString('hex')) });
const errOf = (r) => (r.json && (r.json.message || r.json.error)) || `LND answered ${r.status}`;

/** LND's on-chain deposit address (taproot) and its balances. Answers { ok, address, onchainSats, unconfirmedSats, channelSats, why }. */
export async function lndFunds(cfg, { rest = lndRest } = {}) {
  let c; try { c = credsOf(cfg); } catch (e) { return { ok: false, why: `LND's certificate or macaroon is not there yet (${e.code || e.message})` }; }
  const [a, b, ch] = await Promise.all([rest({ ...c, path: '/v1/newaddress?type=4' }), rest({ ...c, path: '/v1/balance/blockchain' }), rest({ ...c, path: '/v1/balance/channels' })]);
  if (a.status !== 200) return { ok: false, why: errOf(a) };
  return { ok: true, address: a.json.address, onchainSats: Number((b.json || {}).confirmed_balance || 0), unconfirmedSats: Number((b.json || {}).unconfirmed_balance || 0),
    channelSats: Number(((ch.json || {}).local_balance || {}).sat || (ch.json || {}).balance || 0) };
}

/** Connect to `peer` (pubkey@host:port) and open a public channel of `sats`. Answers { ok, fundingTxid, why }. */
export async function lndOpenChannel(cfg, { peer, sats }, { rest = lndRest } = {}) {
  const m = /^(0[23][0-9a-f]{64})@([^\s:]+|\[[0-9a-f:]+\]):(\d{1,5})$/i.exec(String(peer || '').trim());
  if (!m) return { ok: false, why: 'a peer is pubkey@host:port' };
  const amount = Math.floor(Number(sats));
  if (!(amount >= 20000)) return { ok: false, why: 'a channel is at least 20,000 sat' };
  const c = credsOf(cfg);
  const con = await rest({ ...c, method: 'POST', path: '/v1/peers', body: { addr: { pubkey: m[1].toLowerCase(), host: `${m[2]}:${m[3]}` }, perm: true, timeout: 20 } });
  if (con.status !== 200 && !/already connected/i.test(errOf(con))) return { ok: false, why: `could not reach the peer: ${errOf(con)}` };
  const o = await rest({ ...c, method: 'POST', path: '/v1/channels', timeoutMs: 60000,
    body: { node_pubkey: Buffer.from(m[1], 'hex').toString('base64'), local_funding_amount: String(amount), private: false } });
  if (o.status !== 200) return { ok: false, why: `the channel was not opened: ${errOf(o)}` };
  const raw = o.json.funding_txid_bytes ? Buffer.from(o.json.funding_txid_bytes, 'base64').reverse().toString('hex') : o.json.funding_txid_str || null;
  return { ok: true, fundingTxid: raw };
}

/**
 * LND's channels: open (active or not) and pending, with their capacity and both balances. Answers { ok, open, pending, publicCapacitySats,
 * inboundSats, outboundSats } - inbound the remote balance of the active public channels (what can be paid TO this node: deposits),
 * outbound their local balance (what it can pay: payouts).
 */
export async function lndChannels(cfg, { rest = lndRest } = {}) {
  let c; try { c = credsOf(cfg); } catch (e) { return { ok: false, why: e.message }; }
  const [o, p] = await Promise.all([rest({ ...c, path: '/v1/channels' }), rest({ ...c, path: '/v1/channels/pending' })]);
  if (o.status !== 200) return { ok: false, why: errOf(o) };
  const open = (o.json.channels || []).map((x) => ({ peer: x.remote_pubkey, capacitySats: Number(x.capacity), active: Boolean(x.active), public: !x.private,
    localSats: Number(x.local_balance || 0), remoteSats: Number(x.remote_balance || 0), channelPoint: x.channel_point || null, initiator: Boolean(x.initiator) }));
  const pending = ((p.json || {}).pending_open_channels || []).map((x) => ({ peer: x.channel.remote_node_pub, capacitySats: Number(x.channel.capacity),
    initiator: x.channel.initiator === 'INITIATOR_LOCAL' || x.channel.initiator === 1 }));
  const live = open.filter((x) => x.public && x.active);
  return { ok: true, open, pending, publicCapacitySats: open.filter((x) => x.public).reduce((a, x) => a + x.capacitySats, 0),
    inboundSats: live.reduce((a, x) => a + x.remoteSats, 0), outboundSats: live.reduce((a, x) => a + x.localSats, 0) };
}

// THE FEDERATION'S CHANNEL RING (custody-agent.js, 2026-10-18 "1 and 2"): peers by key, a connection to an address, and a
// channel over a connection that already exists - whichever side dialled it (a node behind a tunnel dials out; the other opens).
/** The pubkeys LND is connected to now. Answers { ok, peers: [hex], why }. */
export async function lndPeers(cfg, { rest = lndRest } = {}) {
  let c; try { c = credsOf(cfg); } catch (e) { return { ok: false, why: e.message }; }
  const r = await rest({ ...c, path: '/v1/peers' });
  return r.status === 200 ? { ok: true, peers: ((r.json || {}).peers || []).map((p) => String(p.pub_key).toLowerCase()) } : { ok: false, why: errOf(r) };
}
/** Connect to `pubkey` at `host` (host:port), kept (perm). Answers { ok, why }. */
export async function lndConnect(cfg, { pubkey, host }, { rest = lndRest } = {}) {
  let c; try { c = credsOf(cfg); } catch (e) { return { ok: false, why: e.message }; }
  const r = await rest({ ...c, method: 'POST', path: '/v1/peers', body: { addr: { pubkey: String(pubkey).toLowerCase(), host }, perm: true, timeout: 20 } });
  return r.status === 200 || /already connected/i.test(errOf(r)) ? { ok: true } : { ok: false, why: errOf(r) };
}
/** kanban #4674: the public channels of `pubkey` as THIS node's LND sees them in the graph (getnodeinfo with channels) - not what that
 *  node states about itself. Answers { ok, channels: [{ peer, capacitySats, enabled }], why }: `enabled` is the side of `pubkey`
 *  announced and not disabled. */
export async function lndNodeChannels(cfg, pubkey, { rest = lndRest } = {}) {
  if (!/^0[23][0-9a-f]{64}$/.test(String(pubkey || ''))) return { ok: false, why: 'a node key is 33 bytes hex' };
  let c; try { c = credsOf(cfg); } catch (e) { return { ok: false, why: e.message }; }
  const r = await rest({ ...c, path: `/v1/graph/node/${pubkey}?include_channels=true` });
  if (r.status !== 200) return { ok: false, why: errOf(r) };
  const channels = (((r.json || {}).channels) || []).slice(0, 10000).map((e) => {
    const mine = e.node1_pub === pubkey ? e.node1_policy : e.node2_pub === pubkey ? e.node2_policy : null;
    return { peer: e.node1_pub === pubkey ? e.node2_pub : e.node1_pub, capacitySats: Number(e.capacity || 0), enabled: Boolean(mine && !mine.disabled) };
  }).filter((x) => x.peer && x.peer !== pubkey);
  return { ok: true, channels };
}
/** The wallet's confirmed coins (the proof of a provider's free balance). Answers { ok, coins: [{ txid, vout, address, sats }] }. */
export async function lndCoins(cfg, { rest = lndRest } = {}) {
  let c; try { c = credsOf(cfg); } catch (e) { return { ok: false, why: e.message }; }
  const r = await rest({ ...c, method: 'POST', path: '/v2/wallet/utxos', body: { min_confs: 1, max_confs: 2147483647 } });
  if (r.status !== 200) return { ok: false, why: errOf(r) };
  return { ok: true, coins: ((r.json || {}).utxos || []).map((u) => ({ txid: u.outpoint.txid_str, vout: Number(u.outpoint.output_index || 0), address: u.address, sats: Number(u.amount_sat) })) };
}
/** `message` signed by the key of the wallet's `address` (SignMessageWithAddr: compact ECDSA, base64). Answers { ok, signature }. */
export async function lndSignWithAddr(cfg, { address, message }, { rest = lndRest } = {}) {
  let c; try { c = credsOf(cfg); } catch (e) { return { ok: false, why: e.message }; }
  const r = await rest({ ...c, method: 'POST', path: '/v2/wallet/address/signmessage', body: { addr: address, msg: Buffer.from(message).toString('base64') } });
  return r.status === 200 && r.json && r.json.signature ? { ok: true, signature: r.json.signature } : { ok: false, why: errOf(r) };
}
/** `message` signed by LND's own node key (SignMessage: "Lightning Signed Message:" + message, sha256d, compact ECDSA, zbase32) - the
 *  gateway claim's Lightning-key proof (kanban #3739). Answers { ok, signature, why }. */
export async function lndSignMessage(cfg, { message }, { rest = lndRest } = {}) {
  let c; try { c = credsOf(cfg); } catch (e) { return { ok: false, why: e.message }; }
  const r = await rest({ ...c, method: 'POST', path: '/v1/signmessage', body: { msg: Buffer.from(String(message), 'utf8').toString('base64') } });
  return r.status === 200 && r.json && typeof r.json.signature === 'string' && r.json.signature ? { ok: true, signature: r.json.signature } : { ok: false, why: errOf(r) };
}
/** A public channel of `sats` to a peer LND is connected to. Answers { ok, fundingTxid, why }. */
export async function lndOpenTo(cfg, { pubkey, sats }, { rest = lndRest } = {}) {
  let c; try { c = credsOf(cfg); } catch (e) { return { ok: false, why: e.message }; }
  const o = await rest({ ...c, method: 'POST', path: '/v1/channels', timeoutMs: 60000,
    body: { node_pubkey: Buffer.from(String(pubkey), 'hex').toString('base64'), local_funding_amount: String(Math.floor(Number(sats))), private: false } });
  if (o.status !== 200) return { ok: false, why: `the channel was not opened: ${errOf(o)}` };
  return { ok: true, fundingTxid: o.json.funding_txid_bytes ? Buffer.from(o.json.funding_txid_bytes, 'base64').reverse().toString('hex') : o.json.funding_txid_str || null };
}
/** Close a channel cooperatively (`channelPoint` txid:index); its local balance returns to LND's wallet. `force` (kanban #4564: a
 *  return channel whose peer left and does not answer) closes it alone, at LND's own fee. Answers { ok, why }. */
export async function lndClose(cfg, { channelPoint, force = false }, { rest = lndRest } = {}) {
  let c; try { c = credsOf(cfg); } catch (e) { return { ok: false, why: e.message }; }
  const [txid, index] = String(channelPoint || '').split(':');
  if (!/^[0-9a-f]{64}$/.test(txid || '') || !/^\d+$/.test(index || '')) return { ok: false, why: 'a channel point is txid:index' };
  const r = await rest({ ...c, method: 'DELETE', path: `/v1/channels/${txid}/${index}?${force ? 'force=true' : 'sat_per_vbyte=2'}`, timeoutMs: 20000 });
  return r.status === 200 ? { ok: true } : { ok: false, why: errOf(r) };
}
