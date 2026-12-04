// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q90 update-nostr-1: THE RELEASE SHIPS A NOSTR LOGIN BUNDLE THAT IS NOT THE BUILD OF ITS SOURCE - the #3878 fix never reached the page.
//
// The page loads src/arena-ui/arena-nostr.js (index.html: sc.src = 'arena-nostr.js', window.ARENA_NOSTR) - the esbuild of nostr/entry.js
// (nostr-login.js + nwc.js). #3878 (3cd8e9c20) changed nostr/nostr-login.js seedFor so a signer's random seed is taken into use only once the
// game's relay kept it, but neither dist/arena-nostr.js nor the template copy was rebuilt (last rebuild 28028d1bd, #3301), and bundle-fresh.test.js
// checks arena-client.js, arena-curve.js and blwp-core.js only - so release v2026.1.9.31 ships the pre-#3878 login and the source test is green.
//
// This runs the #3878 scenario against the SHIPPED bundle: the game relay refuses the new seed 'rate-limited:', a public relay takes it, the public
// relay prunes it, the player logs in again. Safe behaviour: the shipped page's login refuses on day 1 or keeps the same seed on day 2.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import WebSocket from 'ws';
import { startRelay } from '../../arena-node/src/nostr-relay.js';
import { generateSecretKey, getPublicKey, finalizeEvent } from 'nostr-tools/pure';
import * as nip44 from 'nostr-tools/nip44';

const ROOT = new URL('../../../', import.meta.url).pathname;
const hex = (b) => Buffer.from(b).toString('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('q90 update-nostr-1: the Nostr login the release serves (src/arena-ui/arena-nostr.js) carries the #3878 fix - a seed the game relay refused is not taken into use', async () => {
  const shipped = readFileSync(ROOT + 'src/arena-ui/arena-nostr.js', 'utf8');
  (0, eval)(shipped);                                         // the page's script: defines the global ARENA_NOSTR
  const N = globalThis.ARENA_NOSTR;
  assert.equal(typeof N.seedFor, 'function');
  const secret = generateSecretKey();
  const ext = { getPublicKey: async () => getPublicKey(secret), signEvent: async (t) => finalizeEvent(t, secret),
    nip44: { encrypt: async (p, t) => nip44.encrypt(t, nip44.getConversationKey(secret, p)), decrypt: async (p, t) => nip44.decrypt(t, nip44.getConversationKey(secret, p)) } };
  const a = await startRelay({ port: 0, limits: { verifyBurst: 3, verifyPerS: 0, verifyCleanBurst: 3, verifyCleanPerS: 0, verifyStandingBurst: 0, verifyStandingPerS: 0 } });
  const urlA = `ws://127.0.0.1:${a.port}`;
  let b = await startRelay({ port: 0 });
  const portB = b.port, urlB = `ws://127.0.0.1:${portB}`;
  try {
    const s = new WebSocket(urlA); await new Promise((r) => s.on('open', r));
    const oks = []; s.on('message', (m) => { const x = JSON.parse(String(m)); if (x[0] === 'OK') oks.push(x); });
    for (let i = 0; i < 8; i++) s.send(JSON.stringify(['EVENT', finalizeEvent({ kind: 0, created_at: Math.floor(Date.now() / 1000), tags: [], content: `{"name":"x${i}"}` }, generateSecretKey())]));
    for (let t = Date.now(); oks.length < 8 && Date.now() - t < 3000;) await sleep(10);
    s.terminate();
    let day1;
    try { day1 = await N.seedFor(await N.extensionSigner(ext), { relays: [urlA, urlB], maxWait: 1500 }); } catch (e) { day1 = { refused: e.message }; }
    const onA = a.events().filter((e) => e.kind === 30078).length;
    await b.close(); b = await startRelay({ port: portB });
    await sleep(1100);
    let day2;
    try { day2 = await N.seedFor(await N.extensionSigner(ext), { relays: [urlA, urlB], maxWait: 1500 }); } catch (e) { day2 = { refused: e.message }; }
    console.log(`  FACTS (shipped bundle): bundle has the #3878 refusal text: ${shipped.includes('did not keep your new wallet seed')}; day 1 ${day1.refused ? `refused: ${day1.refused}` : `${day1.from} seed ${hex(day1.seed).slice(0, 12)} kept on ${JSON.stringify(day1.relays.map((u) => (u === urlA ? 'game' : 'public')))}`}; seed events on the game relay: ${onA}; day 2 ${day2.refused ? `refused: ${day2.refused}` : `${day2.from} seed ${hex(day2.seed).slice(0, 12)} created=${day2.created}`}`);
    if (day1.refused) return;
    assert.ok(onA > 0 || day1.relays.includes(urlA), 'the shipped page took a random wallet seed into use that the game\'s relay refused (the #3878 fix is not in the bundle)');
    assert.ok(day2.refused || hex(day2.seed) === hex(day1.seed), `the account's wallet seed changed from ${hex(day1.seed).slice(0, 12)} to ${hex(day2.seed).slice(0, 12)}`);
  } finally {
    await a.close(); await b.close();
    setTimeout(() => process.exit(0), 200).unref();
  }
});
