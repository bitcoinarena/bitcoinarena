// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A LATER LOOK AT A PAID RUN'S WALLETS (kanban #6079): the run ended before its money was in (PENDING-MONEY), the seats have settled the round since. Each
// player's wallet is opened again with its recovery words (WORDS_A, WORDS_B) as on a new device, nothing is staked and no top-up asked, and its balance is
// read until it stands still for SETTLED_S. Last line: #5112 MONEY {"A": sats or null, ...}.
import { launch, player, log, shot } from './lib.mjs';
import { watchMoney } from './money-read.mjs';
const OUT = process.env.OUT, TAGS = ['A', 'B'].filter((t) => process.env[`WORDS_${t}`]), WAIT = Number(process.env.MONEY_LOOK_S || 420) * 1000, STILL = Number(process.env.SETTLED_S || 90) * 1000;
process.env.FUND = '0';
const got = Object.fromEntries(TAGS.map((t) => [t, null]));
const b = await launch();
try {
  for (const tag of TAGS) {
    try {
      const P = await player(b, tag, tag === 'A' ? 'seat2,seat4,seat7' : 'seat5,seat7,seat1', OUT);
      const M = watchMoney(P); let sats = null, since = Date.now();
      for (const end = Date.now() + WAIT; Date.now() < end;) {
        await P.p.waitForTimeout(3000);
        const s = M.samples[M.samples.length - 1]; if (!s || s.coming) { since = Date.now(); continue; }
        if (s.sats !== sats) { sats = s.sats; since = Date.now(); log(tag, 'the wallet holds', sats, 'sat'); }
        if (Date.now() - since > STILL) break;
      }
      got[tag] = sats; M.stop(); await shot(P.p, OUT, `${tag}-wallet`);
    } catch (e) { log(tag, 'wallet not read:', String(e.message || e).slice(0, 200)); }
  }
} finally { await b.close().catch(() => {}); }
console.log(`#5112 MONEY ${JSON.stringify(got)}`);
process.exit(TAGS.every((t) => got[t] !== null) ? 0 : 1);
