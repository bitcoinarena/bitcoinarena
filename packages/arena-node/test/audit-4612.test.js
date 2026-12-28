// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4612 (wf20 d0-collusion-hosting-1, attack on the #3989 key-set handover). ORIGINAL HEADER of the fixture reused:
// kanban #3989 (ruling 12109): a version whose developer moves from its parent's single key to a KEY SET (the release keys, 2 of 3, for
// Next Block v8, RPS v15, Up or Down v27) is taken by a seat's automatic update only with its parent's HANDOVER; without one it is a new
// game of a new developer, never an update. TEST keys only. Two seats: C hosts the new version (with its chain), B hosts v1 and sweeps C.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, sign } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { ownerSecretFromSeed } from '../src/owner.js';
import { signManifest } from '../../arena-donor/src/manifest-sign.js';
import { testDevKey, testDonationSet } from './plugins/sign.js';
import { RESULT_TYPE, PAYOUT_RULE, NO_PARENT, gameIdOf, manifestBodyId, devKeySetId } from '../../arena-protocol/src/manifest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { createServer } from 'node:http';
import { encodeManifest, decodeManifest } from '../../arena-protocol/src/manifest.js';
import { signOwnerRequest } from '../src/owner.js';
import { closeEach } from './close-each.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const srcDir = mkdtempSync(join(tmpdir(), 'wf20-d0-ch-1-'));
const source = (tag) => `export const DECIDE = { name: 'g ${tag}', decide(moves) { const out = {}; const best = Math.max(...moves.map((m) => m.move));
  const winners = moves.filter((m) => m.move === best).length; for (const m of moves) out[m.key] = winners === moves.length ? 'DRAW' : m.move === best ? 'WIN' : 'LOSS'; return out; } };\n`;
const OLD = testDevKey('wf20 d0 ch 1 old developer');
const SETK = [testDevKey('wf20 d0 ch 1 a'), testDevKey('wf20 d0 ch 1 b'), testDevKey('wf20 d0 ch 1 c')].sort((a, b) => Buffer.compare(Buffer.from(a.pubkey), Buffer.from(b.pubkey)));
const SET = { threshold: 2, keys: SETK.map((k) => k.pubkey) };
const ed = (key, digest) => new Uint8Array(sign(null, Buffer.from(digest), key));

function body(version, parent, tag, dev) {
  const src = source(tag), file = join(srcDir, `decide-${tag}.mjs`);
  writeFileSync(file, src);
  const hash = sha(Buffer.from(src)), cfg = '22'.repeat(32), set = testDonationSet('wf20 d0 ch 1');
  const b = { gameName: 'kgame', version, parentManifestId: parent, resultType: RESULT_TYPE.HEAD_TO_HEAD,
    cores: [{ hash: Buffer.from(hash, 'hex'), configs: [Buffer.from(cfg, 'hex')] }], runTicksMax: 0, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.RANK_CURVE,
    rankNumerator: 3, rankDenominator: 4, minScore: 2, clients: [], gameDonationSetId: donationSetId(set), players: 2, moveCount: 3, revealWindowMs: 60000n,
    roundFacts: { sharedWorld: [], seatsPerTable: 2 }, requiredProtocolVersion: 40,
    ...(dev === 'set' ? { gameDevPubkey: devKeySetId(SET), devKeySet: SET } : { gameDevPubkey: OLD.pubkey }) };
  return { b, set, reg: { cores: new Map([[hash, { name: `g ${tag}`, hash, url: pathToFileURL(file).href, configs: new Map([[cfg, {}]]) }]]) } };
}
const v1 = (() => { const { b, set, reg } = body(1, NO_PARENT, 'v1', 'old'); const manifest = signManifest(b, OLD);
  return { name: 'kgame', manifest, gameId: gameIdOf(manifest), donationSet: set, clientUrls: [], ...reg }; })();
