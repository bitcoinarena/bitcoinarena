// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 n91 crypto-nostr-1: THE RELAY KEEPS BYTES NOBODY SIGNED. eventRefusal checks the NIP-01 id over [pubkey, created_at, kind,
// tags, content] and the BIP-340 signature over that id, but the relay stores (and serves, and charges to the author's byte quota)
// JSON.stringify(e) of the WHOLE object as the sender sent it. A stranger who holds any author's signed event (a public relay, the
// author's own /nostr-results, an earlier copy) sends it first with an extra top-level field of ~60 KB: it verifies, it is kept under
// the author's key and served as such to every reader, the author's own copy is then a duplicate, and the author's byte share
// (authorBytes, the fair-share roll-out) is spent by bytes the author never signed.
// SAFE: what the relay keeps and serves of an event is only the fields its signature covers (id, pubkey, created_at, kind, tags,
// content, sig); an unsigned field neither travels with it nor counts against its author.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { schnorr } from '@noble/curves/secp256k1.js';
import { startRelay, eventId } from '../src/nostr-relay.js';

const hex = (b) => Buffer.from(b).toString('hex');
const keyOf = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: hex(schnorr.getPublicKey(sk)) }; };
const sign = (k, fields, at) => {
  const e = { pubkey: k.pk, created_at: at, tags: [], content: '', ...fields };
  e.id = eventId(e); e.sig = hex(schnorr.sign(Uint8Array.from(Buffer.from(e.id, 'hex')), k.sk));
  return e;
};
const open = async (port) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`); await new Promise((r) => ws.on('open', r));
  const inbox = []; ws.on('message', (m) => inbox.push(JSON.parse(String(m))));
  return { ws, inbox, send: (m) => ws.send(JSON.stringify(m)) };
};
const until = async (f, ms = 3000) => { for (const t = Date.now(); !f() && Date.now() - t < ms;) await new Promise((r) => setTimeout(r, 5)); };

const author = keyOf(5);

test('n91-crypto-nostr-1: a stranger\'s copy of an author\'s signed event with unsigned padding is not kept or served with that padding', async () => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'wf1489-n91-1-')), 'relay.db');
  const r = await startRelay({ port: 0, dbPath });
  try {
    const now = Math.floor(Date.now() / 1000);
    const real = sign(author, { kind: 0, content: '{"name":"alice"}' }, now);   // the author's profile, as signed
    // the stranger's copy: the same signed fields, plus 60 KB the author never signed
    const forged = { ...real, note: 'X'.repeat(60000), relays: ['wss://evil.example'] };
    const s = await open(r.port);
    s.send(['EVENT', forged]);
    await until(() => s.inbox.some((m) => m[0] === 'OK' && m[1] === real.id));
    // the author's own copy arrives afterwards
    s.send(['EVENT', real]);
    await until(() => s.inbox.filter((m) => m[0] === 'OK' && m[1] === real.id).length >= 2);
    // a reader asks for the author's profile
    s.send(['REQ', 'q', { kinds: [0], authors: [author.pk] }]);
    await until(() => s.inbox.some((m) => m[0] === 'EOSE' && m[1] === 'q'));
    const got = s.inbox.filter((m) => m[0] === 'EVENT' && m[1] === 'q').map((m) => m[2]);
    s.ws.terminate();
    assert.equal(got.length, 1, 'the author\'s profile is served');
    const served = got[0];
    assert.deepEqual(Object.keys(served).sort(), ['content', 'created_at', 'id', 'kind', 'pubkey', 'sig', 'tags'],
      `the served event carries only signed fields; it carries ${Object.keys(served).filter((k) => !(k in real)).join(', ')} too (${JSON.stringify(served).length} bytes for a ${JSON.stringify(real).length}-byte event)`);
  } finally { await r.close(); }
});
