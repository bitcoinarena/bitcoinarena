// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The asks one seat sends another for a return, signed by the seat `by` as Forfeit signs them. A pair is spent only by the asker that drew it, so a commit and the share after it
// are asked by the same seat.
import { randomBytes } from 'node:crypto';
import { sendPlanAskHeaders, checkSendPlanAsk, forfeitCommitAskBody, settleAckAskBody, SEND_PLAN_ASK_HEADER, PLAN_ASK } from '../src/send-plan-ask.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

/** What a commit ask adds to its address, and its headers. */
export function commitAsk(by, roundId, entryId, kind = 'stake') {
  const ask = randomBytes(16).toString('hex'), at = Number(by.round.now());
  return { more: `&ask=${ask}&at=${at}`, headers: sendPlanAskHeaders(by.round, { kind: PLAN_ASK.FORFEIT_COMMIT, roundId, lateEntryId: entryId, body: forfeitCommitAskBody({ kind, ask, at }) }) };
}

/** A share ask's headers, over the list's bytes. */
export const shareAsk = (by, roundId, entryId, list) => sendPlanAskHeaders(by.round, { kind: PLAN_ASK.FORFEIT_SHARE, roundId, lateEntryId: entryId, body: list });

/** Seat `d`'s answer to a commit ask of seat `by`. */
export function askCommit(d, by, roundId, entryId, { kind = 'stake', fetcher = fetch } = {}) {
  const a = commitAsk(by, roundId, entryId, kind);
  return fetcher(`http://127.0.0.1:${d.port}/forfeit-commit?round=${toHex(roundId)}&entry=${toHex(entryId)}${kind === 'fee' ? '&lock=fee' : ''}${a.more}`, { method: 'POST', headers: a.headers });
}

/** Is this POST /settle-ack signed by one of `seats` over what its address asks: the round, a late entry, the txid, the federation, the fallback? */
export function ackAskStands(u, headers, seats) {
  const q = u.searchParams, late = q.get('entry');
  return checkSendPlanAsk(headers && headers[SEND_PLAN_ASK_HEADER], { kind: PLAN_ASK.SETTLE_ACK, roundId: fromHex(q.get('round')), lateEntryId: late ? fromHex(late) : null, seats,
    body: settleAckAskBody({ txid: q.get('txid'), federation: q.get('federation'), fallback: q.get('fallback') === '1' }) }).ok;
}
