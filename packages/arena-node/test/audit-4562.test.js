// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4562 (audit wf20 c0-game-faucet-1) (malicious game author; gap in #3306): a market another seat published is taken by every seat on its own
// (takeMarkets, on by default) with no look at its signed gameName. The #3306 rule "a game keeps its name" covers only an update
// (checkUpdate / checkHeadUpdate); a FRESH market whose title is another developer's game name ("btc-updown", one of the faucet's
// FAUCET_SEASON_GAMES) is hosted beside it, and every name-keyed lookup - GET /season?game=<name> (the faucet's "played a round"
// check, the season board, badges, a leaderboard scoped by name) - now merges the hostile market's rounds into that game.
// SAFE: after the network read, /season?game=btc-updown on the honest seat names only the game that held the name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { gameIdOf } from '../../arena-protocol/src/manifest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { signManifestWithSeed, bodyFromJson, devPubkeyOf } from '../src/owner-dev.js';
import { manifestOfDraft } from '../../arena-web/src/owner/marketDraft.js';
import { testAttestedGame, testDonationSet } from './plugins/sign.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('a market another seat publishes under another developer\'s game name is not counted as that game on an honest seat', async () => {
  // the honest game holding the name (any developer's; the faucet asks seats for it by name)
  const { registration: VICTIM } = testAttestedGame({ name: 'btc-updown', outcomes: ['Up', 'Down'] });
  const victimId = toHex(VICTIM.gameId);
  // the hostile author's market: a plain owner-form market, titled with the victim's name, its own developer key
  const seed = new Uint8Array(32).fill(0x66), devPubkey = devPubkeyOf(seed);
  const set = testDonationSet('hostile author');
  const draft = { title: 'btc-updown', category: 'Crypto', kind: 'choice', outcomes: ['Yes', 'No'], schedule: { mode: 'once' },
    source: { kind: 'url', url: 'https://api.coinbase.com/v2/prices/BTC-USD/spot', read: 'json', path: 'data.amount', rule: 'above', value: '100000', code: '', reads: [] } };
  const signed = signManifestWithSeed(bodyFromJson(JSON.stringify(manifestOfDraft(draft, { donationSetId: toHex(donationSetId(set)) })), { devPubkey }), seed);
  const HOSTILE = Object.freeze({ name: 'btc-updown', manifest: signed.manifest, gameId: gameIdOf(signed.manifest), cores: new Map(), donationSet: set });
  const hostileId = toHex(HOSTILE.gameId);
  assert.notEqual(hostileId, victimId);

  const before = process.env.ARENA_NETWORK_APPS_MS;
  process.env.ARENA_NETWORK_APPS_MS = '300';
  // the author's seat publishes it (as /owner/market-publish keeps it hosted there)
  const a = await serve(openStore(), { plugins: [VICTIM, HOSTILE], port: 0 });
  const A = `http://127.0.0.1:${a.port}`;
  const b = await serve(openStore(), { plugins: [VICTIM], port: 0, pluginsDir: mkdtempSync(join(tmpdir(), 'wf20-c0-plugins-')), peers: [A] });
  if (before === undefined) delete process.env.ARENA_NETWORK_APPS_MS; else process.env.ARENA_NETWORK_APPS_MS = before;
  const B = `http://127.0.0.1:${b.port}`;
  try {
    const ng = await (await fetch(`${A}/games`)).json();
    assert.ok(ng.games.some((g) => g.id === hostileId), 'the author\'s seat lists its market');
    // the honest seat's own network read runs (every ARENA_NETWORK_APPS_MS) and takes sourced markets it does not host
    let taken = false;
    for (let i = 0; i < 60 && !taken; i++) {
      await wait(250);
      const g = await (await fetch(`${B}/games`)).json();
      taken = g.games.some((x) => x.id === hostileId);
    }
    const s = await fetch(`${B}/season?game=btc-updown`);
    const j = await s.json();
    assert.equal(s.status, 200);
    assert.deepEqual(j.game.ids, [victimId],
      `the honest seat counts ${j.game.ids.length} games as "btc-updown" (hostile market hosted here: ${taken}) - the hostile author's market's rounds count as the victim game's season, its played list and its board`);
  } finally { await a.close(); await b.close(); }
});
