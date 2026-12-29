// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5121 (live 2026-12-15 ~14:50Z): every new wallet was handed federation 4dc88be7 by the login page (the lowest load, 8 %), which takes no
// new deposits (known-federations noNewDeposits, #807): the welcome found no e-cash ready there and no invoice may be made - the wallet stayed at 0.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { pickFederation, depositFederation, federationIsKnown, knownFederation, federationStatuses, createTrustedGuardianKeys } from '../src/federations.js';
import { FEDERATION_STATUS, buildFederationRecord, encodeFederationRecord, federationRecordId, joinSignedRecord } from '../../arena-protocol/src/federation-record.js';
import { federationIdOfConfig } from '../../arena-protocol/src/trusted-guardian-keys.js';
import { inviteForGuardians } from '../../arena-node/src/invite.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const B2 = '4dc88be70830d3619fd8742eaf639ab297774850cc68a203aad5b10a21e1fe98', A = '337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e',   // kanban #6048: B takes no new deposits since 12-21, A is the open one
 
  C = 'c0ffee01' + '0'.repeat(56);
const st = [{ federation: B2, status: 'OPEN', load: 8.01, invite: 'fed1b2' }, { federation: A, status: 'OPEN', load: 14.96, invite: 'fed1a' }, { federation: C, status: 'OPEN', load: 105.7, invite: 'fed1c' }];

test('#5121 a deposit (and so the welcome and the login page\'s handover) never picks a federation that takes no new deposits', () => {
  assert.equal(pickFederation(st, { need: 'deposit' }).federation, A);
  assert.equal(pickFederation(st, { need: 'join' }).federation, B2, 'other needs unchanged');
  assert.equal(pickFederation([st[0]], { need: 'deposit' }), null);
  assert.equal(depositFederation({ lobbyInvite: 'fed1b2', statuses: st }).federation, A);
});

test('#5121 the login page hands over the deposit pick', () => {
  const vp = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
  assert.match(vp, /depositFederation\(\{ lobbyInvite: null, statuses, known: federationIsKnown \}\)/);
});

// ---- THE MAIN WALLET'S FEDERATION BY ONE RULE (kanban #7351): the login page, the lobby and the wallet frame ----
const KNOWN = '337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e', ALONE = 'ba'.repeat(32);
const open = (federation, load, o = {}) => ({ federation, status: 'OPEN', load, height: 157000, firstHeight: 100000, invite: `fed1${federation.slice(0, 6)}`, network: 'testnet4', ...o });
const src = (f) => readFileSync(new URL(f, import.meta.url), 'utf8');
const cut = (s, from, to) => { const a = s.indexOf(from), b = s.indexOf(to, a); assert.ok(a >= 0 && b > a, `${from} moved`); return s.slice(a, b); };

test('#7351 the login page hands over a listed federation, never an unlisted or a young one with a lower load; none fits, none handed over', async () => {
  const code = cut(src('../src/verify-page.js'), 'let fedsRead = []', '  // THE WAY TO A NODE');
  const handed = (rows, localOk = false) => new Function('checkedCensus', 'federationStatuses', 'depositFederation', 'pickFederation', 'federationIsKnown', 'localOk', 'FED_PICK_MS', 'T', 'pageCurve', 'censusKeys', 'verifiedAt', 'createTrustedGuardianKeys', 'TRUSTED_KEYS_WAIT_MS',
    `let federationAhead; ${code}; return federationForHandover(['n']);`)({ entries: [], height: 157000 }, async () => new Map(rows.map((r) => [r.federation, r])), depositFederation, pickFederation, federationIsKnown, localOk, 1000, () => {}, {}, null, new Map(), createTrustedGuardianKeys, 1);
  assert.equal(await handed([open(KNOWN, 0.5), open(ALONE, 0)]), 'fed1337ae0');
  assert.equal(await handed([open(ALONE, 0)]), null);
  assert.equal(await handed([open(KNOWN, 0.5, { firstHeight: 156990 })]), null, 'younger than drain_blocks');
  assert.equal(await handed([open(ALONE, 0)], true), 'fed1bababa', 'a login page on this device: a devnet\'s federation');
});

