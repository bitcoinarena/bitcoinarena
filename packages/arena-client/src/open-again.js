// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8110: a round that was already sent out is opened again WITHOUT the hand-over, always. With the hand-over in the address the game's shell takes it
// as a new visit and does not read its "run over" word (which the lobby cannot see: it lies at the hoster's origin), so a second run of the same entry may
// begin, and a second first mark for a carried entry forfeits the stake. index.html does not call this yet: whoever builds the way back into a round does.

const ROUND = /^[0-9a-f]{64}$/;
// an origin of this device (a devnet), as the page's own `near` test has it
const NEAR = /^(localhost|127\.0\.0\.1|\[::1\])$|\.localhost$/;

/** `<origin>/play/<round>`, with no fragment and no query. Throws on anything but an https origin (http for this device) and a 64 lower-case hex round. */
export function openAgainUrl(origin, round) {
  if (typeof round !== 'string' || !ROUND.test(round)) throw new Error('openAgainUrl: the round is not 64 lower-case hex');
  if (typeof origin !== 'string' || origin.includes('?') || origin.includes('#')) throw new Error('openAgainUrl: not an origin');
  const u = new URL(origin);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && NEAR.test(u.hostname))) throw new Error('openAgainUrl: the origin is not https');
  if (u.username || u.password || u.pathname !== '/') throw new Error('openAgainUrl: not an origin');
  return `${u.origin}/play/${round}`;
}
