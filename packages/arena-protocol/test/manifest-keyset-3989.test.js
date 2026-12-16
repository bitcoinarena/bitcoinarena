// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3989 (the owner's decision in card comment 12108, the spec's ruling 12109): a protocol-40 manifest whose developer is a KEY SET,
// 2 of 3 - the release key set of #3920 for the four 2.0 manifests. The tests of the ruling, with TEST keys only (never the release keys):
// 2 of 3 stands, 1 does not, 2 signatures by one key do not; two signing pairs give one game id; a body altered after signing fails; a
// handover keeps a game's family, without it the version is no update; a single-key manifest of protocol 40 still stands; old manifests
// keep their ids byte for byte. And the signing tools: one key's part each, combined, refused below 2.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { encodeManifest, encodeManifestBody, decodeManifest, manifestBodyId, gameIdOf, manifestStands, devKeySetId, developerSigned, continuesFamily,
  familiesOf, RESULT_TYPE, PAYOUT_RULE, NO_PARENT, DEV_KEYSET_MARKER, HANDOVER_MARKER, FACTS_MARKER, REQUIRED_VERSION_MARKER } from '../src/manifest.js';
import { TWO_ZERO_VERSION, TAG } from '../src/constants.js';
import { toHex, fromHex, taggedHash } from '../src/hash.js';
import { catalogOf, pickNewestVersion } from '../../arena-node/src/duty-guard.js';
import { checkUpdate } from '../../arena-node/src/plugin-check.js';
import { signPart, partName } from '../../../tools/manifest-v40/sign-part.mjs';
import { combine } from '../../../tools/manifest-v40/combine-sigs.mjs';
import { RELEASE_DEV_SET, bodyOf, parentOf, V40_GAMES, oprBody } from '../../../tools/manifest-v40.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const keyOf = (b) => {
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, b)]), format: 'der', type: 'pkcs8' });
  return { key, pub: new Uint8Array(createPublicKey(key).export({ type: 'spki', format: 'der' }).subarray(-32)) };
};
const verifyEd25519 = (sig, msg, key) => { try { return verify(null, Buffer.from(msg),
  createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(key)]), format: 'der', type: 'spki' }), Buffer.from(sig)); } catch { return false; } };
const ed = (key, digest) => new Uint8Array(sign(null, Buffer.from(digest), key));

// three TEST keys as a set, ascending as the format orders them; and an old single developer key (v7's, in the tests)
const T = [keyOf(0x51), keyOf(0x52), keyOf(0x53)].sort((a, b) => Buffer.compare(Buffer.from(a.pub), Buffer.from(b.pub)));
const SET = { threshold: 2, keys: T.map((k) => k.pub) };
const OLD = keyOf(0x61);

const base = (dev, extra = {}) => ({ gameName: 'run', version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.REPLAY,
  cores: [{ hash: new Uint8Array(32).fill(7), configs: [new Uint8Array(32).fill(8)] }], runTicksMax: 600, roundPeriodMs: 0n,
  payoutRule: PAYOUT_RULE.RANK_CURVE, rankNumerator: 3, rankDenominator: 4, minScore: 1, clients: [], gameDonationSetId: new Uint8Array(32).fill(9),
  requiredProtocolVersion: TWO_ZERO_VERSION, ...(dev instanceof Uint8Array ? { gameDevPubkey: dev } : { gameDevPubkey: devKeySetId(dev), devKeySet: dev }), ...extra });
const setSigned = (body, idx) => ({ ...body, signatures: idx.map((i) => ({ index: i, signature: ed(T[i].key, manifestBodyId(body)) })) });
const oneSigned = (body, k) => ({ ...body, signature: ed(k.key, manifestBodyId(body)) });

