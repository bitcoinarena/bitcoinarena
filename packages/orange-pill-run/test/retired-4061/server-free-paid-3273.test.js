// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// RETIRED ON 2.0 (kanban #4061, ruling 13778): the paid entry path - an entry fee is refused and no invoice is made; kept as the reference, not run.
// #3273 the free round (owner 2026-11-22): entry 0 - a run starts at once with no invoice and lnd never asked, 5 a day, scored at submit,
// no pot, only the bounty list (2,500 real sats), the chain post carries entry 0. A paid round made earlier keeps its paid path.
// kanban #4368: these tests open a key's attempts side by side; ruling #4438 (2)'s one open attempt per key is tested in audit-opr-a10-1-1
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { world, openRound, paidAttempt, keypair, signIn, logOf, MIN } from './server-helpers.mjs';
import { DEFAULTS } from '../server/opr-service.mjs';
import { decodeRoundPost } from '../server/opr-chain.mjs';

  const r = await openRound(w);
  assert.equal(r.entry_sats, 100);
  const p = keypair();
  const s = await w.opr.startAttempt(p.pk, { round: r.id });
  assert.equal(s.state, 'pending-entry'); assert.match(s.invoice, /^lntb100n1/);
  const a = await paidAttempt(w, keypair().pk, r.id);
  assert.equal(a.state, 'started');
  assert.equal(w.opr.potOf(r.id), 100);
});

