// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE TAP ON A GAME'S TILE, AS A PLAYER MAKES IT (kanban #7550, #7007): a stake tile takes a tap only for the price that stands on it
// (data-stake). Without one the tile says "A round costs N sat. Tap to play." and waits for a second tap. So: wait for the price, tap, say every
// change of the tile's words, and tap again when the tile asks for it. How often it tapped goes into the run's result.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const asksTap = (says) => /Tap (to play|to try again|again)/i.test(String(says || ''));

/** The tile as the page shows it: { price, says, wallet } or null. */
export const tileNow = (page, name) => page.evaluate((n) => {
  const t = [...document.querySelectorAll('button.tile')].find((x) => x.textContent.includes(n)), w = window.ARENA_WALLET_BALANCE;
  return t ? { price: t.dataset.stake ? Number(t.dataset.stake) : null, says: (t.querySelector('.arena-tile-steps') || {}).textContent || '', wallet: w ? w.sats : null } : null;
}, name).catch(() => null);

/** One player's taps on one tile: first() waits for the price and taps; step() on every pass of the caller's loop. */
export function tapper({ page, name, tag, log, priceMs = 60000, againMs = 10000, timeout = 90000, read = tileNow, now = Date.now, stepMs = 500 }) {
  const T = { taps: 0, at: 0, heard: '' };
  const hear = (s) => { if (!s) return; const k = `${s.price}|${s.says.replace(/[\d.,]+/g, '#')}`; if (k !== T.heard) { T.heard = k; log(tag, 'TILE SAYS', `price ${s.price ?? 'none'} · wallet ${s.wallet ?? '-'} · ${s.says.slice(0, 200)}`); } };
  const tap = async (why) => { await page.locator('button.tile', { hasText: name }).first().click({ timeout }); T.taps++; T.at = now(); log(tag, 'tapped the tile', `(${T.taps}: ${why})`); };
  T.first = async () => {
    let s = null; for (const until = now() + priceMs; ;) { s = await read(page, name); hear(s); if ((s && s.price !== null) || now() >= until) break; await sleep(stepMs); }
    await tap(s && s.price !== null ? `the price ${s.price} stands on it` : 'no price on it after the wait');
  };
  T.step = async () => {
    const s = await read(page, name); hear(s);
    if (s && asksTap(s.says) && now() - T.at >= againMs) await tap(`the tile says "${s.says.slice(0, 80)}"`).catch((e) => log(tag, 'tap again failed', String(e.message || e).slice(0, 120)));
  };
  return T;
}