test('#3989 the developer id of a key set is tagged_hash(DevKeySet, threshold || n || keys); the body carries the set last, after marker 0x0F', () => {
  assert.equal(TAG.devKeySet, 'ARENA/v1/DevKeySet');
  const raw = Buffer.concat([Buffer.from([2, 3]), ...T.map((k) => Buffer.from(k.pub))]);
  assert.equal(toHex(devKeySetId(SET)), toHex(taggedHash(TAG.devKeySet, raw)));
  // the ruling's 0x0E is the round facts' marker (built first): the set takes 0x0F, the handover 0x10 - every marker distinct
  assert.equal(FACTS_MARKER, 0x0e); assert.equal(DEV_KEYSET_MARKER, 0x0f); assert.equal(HANDOVER_MARKER, 0x10);
  const b = base(SET), plain = encodeManifestBody({ ...b, devKeySet: undefined, gameDevPubkey: b.gameDevPubkey });
  assert.equal(toHex(encodeManifestBody(b).subarray(plain.length)), '0f' + '02' + '03' + raw.subarray(2).toString('hex'));
  assert.equal(toHex(plain.subarray(plain.length - 3)), toHex(new Uint8Array([REQUIRED_VERSION_MARKER, 0, 40])));
  // the set's rules: 2 <= threshold <= n <= 16, keys ascending and distinct, the developer field its id, protocol 40 or later
  assert.throws(() => encodeManifestBody({ ...b, devKeySet: { threshold: 1, keys: SET.keys } }), /key set/);
  assert.throws(() => encodeManifestBody({ ...b, devKeySet: { threshold: 4, keys: SET.keys } }), /key set/);
  assert.throws(() => encodeManifestBody({ ...b, devKeySet: { threshold: 2, keys: [SET.keys[1], SET.keys[0], SET.keys[2]] } }), /key set/);
  assert.throws(() => encodeManifestBody({ ...b, devKeySet: { threshold: 2, keys: [SET.keys[0], SET.keys[0]] } }), /key set/);
  assert.throws(() => encodeManifestBody({ ...b, gameDevPubkey: T[0].pub }), /set's id/);
  assert.throws(() => encodeManifestBody({ ...b, requiredProtocolVersion: 39 }), /requires protocol/);
});

test('#3989 2 of 3 stands, 1 does not, 2 signatures by one key do not, a failing third does not', () => {
  const b = base(SET);
  const two = decodeManifest(encodeManifest(setSigned(b, [0, 2])));
  const st = manifestStands(two, { verify: verifyEd25519 });
  assert.equal(st.ok, true, st.why);
  assert.equal(manifestStands(decodeManifest(encodeManifest(setSigned(b, [0, 1, 2]))), { verify: verifyEd25519 }).ok, true, 'all three');
  const one = setSigned(b, [1]);
  assert.match(manifestStands(one, { verify: verifyEd25519 }).why, /1 distinct key signed it, 2 needed/);
  // key 0's signature placed under indexes 0 and 1: two signatures, one key
  const s0 = ed(T[0].key, manifestBodyId(b));
  assert.match(manifestStands({ ...b, signatures: [{ index: 0, signature: s0 }, { index: 1, signature: s0 }] }, { verify: verifyEd25519 }).why, /does not verify/);
  // the same index twice is no encoding at all
  assert.throws(() => encodeManifest({ ...b, signatures: [{ index: 0, signature: s0 }, { index: 0, signature: s0 }] }), /ascending/);
  // a third signature that fails makes it not stand, though two others verify
  assert.match(manifestStands({ ...b, signatures: [...setSigned(b, [0, 1]).signatures, { index: 2, signature: new Uint8Array(64) }] }, { verify: verifyEd25519 }).why, /does not verify/);
  // a key that is not of the set (a signature by a stranger under an index) does not count
  const stranger = keyOf(0x70);
  assert.equal(manifestStands({ ...b, signatures: [{ index: 0, signature: ed(T[0].key, manifestBodyId(b)) }, { index: 1, signature: ed(stranger.key, manifestBodyId(b)) }] }, { verify: verifyEd25519 }).ok, false);
});

test('#3989 two different signing pairs give one game id - over the body alone - and the wire keeps whichever pair it carries', () => {
  const b = base(SET), a = setSigned(b, [0, 1]), c = setSigned(b, [1, 2]);
  assert.notEqual(toHex(encodeManifest(a)), toHex(encodeManifest(c)));
  assert.equal(toHex(gameIdOf(a)), toHex(gameIdOf(c)));
  assert.equal(toHex(gameIdOf(a)), toHex(taggedHash(TAG.gameManifest, encodeManifestBody(b))));
  assert.equal(toHex(gameIdOf(b)), toHex(gameIdOf(a)), 'known before anyone signs');
  for (const m of [a, c]) assert.equal(toHex(encodeManifest(decodeManifest(encodeManifest(m)))), toHex(encodeManifest(m)));
  assert.equal(toHex(manifestStands(decodeManifest(encodeManifest(c)), { verify: verifyEd25519 }).gameId), toHex(gameIdOf(a)));
});

test('#3989 a body altered after signing does not stand; bytes after the signatures other than a handover do not read', () => {
  const m = setSigned(base(SET), [0, 1]);
  assert.match(manifestStands({ ...m, minScore: 2 }, { verify: verifyEd25519 }).why, /does not verify/);
  assert.match(manifestStands({ ...m, version: 2, parentManifestId: new Uint8Array(32).fill(1) }, { verify: verifyEd25519 }).why, /did not sign it/);
  const wire = encodeManifest(m);
  assert.throws(() => decodeManifest(Uint8Array.from([...wire, 0x11, 0])), /handover/);
  assert.throws(() => decodeManifest(wire.subarray(0, wire.length - 1)));
  // a single-key manifest carries no handover
  assert.throws(() => encodeManifest({ ...oneSigned(base(OLD.pub), OLD), handover: [{ index: 0, signature: new Uint8Array(64) }] }), /only a key-set/);
});

test('#3989 a single-key manifest of protocol 40 still stands, its id over body and signature as before', () => {
  const m = oneSigned(base(OLD.pub), OLD), back = decodeManifest(encodeManifest(m));
  assert.equal(back.devKeySet, undefined);
  assert.equal(manifestStands(back, { verify: verifyEd25519 }).ok, true);
  assert.equal(toHex(gameIdOf(m)), toHex(taggedHash(TAG.gameManifest, encodeManifest(m))));
  assert.equal(developerSigned(m, verifyEd25519).ok, true);
  assert.equal(developerSigned({ ...m, signature: new Uint8Array(64) }, verifyEd25519).ok, false);
});

test('#3989 old manifests keep their bytes and ids, byte for byte: every manifest the placed apps ship', async () => {
  const { shippedManifests, RULED } = await import('../../../tools/manifest-v40.mjs');
  let n = 0;
  for (const game of Object.keys(RULED)) for (const m of await shippedManifests(game)) {
    const wire = encodeManifest(m);
    assert.equal(toHex(encodeManifest(decodeManifest(wire))), toHex(wire));
    assert.equal(toHex(gameIdOf(m)), toHex(taggedHash(TAG.gameManifest, m.devKeySet ? encodeManifestBody(m) : wire)), `${game} v${m.version}`);
    assert.equal(manifestStands(m, { verify: verifyEd25519, parentOf: () => null }).ok || m.version > 1, true);
    n++;
  }
  // and the one id pinned in the legacy table: Next Block v7 (bb29d429)
  const nb = (await shippedManifests('nextblock')).find((m) => m.version === 7);
  if (nb) assert.equal(toHex(gameIdOf(nb)).slice(0, 8), 'bb29d429');
  console.log(`  ${n} shipped manifests, each its old id`);
});

// v7 by its old single key, v8 by the set - with and without the old key's handover
const V7 = oneSigned(base(OLD.pub, { version: 7, parentManifestId: new Uint8Array(32).fill(3) }), OLD);
const v8Body = base(SET, { version: 8, parentManifestId: gameIdOf(V7) });
const V8 = { ...setSigned(v8Body, [0, 1]), handover: [{ index: 0, signature: ed(OLD.key, manifestBodyId(v8Body)) }] };
const V8_BARE = setSigned(v8Body, [0, 1]);

test('#3989 a handover by v7\'s key keeps v8 in the family: it stands as an update, the duty catalog lists it as the newest, an update takes it', () => {
  const back = decodeManifest(encodeManifest(V8));
  assert.equal(back.handover.length, 1);
  assert.equal(toHex(gameIdOf(back)), toHex(gameIdOf(V8_BARE)), 'the handover is not in the id either');
  const st = manifestStands(back, { verify: verifyEd25519, parentOf: (id) => (toHex(id) === toHex(gameIdOf(V7)) ? V7 : null) });
  assert.equal(st.ok, true, st.why); assert.equal(st.handover, true);
  // the duty catalog: the family is v7's developer, and v8 its newest listed version
  const listing = { games: [V7, V8].map((m) => ({ id: toHex(gameIdOf(m)), manifest: toHex(encodeManifest(m)) })) };
  const cat = catalogOf([listing], { decode: decodeManifest, idOf: gameIdOf });
  assert.deepEqual([...cat.values()].map((e) => [e.version, e.dev, e.signer]), [[7, toHex(OLD.pub), toHex(OLD.pub)], [8, toHex(OLD.pub), toHex(devKeySetId(SET))]]);
  const pick = pickNewestVersion({ name: 'run', dev: toHex(OLD.pub), catalog: cat, hosts: () => ({ ok: true, have: 7, need: 5 }), protocol: 40 });
  assert.equal(pick.ok, true); assert.equal(pick.pick.version, 8);
  // the update rule a seat takes it by (checkUpdate after manifestStands)
  const installed = { gameId: toHex(gameIdOf(V7)), name: 'run', devKey: toHex(OLD.pub), version: 7 };
  assert.equal(checkUpdate(installed, { name: 'run', devKey: toHex(V8.gameDevPubkey), parent: toHex(V8.parentManifestId), version: 8, handover: st.handover }).ok, true);
  // a set rotated later is the same handover from the old set: v9 by a new set, handed over by 2 of the old set
  const NEW = [keyOf(0x81), keyOf(0x82), keyOf(0x83)].sort((a, b) => Buffer.compare(Buffer.from(a.pub), Buffer.from(b.pub)));
  const NSET = { threshold: 2, keys: NEW.map((k) => k.pub) };
  const v9b = base(NSET, { version: 9, parentManifestId: gameIdOf(V8) }), d9 = manifestBodyId(v9b);
  const v9 = { ...v9b, signatures: [0, 2].map((i) => ({ index: i, signature: ed(NEW[i].key, d9) })), handover: [1, 2].map((i) => ({ index: i, signature: ed(T[i].key, d9) })) };
  assert.equal(continuesFamily(v9, V8, verifyEd25519).ok, true);
  assert.match(continuesFamily({ ...v9, handover: [v9.handover[0]] }, V8, verifyEd25519).why, /1 distinct key signed it, 2 needed/);
  const fam = familiesOf(new Map([V7, V8, v9].map((m) => [toHex(gameIdOf(m)), m])), { verify: verifyEd25519 });
  assert.deepEqual([...fam.values()], [toHex(OLD.pub), toHex(OLD.pub), toHex(OLD.pub)]);
});

test('#3989 without the handover v8 is a separate game: no update, not the family\'s newest, its parent field refused', () => {
  const parentOf = (id) => (toHex(id) === toHex(gameIdOf(V7)) ? V7 : null);
  assert.match(manifestStands(V8_BARE, { verify: verifyEd25519, parentOf }).why, /another developer key - not a game.*no handover/);
  // a handover by another key than v7's does not stand either
  const wrong = { ...V8_BARE, handover: [{ index: 0, signature: ed(keyOf(0x71).key, manifestBodyId(v8Body)) }] };
  assert.match(manifestStands(wrong, { verify: verifyEd25519, parentOf }).why, /handover.*does not stand/);
  const listing = { games: [V7, V8_BARE].map((m) => ({ id: toHex(gameIdOf(m)), manifest: toHex(encodeManifest(m)) })) };
  const cat = catalogOf([listing], { decode: decodeManifest, idOf: gameIdOf });
  assert.deepEqual([...cat.values()].map((e) => [e.version, e.dev]), [[7, toHex(OLD.pub)], [8, toHex(devKeySetId(SET))]]);
  const pick = pickNewestVersion({ name: 'run', dev: toHex(OLD.pub), catalog: cat, hosts: () => ({ ok: true, have: 7, need: 5 }), protocol: 40 });
  assert.equal(pick.pick.version, 7, 'the family\'s newest stays v7');
  const installed = { gameId: toHex(gameIdOf(V7)), name: 'run', devKey: toHex(OLD.pub), version: 7 };
  assert.match(checkUpdate(installed, { name: 'run', devKey: toHex(V8_BARE.gameDevPubkey), parent: toHex(V8_BARE.parentManifestId), version: 8 }).why, /another developer.*no handover/);
});

test('#3989 the four 2.0 bodies name the release key set (its pubs, 2 of 3) and extend their shipped parents', async () => {
  assert.deepEqual(RELEASE_DEV_SET.keys.map(toHex), ['5fca22462162d1b75cea8cee12684243eac20ddaba11466c6dc392e5b6c7fe95',
    '7ef3d6e6471b36e771da1e6e29432907ef22e35e422e8bf2893d55cec5c4c78e', 'ce8d1ee7c371883e7c2e843f243ee6c648d3952a14f9e1eabf71e8cc5a90c892']);
  assert.equal(RELEASE_DEV_SET.threshold, 2);
  const rows = [];
  for (const g of V40_GAMES) {
    let b; try { b = await bodyOf(g); } catch (e) { if (/fetch-apps/.test(e.message)) continue; throw e; }
    const p = await parentOf(g);
    assert.equal(toHex(b.gameDevPubkey), toHex(devKeySetId(RELEASE_DEV_SET)));
    rows.push({ game: g, version: b.version, gameId: toHex(gameIdOf(b)).slice(0, 16), handoverBy: p ? toHex(p.gameDevPubkey).slice(0, 16) : null });
    assert.equal(b.version, p.version + 1);
    assert.deepEqual(b.parentManifestId, gameIdOf(p));
    if (g === 'orange-pill-run') {
      const first = oprBody();
      assert.equal(first.version, 1);
      assert.deepEqual(first.parentManifestId, NO_PARENT);
      assert.deepEqual(b.gameDevPubkey, p.gameDevPubkey);
    }
  }
  console.log('  FACTS:', JSON.stringify(rows));
  assert.ok(rows.some((r) => r.game === 'orange-pill-run'));
});

test('#3989 the signing tools: one key\'s part each, combined into a manifest that stands; refused below 2 and without the handover', () => {
  const dir = mkdtempSync(join(tmpdir(), 'manifest-keyset-3989-'));
  const parent = V7, body = v8Body;
  // a key of the set signs; a stranger and the old key (as a set key) are refused before anything is written
  const r0 = signPart({ body, priv: T[0].key, dir });
  assert.equal(r0.index, 0); assert.ok(existsSync(r0.file)); assert.match(r0.file, new RegExp(`${partName(body)}\\.sig-${toHex(T[0].pub).slice(0, 16)}$`));
  assert.throws(() => signPart({ body, priv: keyOf(0x72).key, dir }), /not a key of its developer set/);
  assert.throws(() => signPart({ body, priv: T[1].key, dir, handover: true, parent }), /not the developer of its parent/);
  assert.throws(() => signPart({ body: oprBody(SET), priv: OLD.key, dir, handover: true, parent: null }), /needs no handover/);
  const logs = [];
  let c = combine({ body, parent, dir, log: (l) => logs.push(l) });
  assert.equal(c.ok, false); assert.match(c.why, /1 of 2 signatures/);
  signPart({ body, priv: T[2].key, dir });
  c = combine({ body, parent, dir, log: (l) => logs.push(l) });
  assert.equal(c.ok, false); assert.match(c.why, /handover has 0 of 1/);
  assert.equal(readdirSync(dir).some((f) => f.endsWith('.manifest.hex')), false, 'nothing written below the rule');
  signPart({ body, priv: OLD.key, dir, handover: true, parent });
  c = combine({ body, parent, dir, log: (l) => logs.push(l) });
  assert.equal(c.ok, true, c.why); assert.equal(c.handover, true);
  const m = decodeManifest(fromHex(readFileSync(c.file, 'utf8').trim()));
  assert.deepEqual(m.signatures.map((s) => s.index), [0, 2]);
  assert.equal(toHex(gameIdOf(m)), c.gameId);
  assert.equal(c.gameId, toHex(gameIdOf(V8)), 'the same game whichever pair signed');
  assert.equal(manifestStands(m, { verify: verifyEd25519, parentOf: () => V7 }).ok, true);
  // a first version: two parts, no handover
  const dir2 = mkdtempSync(join(tmpdir(), 'manifest-keyset-3989-opr-')), opr = oprBody(SET);
  signPart({ body: opr, priv: T[1].key, dir: dir2 }); signPart({ body: opr, priv: T[2].key, dir: dir2 });
  const c2 = combine({ body: opr, parent: null, dir: dir2, log: () => {} });
  assert.equal(c2.ok, true, c2.why); assert.equal(c2.handover, false);
  // a part of another body (another version) is never combined
  const dir3 = mkdtempSync(join(tmpdir(), 'manifest-keyset-3989-x-'));
  signPart({ body: { ...opr, minScore: 1 }, priv: T[0].key, dir: dir3 }); signPart({ body: opr, priv: T[1].key, dir: dir3 });
  assert.equal(combine({ body: opr, parent: null, dir: dir3, log: () => {} }).ok, false);
  console.log('  ' + logs.slice(-4).join('\n  '));
});
