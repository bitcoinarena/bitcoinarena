// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HOSTERS A SEAT SIGNED POCKET TICKETS FOR ARE PROBED (spec ruling #5239 R2, protocol 42). Since a pocket entry's hoster only needs a bond
// (owner 2026-12-17, #5227 point 1), it is often no node of the round's committee - and a seat's hosting look (server.js lookAtHosters) reads
// only the committee's nodes. So each pass a seat also looks at every hoster it holds an unexpired ticket for: the same check (the round's
// /play client against its manifest, the page files against the release), once per hoster per pass - for the round whose ticket runs longest -
// until the hoster's last ticket here expires. A pass looks at no more than `most` hosters.

/**
 * One pass. `round` the seat's Round (ownOpenPocketHosters, else ownOpenPocketTickets), `self` this seat's key (hex; never its own target),
 * `probe(hosterHex, roundHex)` the check (true when it answered). Every hoster with a running ticket here is in the list (grouped by hoster,
 * review of #5227 finding 7, kanban #5247); a pass looks at `most` of them, the next pass goes on where this one stopped, so each is looked at in
 * turn until its last ticket here expires. { hosters, answered }.
 */
const nextAt = new WeakMap();   // round -> where the next pass starts in its hoster list
export async function pocketProbePass({ round, nowMs, self, probe, most = 64 }) {
  const me = String(self).toLowerCase();
  let all;
  if (typeof round.ownOpenPocketHosters === 'function') all = round.ownOpenPocketHosters(nowMs).filter((x) => x.hoster !== me).map((x) => [x.hoster, x.round]);
  else {
    const seen = new Set(); all = [];
    for (const t of round.ownOpenPocketTickets(nowMs)) {   // the longest running first
      if (!(BigInt(t.issuedMs || 0n) > 0n)) continue;   // a row from before issue times backs no claim (kanban #5247)
      const h = Buffer.from(t.hoster).toString('hex');
      if (h === me || seen.has(h)) continue;
      seen.add(h); all.push([h, Buffer.from(t.round).toString('hex')]);
    }
  }
  const start = all.length ? (nextAt.get(round) || 0) % all.length : 0;
  const targets = [];
  for (let i = 0; i < Math.min(most, all.length); i++) targets.push(all[(start + i) % all.length]);
  if (typeof round === 'object' && round) nextAt.set(round, all.length ? (start + targets.length) % all.length : 0);
  let answered = 0;
  for (const [h, rid] of targets) {
    let ok = false; try { ok = (await probe(h, rid)) === true; } catch { ok = false; }
    if (ok) answered++;
  }
  return { hosters: targets.length, answered };
}
