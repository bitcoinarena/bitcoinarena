// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// MANY RELEASE PUBLISHERS (kanban #3929, spec §27A.10, RULED 2026-11-28 in comment 11950): a publisher is a key set with an id from its
// first set; a node keeps its own list (release-publishers.json) and follows one; a release is taken only on threshold keys of ONE listed
// publisher; the installer asks, neither answer preselected; a node from before the list keeps updating and is asked once. The keys here are
// made by the test (never a real release key).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keysetBody, PINNED_KEYSET } from '../src/release-verify.js';
import {
  publisherId, publisherString, parsePublisherString, verifyRelease, checkAssetTrusted, trustAnswer, readTrust, writeTrust, changeTrust, legacyTrust,
  publisherFlag, trustQuestion, followsSomeone, raiseKeyset, keepVerifiedKeyset, readPublisherMark, BITCOIN_ARENA, BITCOIN_ARENA_ID, NO_PUBLISHER_SENTENCE, PUBLISHERS_FORMAT,
} from '../src/release-publishers.js';
import { checkOnce, assetNameFor } from '../src/auto-update.js';
import { advertFor } from '../src/bond.js';
import { advertisedVersions, SUPPORTED_PROTOCOL_VERSIONS, TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { capitalListing, gridProtocolOf } from '../../arena-node/src/duty-poster.js';
import { makePublisher } from '../../../tools/release/publisher.mjs';
import { combine } from '../../../tools/release/combine-sigs.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
void ROOT;
const mk = () => { const { publicKey, privateKey } = generateKeyPairSync('ed25519'); return { priv: privateKey, hex: publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('hex') }; };
const sig = (k, bytes) => sign(null, Buffer.from(bytes), k.priv).toString('base64');
const line = (k, bytes) => `${k.hex} ${sig(k, bytes)}`;
const lines = (ks, bytes) => ks.map((k) => line(k, bytes)).join('\n') + '\n';
const [a1, a2, a3, a4, b1, b2] = [mk(), mk(), mk(), mk(), mk(), mk()];
const A = { name: 'Publisher A', genesis: { threshold: 3, keys: [a1.hex, a2.hex, a3.hex] }, sources: ['https://a.example/release/latest.json'] };
const B = { name: 'Publisher B', genesis: { threshold: 2, keys: [b1.hex, b2.hex] }, sources: ['https://b.example/latest.json'] };
const A2 = { name: 'Publisher A2', genesis: { threshold: 2, keys: [a1.hex, a2.hex, a3.hex] }, sources: [] };
const listOf = (ps, follow = null, auto = true) => {
  let t = { format: PUBLISHERS_FORMAT, follow: null, auto_update: auto, publishers: [] };
  for (const p of ps) t = changeTrust(t, { add: publisherString(p) }).trust;
  return follow ? changeTrust(t, { follow: publisherId(follow.genesis) }).trust : t;
};
const SUMS = Buffer.from('aaaa  bitcoin-arena-node-9.9.9-linux-x64.tar.gz\n');

test('#3929 a publisher is its key set: the id is the hash of the first set, the same for any key order; a name identifies nobody', () => {
  const id = publisherId(A.genesis);
  assert.match(id, /^[0-9a-f]{64}$/);
  assert.equal(publisherId({ threshold: 3, keys: [a3.hex, a1.hex, a2.hex] }), id, 'key order does not change the id');
  assert.notEqual(publisherId({ threshold: 2, keys: [a1.hex, a2.hex, a3.hex] }), id, 'another threshold is another publisher');
  assert.notEqual(publisherId(B.genesis), publisherId({ ...B.genesis, keys: [b1.hex, mk().hex] }), 'the same name, another set: another id');
  assert.throws(() => publisherId({ threshold: 1, keys: [a1.hex, a2.hex] }), /threshold of at least 2/);
  assert.throws(() => publisherId({ threshold: 2, keys: [a1.hex] }));
  assert.throws(() => publisherId({ threshold: 2, keys: Array.from({ length: 17 }, () => mk().hex) }), 'at most 16 keys');
  const r = parsePublisherString(publisherString(A));
  assert.equal(r.ok, true); assert.equal(r.publisher.id, id); assert.equal(r.publisher.name, 'Publisher A');
  assert.deepEqual(r.publisher.sources, A.sources);
  assert.equal(parsePublisherString('arena-publisher:bm90IGpzb24').ok, false);
  assert.equal(parsePublisherString(publisherString({ ...A, sources: ['http://plain.example/latest.json', 'https://ok.example/l.json'] })).publisher.sources.length, 1, 'https sources only');
  // Bitcoin Arena is one publisher: the pinned #3920 set
  assert.deepEqual(BITCOIN_ARENA.genesis.keys, PINNED_KEYSET.keys);
  assert.equal(BITCOIN_ARENA_ID, publisherId({ threshold: 2, keys: PINNED_KEYSET.keys }));
  assert.equal(trustQuestion(), `Trust Bitcoin Arena (${BITCOIN_ARENA_ID.slice(0, 16)}) as a release publisher and take its updates automatically?`);
  // the tool a publisher runs prints the same id and string
  const made = makePublisher(['--name', 'Publisher A', '--threshold', '3', '--key', a1.hex, '--key', a2.hex, '--key', a3.hex, '--source', A.sources[0]]);
  assert.equal(made.id, id); assert.equal(parsePublisherString(made.string).publisher.id, id);
});

test('#3929 a release signed by 2 keys of publisher A and 1 of B is refused: signatures of different publishers never add up', () => {
  const trust = listOf([A, B]);
  const v = verifyRelease({ sums: SUMS, sigs: lines([a1, a2, b1], SUMS), trust });
  assert.equal(v.ok, false); assert.match(v.why, /no trusted publisher signed this release/);
  // and with both at threshold 2: one key of each is still no release
  const t2 = listOf([A2, B]);
  assert.equal(verifyRelease({ sums: SUMS, sigs: lines([a1, b1], SUMS), trust: t2 }).ok, false);
  // threshold keys of ONE publisher: taken, and the answer names it
  const ok = verifyRelease({ sums: SUMS, sigs: lines([a1, a2, a3, b1], SUMS), trust });
  assert.equal(ok.ok, true); assert.equal(ok.publisher.id, publisherId(A.genesis));
  const okB = verifyRelease({ sums: SUMS, sigs: lines([b1, b2], SUMS), trust });
  assert.equal(okB.ok, true); assert.equal(okB.publisher.name, 'Publisher B');
  // a publisher not in the list counts for nothing
  assert.equal(verifyRelease({ sums: SUMS, sigs: lines([b1, b2], SUMS), trust: listOf([A]) }).ok, false);
});

test('#3929 a rotation keeps the publisher\'s id; a release signed only under the lower seq is refused', () => {
  const trust = listOf([A2], A2);
  const id = publisherId(A2.genesis);
  const c = { arenaReleaseKeyset: 1, seq: 1, threshold: 2, keys: [a2.hex, a3.hex, a4.hex] };
  const change = { ...c, sigs: [a1, a2].map((k) => ({ key: k.hex, sig: sig(k, keysetBody(c)) })) };
  const r = verifyRelease({ sums: SUMS, sigs: lines([a3, a4], SUMS), keysets: [change], trust });
  assert.equal(r.ok, true, r.why); assert.equal(r.publisher.id, id, 'the id stays'); assert.equal(r.keyset.seq, 1);
  const { trust: raised, changed } = raiseKeyset(trust, id, r.keyset);
  assert.equal(changed, true); assert.equal(raised.publishers[0].id, id);
  assert.equal(raiseKeyset(raised, id, { seq: 0, ...A2.genesis }).changed, false, 'never back to a lower seq');
  // the node that has seen seq 1 refuses a release signed by the old keys only (a1 was rotated out; a2 alone is not 2)
  const old = verifyRelease({ sums: SUMS, sigs: lines([a1, a2], SUMS), trust: raised });
  assert.equal(old.ok, false);
  // written and read back: the list keeps the newer set, the id checked against its genesis at every read
  const home = mkdtempSync(join(tmpdir(), 'arena-3929-rot-'));
  try {
    writeTrust(join(home, 'release-publishers.json'), raised);
    const back = readTrust(home);
    assert.equal(back.exists, true); assert.equal(back.trust.publishers[0].keyset.seq, 1); assert.deepEqual(back.why, []);
    const j = JSON.parse(readFileSync(join(home, 'release-publishers.json'), 'utf8'));
    j.publishers[0].id = publisherId(B.genesis);   // an id that is not the hash of its genesis
    writeFileSync(join(home, 'release-publishers.json'), JSON.stringify(j));
    const bad = readTrust(home);
    assert.equal(bad.trust.publishers.length, 0); assert.match(bad.why.join(' '), /not the hash of its first key set/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

// a node home and a served release, as the #3920 test builds them
function nodeHome() {
  const root = mkdtempSync(join(tmpdir(), 'arena-3929-au-'));
  const home = join(root, 'home'); const rel = join(home, 'releases', 'bitcoin-arena-node-0.1.0-linux-x64');
  mkdirSync(rel, { recursive: true }); writeFileSync(join(rel, 'VERSION'), '0.1.0\n'); writeFileSync(join(home, 'arena.conf'), 'port=8470\n');
  writeFileSync(join(home, 'state.json'), JSON.stringify({ release: { path: rel } }));
  return { root, home };
}
function served(signers) {
  const bytes = Buffer.from('the release asset bytes'.repeat(4));
  const name = assetNameFor('0.1.1', 'linux', 'x64');
  const sums = Buffer.from(`${createHash('sha256').update(bytes).digest('hex')}  ${name}\n`);
  const files = new Map([[`${name}.part00`, bytes], ['SHA256SUMS', sums], ['SHA256SUMS.sig', Buffer.from(sig(signers[0], sums))], ['SHA256SUMS.sigs', Buffer.from(lines(signers, sums))]]);
  const base = 'https://b.example/release/v0.1.1/';
  const fetched = [];
  return { sums, name, fetched,
    fetcher: async (url) => { fetched.push(url); const f = files.get(url.slice(base.length)); return f ? { status: 200, arrayBuffer: async () => f } : { status: 404, arrayBuffer: async () => Buffer.alloc(0) }; },
    latest: async (own) => ({ latest: { version: '0.1.1', assets: { [name]: createHash('sha256').update(bytes).digest('hex') }, download: { base, parts: { [name]: [`${name}.part00`] } } }, newer: own !== '0.1.1' }) };
}
const apply = async () => ({ ok: true, backup: '/b' });
const unpack = (name) => (a, d) => mkdirSync(join(d, name.replace(/\.tar\.gz$/, '')), { recursive: true });

test('#3929 a node with follow null never installs by itself; by hand it is told to name a publisher', async () => {
  const { root, home } = nodeHome();
  try {
    writeTrust(join(home, 'release-publishers.json'), listOf([B], null, true));
    const s = served([b1, b2]);
    const r = await checkOnce({ home, latest: s.latest, fetcher: s.fetcher, platform: 'linux', arch: 'x64', unpack: unpack(s.name), apply });
    assert.equal(r.ok, true); assert.match(r.skipped, /follows no release publisher/); assert.equal(s.fetched.length, 0, 'nothing fetched');
    const f = await checkOnce({ home, latest: s.latest, fetcher: s.fetcher, platform: 'linux', arch: 'x64', unpack: unpack(s.name), apply, force: true });
    assert.equal(f.ok, false); assert.match(f.why, /follows no release publisher/);
    // auto_update false with a followed publisher: the same
    writeTrust(join(home, 'release-publishers.json'), listOf([B], B, false));
    assert.match((await checkOnce({ home, latest: s.latest, fetcher: s.fetcher, platform: 'linux', arch: 'x64', unpack: unpack(s.name), apply })).skipped, /auto_update on/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('#3929 a second publisher\'s release installs by hand but not by itself', async () => {
  const { root, home } = nodeHome();
  try {
    // the node trusts A and B and follows A; B signs a release
    const trust = listOf([A, B], A);
    writeTrust(join(home, 'release-publishers.json'), trust);
    const s = served([b1, b2]);
    const auto = await checkOnce({ home, latest: s.latest, fetcher: s.fetcher, platform: 'linux', arch: 'x64', unpack: unpack(s.name), apply });
    assert.equal(auto.ok, false); assert.match(auto.why, /refused: .*Publisher A/);
    // by hand (arena-install --update checks every trusted publisher): taken, B named
    const dir = mkdtempSync(join(tmpdir(), 'arena-3929-hand-'));
    try {
      const file = join(dir, s.name); writeFileSync(file, Buffer.from('the release asset bytes'.repeat(4)));
      const hand = checkAssetTrusted({ file, sums: s.sums, sigs: lines([b1, b2], s.sums), trust: readTrust(home).trust });
      assert.equal(hand.ok, true, hand.why); assert.equal(hand.publisher.name, 'Publisher B');
      assert.equal(checkAssetTrusted({ file, sums: s.sums, sigs: lines([b1, b2], s.sums), trust: readTrust(home).trust, only: publisherId(A.genesis) }).ok, false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
    // follow B: now it installs by itself, and the release says whose it is (GET /release/running)
    writeTrust(join(home, 'release-publishers.json'), changeTrust(trust, { follow: publisherId(B.genesis) }).trust);
    const now = await checkOnce({ home, latest: s.latest, fetcher: s.fetcher, platform: 'linux', arch: 'x64', unpack: unpack(s.name), apply });
    assert.equal(now.ok, true, now.why); assert.equal(now.to, '0.1.1');
    const mark = readPublisherMark(join(home, 'releases'), s.name.replace(/\.tar\.gz$/, ''));
    assert.equal(mark.publisher, publisherId(B.genesis)); assert.equal(mark.sums, createHash('sha256').update(s.sums).digest('hex'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('#3929 removing a publisher takes effect at once; the list never lets a follow point outside it', () => {
  let t = listOf([A, B], B);
  assert.equal(followsSomeone(t), true);
  t = changeTrust(t, { remove: publisherId(B.genesis) }).trust;
  assert.equal(t.follow, null); assert.equal(followsSomeone(t), false); assert.equal(t.publishers.length, 1);
  assert.match(changeTrust(t, { follow: publisherId(B.genesis) }).why, /add it first/);
  assert.equal(changeTrust(t, { add: publisherString(A) }).already, true, 'the same id twice is one entry');
  assert.match(changeTrust(t, { add: 'not a string' }).why, /arena-publisher:/);
});

test('#3929 the installer\'s question: --no-publisher leaves the list empty and auto update off; yes follows Bitcoin Arena', async () => {
  assert.deepEqual(publisherFlag(['--no-publisher']), { ok: true, given: true, yes: false });
  assert.deepEqual(publisherFlag([]), { ok: true, given: false });
  assert.equal(publisherFlag(['--trust-publisher', BITCOIN_ARENA_ID.slice(0, 16)]).publisher, BITCOIN_ARENA);
  assert.equal(publisherFlag(['--trust-publisher', publisherString(B)]).publisher.name, 'Publisher B');
  assert.equal(publisherFlag(['--trust-publisher', 'ab'.repeat(32)]).ok, false, 'an id this installer does not know');
  assert.equal(publisherFlag(['--no-publisher', '--trust-publisher', BITCOIN_ARENA_ID]).ok, false);
  assert.deepEqual(trustAnswer(false), { format: PUBLISHERS_FORMAT, follow: null, auto_update: false, publishers: [] });
  const yes = trustAnswer(true);
  assert.equal(yes.follow, BITCOIN_ARENA_ID); assert.equal(yes.auto_update, true); assert.equal(yes.publishers.length, 1);
  // through the setup wizard: asked on a first install with neither answer preselected; --no-publisher answers it
  const { createWizard } = await import('../src/wizard.js');
  const { nodeState } = await import('../src/state.js');
  const RELEASE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const home = mkdtempSync(join(tmpdir(), 'arena-3929-wiz-'));
  try {
    const w = createWizard({ state: nodeState(home), release: RELEASE, seatPort: 1 });
    const st = await w['GET /api/state']();
    assert.equal(st.publisher.ask, true); assert.equal(st.publisher.answer, null, 'nothing preselected'); assert.equal(st.publisher.preset, null);
    assert.equal(st.publisher.question, trustQuestion());
    assert.equal((await w['POST /api/publisher']({})).ok, false, 'an answer is yes or no');
    const no = await w['POST /api/publisher']({ trust: false });
    assert.equal(no.ok, true); assert.equal(no.sentence, NO_PUBLISHER_SENTENCE);
    const t = readTrust(home);
    assert.equal(t.exists, true); assert.deepEqual(t.trust.publishers, []); assert.equal(t.trust.auto_update, false); assert.equal(t.trust.follow, null);
    w.close();
    const home2 = mkdtempSync(join(tmpdir(), 'arena-3929-wiz2-'));
    const w2 = createWizard({ state: nodeState(home2), release: RELEASE, seatPort: 1, publisherPreset: publisherFlag(['--no-publisher']) });
    assert.deepEqual((await w2['GET /api/state']()).publisher.preset, { yes: false });
    w2.close(); rmSync(home2, { recursive: true, force: true });
    // a node installed before the list (its release recorded, no file) is not asked by the installer: the owner page asks once
    const home3 = mkdtempSync(join(tmpdir(), 'arena-3929-wiz3-'));
    writeFileSync(join(home3, 'state.json'), JSON.stringify({ release: { path: RELEASE } }));
    const w3 = createWizard({ state: nodeState(home3), release: RELEASE, seatPort: 1 });
    assert.equal((await w3['GET /api/state']()).publisher.ask, false);
    assert.equal((await w3['POST /api/publisher']({ trust: true })).ok, false);
    w3.close(); rmSync(home3, { recursive: true, force: true });
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('#3929 a node from before the list keeps updating from Bitcoin Arena as it did and is asked once', () => {
  const home = mkdtempSync(join(tmpdir(), 'arena-3929-legacy-'));
  try {
    const r = readTrust(home);
    assert.equal(r.exists, false); assert.equal(r.trust.legacy, true);
    assert.equal(r.trust.follow, BITCOIN_ARENA_ID); assert.equal(followsSomeone(r.trust), true);
    // a key set it kept under #3920 is the one it checks with
    const kept = { seq: 3, threshold: 2, keys: [a1.hex, a2.hex, a3.hex] };
    writeFileSync(join(home, 'release-keyset.json'), JSON.stringify(kept));
    assert.equal(legacyTrust(home).publishers[0].keyset.seq, 3);
    assert.equal(verifyRelease({ sums: SUMS, sigs: lines([a1, a2], SUMS), trust: readTrust(home).trust }).ok, true);
    // answering on the owner page writes the file (yes keeps the kept set; no empties it)
    const yes = changeTrust(readTrust(home).trust, { answer: true });
    assert.equal(yes.trust.publishers[0].keyset.seq, 3); assert.equal(yes.trust.legacy, undefined);
    assert.deepEqual(changeTrust(readTrust(home).trust, { answer: false }).trust.publishers, []);
    // a newer set seen by a node without the file still goes to release-keyset.json, as #3920 kept it
    assert.equal(keepVerifiedKeyset(home, readTrust(home), { publisherId: BITCOIN_ARENA_ID, keyset: { ...kept, seq: 4 } }), true);
    assert.equal(JSON.parse(readFileSync(join(home, 'release-keyset.json'), 'utf8')).seq, 4);
    assert.equal(existsSync(join(home, 'release-publishers.json')), false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('#3929 another publisher signs and checks its own release with the release tools (no key 1 needed)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'arena-3929-tools-'));
  try {
    writeFileSync(join(dir, 'SHA256SUMS'), SUMS);
    writeFileSync(join(dir, `SHA256SUMS.sig-${b1.hex.slice(0, 16)}`), sig(b1, SUMS));
    const logs = [];
    assert.equal(combine(dir, 'SHA256SUMS', { base: { seq: 0, ...B.genesis }, key1: null, log: (m) => logs.push(m) }).ok, false, 'one of two');
    writeFileSync(join(dir, `SHA256SUMS.sig-${b2.hex.slice(0, 16)}`), sig(b2, SUMS));
    const r = combine(dir, 'SHA256SUMS', { base: { seq: 0, ...B.genesis }, key1: null, log: (m) => logs.push(m) });
    assert.equal(r.ok, true); assert.equal(/WARNING/.test(logs.join('\n')), false);
    assert.equal(verifyRelease({ sums: SUMS, sigs: readFileSync(join(dir, 'SHA256SUMS.sigs'), 'utf8'), trust: listOf([B]) }).ok, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('#3929 advertise_up_to: below the newest version the node does not list it, and still lists the old ones', () => {
  assert.deepEqual(advertisedVersions(undefined), [...SUPPORTED_PROTOCOL_VERSIONS]);
  assert.deepEqual(advertisedVersions(''), [...SUPPORTED_PROTOCOL_VERSIONS]);
  const held = advertisedVersions('37');
  assert.equal(held.includes(TWO_ZERO_VERSION), false); assert.equal(held.includes(37), true); assert.equal(held.includes(27), true);
  const advert = advertFor({ nodeKey: new Uint8Array(32), operatorId: 'op', roles: ['verify'], endpoint: 'wss://x', payoutPubkey: new Uint8Array(32), maturity: 1, softwareHash: new Uint8Array(32), advertiseUpTo: '37' });
  assert.equal(advert.protocolVersions.includes(TWO_ZERO_VERSION), false);
  assert.equal(advertFor({ nodeKey: new Uint8Array(32), operatorId: 'op', roles: ['verify'], endpoint: 'wss://x', payoutPubkey: new Uint8Array(32), maturity: 1, softwareHash: new Uint8Array(32), advertiseUpTo: '' })
    .protocolVersions.includes(TWO_ZERO_VERSION), true, 'default: all the software speaks');
});

test('#3929 with 60 % of the bonded capital listing a version the poster does not write it; a node not listing it is not counted', async () => {
  const entries = [{ bondSats: 60n, advert: { protocolVersions: [...SUPPORTED_PROTOCOL_VERSIONS] } }, { bondSats: 40n, advert: { protocolVersions: advertisedVersions('37') } }];
  const c = capitalListing(entries, TWO_ZERO_VERSION);
  assert.equal(c.ok, false); assert.equal(c.bps, 6000);
  const g = await gridProtocolOf({ templateVersion: TWO_ZERO_VERSION, required: 0, floor: null, drawableAt: async () => ({ ok: true }), capitalAt: async (v) => capitalListing(entries, v) });
  assert.notEqual(g.version, TWO_ZERO_VERSION); assert.match(g.why, /60 %/);
  const all = [{ bondSats: 85n, advert: { protocolVersions: [...SUPPORTED_PROTOCOL_VERSIONS] } }, { bondSats: 15n, advert: { protocolVersions: advertisedVersions('37') } }];
  // kanban #3982: nodes listing everything this build speaks list 41 too, and a 40 day is written at 41 on the same 80 %; since kanban #5109
  // they list 42 as well, and the day is written at 42, the newest that fits
  assert.equal((await gridProtocolOf({ templateVersion: TWO_ZERO_VERSION, required: 0, floor: null, drawableAt: async () => ({ ok: true }), capitalAt: async (v) => capitalListing(all, v) })).version, TWO_ZERO_VERSION + 2);
  const upTo41 = [{ bondSats: 85n, advert: { protocolVersions: advertisedVersions('41') } }, { bondSats: 15n, advert: { protocolVersions: advertisedVersions('37') } }];
  assert.equal((await gridProtocolOf({ templateVersion: TWO_ZERO_VERSION, required: 0, floor: null, drawableAt: async () => ({ ok: true }), capitalAt: async (v) => capitalListing(upTo41, v) })).version, TWO_ZERO_VERSION + 1);
  const upTo40 = [{ bondSats: 85n, advert: { protocolVersions: advertisedVersions('40') } }, { bondSats: 15n, advert: { protocolVersions: advertisedVersions('37') } }];
  assert.equal((await gridProtocolOf({ templateVersion: TWO_ZERO_VERSION, required: 0, floor: null, drawableAt: async () => ({ ok: true }), capitalAt: async (v) => capitalListing(upTo40, v) })).version, TWO_ZERO_VERSION);
});
