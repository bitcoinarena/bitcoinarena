// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #5410 WHY A ROUND THE SEATS LIST OPEN IS NOT IN THE LOBBY'S ROWS: a funded wallet taps a tile; the lobby's diagnostics, its rows, the rounds
// it held back and the refusal words for the named round are logged every 20 s. usage: probe-lobby.mjs <engine> <out> <tile text> <round id> [minutes]
import { browser, player, shot, log } from './lib.mjs';
import { fund } from './fund.mjs';
const [E, OUT, TILE, ROUND, MIN] = process.argv.slice(2);
const b = await browser(E);
try {
  const P = await player(b, 'L', OUT, { seatIdx: 4 }); const p = P.p;
  log('funded', JSON.stringify(await fund(P, OUT)));
  await p.locator('button.tile', { hasText: TILE }).first().click({ timeout: 60000 });
  const until = Date.now() + Number(MIN || 4) * 60000;
  while (Date.now() < until) {
    await p.waitForTimeout(20000);
    const d = await p.evaluate((rid) => {
      const rows = (window.ARENA_LOBBY_ROWS || []);
      const row = rows.find((x) => String(x.id).startsWith(rid));
      const un = (window.ARENA_LOBBY_UNOFFERED || []).find((x) => String(x.id).startsWith(rid));
      const kept = window.ARENA_LOBBY_KEPT || {};
      const inKept = ['mine', 'theirs'].map((k) => (kept[k] || []).some((x) => String(x.id).startsWith(rid)));
      return { diag: window.ARENA_LOBBY_DIAG || null, rows: rows.length, rowIds: rows.map((x) => String(x.id).slice(0, 8) + (x.joinable ? '+' : '-')).slice(0, 20),
        row: row ? { joinable: row.joinable, free: row.free, entryCloseMs: row.entryCloseMs, fed: String(row.federation || '').slice(0, 8) } : null, unoffered: un || null, inKept,
        balance: window.ARENA_WALLET_BALANCE || null, join: window.ARENA_JOIN || null, frames: [...document.querySelectorAll('iframe')].map((f) => f.src.slice(0, 80)) };
    }, ROUND.slice(0, 8));
    log('LOBBY', JSON.stringify(d).slice(0, 2500));
  }
  await shot(p, OUT, 'lobby');
} catch (e) { log('FAIL', String(e.message).slice(0, 400)); } finally { await b.close(); }
