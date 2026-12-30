// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// One stage for one flow: made-up seats, chain, wallet and page, and a browser that reaches nothing outside this machine.
import { createRequire } from 'node:module';
import { servePage } from './page.mjs';
import { toHex } from '../../../arena-protocol/src/hash.js';
import { standUpSeats, seatKey, pubOf } from './seats.mjs';
import { makeWorld } from './world.mjs';
import { doorsOf } from './doors.mjs';
import { standUpWallet } from './wallet.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const COUNT = 14;
// Rounds lock on this made-up regtest as they do on the network players use today: to the seats' attested claim key
const NAMED = 'const NAMED_CLAIM_HEIGHT = Object.freeze({ mainnet: 0, testnet4: null, regtest: 0, devnet: 0 });';
const asPlayersLock = (client) => { if (!client.includes(NAMED)) throw new Error('the client no longer names where locks to named seats begin: look at stage.mjs'); return client.replace(NAMED, NAMED.replace('regtest: 0', 'regtest: null')); };

/** CHROMIUM: a path, or empty for the one Playwright installed. The check ends the browser itself on a stop signal (check.mjs). */
export const openBrowser = () => chromium.launch({ executablePath: (process.env.CHROMIUM ?? '/usr/bin/chromium') || undefined, handleSIGTERM: false, handleSIGINT: false, handleSIGHUP: false });

/** `rounds` as makeWorld takes them; `silent` seats never answer; `walletOpens` false: the wallet opens on `wallet.open()`;
 * `namedLocks`: rounds lock to the keys of their seats, as no network of players does yet. */
export async function setStage({ browser, width = 390, height = 800, rounds = [], silent = [], balanceSats = 5000, walletOpens = true, namedLocks = false, html, slowdown = 1 }) {
  const world = { games: [], rounds: [], answers: {} };
  const seats = await standUpSeats({ count: COUNT, world, silent });
  // The draw is another one in every run, and the page offers a round only while 5 of its 7 drawn seats answer: drawn again until each round has them
  const draw = () => makeWorld({ keys: Array.from({ length: COUNT }, (_, i) => seatKey(i)), endpoints: seats.seats.map((s) => s.replace('http', 'ws')), rounds });
  const mute = new Set(silent.map((i) => toHex(pubOf(seatKey(i))))), offered = (r) => Object.values(r.committees).every((c) => c.filter((k) => !mute.has(toHex(k))).length >= 5);
  let made = draw();
  for (let n = 1; !made.rounds.every(offered); n++) {
    if (n === 10) throw new Error(`10 draws and none left every round 5 answering seats: too many seats are silent (${silent.join(', ')})`);
    made = draw();
  }
  const doors = doorsOf(made);
  Object.assign(world, { games: made.games, rounds: made.rounds, answers: doors.answers });
  const wallet = await standUpWallet({ balanceSats, federation: made.federation.id, opens: walletOpens });
  const site = await servePage({ html, stand: { 'blwp_lock_client.js': wallet.source, ...(namedLocks ? {} : { 'arena-client.js': asPlayersLock }) } });
  const context = await browser.newContext({ viewport: { width, height }, permissions: ['clipboard-write'] });
  const errors = [], said = [];
  await context.route((u) => !/^127\./.test(u.hostname), (r) => r.abort());
  // what the page copies, noted per page: the flows side by side share one clipboard, and "Copied" stands for 1.5 s only
  await context.addInitScript(() => { const board = navigator.clipboard; if (!board) return; const write = board.writeText.bind(board); board.writeText = async (text) => { await write(text); window.checkCopied = text; }; });
  const page = await context.newPage();
  if (slowdown > 1) await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: slowdown });
  // The made-up seats have few doors and nothing outside is reached: what does not load from there is no error. What the page's own site fails to give it is
  const elsewhere = (m) => /^WebSocket connection to 'ws:\/\/127\./.test(m.text()) || (m.text().startsWith('Failed to load resource') && (!m.location().url.startsWith(site.url) || m.location().url === `${site.url}daily.json`));
  page.on('console', (m) => { if (elsewhere(m)) return; said.push(m.text().slice(0, 200)); if (m.type() === 'error') errors.push(`${m.text()} (${m.location().url.split('?')[0]})`); });
  page.on('pageerror', (e) => errors.push(`thrown: ${e.message}`));
  const open = async () => {
    await page.goto(`${site.url}arrive.html#${'51'.repeat(32)}`);
    await page.waitForFunction(() => document.title === 'arrived');
    await page.goto(`${site.url}?node=${seats.seats.join(',')}&bond=${seats.seats[0]}/bond&federation=${made.federation.invite}`, { waitUntil: 'domcontentloaded' });
  };
  return { page, open, doors, wallet, errors, said, close: async () => { await context.close(); seats.close(); wallet.close(); site.close(); } };
}
