// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HOSTERS A SEAT SIGNED POCKET TICKETS FOR ARE PROBED (spec ruling #5239 R2, protocol 42). Since a pocket entry's hoster only needs a bond
// (owner 2026-12-17, #5227 point 1), it is often no node of the round's committee - and a seat's hosting look (server.js lookAtHosters) reads
// only the committee's nodes. So each pass a seat also looks at every hoster it holds an unexpired ticket for: the same check (the round's
// /play client against its manifest, the page files against the release), once per hoster per pass - for the round whose ticket runs longest -
// until the hoster's last ticket here expires. A pass looks at no more than `most` hosters.

/**
 * One pass. `round` the seat's Round (ownOpenPocketTickets), `self` this seat's key (hex; never its own target), `probe(hosterHex, roundHex)`
 * the check (true when it answered). { hosters, answered }.
 */
export async function pocketProbePass({ round, nowMs, self, probe, most = 64 }) {
  const seen = new Set(), targets = [];
  for (const t of round.ownOpenPocketTickets(nowMs)) {   // the longest running first
    const h = Buffer.from(t.hoster).toString('hex');
    if (h === String(self).toLowerCase() || seen.has(h)) continue;
    seen.add(h); targets.push([h, Buffer.from(t.round).toString('hex')]);
    if (targets.length >= most) break;
  }
  let answered = 0;
  for (const [h, rid] of targets) {
    let ok = false; try { ok = (await probe(h, rid)) === true; } catch { ok = false; }
    if (ok) answered++;
  }
  return { hosters: targets.length, answered };
}