function v2(withHandover) {
  const { b, set, reg } = body(2, v1.gameId, withHandover ? 'v2h' : 'v2n', 'set');
  const d = manifestBodyId(b);
  const manifest = { ...b, signatures: [0, 2].map((i) => ({ index: i, signature: ed(SETK[i].key, d) })), ...(withHandover ? { handover: [{ index: 0, signature: ed(OLD.key, d) }] } : {}) };
  return { name: 'kgame', manifest, gameId: gameIdOf(manifest), donationSet: set, clientUrls: [], ...reg, ancestors: [v1.manifest] };
}


// A KEY-SET MANIFEST'S GAME ID IS ITS BODY ALONE (gameIdOf): its signatures and its HANDOVER are not in it. So one relaying seat can list the
// genuine v2 under its genuine id with the handover cut off - still signed by the set's threshold, so it passes the listing check
// (developerSigned) - and the autoUpdate sweep keeps the FIRST source's copy per id (offers.get(id) -> only `froms` grows). That copy is then
// held to its parent without its handover and skipped, every sweep: the honest seat C that lists the whole manifest is never asked.
async function sweepWithEvilFirst(evilFirst = true) {
  const next = v2(true), id2 = toHex(next.gameId);
  const c = await serve(openStore(), { plugins: [next], port: 0 });
  let evil = null, b = null, failed = false;
  // kanban #5164: whatever this starts is closed when a step after the first seat throws, or it holds the test file open forever
  try {
    const C = `http://127.0.0.1:${c.port}`;
    // E: one seat (or any peer named as a source) that relays C's answers but strips the handover of v2 in its GET /games listing
    evil = createServer(async (req, res) => {
      try {
        const up = await fetch(`${C}${req.url}`);
        let text = await up.text();
        if (req.url.startsWith('/games')) {
          const j = JSON.parse(text);
          for (const g of j.games || []) if (g.id === id2) {
            const m = decodeManifest(fromHex(g.manifest)); delete m.handover;
            const stripped = encodeManifest(m);
            assert.equal(toHex(gameIdOf(decodeManifest(stripped))), id2, 'the stripped copy has the same game id');
            g.manifest = toHex(stripped);
          }
          text = JSON.stringify(j);
        }
        res.writeHead(up.status, { 'content-type': up.headers.get('content-type') || 'application/json' }); res.end(text);
      } catch (e) { res.writeHead(500); res.end(String(e.message)); }
    });
    await new Promise((ok) => evil.listen(0, '127.0.0.1', ok));
    const E = `http://127.0.0.1:${evil.address().port}`;
    const dir = mkdtempSync(join(tmpdir(), 'wf20-d0-ch-1-b-'));
    const secret = ownerSecretFromSeed(new Uint8Array(32).fill(evilFirst ? 21 : 22));
    const rec = { pubkey: toHex(schnorr.getPublicKey(secret)), claimedAtMs: 1 };
    process.env.ARENA_AUTO_UPDATE_MS = '300';
    b = await serve(openStore(), { plugins: [v1], port: 0, pluginsDir: dir, owner: { store: { read: () => rec, write: (o) => Object.assign(rec, o), writeCode: () => {} } } });
    delete process.env.ARENA_AUTO_UPDATE_MS;
    const B = `http://127.0.0.1:${b.port}`;
    const node = (await (await fetch(`${B}/owner`)).json()).node;
    const req = (action, args) => signOwnerRequest({ node, action, args, secret, sign: (m, k) => schnorr.sign(m, k), pubkeyOf: (k) => schnorr.getPublicKey(k) });
    // the evil seat is named first, the honest seat C after it: C lists the whole, handed-over v2
    const r = await fetch(`${B}/owner/settings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req('settings', { autoUpdate: true, sources: evilFirst ? [E, C] : [C, E] })) });
    assert.equal(r.status, 200);
    let games = [];
    // on a slow machine the trial runs out of time and the seat asks again only 60 s later (kanban #7586): waited for past that (kanban #7750)
    for (let i = 0; i < 1500 && !games.some((g) => g.id === id2); i++) { await new Promise((ok) => setTimeout(ok, 100)); games = (await (await fetch(`${B}/games`)).json()).games; }
    return { id2, onB: games.map((g) => g.id) };
  } catch (e) { failed = true; throw e; } finally {
    await closeEach([b && (() => b.close()), () => c.close(), evil && (() => new Promise((ok) => evil.close(ok)))], failed);
  }
}

test('wf20 d0-ch-1: one source seat that strips the handover from its listing must not keep the honest source\'s handed-over v2 from being taken', async () => {
  const r = await sweepWithEvilFirst();
  console.log('  FACTS:', JSON.stringify({ id2: r.id2.slice(0, 16), takenByB: r.onB.includes(r.id2) }));
  assert.ok(r.onB.includes(r.id2), 'B never takes the handed-over v2: the first (stripped) copy of the id decided, the honest source C was never asked');
});

test('wf20 d0-ch-1 control: the same two sources with the honest one named first - B takes v2 (so only the order of the copies decided)', async () => {
  const r = await sweepWithEvilFirst(false);
  console.log('  FACTS (control):', JSON.stringify({ id2: r.id2.slice(0, 16), takenByB: r.onB.includes(r.id2) }));
  assert.ok(r.onB.includes(r.id2));
});

// kanban #4612, same root in GET /network-games (readNetworkApps): a copy of the genuine v2 with a junk extra signature, read first, marked
// the genuine id unsigned and hid it; a copy stripped of its handover, read first, showed the row without the handover
async function networkGamesWith(mangle) {
  const next = v2(true), id2 = toHex(next.gameId);
  const c = await serve(openStore(), { plugins: [next], port: 0 });
  let evil = null, slow = null, b = null, failed = false;
  // kanban #5164: whatever this starts is closed when a step after the first seat throws, or it holds the test file open forever
  try {
    const C = `http://127.0.0.1:${c.port}`;
    // the mangling seat answers at once from a listing read before; the honest seat (C behind a 300 ms delay) answers after it - the seats
    // are read two at a time, so the mangled copy is read first
    const j = await (await fetch(`${C}/games`)).json();
    for (const g of j.games || []) if (g.id === id2) { const m = decodeManifest(fromHex(g.manifest)); mangle(m); g.manifest = toHex(encodeManifest(m)); assert.equal(toHex(gameIdOf(m)), id2); }
    evil = createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(req.url.startsWith('/games') ? JSON.stringify(j) : '{}'); });
    slow = createServer(async (req, res) => {
      try { await new Promise((ok) => setTimeout(ok, 300)); const up = await fetch(`${C}${req.url}`); const t = await up.text(); res.writeHead(up.status, { 'content-type': 'application/json' }); res.end(t); }
      catch (e) { res.writeHead(500); res.end(String(e.message)); }
    });
    await new Promise((ok) => evil.listen(0, '127.0.0.1', ok));
    await new Promise((ok) => slow.listen(0, '127.0.0.1', ok));
    b = await serve(openStore(), { plugins: [v1], port: 0, peers: [`http://127.0.0.1:${evil.address().port}`, `http://127.0.0.1:${slow.address().port}`] });
    const ng = await (await fetch(`http://127.0.0.1:${b.port}/network-games?fresh=1`)).json();
    return ng.games.find((g) => g.id === id2) || null;
  } catch (e) { failed = true; throw e; } finally {
    await closeEach([b && (() => b.close()), () => c.close(), evil && (() => new Promise((ok) => evil.close(ok))), slow && (() => new Promise((ok) => slow.close(ok)))], failed);
  }
}

test('kanban #4612: a copy with a junk extra signature read first does not hide the genuine id from /network-games', async () => {
  const row = await networkGamesWith((m) => { m.signatures = [...m.signatures, { index: 1, signature: new Uint8Array(64) }].sort((a, b) => a.index - b.index); });
  console.log('  FACTS (junk sig):', JSON.stringify(row && { seats: row.seats?.length, handover: row.handover }));
  assert.ok(row, 'the genuine v2 is hidden by one junk copy');
});

test('kanban #4612: a copy stripped of its handover read first does not take the handover off the /network-games row', async () => {
  const row = await networkGamesWith((m) => { delete m.handover; });
  console.log('  FACTS (stripped):', JSON.stringify(row && { seats: row.seats?.length, handover: row.handover }));
  assert.ok(row && row.handover === true, 'the row lost the handover the honest seat lists');
});
