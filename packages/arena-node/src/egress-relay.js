// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A CALL ANOTHER NODE CANNOT MAKE, CARRIED BY THIS ONE (kanban #3934, the owner 2026-11-28: the fallback "must work automatically on EVERY
// operator node, with nothing installed ... carry the call through 1-2 random census nodes of other operators"). A node whose direct connect
// to a peer failed (peer-dial.js) asks GET /egress-relay?host=<h>&port=<p>, upgraded to a websocket; this node connects TCP to h:p and carries
// the bytes both ways as they are. The asker runs TLS to the target INSIDE it (SNI and certificate the target's), so this node sees only
// ciphertext and cannot change an answer - and every answer a seat takes from a peer is signed by that peer's key anyway.
//
// NOT AN OPEN PROXY: h:p must be the public endpoint (https host and port) of a node in the census this node holds (heldTarget) - nothing else
// is carried; a public name or address only (peer-dial.js fallbackEligible), connected through the dial guard (a name resolving to a loopback
// or private address fails, dial-guard.js). LIMITS: RELAY_PER_ASKER carries at once and RELAY_OPENS_PER_MINUTE opens a minute per asking address
// (an IPv6 /48 as one), RELAY_ALL at once in all; each carry ends after RELAY_BYTES_MOST bytes either way, RELAY_IDLE_MS without a byte, or
// RELAY_LIFE_MS. arena.conf egress_relay=0 (ARENA_EGRESS_RELAY=0) switches the door off (404).
import { createWebSocketStream } from 'ws';
import { fallbackEligible } from './peer-dial.js';
import { createHash, randomBytes } from 'node:crypto';

export const RELAY_PER_ASKER = 4;
export const RELAY_OPENS_PER_MINUTE = 30;
export const RELAY_ALL = 32;
export const RELAY_BYTES_MOST = 32 * 1048576;
export const RELAY_IDLE_MS = 60000;
export const RELAY_LIFE_MS = 15 * 60000;
export const RELAY_DIAL_MS = 10000;
// A PROVEN ASKER FIRST (kanban #4172, ruling #4443): the door carried for any asker, limits per source address and one shared pool, so a stranger
// with 8 addresses held all 32 carries and an honest seat whose direct dial failed got 503 everywhere. An asker sends with the upgrade
// RELAY_PROOF_HEADER = '<node key hex>.<time ms>.<nonce hex>.<BIP-340 signature hex>' over relayProofDigest(host, port, time, nonce); the door takes it
// when the time is within RELAY_PROOF_SKEW_MS, the nonce was not seen, the signature stands and the key is a bonded census key in its view. Limits
// then count per proven key; unproven askers (old code, strangers) share at most RELAY_UNPROVEN carries, and a proven ask with the pool full closes
// the oldest unproven carry. (The nonce is the asker's, remembered for the skew window, in place of a relay nonce: no extra round trip.)
export const RELAY_UNPROVEN = 4;
export const RELAY_PROOF_SKEW_MS = 60000;
export const RELAY_PROOF_HEADER = 'x-arena-relay-proof';
// THE RELAY'S OWN KEY IN THE PROOF, ONLY PORT 443, ONLY PROVEN ASKERS (kanban #4868, prepub K-11): the v1 digest named no relay, so a relay
// that was asked (or anyone on its path) could replay a fresh proof at every other relay within the skew window; and the door carried raw TCP
// for any unproven asker to any port a census member announced. Now the digest (v2) names the relay's census key (relayKeyHex, the door's
// relayKey) and a door takes no v1 proof; it carries only to port 443 (RELAY_PORTS) and only for a proven census key (requireProof). The
// header and its format are unchanged: a v1 door reads a v2 proof as no proof and still carries it from its unproven share.
export const RELAY_PORTS = Object.freeze([443]);
// A PROOF CHECK IS COUNTED BEFORE IT RUNS (kanban #4712, gap in #4172): every ask ran a BIP-340 verify of the proof before any limit was looked at,
// and a refused ask was never counted, so one stranger address naming a public census key with a junk signature made the seat run a Schnorr
// verify per ask without end. Now every ask that reaches the proof (refused ones too) counts against its asking address, at most
// RELAY_CHECKS_PER_MINUTE a minute (the opens-per-minute limit: a proven seat never needs more); past that it is answered 429 with no verify,
// and the bonded-key lookup runs before the signature.
export const RELAY_CHECKS_PER_MINUTE = RELAY_OPENS_PER_MINUTE;
export const relayProofDigest = (host, port, timeMs, nonceHex, relayKeyHex) => new Uint8Array(createHash('sha256')
  .update(relayKeyHex === undefined
    ? `arena/egress-relay-proof/v1|${String(host).toLowerCase()}|${Number(port)}|${Number(timeMs)}|${String(nonceHex).toLowerCase()}`
    : `arena/egress-relay-proof/v2|${String(relayKeyHex).toLowerCase()}|${String(host).toLowerCase()}|${Number(port)}|${Number(timeMs)}|${String(nonceHex).toLowerCase()}`).digest());
