// SPDX-License-Identifier: MIT
// kanban #6048: a new wallet's money went to testnet4 B (lowest load), whose records verify with 0 signers on the 12-21/12-22
// protocol-42 rounds, so it could not pay there. B takes no new deposits now: a first deposit goes to A even when B's load is lower.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { depositFederation } from '../src/federations.js';

const A = '337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e';
const B = 'b18947f085d40df3ce4bc8ac64df9c45256223e88fe7fdbdebf3eae13fb10b73';
const st = (federation, load) => ({ federation, status: 'OPEN', load, invite: `invite-${federation.slice(0, 8)}`, height: 100 });

test('a first deposit goes to A, not to B with the lower load (#6048)', () => {
  const r = depositFederation({ lobbyInvite: 'lobby', statuses: [st(B, 0.1), st(A, 0.9)], sameFederation: () => false });
  assert.equal(r.federation, A);
});
