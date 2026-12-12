// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4571 - wf20 d0-update-gossip 1 (audit #1489, run #4535; angle: the update path): GET /update-stage reads every fellow guardian's GET /release with
//   fetch(...).then((r) => (r.ok ? r.json() : null), () => null)
// The rejection handler covers the fetch only, not r.json(): ONE fellow guardian seat that answers 200 with a body that is not JSON (or
// sends its headers and then stalls past the 8 s timeout, or sends a body too large to parse) rejects Promise.all, and the door throws
// instead of answering. The updater (arena-installer auto-update.js stageOf) reads a non-answer as "wait" - so one seat out of seven holds
// every other guardian of its federation off every automatic release (security fixes included), for as long as it likes, while the
// stage design (kanban #1169) says a silent or garbled fellow only holds ONE place on trial.
// Safe behaviour: the malformed fellow counts as SILENT (one place on trial), the door answers its decision, and with f = 2 the first
// guardian in key order may go.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { serve } from '../src/server.js';
import { openStore } from '../src/store.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { buildFederationRecord, encodeFederationRecord, federationRecordId, joinSignedRecord } from '../../arena-protocol/src/federation-record.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { inviteForGuardians } from '../src/invite.js';
import { signReleaseAnswer } from '../src/update-stage.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FED = new Uint8Array(32).fill(0x5d);
const V = '2026.2.7';

test('one fellow guardian answering GET /release with a non-JSON body does not stop the whole federation\'s staged update', { timeout: 120000 }, async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'wf20-d0-')), 'node.db');
  // the seat's own node key (kept in its store)
  let d = await serve(openStore(path), { port: 0 });
  const me = toHex(d.round.pubkey);
  await d.close();

  // six fellow guardians, each key after this seat's in key order (so this seat is the first still to update)
  const fellows = [];
  let garble = false;
  while (fellows.length < 6) {
    const secret = randomBytes(32); let pub;
    try { pub = schnorr.getPublicKey(secret); } catch { continue; }
    if (toHex(pub) > me) fellows.push({ secret, pub });
  }
  const servers = await Promise.all(fellows.map((f, i) => new Promise((ok) => {
    const s = createServer((req, res) => {
      const u = new URL(req.url, 'http://x');
      if (u.pathname !== '/release') { res.writeHead(404); return res.end('no'); }
      if (i === 0 && garble) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"node": "garbled'); }   // THE ATTACKER
      const a = signReleaseAnswer({ node: f.pub, version: '2026.2.6', commit: 'c0ffee', startedAtMs: Date.now() - 7200000, healthy: true,
        nonce: u.searchParams.get('nonce'), atMs: Date.now() }, (dg) => schnorr.sign(dg, f.secret));
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(a));
    });
    s.listen(0, '127.0.0.1', () => ok(s));
  })));
  const urls = servers.map((s) => `http://127.0.0.1:${s.address().port}`);

  const nodes = [{ pub: d.round.pubkey, url: 'http://127.0.0.1:9' }, ...fellows.map((f, i) => ({ ...f, url: urls[i] }))];
  const peerKey = (i) => Uint8Array.from([2, ...new Uint8Array(32).fill(0x40 + i)]);
  const guardians = nodes.map((n, i) => ({ peerKey: peerKey(i), nodePubkey: n.pub, operatorId: `op${i}`, bondTxid: new Uint8Array(32).fill(0xa0 + i), bondVout: 0, endpoint: '', bondSats: 50000n }));
  const invite = inviteForGuardians(FED, nodes.map((n, i) => ({ url: `ws://127.0.0.1:${20000 + i}`, peer: i })));
  const r = buildFederationRecord({ federationId: FED, networkId: NETWORK_ID_REGTEST, invite, nominal: 7, guardians, height: 280 });
  const id = federationRecordId(r);
  const signed = joinSignedRecord(encodeFederationRecord(r), fellows.slice(0, 5).map((f) => ({ nodePubkey: f.pub, signature: schnorr.sign(id, f.secret) })));
  const census = nodes.map((n, i) => ({ pubkey: n.pub, txid: new Uint8Array(32).fill(0xa0 + i), vout: 0, bondSats: 50000n,
    advert: { operatorId: `op${i}`, endpoint: n.url, timestamp: 0, guardianOf: [{ federationId: FED, guardianKey: peerKey(i) }] } }));

  const db = openStore(path);
  db.exec('CREATE TABLE IF NOT EXISTS federation_records (federation TEXT PRIMARY KEY, record TEXT NOT NULL)');
  db.prepare('INSERT INTO federation_records (federation, record) VALUES (?, ?)').run(toHex(FED), toHex(signed));
  d = await serve(db, { port: 0, chain: 'bitcoin-regtest', chainTip: async () => 300, ballot: { censusEntriesAt: async () => census } });
  try {
    const at = `http://127.0.0.1:${d.port}`;
    // the seat holds the record and reads the census (its gather pass reads the chain's census)
    let last = null;
    const t0 = Date.now();
    for (let n = 0; Date.now() - t0 < 60000; n++) {
      const res = await fetch(`${at}/update-stage?version=2026.2.${100 + n}`);   // a fresh decision each ask (one per release a minute)
      const txt = await res.text();
      last = { status: res.status, txt };
      if (res.status !== 200 || !/guards no federation|names no guardians/.test(txt)) break;
      await sleep(500);
    }
    console.log(`control, every fellow answering signed (another release name): ${last.status} ${last.txt.slice(0, 300)}`);
    assert.equal(last.status, 200);
    assert.equal(JSON.parse(last.txt).answered, 6, 'the seat reads its six fellows');
    garble = true;   // fellow 0 now answers its /release garbled
    const res = await fetch(`${at}/update-stage?version=${V}`);
    const body = await res.text();
    console.log(`GET /update-stage?version=${V} with one fellow answering garbled JSON: ${res.status} ${body.slice(0, 400)}`);
    assert.equal(res.status, 200, 'the stage door did not answer: the updater reads that as "wait", for every guardian, as long as one fellow garbles');
    const j = JSON.parse(body);
    assert.equal(j.fellows[toHex(fellows[0].pub)], 'silent', 'the garbled fellow holds one place, as a silent one');
    assert.equal(j.go, true, 'one silent fellow of f = 2 leaves a place; this guardian is first in key order');
  } finally { await d.close(); for (const s of servers) s.close(); }
});
