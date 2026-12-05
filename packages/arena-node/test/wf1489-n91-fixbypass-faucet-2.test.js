// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 n91 fix bypass 2 (bypass of #3349, audit faucet a6-1-1): #3349 stops a used (public) link code from replacing a reporter's link - but
// only a link with proof 'code'. Since #3722 (the owner 2026-11-25: "Link code muss nicht sein") a name typed on the social screen and found live
// (proof 'name') counts exactly like a code-proven one, and it is the normal way to link Discord and Telegram now. A reporter who linked Discord
// by name and X by a code posted publicly on X: a stranger DMs that public X code to the Discord bot, S2.redeem's ON CONFLICT (pubkey, platform)
// replaces the reporter's name-proven member Discord link with the stranger's non-member account, and the reporter's community bonus is gone at payout.
// SAFE: a used public code never replaces any link the reporter already holds on that platform (name-proven included).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openBountySeason } from '../src/bounty-season.js';
import { linkFromText } from '../tools/bounty-link-bot.mjs';

test('n91-2: a public X link code DMed to the Discord bot replaces the reporter\'s name-proven Discord link (bypass of #3349)', async () => {
  const S2 = openBountySeason(':memory:', { startMs: 0 });
  const victim = 'a'.repeat(64);
  const t0 = Date.now() - 600_000;
  const verifiers = {
    discord: async (l) => ({ member: l.userId === 'd-own', why: l.userId === 'd-own' ? 'member' : 'not in the server' }),
    telegram: async (l) => ({ member: l.userId === 't-own', why: 'member' }),
    x: async (l) => ({ member: l.userId === 'x-own', why: 'follows' }),
  };
  // 1) the reporter types his Discord and Telegram names on the social screen (claimName, proof 'name'), and links X by a code posted on X
  assert.equal(S2.claimName(victim, 'discord', { userId: 'd-own', username: 'reporter', nowMs: t0 }).ok, true);
  assert.equal(S2.claimName(victim, 'telegram', { userId: 't-own', username: 'reporter', nowMs: t0 }).ok, true);
  const c3 = S2.makeCode(victim, { nowMs: t0 + 4000 }).code;   // posted publicly: "@bitcoinarena_io BA-..."
  await linkFromText(S2, verifiers, { platform: 'x', userId: 'x-own', username: 'reporter', text: `@bitcoinarena_io ${c3}`, nowMs: t0 + 5000 });
  await S2.verify(victim, verifiers, { cause: 'reporter' });
  const before = S2.flagsOf(victim);
  assert.equal(before.discord && before.telegram && before.x, true, `setup: member of Discord, Telegram and follows on X ${JSON.stringify(before)}`);
  const report = { id: 'f'.repeat(64), pubkey: victim, receivedMs: t0 };
  const p = S2.plan(report, { level: 'high' });
  assert.ok(p.ok && p.fits, `setup: plan ${JSON.stringify(p)}`);
  S2.commit(report, p);
  // 2) a stranger reads the X code from the public post and DMs it to the Discord bot from his own account
  const dm = await linkFromText(S2, verifiers, { platform: 'discord', userId: 'd-stranger', username: 'stranger', text: c3, nowMs: t0 + 60_000 });
  // 3) the payout reads the reporter's links again
  await S2.verify(victim, verifiers, { cause: 'payout' });
  const pay = S2.payable(report.id);
  const discord = S2.links(victim).find((l) => l.platform === 'discord');
  console.log('discord link now', JSON.stringify(discord), 'payable', pay.payableSats, 'of', pay.approvedSats, pay.why);
  assert.equal(discord && discord.userId, 'd-own', `the reporter's own Discord account stays linked; the stranger's DM was answered: ${dm && dm.reply}`);
  assert.equal(pay.payableSats, pay.approvedSats, `the reporter is paid what was approved (${pay.approvedSats}), not ${pay.payableSats} (${pay.why})`);
});