/** The asking side's header: `sign(digest)` -> 64-byte signature by the node key `keyHex`, for the relay whose census key is `relayKeyHex` (kanban #4868). */
export function relayProofFor({ host, port, keyHex, relayKeyHex, sign, nowMs = Date.now(), nonce = randomBytes(16).toString('hex') }) {
  if (!/^[0-9a-f]{64}$/i.test(String(relayKeyHex || ''))) throw new Error('relayProofFor: the relay key is needed (kanban #4868)');
  const sig = sign(relayProofDigest(host, port, nowMs, nonce, relayKeyHex));
  return `${String(keyHex).toLowerCase()}.${nowMs}.${nonce}.${Buffer.from(sig).toString('hex')}`;
}

// kanban #4370: the checks ws.handleUpgrade makes before it calls back (websocket-server.js), made before a slot is taken
const handshakeOk = (req) => {
  const h = req.headers || {};
  if (req.method !== 'GET') return false;
  if (String(h.upgrade || '').toLowerCase() !== 'websocket') return false;
  if (!/^[+/0-9A-Za-z]{22}==$/.test(String(h['sec-websocket-key'] || ''))) return false;
  const v = Number(h['sec-websocket-version']);
  return v === 8 || v === 13;
};
const refuse = (socket, code, why) => { try { socket.end(`HTTP/1.1 ${code} ${why}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); } catch { /* gone */ } };

/**
 * The door. heldTarget(host, port) -> bool (a census node's endpoint); dial({ host, port }) -> a raw TCP socket (the guarded dialer, no relay);
 * askerOf(req) -> the asking address. handle(req, socket, head, wss) answers an upgrade at RELAY_PATH.
 */
export function createEgressRelay({ heldTarget, dial, askerOf, nowMs = () => Date.now(), env = process.env, limits = {}, log = () => {}, provenKey = null, verify = null,
  relayKey = null, ports = RELAY_PORTS, requireProof = true }) {
  // kanban #4868: the door's own census key (proofs name it); ports null and requireProof false only for tests of the older open door
  const ownKey = /^[0-9a-f]{64}$/i.test(String(relayKey || '')) ? String(relayKey).toLowerCase() : null;
  const L = { perAsker: RELAY_PER_ASKER, opensPerMinute: RELAY_OPENS_PER_MINUTE, all: RELAY_ALL, bytesMost: RELAY_BYTES_MOST, idleMs: RELAY_IDLE_MS, lifeMs: RELAY_LIFE_MS, dialMs: RELAY_DIAL_MS,
    unproven: RELAY_UNPROVEN, checksPerMinute: RELAY_CHECKS_PER_MINUTE, ...limits };
  const open = new Map(); const opens = new Map(); let all = 0, unprovenOpen = 0;
  const carries = new Set();   // { proven, end } of every carry running (kanban #4172)
  const nonces = new Map();    // key.nonce -> time seen (kanban #4172: a proof is used once)
  const checks = new Map();    // asking address -> times of its proof checks this minute (kanban #4712)
  async function proofOf(req, host, port) {
    const h = req.headers && req.headers[RELAY_PROOF_HEADER];
    if (typeof h !== 'string' || typeof verify !== 'function' || typeof provenKey !== 'function' || !ownKey) return null;   // kanban #4868: no own key, no proof
    const m = /^([0-9a-f]{64})\.(\d{1,16})\.([0-9a-f]{16,64})\.([0-9a-f]{128})$/.exec(h.toLowerCase());
    if (!m) return null;
    const t = Number(m[2]), now = nowMs();
    if (!(Math.abs(now - t) <= RELAY_PROOF_SKEW_MS)) return null;
    const used = `${m[1]}.${m[3]}`;
    if (nonces.has(used)) return null;
    // kanban #4712: the bonded-key lookup first, the signature only for a bonded key
    let bonded = false; try { bonded = !!(await provenKey(m[1])); } catch { bonded = false; }
    if (!bonded) return null;
    let ok = false; try { ok = !!verify(Buffer.from(m[4], 'hex'), relayProofDigest(host, port, t, m[3], ownKey), Buffer.from(m[1], 'hex')); } catch { ok = false; }
    if (!ok) return null;
    if (nonces.has(used)) return null;   // kanban #4712: the same proof checked twice at once during the lookup counts once
    nonces.set(used, now);
    if (nonces.size > 4096) for (const [k, v] of nonces) if (now - v > 2 * RELAY_PROOF_SKEW_MS) nonces.delete(k);
    return m[1];
  }
  const counts = { carried: 0, refused: 0, bytes: 0 };
  async function handle(req, socket, head, wss) {
    if (env.ARENA_EGRESS_RELAY === '0') { refuse(socket, 404, 'Not Found'); return; }
    let u; try { u = new URL(req.url, 'http://node'); } catch { refuse(socket, 400, 'Bad Request'); return; }
    const host = String(u.searchParams.get('host') || '').toLowerCase().replace(/\.$/, '');
    const port = Number(u.searchParams.get('port') || 443);
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || !fallbackEligible(host)) { counts.refused++; refuse(socket, 400, 'Bad Request'); return; }
    if (ports && !ports.includes(port)) { counts.refused++; refuse(socket, 403, 'Forbidden'); return; }   // kanban #4868: 443 only
    let held = false; try { held = !!(await heldTarget(host, port)); } catch { held = false; }
    if (!held) { counts.refused++; refuse(socket, 404, 'Not Found'); return; }
    // kanban #4370: a handshake ws would refuse (it answers 400 itself and never calls back) takes no slot and dials nothing
    if (!handshakeOk(req)) { counts.refused++; refuse(socket, 400, 'Bad Request'); return; }
    // kanban #4712: every ask is counted against its address before its proof is checked; an address past its budget gets no verify
    const from = String(askerOf(req) || '?'), at = nowMs();
    const checked = (checks.get(from) || []).filter((t) => at - t < 60000);
    if (checked.length >= L.checksPerMinute) { checks.set(from, checked); counts.refused++; refuse(socket, 429, 'Too Many Requests'); return; }
    checked.push(at); checks.set(from, checked);
    if (checks.size > 10000) for (const [k, v] of checks) if (!v.some((t) => at - t < 60000)) checks.delete(k);
    const key = await proofOf(req, host, port);
    const proven = key !== null;
    if (requireProof && !proven) { counts.refused++; refuse(socket, 403, 'Forbidden'); return; }   // kanban #4868: no carry for an unproven asker
    const who = proven ? `key:${key}` : from; const now = nowMs();
    const recent = (opens.get(who) || []).filter((t) => now - t < 60000);
    if ((open.get(who) || 0) >= L.perAsker || recent.length >= L.opensPerMinute) { counts.refused++; refuse(socket, 429, 'Too Many Requests'); return; }
    if (!proven && unprovenOpen >= L.unproven) { counts.refused++; refuse(socket, 503, 'Service Unavailable'); return; }
    if (all >= L.all && proven) {
      // kanban #4172: a proven ask closes the oldest unproven carry to make room
      const oldest = [...carries].find((c) => !c.proven && c.end);
      if (oldest) oldest.end();
    }
    if (all >= L.all) { counts.refused++; refuse(socket, 503, 'Service Unavailable'); return; }
    recent.push(now); opens.set(who, recent);
    if (opens.size > 10000) for (const [k, v] of opens) if (!v.some((t) => now - t < 60000)) opens.delete(k);
    all++; open.set(who, (open.get(who) || 0) + 1); if (!proven) unprovenOpen++;
    const carry = { proven, end: null }; carries.add(carry);
    let released = false;
    const release = () => { if (released) return; released = true; all--; if (!proven) unprovenOpen--; carries.delete(carry); const n = (open.get(who) || 1) - 1; if (n > 0) open.set(who, n); else open.delete(who); };
    let up;
    const dialing = Promise.resolve().then(() => dial({ host, port }));
    try {
      up = await Promise.race([dialing, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), L.dialMs).unref())]);
    } catch (e) {
      dialing.then((late) => { try { late.on('error', () => {}); late.destroy(); } catch { /* gone */ } }, () => {});   // kanban #4370: a dial landing after the timeout is closed
      release(); counts.refused++; refuse(socket, 502, 'Bad Gateway'); return;
    }
    // kanban #4370: the upstream socket is watched from the dial on, and a client socket that closes before the upgrade completes (ws refused it)
    // closes the upstream and gives the slot back
    let upgraded = false;
    const drop = () => { if (upgraded) return; try { up.destroy(); } catch { /* gone */ } release(); };
    up.on('error', drop);
    if (socket.destroyed) { drop(); return; }
    socket.once('close', drop);
    wss.handleUpgrade(req, socket, head, (ws) => {
      upgraded = true; socket.off('close', drop); up.off('error', drop);
      counts.carried++;
      const down = createWebSocketStream(ws);
      let inB = 0, outB = 0, idle = null;
      const end = () => { clearTimeout(idle); clearTimeout(life); try { up.destroy(); } catch { /* gone */ } try { down.destroy(); } catch { /* gone */ } try { ws.terminate(); } catch { /* gone */ } release(); };
      const poke = () => { clearTimeout(idle); idle = setTimeout(end, L.idleMs); idle.unref(); };
      const life = setTimeout(end, L.lifeMs); life.unref();
      carry.end = end;
      poke();
      down.on('data', (d) => { inB += d.length; counts.bytes += d.length; if (inB > L.bytesMost) { end(); return; } poke(); if (!up.write(d)) { down.pause(); up.once('drain', () => down.resume()); } });
      up.on('data', (d) => { outB += d.length; counts.bytes += d.length; if (outB > L.bytesMost) { end(); return; } poke(); if (!down.write(d)) { up.pause(); down.once('drain', () => up.resume()); } });
      for (const s of [up, down]) { s.on('error', end); s.on('close', end); s.on('end', end); }
      log(`[egress-relay] carrying ${host}:${port} for ${who}${proven ? ' (proven)' : ''} (kanban #3934, #4172)`);
    });
  }
  return { handle, status: () => ({ open: all, ...counts }) };
}
