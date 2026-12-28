// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5121 (live 2026-12-15 ~14:50Z): every new wallet was handed federation 4dc88be7 by the login page (the lowest load, 8 %), which takes no
// new deposits (known-federations noNewDeposits, #807): the welcome found no e-cash ready there and no invoice may be made - the wallet stayed at 0.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pickFederation, depositFederation, federationIsKnown, knownFederation } from '../src/federations.js';

const B2 = '4dc88be70830d3619fd8742eaf639ab297774850cc68a203aad5b10a21e1fe98', A = '337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e',   // kanban #6048: B takes no new deposits since 12-21, A is the open one
 
  C = 'c0ffee01' + '0'.repeat(56);
const st = [{ federation: B2, status: 'OPEN', load: 8.01, invite: 'fed1b2' }, { federation: A, status: 'OPEN', load: 14.96, invite: 'fed1a' }, { federation: C, status: 'OPEN', load: 105.7, invite: 'fed1c' }];

test('#5121 a deposit (and so the welcome and the login page\'s handover) never picks a federation that takes no new deposits', () => {
  assert.equal(pickFederation(st, { need: 'deposit' }).federation, A);
  assert.equal(pickFederation(st, { need: 'join' }).federation, B2, 'other needs unchanged');
  assert.equal(pickFederation([st[0]], { need: 'deposit' }), null);
  assert.equal(depositFederation({ lobbyInvite: 'fed1b2', statuses: st }).federation, A);
});

// ---- THE MAIN WALLET'S FEDERATION BY ONE RULE (kanban #7351): the login page, the lobby and the wallet frame ----
const ALONE = 'ba'.repeat(32);
const open = (federation, load, o = {}) => ({ federation, status: 'OPEN', load, height: 157000, firstHeight: 100000, invite: `fed1${federation.slice(0, 40)}`, network: 'testnet4', ...o });
const src = (f) => readFileSync(new URL(f, import.meta.url), 'utf8');
const cut = (s, from, to) => { const a = s.indexOf(from), b = s.indexOf(to, a + from.length); assert.ok(a >= 0 && b > a, `${from} moved`); return s.slice(a, b); };

test('#7351 the login page hands over a listed federation, never an unlisted or a young one with a lower load; none fits, none handed over', async () => {
  // readFederation, the answer read ahead (#5989) and federationForHandover, as the page has them
  const code = cut(src('../src/verify-page.js'), 'const readFederation = async', 'const toNode = ');
  const handed = (rows, localOk = false) => new Function('checkedCensus', 'federationStatuses', 'depositFederation', 'pickFederation', 'federationIsKnown', 'localOk', 'FED_PICK_MS', 'FED_AHEAD_MS', 'T', 'pageCurve', 'federationAhead',
    `${code}; return federationForHandover(['n']);`)({ entries: [], height: 157000 }, async () => new Map(rows.map((r) => [r.federation, r])), depositFederation, pickFederation, federationIsKnown, localOk, 1000, 1000, () => {}, {}, null);
  assert.equal(await handed([open(A, 0.5), open(ALONE, 0)]), open(A, 0).invite);
  assert.equal(await handed([open(ALONE, 0)]), null);
  assert.equal(await handed([open(A, 0.5, { firstHeight: 156990 })]), null, 'younger than drain_blocks');
  assert.equal(await handed([open(ALONE, 0)], true), open(ALONE, 0).invite, 'a login page on this device: a devnet\'s federation');
});

test('#7351 the lobby takes its wallet\'s federation by the same rule, and the frame opens the main wallet in no unlisted one', () => {
  const page = src('../../../src/arena-ui/index.html');
  const reviewed = cut(page, 'window.ARENA_FED_REVIEWED = ', '\n');
  const kept = cut(page, '{ const lob = window.ARENA_LEDGER_LOBBY; let kept', '// THE PLAYER WALLET OPENS BEFORE');
  const named = cut(page, 'window.ARENA_NAME_FEDERATION = (all)', '// AND LOOKS AGAIN WHILE NONE IS NAMED');
  const ids = new Map([A, B2, ALONE].map((id) => [open(id, 0).invite, id]));
  const ARENACLIENT = { toHex: (x) => x, inviteFederationId: (i) => ids.get(i), knownFederation, federationIsKnown, federationConfirmed: () => false, depositFederation, pickFederation };
  const lobbyOn = (stored) => {
    const lob = {}, window = { ARENA_LEDGER_LOBBY: lob, ARENA_BROWSER_STORE: () => ({ getItem: () => stored, setItem: () => {} }) };
    new Function('window', 'ARENACLIENT', 'deviceLobby', 'console', `${reviewed}\n${kept}\n${named}`)(window, ARENACLIENT, () => false, { log: () => {} });
    return { lob, window };
  };
  // the invite kept from the last visit
  assert.equal(lobbyOn(open(A, 0).invite).lob.federation, open(A, 0).invite, 'a listed one is taken');
  assert.equal(lobbyOn(open(ALONE, 0).invite).lob.federation, undefined, 'an unlisted one is not');
  assert.equal(knownFederation(B2).noNewDeposits, true);
  assert.equal(lobbyOn(open(B2, 0).invite).lob.federation, undefined, 'one that takes no new deposits is not');
  // the invite named from the records
  const name = (rows) => { const { lob, window } = lobbyOn(null); window.ARENA_NAME_FEDERATION(new Map(rows.map((r) => [r.federation, r]))); return lob.federation; };
  assert.equal(name([open(ALONE, 0), open(B2, 0), open(A, 9)]), open(A, 0).invite);
  assert.equal(name([open(ALONE, 0)]), undefined, 'an unlisted one is not named');
  assert.equal(name([open(B2, 0)]), undefined, 'one that takes no new deposits is not named');

  const frame = src('../src/wallet-page.js');
  const may = (host, fid) => new Function('location', 'inviteFederationId', 'federationIsKnown', `${cut(frame, 'const mayHoldMain = ', '\n')}; return mayHoldMain('i');`)({ hostname: host }, () => fid, federationIsKnown);
  assert.deepEqual([may('arena-verify.github.io', A), may('arena-verify.github.io', ALONE), may('127.0.0.1', ALONE)], [true, false, true]);
  assert.match(frame, /&& mayHoldMain\(federation\)\) \{/); assert.match(frame, /if \(!mayHoldMain\(invite\)\) throw/);
});
