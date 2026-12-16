// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q91 outsider-gossip 1: a stranger's /guardian-api relays take the seat's whole #4064 dial ceiling to a shared peer host.
//
// server.js (upgrade handler, GUARDIAN_API_RELAY_PATH) hands every websocket upgrade to /guardian-api/<8+ hex of a census guardian's key>
// to carryApi with no count, no rate and no per-address limit. carryApi dials `<census endpoint>/guardian` through relayDial, whose agent is
// peerWsAgent - the process's ONE dialer (peer-dial.js), the same one every peer fetch and pull of the seat goes through (dial-guard.js
// dialConnect). #4064 gave that dialer a per host:port ceiling (8 new connections a second, a burst of 32, at most 64 dials waiting, the rest
// EARENA_DIAL_LIMITED). Census seats sit behind one public host (21 behind the funnel name), so a stranger with no bond who opens relays
// naming one guardian there spends the ceiling of that host for the seat's own pulls to all of those seats.
//
// The wiring below is the door's: a seat-side websocket server whose connections go to the real carryApi, with relayDial's options and an
// agent of a real peer dialer (createPeerDialer, defaults) - the name resolves to 127.0.0.1 as in dial-ceiling-4064.test.js.
// SAFE: the seat's own dial to that host still gets a connection while a stranger holds relays open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketServer, WebSocket } from 'ws';
import { createPeerDialer, dialerAgent } from '../src/peer-dial.js';
import { carryApi, RELAY_OPEN_MS, RELAY_UP_MESSAGE_MOST } from '../src/p2p-tunnel.js';

const listenWss = (opts = {}) => new Promise((ok) => { const w = new WebSocketServer({ host: '127.0.0.1', port: 0, ...opts }, () => ok(w)); });
const lookupLocal = () => (host, opts, cb) => { if (typeof opts === 'function') { cb = opts; opts = {}; } if (opts && opts.all) cb(null, [{ address: '127.0.0.1', family: 4 }]); else cb(null, '127.0.0.1', 4); };
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

test('q91-1: a stranger\'s /guardian-api relays leave the seat\'s own dials to the shared guardian host a connection', async () => {
  // the census guardians' shared public host (its /guardian door accepts the websocket, as a seat's raw pipe does)
  const guardianHost = await listenWss();
  const gport = guardianHost.address().port;
  guardianHost.on('connection', (ws) => { ws.on('error', () => {}); });
  // the seat's ONE dialer (defaults of #4064), named host resolves to the host above
  const dialer = createPeerDialer({ proxies: 'off', env: {}, lookup: lookupLocal(), log: () => {}, limits: { reportMs: 0 } });
  const relayDial = (url) => new WebSocket(url, { maxPayload: RELAY_UP_MESSAGE_MOST, handshakeTimeout: RELAY_OPEN_MS, agent: dialerAgent(dialer, false) });
  // the seat's door: every upgrade on /guardian-api/<name> carried, as server.js does
  const seat = await listenWss();
  const relays = [];
  seat.on('connection', (ws) => { ws.on('error', () => {}); relays.push(carryApi(ws, `ws://shared-guardians.test:${gport}`, { openWs: relayDial })); });
  const sport = seat.address().port;

  // the stranger: no bond, no key - about 100 upgrades a second naming a public guardian name, kept up (one client, one address)
  const stranger = [];
  let going = true;
  const open = () => { const c = new WebSocket(`ws://127.0.0.1:${sport}/guardian-api/0123abcd`); c.on('error', () => {}); stranger.push(c); };
  const flood = (async () => { while (going) { for (let k = 0; k < 5; k++) open(); await sleep(50); } })();
  await sleep(1000);

  // the seat's own pulls to seats behind that host (a lock-set view, a PRESENT, a receipt pull ...) each need a new connection
  const t0 = Date.now();
  const honest = await Promise.all(Array.from({ length: 5 }, async (_, i) => {
    await sleep(i * 200);
    try { const s = await dialer.dial({ host: 'shared-guardians.test', port: gport }); s.destroy(); return `connected after ${Date.now() - t0} ms`; }
    catch (e) { return e.code || e.message; }
  }));
  going = false; await flood;
  const st = dialer.status();
  console.log('q91-1 FACTS', JSON.stringify({ strangerRelays: relays.length, guardianConnections: guardianHost.clients.size, honest, hostLimited: st.counts.hostLimited }));

  for (const c of stranger) { try { c.terminate(); } catch { /* gone */ } }
  for (const r of relays) { try { r.close(); } catch { /* gone */ } }
  await sleep(100);
  await new Promise((ok) => seat.close(ok));
  for (const c of guardianHost.clients) c.terminate();
  await new Promise((ok) => guardianHost.close(ok));

  const refused = honest.filter((h) => !/^connected/.test(h));
  assert.equal(refused.length, 0, `${refused.length} of ${honest.length} of the seat's own dials to the shared guardian host were refused (${honest.join('; ')}) while one stranger opened ${relays.length} /guardian-api relays`);
});
