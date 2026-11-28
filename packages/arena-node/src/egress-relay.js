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

export const RELAY_PER_ASKER = 4;
export const RELAY_OPENS_PER_MINUTE = 30;
export const RELAY_ALL = 32;
export const RELAY_BYTES_MOST = 32 * 1048576;
export const RELAY_IDLE_MS = 60000;
export const RELAY_LIFE_MS = 15 * 60000;
export const RELAY_DIAL_MS = 10000;

const refuse = (socket, code, why) => { try { socket.end(`HTTP/1.1 ${code} ${why}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); } catch { /* gone */ } };

/**
 * The door. heldTarget(host, port) -> bool (a census node's endpoint); dial({ host, port }) -> a raw TCP socket (the guarded dialer, no relay);
 * askerOf(req) -> the asking address. handle(req, socket, head, wss) answers an upgrade at RELAY_PATH.
 */
export function createEgressRelay({ heldTarget, dial, askerOf, nowMs = () => Date.now(), env = process.env, limits = {}, log = () => {} }) {
  const L = { perAsker: RELAY_PER_ASKER, opensPerMinute: RELAY_OPENS_PER_MINUTE, all: RELAY_ALL, bytesMost: RELAY_BYTES_MOST, idleMs: RELAY_IDLE_MS, lifeMs: RELAY_LIFE_MS, dialMs: RELAY_DIAL_MS, ...limits };
  const open = new Map(); const opens = new Map(); let all = 0;
  const counts = { carried: 0, refused: 0, bytes: 0 };
  async function handle(req, socket, head, wss) {
    if (env.ARENA_EGRESS_RELAY === '0') { refuse(socket, 404, 'Not Found'); return; }
    let u; try { u = new URL(req.url, 'http://node'); } catch { refuse(socket, 400, 'Bad Request'); return; }
    const host = String(u.searchParams.get('host') || '').toLowerCase().replace(/\.$/, '');
    const port = Number(u.searchParams.get('port') || 443);
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || !fallbackEligible(host)) { counts.refused++; refuse(socket, 400, 'Bad Request'); return; }
    let held = false; try { held = !!(await heldTarget(host, port)); } catch { held = false; }
    if (!held) { counts.refused++; refuse(socket, 404, 'Not Found'); return; }
    const who = String(askerOf(req) || '?'); const now = nowMs();
    const recent = (opens.get(who) || []).filter((t) => now - t < 60000);
    if ((open.get(who) || 0) >= L.perAsker || recent.length >= L.opensPerMinute) { counts.refused++; refuse(socket, 429, 'Too Many Requests'); return; }
    if (all >= L.all) { counts.refused++; refuse(socket, 503, 'Service Unavailable'); return; }
    recent.push(now); opens.set(who, recent);
    if (opens.size > 10000) for (const [k, v] of opens) if (!v.some((t) => now - t < 60000)) opens.delete(k);
    all++; open.set(who, (open.get(who) || 0) + 1);
    let released = false;
    const release = () => { if (released) return; released = true; all--; const n = (open.get(who) || 1) - 1; if (n > 0) open.set(who, n); else open.delete(who); };
    let up;
    try {
      up = await Promise.race([dial({ host, port }), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), L.dialMs).unref())]);
    } catch (e) { release(); counts.refused++; refuse(socket, 502, 'Bad Gateway'); return; }
    if (socket.destroyed) { up.destroy(); release(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      counts.carried++;
      const down = createWebSocketStream(ws);
      let inB = 0, outB = 0, idle = null;
      const end = () => { clearTimeout(idle); clearTimeout(life); try { up.destroy(); } catch { /* gone */ } try { down.destroy(); } catch { /* gone */ } try { ws.terminate(); } catch { /* gone */ } release(); };
      const poke = () => { clearTimeout(idle); idle = setTimeout(end, L.idleMs); idle.unref(); };
      const life = setTimeout(end, L.lifeMs); life.unref();
      poke();
      down.on('data', (d) => { inB += d.length; counts.bytes += d.length; if (inB > L.bytesMost) { end(); return; } poke(); if (!up.write(d)) { down.pause(); up.once('drain', () => down.resume()); } });
      up.on('data', (d) => { outB += d.length; counts.bytes += d.length; if (outB > L.bytesMost) { end(); return; } poke(); if (!down.write(d)) { up.pause(); down.once('drain', () => up.resume()); } });
      for (const s of [up, down]) { s.on('error', end); s.on('close', end); s.on('end', end); }
      log(`[egress-relay] carrying ${host}:${port} for ${who} (kanban #3934)`);
    });
  }
  return { handle, status: () => ({ open: all, ...counts }) };
}
