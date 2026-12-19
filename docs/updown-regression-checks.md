# Up or Down: the regression list (kanban #5949)

Every fault seen on Bitcoin Up or Down since game version 31 (2026-12-15 to 12-19), one line each: the card, what the player saw, the
cause, where the fix lives, and ONE small check that repeats it without a 45-minute browser round. A new game version, a page, a login page
or a seat tree is a candidate for Up or Down only when every line below is green against it. The browser round (Chrome and WebKit, through
the real login page) stays the last proof, after this list - never the first check.

"Where" says what has to ship for the fix to reach a player:

- **seat** - seat code (arena-node, arena-protocol on the seats); reaches players with a seat roll.
- **page** - the lobby page and the client library (`arena-client.js`); reaches players with a page swap.
- **login page** - the wallet frame (`wallet.html`) and `verify.html`; reaches players with the login page's lists.
- **game** - the game's own package (manifest, plugin, hosted client with its frozen copy of the client library); needs a new game version.
- **test** - the play test runner or the test machine; nothing ships.

State of each check, measured 2026-12-19 on a test machine (Node 24.22.3, one file at a time, `timeout 180`, `--test-timeout=120000`)
against the 2.0 line with this change: **green**, **red**, or **missing**.

## The list

| # | Card | What the player saw | Cause | Where | The check | State |
|---|---|---|---|---|---|---|
| 1 | #5949 | Pocket mode (protocol 42): the round settled, the winner's balance never grew - the payout stayed in the federation | The wallet frame collects from the round's decoded contract (no `marketTerms`); `collectIntoPlayerWallet` opened the wallet through the stake's lock-span check and threw "stake_expiry_blocks 496 where §23.1 rules 144" on every ask | page + login page | `packages/arena-client/test/frame-collect-market-5949.test.js` (4 tests) | green (red 2 of 4 before the fix) |
| 2 | #5949 | the same, against a real federation | as 1 | page + login page | devnet, no browser: `packages/arena-node/tools/devnet-prove/collect-check.mjs collect` on a settled round with a test player's words | green with the fix (collected 100,980 msat in 42 s); the unfixed tree throws |
| 3 | #5845 | The winner read "No payout · No stake back" the moment the round was final; the money came minutes later (or, with 1, never) | The tab's own look runs on its session seed, which holds no key of a framed entry, and closed the round | page | `packages/arena-client/test/pocket-payout-shown-5845.test.js` (7 tests) | green |
| 4 | #5845 | the same, in the page's collect loop | two older tests of that loop had no `ARENA_FRAMED_LOOK` in their page stub and were red since #5845 | test | `page-round-claim-3790.test.js` (5), `page-collect-bounded-2785.test.js` (2) | green (red 4/5 and 1/2 before this change) |
| 5 | #5946 | An Up buy and a Down buy in the same window never matched, no winners | Not the matching rule: the quick order lives 60 s and had expired 3.2 s before the seats had verified its locks and put it in a batch | test (and 9) | `packages/arena-protocol/test/updown-fixed-orders-5949.test.js` U6, U7 (the round's two orders, to the millisecond) | green |
| 6 | #5946 | Do Up 50c and Down 50c match at all? | They do: Up p and Down q match when p + q >= 100c, alive in the same batch | seat (rule unchanged) | same file, U1 (50c + 50c: 50,490 msat cost + 510 msat fee each side) and U4 (50c + 49c: no match) | green |
| 7 | #5949 | "payout 100,980 msat each side" read like a split | A misreading of the log: the winner takes both stakes (2 x 50,490), the loser 0; fees 2 x 510 | - | same file, U2 (Up resolved, Down resolved, pool + fees = all money locked) and U3 (VOID: 51,000 msat back each) | green |
| 8 | #5946, #5843 | An order with no counterparty | It stands; its cancel or the window's end gives the whole stake and fee back | seat (rule unchanged) | same file, U5 | green |
| 9 | #5843 | Two crossing quick orders (60 s) both came back unfilled on the live network | No seat led a batch within the order's 60 s (batches 20-130 s apart under load); with slow lock checks the order can also expire before the book (5) | seat (lead a batch when the book crosses) **or** game (a longer order life) - not decided | none at unit level for the batch cadence; devnet script wanted: two quick orders by `tools/arena-order.mjs` with a 60 s expiry, pass = one batch names both within 15 s | **missing** |
| 10 | #5866 | "that market round names stake_expiry_blocks 2015, and its locks need only 875 blocks": no stake could be locked in the early rounds of a day grid | The lock-span cap was measured from the committee time, the grid names its last round's span | seat + page | `packages/arena-protocol/test/lock-expiry-series-5866.test.js` (2), `lock-expiry-series-4888.test.js` (2), `lock-expiry.test.js` (2) | green |
| 11 | #5535 (#5410) | An order placed again after a cancel was shown under the cancelled order and never reached the book | The order confirmation took any pick of the round, so a late first join answered the second order | page | `packages/arena-client/test/order-replace-after-cancel-5410.test.js` (1) | green |
| 12 | #5217 | WebKit: the second order after a cancel got the cancelled entry back | The same race, earlier form: an order asked while the tab's join of that round is still going | page | `order-race-5217.test.js` exists only on its fix branch (`fix-5217-order-race`); fix and test are not in the 2.0 line | **red** against the line (the branch's test, run on the line's page: the page lacks the fix) |
| 13 | #5222 | Paid orders confirmed, no signed result (every round VOID, attestors 0) | Seats did not attest the outcome of rounds from duplicate grids | seat | `packages/arena-node/test/dup-ask-742.test.js` (8), `price-feed-updown-5126.test.js` (4) | green (8 and 4) |
| 14 | #5223 | Rounds of a dead grid stayed listed and took paid orders that could never be seated | A round whose grid is dead was still `entryOpen` | seat | `packages/arena-node/test/dead-grid-closed-5223.test.js` (1) | green |
| 15 | #5155 | "Price to beat" missing for a whole window | Fewer than 5 seats had their own reading of the window's first moment | seat | `packages/arena-node/test/price-feed-window-start-5155.test.js` (3) | green |
| 16 | #5162, #5190 | A round attested but never settled (losers' locks not opened) | A lapsed order batch counted as pending for ever at the share door | seat | `packages/arena-node/test/lapsed-return-door-5190.test.js` (4), `lapsed-late-fill-4493.test.js` (1) | green |
| 17 | #5366 (#5174) | "No signed result in time" under load | Order batches certified by 4 of 7 seats only; book sync fell behind | seat | `packages/arena-node/test/book-sync-skip-5174.test.js` (2) | green |
| 18 | #5181 | The order stayed at "Placing your order" | POST /handout with an Arena lock threw 400 in the seat's lock check | seat | `packages/arena-node/test/handout-arena-lock-5181.test.js` (2) | green 2 of 2 in 5 runs; 1 run of 6 was red 1 of 2 ("this signer node refuses the round", 409 for 201) on a loaded machine - an unsteady test, to be made steady |
| 19 | #5827 | The hosted client read the book at a wrong origin (blocked by the page's policy, 252 errors in one run) | The lobby handed a committee member's endpoint with a path | page | `packages/arena-client/test/handoff-hosted-origins-5827.test.js` (5) | green |
| 20 | #5130 | WebKit: the tile opened an empty page for 240 s | No joinable round and no word about it | page | `packages/arena-client/test/hosted-empty-5130.test.js` (1) | green |
| 21 | #5126 | The stake was confirmed in a new tab; the confirmation hung | The hosted client asked in its own tab | page + game (v29 on) | `packages/arena-client/test/confirm-working-5126.test.js` (3), `confirm-cancel-sell-5126.test.js` (3), `page-updown-frame-css.test.js` (1) | green |
| 22 | #5854 | Rounds died at the seating close | One blind seat signed a seating with only itself | seat | `packages/arena-node/test/seating-blind-close-5854.test.js` (10) | green |
| 23 | #5866 (run 3), #5940 | One of the two test players had 0 sat, so the pair never formed | The welcome pools of the faucet were empty; no alert | operations | none in the repo (an alert, card #5940) | **missing** (not a code check) |
| 24 | #5946 (side) | The book showed a resting order past its expiry until the next batch | GET /book lists what stood at the last batch | seat | none | **missing** |
| 25 | #5949 | No "You won" line and no new balance in the lobby after the frame collected | Not measured yet in a browser with 1 and 3 in the page | page | one devnet browser round with the limit sheet (100 shares at 50c, expiry at the close, each side), after 2 is green on the same tree | **missing** (needs the browser) |
| 26 | every version | A game version's hosted client is known to the page before the seats offer it | - | page | `packages/arena-client/test/updown-every-version.test.js` (3) | green |

## The devnet steps, in order (no browser until the last)

1. Unit level, about a minute: the files of lines 1, 3-8, 10, 11, 13-22, 26.
2. A settled round on the devnet with fixed orders: both players use the limit sheet (100 shares at 50c, expiry "at the close"), so the
   pair matches in one batch whatever the load (line 5 is why a quick order is not used for a proof). Then, per player:
   `ROUND=<id> WORDS="<its 12 words>" INVITE=<file> node packages/arena-node/tools/devnet-prove/collect-check.mjs look` -
   the settlement (7 of 7 ACCEPTED, one qualifier payout of both stakes), the player's round key, and what the frame's look reads. `collect`
   redeems it as the frame does (line 2). The winner must read "payout owed", then "collected"; the loser "payout none".
3. Only then one browser round per engine for line 25.

## What a game version carries, and what it does not

Lines 1-4, 10-12, 19-21 and 25 are the page's and the login page's; lines 13-18, 22 and 24 are the seats'. None of them is in the game's
package: a new game version neither brings them nor is needed for them. The only line that can need the game's package is 9 (the quick
order's 60 s life), and only if it is decided to lengthen the order's life instead of making the seats lead a batch when the book crosses.
