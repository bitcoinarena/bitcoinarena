// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #3928 (the owner 2026-11-28: "Bei der Webseite wird bitcoinarena.io ausgeschlossen"): the page never names the site's own payout
// key as an entry's frontend_pk. An entry made on bitcoinarena.io without a referral link names no website; one brought by a ?ref= link
// names that referrer; a player's own link in their own wallet names none. The page's pageFrontendPk is run as the page holds it.
import './held-games-3967.js';   // kanban #3967: the page has read its games (signed manifests, census listing)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { KNOWN_GOOD_GAMES } from '../../arena-protocol/src/known-games.js';
import { entryFor } from '../src/join.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { feldmanGroup } from '../../arena-node/src/curve.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const SITE = '02' + '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';   // a curve point, as daily.json `frontend` would name it
const REF = '03' + 'c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5';

function pageFrontendPk(win) {
  const at = PAGE.indexOf('function pageFrontendPk() {');
  assert.ok(at > 0, 'the page has pageFrontendPk');
  const src = PAGE.slice(at, PAGE.indexOf('\n    }\n', at) + 6);
  const ctx = vm.createContext({ window: win, ARENACLIENT: { fromHex } });
  return vm.runInContext(src + '\npageFrontendPk()', ctx);
}
// the first pinned game with a core and no required version (nextblock's first), so the test needs no game package
const [GAME, PINNED] = Object.entries(KNOWN_GOOD_GAMES).find(([, g]) => !g.requiredProtocolVersion && !g.attested && g.cores && Object.keys(g.cores).length);
const ROUND = { id: new Uint8Array(32).fill(7), protocolVersion: 9, stakeMsat: 1000000n, gameId: fromHex(GAME), simCoreHash: fromHex(Object.keys(PINNED.cores)[0]),
  federationId: fromHex('aa'.repeat(32)) };
const entry = (frontendPk) => entryFor(ROUND, { seed: new Uint8Array(32).fill(5), curve: feldmanGroup, random: (n) => new Uint8Array(n).fill(9), frontendPk,
  claimKey: { ok: true, ref: new Uint8Array(32).fill(0x9a) },
  stakeLock: { outpoint: { txid: new Uint8Array(32).fill(0xd8), outIdx: 0 }, fields: { paymentImage: { kind: 'point', bytes: Uint8Array.of(2, ...new Uint8Array(32).fill(0x6c)) } } } });

test('#3928: the page reads no site payout key from daily.json', () => {
  assert.doesNotMatch(PAGE, /ARENA_SITE_FRONTEND_PK|ARENA_FRONTEND_PK|d\.frontend\b/, 'the page still has a path that names the site\'s own key');
});

test('#3928: an entry on bitcoinarena.io without a referral names no website', () => {
  // whatever an older page or a stale global left behind, the site key is never named
  const k = pageFrontendPk({ ARENA_SITE_FRONTEND_PK: SITE, ARENA_FRONTEND_PK: SITE });
  assert.equal(k, null);
  assert.equal(entry(k).frontendPk, undefined, 'the entry names a website key with no referral');
});

test('#3928: an entry brought by a referral link names the referrer', () => {
  const k = pageFrontendPk({ ARENA_REFERRAL: REF, ARENA_SITE_FRONTEND_PK: SITE });
  assert.equal(toHex(entry(k).frontendPk), REF);
});

test('#3928: a player\'s own link in their own wallet names no website (not the site\'s key)', () => {
  const k = pageFrontendPk({ ARENA_REFERRAL: REF, ARENA_SITE_FRONTEND_PK: SITE, ARENA_MY_REFERRAL: () => ({ key: REF }) });
  assert.equal(k, null);
});
