// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q91-update-faucet-1: the owner page on the Arena site must find the owner's node only through an address announcement
// signed by that node's key. One seat of the list that answers GET /address-announcements?node=<key> with an UNSIGNED entry naming
// its own endpoint (and a later atMs) must not send the owner page there: that endpoint then answers /owner, /owner/version
// (a made-up "Update available" with its own release link and a by-hand update command) and receives every owner request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { signAddressAnnouncement } from '../../arena-protocol/src/address-announcement.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const HTML = readFileSync(new URL('../pages/owner.html', import.meta.url), 'utf8');
const block = (start) => { const a = HTML.indexOf(start); assert.ok(a >= 0, start); let i = HTML.indexOf('{', a), d = 0; for (; i < HTML.length; i++) { if (HTML[i] === '{') d++; else if (HTML[i] === '}' && !--d) break; } return HTML.slice(a, i + 1); };
const json = (v) => ({ ok: true, json: async () => v });

const SK = new Uint8Array(32).fill(7);
const KEY = toHex(schnorr.getPublicKey(SK));
const HONEST = 'https://owners-real-node.trycloudflare.com', EVIL = 'https://seat-3-fake-node.example';

// kanban #4190: the page checks each announcement with the site's curve script (/arena-curve.js sets ARENA_CURVE; its verify is BIP-340)
globalThis.ARENA_CURVE = { verify: (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } } };
function siteBaseWith(fetcher) {
  const holds = HTML.includes('async function announcementHolds(') ? block('async function announcementHolds(') : '';
  const f = new Function('fetch', 'HASH', 'NODE_KEY', 'boot', `${holds}\n${block('async function siteBase()')}; return siteBase;`);
  return f(fetcher, new URLSearchParams(''), KEY, () => {});
}

test('one seat\'s unsigned announcement does not choose the node the site\'s owner page talks to', async () => {
  const real = signAddressAnnouncement({ node: KEY, endpoint: HONEST, atMs: 2000 }, (d) => schnorr.sign(d, SK));
  const forged = { node: KEY, endpoint: EVIL, atMs: 9_000_000_000_000 };   // no sig at all
  const relabelled = { ...real, endpoint: EVIL, atMs: 3000 };   // the node's real signature, over another address
  const fetcher = async (url) => {
    if (url === '/daily.json') return json({ testnet: { node: ['https://seat-1', 'https://seat-2', 'https://seat-3'] } });
    if (url.startsWith('https://seat-1/address-announcements') || url.startsWith('https://seat-2/address-announcements')) return json({ announcements: [real] });
    if (url.startsWith('https://seat-3/address-announcements')) return json({ announcements: [forged, relabelled] });
    if (url === HONEST + '/owner/version' || url === EVIL + '/owner/version') return { ok: true };
    throw new Error('not asked here: ' + url);
  };
  const got = await siteBaseWith(fetcher)();
  assert.equal(typeof real.sig, 'string', 'the honest announcement carries its BIP-340 signature');
  assert.notEqual(got, EVIL, `the owner page went to ${got}: one seat's unsigned announcement picked the node (its /owner/version then offers a made-up update)`);
  assert.equal(got, HONEST);
});