test('#7351 the frame opens the main wallet in no unlisted federation', () => {
  const frame = src('../src/wallet-page.js');
  const may = (host, fid) => new Function('location', 'inviteFederationId', 'federationIsKnown', `${cut(frame, 'const onThisDevice = ', '\n')}; ${cut(frame, 'const mayHoldMain = ', '\n')}; return mayHoldMain('i');`)({ hostname: host }, () => fid, federationIsKnown);
  assert.deepEqual([may('arena-verify.github.io', KNOWN), may('arena-verify.github.io', ALONE), may('127.0.0.1', ALONE)], [true, false, true]);
  assert.match(frame, /good = \(i\) => \([^\n]*mayHoldMain\(i\) \? i : null\)/); assert.match(frame, /if \(!mayHoldMain\(invite\)\) throw/);
});

test('#7351 the lobby takes its wallet\'s federation by the same rule', () => {
  const long = (federation, load) => ({ ...open(federation, load), invite: `fed1${federation.slice(0, 40)}` });   // the lobby takes an invite of its real length only
  const page = src('../../../src/arena-ui/index.html');
  const reviewed = cut(page, 'window.ARENA_FED_REVIEWED = ', '\n');
  const kept = cut(page, '{ const lob = window.ARENA_LEDGER_LOBBY; let kept', '// THE PLAYER WALLET OPENS BEFORE');
  const named = cut(page, 'window.ARENA_NAME_FEDERATION = (all)', '// AND LOOKS AGAIN WHILE NONE IS NAMED');
  const ids = new Map([A, B2, ALONE].map((id) => [long(id, 0).invite, id]));
  const ARENACLIENT = { toHex: (x) => x, inviteFederationId: (i) => ids.get(i), knownFederation, federationIsKnown, federationConfirmed: () => false, depositFederation, pickFederation };
  const lobbyOn = (stored) => {
    const lob = {}, window = { ARENA_LEDGER_LOBBY: lob, ARENA_BROWSER_STORE: () => ({ getItem: () => stored, setItem: () => {} }) };
    new Function('window', 'ARENACLIENT', 'deviceLobby', 'onThisDevice', 'console', `${reviewed}\n${kept}\n${named}`)(window, ARENACLIENT, () => false, () => false, { log: () => {} });
    return { lob, window };
  };
  // the invite kept from the last visit
  assert.equal(lobbyOn(long(A, 0).invite).lob.federation, long(A, 0).invite, 'a listed one is taken');
  assert.equal(lobbyOn(long(ALONE, 0).invite).lob.federation, undefined, 'an unlisted one is not');
  assert.equal(knownFederation(B2).noNewDeposits, true);
  assert.equal(lobbyOn(long(B2, 0).invite).lob.federation, undefined, 'one that takes no new deposits is not');
  // the invite named from the records
  const name = (rows) => { const { lob, window } = lobbyOn(null); window.ARENA_NAME_FEDERATION(new Map(rows.map((r) => [r.federation, r]))); return lob.federation; };
  assert.equal(name([long(ALONE, 0), long(B2, 0), long(A, 9)]), long(A, 0).invite);
  assert.equal(name([long(ALONE, 0)]), undefined, 'an unlisted one is not named');
  assert.equal(name([long(B2, 0)]), undefined, 'one that takes no new deposits is not named');
});

