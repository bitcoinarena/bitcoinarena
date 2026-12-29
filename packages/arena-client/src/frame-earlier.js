// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ROUNDS A PLAYER ENTERED IN ANOTHER BROWSER (kanban #6892, pocket mode). The wallet frame collects by its own rows (frame-dues.js), and those live in the browser that paid: a player
// whose device was lost never got its winnings or stakes. His seed is enough to find them: the seats list the keys of every settled and every called-off round of seven days
// (findOwedRounds), so the frame looks there for its own and adds a row for each; the pass of each minute collects them.
// - at most every EARLIER_AGAIN_MS, and not for a wallet made here a moment ago;
// - WHILE NOTHING ELSE GOES ON: the scan makes thousands of keys, 3 to 5 s of a page's thread. It goes on in slices of a few ms, and only until EARLIER_ALLOW_MS after the lobby last asked
//   (`ask`) - which it does while no game runs and nothing is tapped;
// - what one seat makes up is no round: `least` of them must list it, and EARLIER_ROWS found rows stand at once at most.
export const EARLIER_AGAIN_MS = 6 * 3_600_000, EARLIER_ALLOW_MS = 2500, EARLIER_BACK_MS = 7 * 86_400_000, EARLIER_ROWS = 40, EARLIER_GAP_MS = 25;
/** A look that too few nodes answered, or that found a round whose contract could not be read, is no look: again after this long, twice as long each time, at most EARLIER_AGAIN_MS. */
export const EARLIER_RETRY_MS = 5 * 60_000;
/** A wallet leaves a federation only on a look not older than this (kanban #7202): one hours old knows nothing of a round that ended since. */
export const EARLIER_LEAVE_MS = 10 * 60_000;
const LOOKED_KEEP_MS = 9 * 86_400_000, LOOKED_MOST = 2000;

/** More than a third of a round's seven seats, or of the nodes known when they are fewer: one more than may be wrong together. */
export const leastSeats = (nodes) => Math.floor(Math.min(Number(nodes) || 0, 7) / 3) + 1;

/**
 * `find({ known, least, most, sinceMs, pause })` -> the rounds [{ roundIdHex, order, round }]; `ours(round)` this wallet's network and federation; `keep(found)` its row written; `rows()` the rows
 * [{ rid, order, found }]; `lock(name, f)` the lock every tab shares; `went()` rows were added.
 */
export function frameEarlier({ storage, player, nodes, find, ours, keep, rows, lock = (n, f) => f(), went = () => {}, now = () => Date.now(), sleep = (ms) => new Promise((ok) => setTimeout(ok, ms)) }) {
  const KEY = `arena.wallet.earlier.${player}`;
  const read = () => { let r = null; try { r = JSON.parse(storage.getItem(KEY)); } catch { r = null; } return { atMs: Number(r && r.atMs) || 0, looked: r && r.looked && typeof r.looked === 'object' ? r.looked : {} }; };
  const write = (r) => { const keep9 = Object.entries(r.looked).filter(([, ms]) => now() - ms < LOOKED_KEEP_MS).slice(-LOOKED_MOST); try { storage.setItem(KEY, JSON.stringify({ atMs: r.atMs, looked: Object.fromEntries(keep9) })); return true; } catch { return false; } };
  let leaving = false;   // the wallet would go on to another federation: the next look is due sooner
  const age = () => Math.abs(now() - read().atMs), due = () => !(age() < (leaving ? EARLIER_LEAVE_MS : EARLIER_AGAIN_MS));
  const id = (rid, order) => `${rid}:${Number(order) || 0}`;
  let run = null, allowed = 0, fails = 0, failedMs = 0;
  const failed = () => { fails += 1; failedMs = now(); }, retryMs = () => Math.min(EARLIER_AGAIN_MS, EARLIER_RETRY_MS * 2 ** (fails - 1));
  const news = new Map();   // what was found and is on its way: id -> { round, order, state: 'coming' | 'waiting', msat, back }
  const pause = async () => { do { await sleep(now() > allowed ? 200 : EARLIER_GAP_MS); } while (now() > allowed); };
  const scan = () => lock(`arena-wallet-earlier-${player}`, async () => {
    if (!due()) return;   // another tab did
    let whole = false;
    const had = rows(), room = EARLIER_ROWS - had.filter((r) => r.found).length;
    if (room > 0) {
      const got = await find({ known: [...had.map((r) => id(r.rid, r.order)), ...Object.keys(read().looked)], least: leastSeats(nodes), most: room, sinceMs: now() - EARLIER_BACK_MS, pause, report: (r) => { whole = r.answered * 3 >= nodes * 2 && !r.missed; } });
      let n = 0; for (const f of got) if (ours(f.round)) { if (keep(f)) n++; else whole = false; }   // one there was no room for is looked for again
      if (n) went();
    }
    if (whole) { fails = 0; leaving = false; write({ ...read(), atMs: now() }); } else failed();
  });
  return {
    /** A wallet made here a moment ago has no earlier round. */
    fresh() { if (!read().atMs) write({ ...read(), atMs: now() }); },
    /** Whether a look over the seats' lists was answered, not long ago: until then nobody knows that no round of his is open in this federation. */
    answered: () => !run && !due(),
    /** The same of a look made just now, for a wallet about to leave; an older one makes the next `ask` look again. */
    answeredNow() { if (run) return false; if (age() < EARLIER_LEAVE_MS) return true; leaving = true; return false; },
    /** The lobby is idle: the scan may go on for EARLIER_ALLOW_MS (`always`: the wallet's own page). -> { done, found }. */
    ask({ always = false } = {}) {
      allowed = always ? Infinity : now() + EARLIER_ALLOW_MS;
      if (!run && due() && (!fails || now() - failedMs >= retryMs())) run = Promise.resolve().then(scan).catch(failed).finally(() => { run = null; });
      return { done: !run, found: [...news.values()] };
    },
    /** What a look at a found row said (`got` the collect's answer). True when the row is over: nothing of the round is owed or waiting any more - never while a stake is still in its lock,
     *  whoever had the payout. */
    looked(rid, order, got) {
      const k = id(rid, order), sum = got.paid ? ['payoutMsat', 'stakeMsat', 'refundMsat'].reduce((t, x) => t + BigInt(got.paid[x] || 0), 0n) : 0n;
      if (!got.collected && (got.final || (got.elsewhere && !got.stakeOpen))) {
        const was = news.get(k); if (was && was.state === 'waiting') news.delete(k);
        write({ ...read(), looked: { ...read().looked, [k]: now() } });
        return true;
      }
      if (got.collected || sum > 0n) news.set(k, { round: rid, order, state: 'coming', msat: String(sum > 0n ? sum : got.creditedMsat || 0n), back: null });
      else if (got.back) news.set(k, { round: rid, order, state: 'waiting', msat: got.back.msat, back: got.back });
      return false;
    },
  };
}
