# Orange Pill Run: regression list (kanban #5994)

Every fault seen on Orange Pill Run that has a card on the board, one line each: the card, what the player
(or the play test, a devnet proof or a seat) saw, the cause, the commit on the 2.0 line that names the
card, and ONE small repeatable check. Rule: CLAUDE.md, "A game version is tested bug by bug" - before a
version of this game is built, every check below is green against the candidate source, and every
MISSING line gets its own check first.

- "Fixed in" lists at most two commits of the 2.0 line (base `abf853f795`) whose message names the card.
  "open" means the card is not done; "- (no commit on this line names the card)" means the fix landed
  elsewhere (the game's own app package, the 1.9 line, operations) or under another card.
- "Check" is a test file in this repo that names the card (in its file name or a comment), or that the
  fix commit added. Checks were mapped, not run: green or red is measured when the list is run against a
  candidate (one file at a time, `timeout 180`, `--test-timeout=120000`, on the test machine).
- **MISSING** means no repeatable check was found in this repo; the note says why when known.

Faults: 31. With a check: 24. MISSING: 7.

| Card | What the player saw | Cause | Fixed in | Check |
|---|---|---|---|---|
| #3266 | A carried pot could be paid twice | Next round took the carry while the old waiting list was rebuilt | - (no commit on this line names the card) | `packages/orange-pill-run/test/retired-3927/server-carry-3266.test.js` |
| #3270 | On a phone the play field was cut: runner and ground not in view | Canvas sized only on a window resize | - (no commit on this line names the card) | **MISSING** |
| #3275 | Death right after a respawn (enemy or gap ahead) | Checkpoints placed without a safe-spot rule | - (no commit on this line names the card) | `packages/orange-pill-run/test/checkpoints-3275.test.js` |
| #3329 | Round loaded and joined slowly (5+ s) | Service reached through a slow tunnel path | - (no commit on this line names the card) | **MISSING** (operations: service route) |
| #3331 | X check refused an X account linked to a feedback key | Game stored X links in the bounty book | - (no commit on this line names the card) | `packages/orange-pill-run/test/retired-3927/server-x-own-3331.test.js` |
| #3335 | Game stuttered on a 120 Hz display | Fixed 60 steps/s loop drew the last whole step | d71b913cc0 | `packages/orange-pill-run/test/frameloop-3335.test.js`<br>`packages/orange-pill-run/test/inplay-3335.test.js` |
| #3381 | A stranger's X shown as linked on a player's key | Placement fell back to the bounty book | - (no commit on this line names the card) | `packages/orange-pill-run/test/retired-3927/x-game-only-3381.test.js` |
| #3387 | Several seconds wait for the result after the finish | Result sent only after the run-out | - (no commit on this line names the card) | `packages/orange-pill-run/test/runout-resend-3387.test.js` |
| #3530 | Board replays said 'wrong game version' | Replays checked against the newest version, not the level's | - (no commit on this line names the card) | **MISSING** |
| #3532 | The house X account could be saved as a player X | No house-handle refusal | - (no commit on this line names the card) | **MISSING** on this line (the house-handle test was on the retired 1.9 service) |
| #3533 | Admin Replay link did nothing | Game did not read #replay= on load | - (no commit on this line names the card) | `packages/orange-pill-run/test/admin-replay-3533.test.js` |
| #3550 | Rules said x1.5 for any no-hit run; only finished runs got it | Rules text | - (no commit on this line names the card) | `packages/orange-pill-run/test/client-screens.test.js` |
| #3563 | Lobby card said 'the best three share the pot' | Old tile text | - (no commit on this line names the card) | `packages/arena-client/test/retired-3992/page-opr-tile-text-3563.test.js` |
| #3701 | Round stuck 'being prepared': level not posted | Posting wallet not loaded after a restart | - (no commit on this line names the card) | **MISSING** (operations: wallet auto-load) |
| #3718 | On desktop normal clicks never cleared the first candle | Jump height tied to hold time | - (no commit on this line names the card) | `packages/orange-pill-run/test/jump-tap-3718.test.js` |
| #4013 | A link naming an unknown game waited, then dropped to the games screen with no word | No unknown-game message | f628d652b2, ef9349e115 | `packages/arena-client/test/unknown-game-link-4013.test.js` |
| #4031 | Devnet: no day was played ('nobody has funded') | Seats refused a free day-round series | 88fa60944f, c3921b6d89 | `packages/arena-node/test/free-series-4031.test.js` |
| #4045 | Lobby node counts swung between reads; no OPR node count | Tile counted only seats answering before the cut | e2c6aa0c09, 1ce1d619d7 | `packages/arena-client/test/lobby-steady-hosts-4045.test.js` |
| #4059 | Devnet: every entry refused | Invoices accepted only with the testnet prefix | da3c2dd53f | `packages/orange-pill-run/test/invoices-network-4059.test.js` |
| #4060 | Paid at 35-60 s, run marked 'entry not paid' | Invoice lived 60 s, payment counted only within 30 s | b491e1c3ef, 6120eaa255 | `packages/orange-pill-run/test/invoice-expiry-4060.test.js` (the invoice door). 2.0 is free only (#4061, ruling 13778 a), so the three paid-run cases have no path here and are retired: `packages/orange-pill-run/test/retired-4061/invoice-expiry-paid-4060.test.js` |
| #4061 | Paid entries went into a pot never paid out | Prize removed but paid rounds still accepted | 5f8dafdfcd, cb8f8312ef | `packages/orange-pill-run/test/free-only-4061.test.js` |
| #4898 | No rounds listed; other seats did not see the day posting | Day posting not reposted/seen; day entry level | 12af29f6bf, b14b355edb | `packages/arena-client/test/day-entry-level-4898.test.js` |
| #4911 | Day round could not be read by its client | Round at protocol 41, pinned client spoke up to 40 | 66be4ac7ed, 6569fdba46 | `packages/arena-node/test/day-round-late-4911.test.js`<br>`packages/arena-node/test/duty-day-late-4911.test.js` |
| #4912 | Same: rounds above the client's version | openGrid raised to the version in force ignoring the pin | 6f8f405283, c78e38602c | `packages/arena-node/test/duty-day-late-4911.test.js`<br>`packages/arena-node/test/client-reads-5110.test.js` |
| #5121 | Result modal nobody understood; tile did not go into the game; too slow | Lobby result text and flow | 4670f1a6a9, 21e3af91f8 | `packages/arena-client/test/back-no-modal-5121.test.js`<br>`packages/arena-client/test/day-board-read-5121.test.js` |
| #5144 | Day round got no level seed | levelSeed hit the per-tick allocation cap | see #5381 | `packages/arena-node/test/level-seed-budget-5381.test.js` |
| #5218 | Entry opened the round at a private address | Client used the census address of a member | open | **MISSING** (open) |
| #5381 | One of two day rounds never got a level | levelSeed exceeded the sandbox limit on every seat | ebf681a8bc, 94b6f68a47 | `packages/arena-client/test/hosted-no-day-skip-5381.test.js`<br>`packages/arena-node/test/day-level-refused-5381.test.js` |
| #5528 | 'Only 4 of the round's nodes name the same level' - players waited | Client needed 5 equal answers in one pass | 0273ababf1 | `packages/orange-pill-run/test/level-passes-5528.test.js` |
| #5529 | A seat outside the committee answered 'the day round is VOID' | Wrong refusal text | open | **MISSING** (open) |
| #5539 | Every entry retry refused 'entry joins at tick X, the round clock is at Y' | Client kept a stale join tick | c1df3f658c, 4c7c4fb9be | `packages/arena-client/test/day-join-fresh-5539.test.js` |