// ---- A RECORD NO GUARDIAN SIGNED TAKES NO FEDERATION AWAY (kanban #7094): the page's own reading, the real records, signatures and guardian keys ----
const G = Array.from({ length: 4 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), key: Uint8Array.from([2, ...new Uint8Array(32).fill(0x60 + i)]) }; });
const URLS = G.map((_, i) => `wss://g${i}.example/`), CONFIG = { global: { api_endpoints: Object.fromEntries(URLS.map((url, i) => [String(i), { url, name: `g${i}` }])), broadcast_public_keys: Object.fromEntries(G.map((g, i) => [String(i), toHex(g.key)])), consensus_version: { major: 2, minor: 1 } }, modules: {} };
const { OPEN, HALTED } = FEDERATION_STATUS, FID = federationIdOfConfig(CONFIG), INVITE = inviteForGuardians(fromHex(FID), URLS.map((url, peer) => ({ url, peer }))), HEIGHT = 157000;
const NOBODY = { secret: new Uint8Array(32).fill(0x42) }; NOBODY.pubkey = schnorr.getPublicKey(NOBODY.secret);   // no guardian, no bond
const census = G.map((g, i) => ({ pubkey: g.pubkey, txid: new Uint8Array(32).fill(i), vout: 0, bondSats: 50000n, advert: { guardianOf: [{ federationId: fromHex(FID), guardianKey: g.key }] } }));
const signedRecord = (status, height, signers) => {
  const r = { ...buildFederationRecord({ federationId: fromHex(FID), networkId: new Uint8Array(32).fill(0x10), invite: INVITE, nominal: 4, height, guardians: census.map((e, i) => ({ peerKey: G[i].key, nodePubkey: e.pubkey, operatorId: '', bondTxid: e.txid, bondVout: 0, endpoint: '', bondSats: 50000n })) }), status }, id = federationRecordId(r);
  return toHex(joinSignedRecord(encodeFederationRecord(r), signers.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(id, n.secret) }))));
};
const reading = async ({ extra, base = signedRecord(OPEN, HEIGHT, G), keys = true }) => {
  const code = cut(src('../src/verify-page.js'), 'let fedsRead = []', '  // THE WAY TO A NODE'), rows = (l) => new Response(JSON.stringify({ federations: l.map((record) => ({ federation: FID, record, firstHeight: 100000 })) }));
  const fetcher = async (u) => rows(String(u).includes('liar') ? [base, extra] : [base]), nodes = ['https://a.example', 'https://b.example', 'https://liar.example'];
  const names = { checkedCensus: { entries: census, height: HEIGHT }, federationStatuses: (o) => federationStatuses({ ...o, fetcher }), depositFederation, pickFederation, federationIsKnown: (f) => f === FID, localOk: false, FED_PICK_MS: 4000, T() {}, censusKeys: null, verifiedAt: new Map(), TRUSTED_KEYS_WAIT_MS: 2000,
    pageCurve: { verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } } }, createTrustedGuardianKeys: () => createTrustedGuardianKeys({ timeoutMs: 100, fetcher: async () => { if (!keys) throw new Error('down'); return structuredClone(CONFIG); } }) };
  return new Function(...Object.keys(names), 'nodes', `let federationAhead; ${code}; return federationForHandover(nodes).then((pick) => ({ pick, held: typeof fedHeld === 'undefined' ? 'no such word' : fedHeld }));`)(...Object.values(names), nodes);
};

test('#7094 one seat lists a HALTED record no guardian signed: the guardians\' keys rule it out and the wallet is handed over with its federation', async () => {
  assert.equal((await reading({ extra: signedRecord(OPEN, HEIGHT - 1, G) })).pick, INVITE, 'without it');
  assert.equal((await reading({ extra: signedRecord(HALTED, HEIGHT, [NOBODY]) })).pick, INVITE);
});

test('#7094 the guardians\' keys cannot be read: no pick, but the federation is known as the one only an unproven record speaks against; a HALTED its guardians signed names none', async () => {
  assert.deepEqual(await reading({ extra: signedRecord(HALTED, HEIGHT, [NOBODY]), keys: false }), { pick: null, held: INVITE });
  for (const keys of [true, false]) assert.deepEqual(await reading({ base: signedRecord(HALTED, HEIGHT, G), extra: signedRecord(OPEN, HEIGHT - 1, G), keys }), { pick: null, held: null }, `keys ${keys}`);
});
