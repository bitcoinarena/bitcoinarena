// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q90 update-hosting 1: THE #4019 HEAD UPDATE'S "CHAIN PASSES THROUGH THE INSTALLED VERSION" IS MADE BY THE RELAY.
// checkHeadUpdate takes a family head over versions the seat never held only when its checked chain passes through the installed
// version, or - when the package carried more than the 64-entry window - its cut is the installed developer's at the installed version
// or later. The cut is derived from the window's OLDEST entry alone (its parent, version - 1), and the window may repeat one entry.
// So a relaying seat serving a head of ANOTHER BRANCH of the same developer (a fork that never passes through the installed version)
// sends ancestors ['00', <head's parent> x 64]: the cut is the fork's grandparent at version >= installed, and the head is taken as an
// update of a version it does not descend from. The same package with its real chain is refused (the check the cut bypasses).
// Safe: a head whose real chain does not pass through the installed version is refused, however the relay arranges its ancestors.
import test from 'node:test';
import assert from 'node:assert/strict';
import { toHex } from '../../arena-protocol/src/hash.js';
import { encodeManifest } from '../../arena-protocol/src/manifest.js';
import { checkPackage, checkHeadUpdate } from '../src/plugin-check.js';
import { hostedPlugins } from '../src/plugins.js';
import { verifyEd25519 } from '../src/ed25519.js';
import { testAttestedGame, testDonationSet } from './plugins/sign.js';

const DEV = 'fork-dev', NAME = 'forkgame';
const mk = (version, parent, outcomes) => testAttestedGame({ name: NAME, dev: DEV, outcomes, version, parentManifestId: parent }).registration;
const v1 = mk(1, undefined, ['YES', 'NO']);
// branch A: the version this seat runs (the developer's chosen line)
const v2 = mk(2, v1.gameId, ['YES', 'NO', 'MAYBE']);
// branch B: an abandoned line of the same developer from v1, never through v2
const v2b = mk(2, v1.gameId, ['UP', 'DOWN']);
const v3b = mk(3, v2b.gameId, ['UP', 'DOWN', 'FLAT']);
const v4b = mk(4, v3b.gameId, ['UP', 'DOWN', 'FLAT', 'VOID']);

const held = new Map([[toHex(v1.gameId), v1.manifest], [toHex(v2.gameId), v2.manifest]]);
const parentOf = (id) => held.get(toHex(id)) || null;
const installed = { gameId: toHex(v2.gameId), name: NAME, devKey: toHex(v2.manifest.gameDevPubkey), version: 2, parent: toHex(v1.gameId) };
const hex = (g) => toHex(encodeManifest(g.manifest));
const pkgOf = (ancestors) => ({ format: 'arena-plugin/v1', name: NAME, manifest: hex(v4b), ancestors, cores: [], clients: [],
  donationSet: testDonationSet(DEV).map((r) => ({ recipientPk: toHex(r.recipientPk), shareBps: r.shareBps, label: r.label })) });
const judge = (pkg) => { const r = checkPackage(pkg, { verify: verifyEd25519, want: toHex(v4b.gameId), parentOf }); return { r, u: r.ok ? checkHeadUpdate(installed, r) : null }; };

test('q90-update-hosting-1: the fork head with its real chain is refused as no update of the installed version', () => {
  const { r, u } = judge(pkgOf([hex(v1), hex(v2b), hex(v3b)]));
  assert.equal(r.ok, true, r.why);
  assert.equal(u.ok, false, 'control: the honest chain of branch B does not pass through the installed v2');
});

test('q90-update-hosting-1: a relay\'s repeated window and junk cut do not make the fork head an update of the installed version', () => {
  const pkg = pkgOf(['00', ...Array(64).fill(hex(v3b))]);
  const { r, u } = judge(pkg);
  console.log('  MEASURED relayed fork head:', JSON.stringify({ checked: r.ok, why: r.why, cut: r.cut, chain: (r.chain || []).map((x) => x.slice(0, 12)), update: u }));
  // would the seat then host it (adoptPackage -> registrationFromPackage -> hostedPlugins)? the head's parent v3b is in the window
  let hosts = false;
  try { hosts = hostedPlugins([{ name: NAME, title: NAME, manifest: v4b.manifest, gameId: v4b.gameId, cores: new Map(), ancestors: [v3b.manifest], donationSet: v4b.donationSet, clientUrls: [] }], { log: () => {} }).has(toHex(v4b.gameId)); } catch (e) { console.log('  hostedPlugins:', e.message); }
  console.log('  MEASURED the seat would host the fork head:', hosts);
  assert.ok(!(r.ok && u && u.ok), 'a head of another branch, never descending from the installed v2, passed checkPackage + checkHeadUpdate as its update');
});

// kanban #6213: the chain is the path down the head's own parent links, not the list of ancestors
test('#6213 the chain of a package is its head\'s own parent path, whatever else its ancestors list', () => {
  const other = (version, parent) => testAttestedGame({ name: NAME, dev: 'other-dev', outcomes: ['A', 'B', 'C', 'D', 'E'].slice(0, version + 1), version, parentManifestId: parent }).registration;
  const o1 = other(1), o2 = other(2, o1.gameId);
  const set = testDonationSet('other-dev').map((r) => ({ recipientPk: toHex(r.recipientPk), shareBps: r.shareBps, label: r.label }));
  const head = (ancestors) => ({ format: 'arena-plugin/v1', name: NAME, manifest: hex(o2), ancestors, cores: [], clients: [], donationSet: set });
  const first = { gameId: toHex(v1.gameId), name: NAME, devKey: toHex(v1.manifest.gameDevPubkey), version: 1, parent: '00'.repeat(32) };
  for (const ancestors of [[hex(o1)], [hex(v1), hex(o1)], [hex(o1), hex(v1)]]) {
    const r = checkPackage(head(ancestors), { verify: verifyEd25519, want: toHex(o2.gameId), parentOf: (id) => (toHex(id) === first.gameId ? v1.manifest : null) });
    assert.equal(r.ok, true, r.why);
    assert.deepEqual(r.chain, [toHex(o1.gameId)], 'the chain is what the head stands on');
    assert.equal(checkHeadUpdate(first, r).ok, false);
  }
  // the honest head over a version this seat never held still passes, its chain oldest first
  const honest = checkPackage(pkgOf([hex(v1), hex(v2b), hex(v3b)]), { verify: verifyEd25519, want: toHex(v4b.gameId), parentOf });
  assert.deepEqual(honest.chain, [v1, v2b, v3b].map((g) => toHex(g.gameId)));
  assert.equal(checkHeadUpdate(first, honest).ok, true);
});
