// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4708, the owner on his phone 2026-12-12 ~18:20 local (arena-verify.github.io, seat 2): (1) "Signing in..." and then nothing for a
// while - every step is shown, an error is a red card, a sign-in that does not finish says so; (2) every game card said "Not pinned by this
// page" before the census was read; (3) the balance stayed "Loading …" - the games screen gave up "no committee in 20 s" on the one paid
// round it read (measured on seat 2's /site/), so no federation record and no wallet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SIGNIN_LIMIT_MS } from '../src/verify-page.js';
import { federationIsKnown, knownFederation, inviteFederationId } from '../src/federations.js';
import { inviteForGuardians } from '../../arena-node/src/invite.js';

const VP = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
const VH = readFileSync(new URL('../src/verify-page.html', import.meta.url), 'utf8');
const INDEX = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const GAMES = readFileSync(new URL('../src/games.js', import.meta.url), 'utf8');

test('#4708 sign-in: steps shown, a time limit, errors as a red card; account creation errors red too', () => {
  assert.equal(SIGNIN_LIMIT_MS, 120000);
  const si = VP.slice(VP.indexOf("$('signin').onclick"), VP.indexOf("$('create').onclick"));
  assert.match(si, /const st = stepsList\(\);/);
  assert.match(si, /st\.step\('Finding your wallet backups…', 'finding the sync servers of this account'\)/);   // kanban #5186: plain words, the detail to the console
  assert.match(si, /onStep: \(x, d\) => st\.step\(x, d\)/);
  assert.match(si, /Promise\.race\(\[work, late\]\)/);
  assert.match(si, /catch \(e\) \{ const m = String\(\(e && e\.message\) \|\| e\); st\.fail\(m\); stateBad\(m\); \}/);
  const cr = VP.slice(VP.indexOf("$('create').onclick"), VP.indexOf('const showWords'));
  assert.match(cr, /catch \(e\) \{ stateBad\(String\(e\.message \|\| e\)\); \}/);
  // (red since the steps modal, kanban #4531: the error also goes to the modal - the test named the older shape; updated with #5186)
  assert.match(VP, /const stateBad = \(t\) => \{ say\('signin-state', t\); \$\('signin-state'\)\.className = 'errcard'; if \(stepsOpen\(\)\) stepsFail\(t\); \};/);
  assert.match(VH, /#signin-state\.errcard\{color:var\(--bad\);border:2px solid var\(--bad\)/);
});

test('#4708 lobby: no "Not pinned" before the census is read; the chosen game is the fetched one', () => {
  assert.match(GAMES, /\.\.\.\(listing\.noCensus \? \{ noCensus: true \} : \{\}\)/);
  const at = INDEX.indexOf('const shownTiles = ');
  assert.ok(at > 0);
  const shownOf = new Function('tiles', INDEX.slice(at, INDEX.indexOf('\n', at)) + ' return shownTiles;');
  const tiles = [{ id: 'a', known: false, listing: { noCensus: true } }, { id: 'b', known: false, listing: {} }, { id: 'c', known: true, listing: {} }];
  assert.deepEqual(shownOf(tiles).map((t) => t.known), [null, false, true]);
  assert.equal(tiles[0].known, false, 'the fetched game keeps its own known');
  assert.match(INDEX, /onChoose: \(g\) => \{ try \{ sessionStorage\.removeItem\('arena\.tile\.agreed'\); \} catch \{[^}]*\} byHand = true; chosen\(tiles\.find\(\(t\) => t\.id === \(g && g\.id\)\) \|\| g\); \}/);
});

test('#4708 balance: the games screen waits 60 s for the committee that names the wallet\'s federation', () => {
  assert.match(INDEX, /const GAMES_SCREEN_COMMITTEE_MS = 60000;/);
  assert.match(INDEX, /no\(new Error\('no committee in 60 s'\)\), GAMES_SCREEN_COMMITTEE_MS\)/);
  const fed = INDEX.slice(INDEX.indexOf('window.ARENA_FED_EARLY = true;'), INDEX.indexOf('federations from the games screen: '));
  assert.doesNotMatch(fed, /20000\)/, 'the games screen\'s own wait');
});

// kanban #4708 (measured on seat 2's /site/ at ebf6644d7: "0 sat" ~40 s after the lobby): the federation this browser's verified records named
// last time opens the wallet at once, and the balance says what it waits for.
test('#4708 balance: the kept federation invite opens the wallet at once; the button says what it waits for', () => {
  const at = INDEX.indexOf("{ const lob = window.ARENA_LEDGER_LOBBY; let kept = null;");
  assert.ok(at > 0);
  const block = INDEX.slice(at, INDEX.indexOf('\n', INDEX.indexOf('console.log', at)) + 1);
  // the page's own rule for it stands right above (kanban #7635: lobby-names-federation-7561.test.js), with the client's reviewed list
  const rule = INDEX.slice(INDEX.indexOf('      window.ARENA_FED_REVIEWED = '), INDEX.indexOf("      // THE WALLET'S FEDERATION FROM THIS BROWSER"));
  const C = { federationIsKnown, knownFederation, inviteFederationId, federationConfirmed: () => false, toHex: (b) => Buffer.from(b).toString('hex'), localHostName: () => false };
  const run = (lob, kept) => { const win = { ARENA_LEDGER_LOBBY: lob, ARENA_BROWSER_STORE: () => ({ getItem: () => kept }) }; new Function('window', 'console', 'ARENACLIENT', 'location', rule + block)(win, { log() {} }, C, { hostname: 'a.example' }); return win; };
  const inviteTo = (fid) => inviteForGuardians(Uint8Array.from(Buffer.from(fid, 'hex')), [{ url: 'wss://g.example/', peer: 0 }]), invite = inviteTo('337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e');
  assert.equal(run({ nodes: [] }, invite).ARENA_LEDGER_LOBBY.federation, invite);
  assert.equal(run({ nodes: [], federation: 'fed11other' }, invite).ARENA_LEDGER_LOBBY.federation, 'fed11other', 'a lobby that names one keeps it');
  assert.equal(run({ nodes: [] }, 'javascript:x').ARENA_LEDGER_LOBBY.federation, undefined, 'only an invite');
  assert.equal(run({ nodes: [] }, inviteTo('ba'.repeat(32))).ARENA_LEDGER_LOBBY.federation, undefined, 'only one on the reviewed list');
  assert.match(INDEX, /lob\.federation = pick\.invite;\n\s+try \{ window\.ARENA_BROWSER_STORE\(\)\.setItem\('arena\.wallet\.invite', pick\.invite\); \}/);
  const f = INDEX.slice(INDEX.indexOf('function walletStepLine() {'), INDEX.indexOf('function paintWalletBar() {'));
  const line = (w) => new Function('window', f + ' return walletStepLine();')(w);
  assert.equal(line({ ARENA_LEDGER_LOBBY: {} }), 'Finding federation …');
  assert.equal(line({ ARENA_LEDGER_LOBBY: { federation: 'fed11x' }, ARENA_WALLET_EARLY: {} }), 'Opening wallet …');
  assert.match(INDEX, /ARENA_STILL_LOADING\('ARENA_BALANCE_TRIED'\) \? walletStepLine\(\) : \(!noWallet && window\.ARENA_FINDING_FEDERATION \? window\.ARENA_FINDING_FEDERATION\(\) : ''\) \|\| '– sat'\)/);
});
