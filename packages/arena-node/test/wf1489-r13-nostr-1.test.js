// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #1489 r13-nostr-1: the number of #<letter> conditions in one REQ filter is not bounded. A "letter" is any one UTF-16 unit, so a
// filter may name thousands of distinct tag keys ("#一", "#丁", ...), each a list of values. filterRefusal checks each key's shape
// but not how many there are, and sqlFor runs one db.prepare + COUNT per condition (plus one SQL statement with an EXISTS per
// condition). One 128 KB REQ of ten such filters holds the relay's one event loop: every other client's REQ, EVENT, NIP-46 signing
// and NWC payment waits. Safe: a REQ with that many tag conditions is refused (CLOSED) at once, so ten of them cost the relay no more
// statements than ten honest REQs (counted, not timed: kanban #7568).
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';
import { startRelay } from '../src/nostr-relay.js';

const open = async (port) => { const ws = new WebSocket(`ws://127.0.0.1:${port}`); await new Promise((x) => ws.on('open', x)); return ws; };
const ask = (ws, m, until) => new Promise((x) => { const got = []; const h = (raw) => { const a = JSON.parse(String(raw)); got.push(a); if (until(a)) { ws.off('message', h); x(got); } }; ws.on('message', h); ws.send(JSON.stringify(m)); });

test('#1489 r13-nostr-1: one REQ naming thousands of distinct tag keys does not stall the relay for another client', async (t) => {
  const r = await startRelay({ port: 0, dbPath: ':memory:' });
  const attacker = await open(r.port), player = await open(r.port);
  try {
    // ten filters of 900 distinct one-character tag keys each (CJK code units: `"#一":["x"],` is 13 bytes) - under the 128 KB message cap
    const filters = [];
    for (let f = 0; f < 10; f++) {
      const o = {};
      for (let i = 0; i < 900; i++) o[`#${String.fromCharCode(0x4e00 + f * 900 + i)}`] = ['x'];
      filters.push(o);
    }
    const msg = JSON.stringify(['REQ', 'h', ...filters]);
    assert.ok(Buffer.byteLength(msg) < 128 * 1024, `the REQ fits the relay's message cap (${Buffer.byteLength(msg)} bytes)`);
    // the relay runs in this thread: every statement it prepares passes here
    const prepare = DatabaseSync.prototype.prepare;
    let prepared = 0;
    DatabaseSync.prototype.prepare = function (...a) { prepared++; return prepare.apply(this, a); };
    t.after(() => { DatabaseSync.prototype.prepare = prepare; });
    // ten such REQs from ONE socket, back to back (its budget is 60 per 10 s): answered in order, so the last one's answer ends them all
    for (let k = 1; k < 10; k++) attacker.send(JSON.stringify(['REQ', `h${k}`, ...filters]));
    const hv = await ask(attacker, ['REQ', 'h', ...filters], (m) => m[1] === 'h' && (m[0] === 'EOSE' || m[0] === 'CLOSED' || m[0] === 'NOTICE'));
    const heavy = prepared;
    await ask(player, ['REQ', 'mine', { kinds: [0], authors: ['f'.repeat(64)] }], (m) => m[0] === 'EOSE');
    const honest = prepared - heavy;
    console.log(`the attacker's ten REQs made the relay prepare ${heavy} statements (answered ${hv[hv.length - 1][0]}: ${String(hv[hv.length - 1][2] || '').slice(0, 80)}); a player's one REQ ${honest}`);
    assert.ok(honest > 0, 'the relay\'s statements are counted');
    // and a stranger has 60 of these per 10 s per socket, sockets free
    assert.ok(heavy <= 10 * honest, `ten REQs of 9000 tag conditions from one stranger's socket made the relay prepare ${heavy} statements, a player's REQ ${honest}`);
  } finally { attacker.terminate(); player.terminate(); await r.close(); }
});
