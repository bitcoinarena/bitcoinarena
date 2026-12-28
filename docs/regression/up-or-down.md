# Bitcoin Up or Down: regression list (kanban #5994)

Every fault seen on Bitcoin Up or Down that has a card on the board, one line each: the card, what the player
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

An earlier Up or Down list (since game version 31) with measured green/red states is on the unmerged
fix branch of #5949 (`docs/updown-regression-checks.md`, PR #548). Its lines are folded in here; its
checks that exist only on that branch are marked MISSING on this line until the branch is merged.

Faults: 88. With a check: 52. MISSING: 36.

| Card | What the player saw | Cause | Fixed in | Check |
|---|---|---|---|---|
| #436 | The game could not be loaded after a reload | The served client hashed to a value the version's manifest did not name | f2c67cdd18 | **MISSING** |
| #438 | Buy Up did nothing: no order, no error, no progress | No order stages shown while placing | 9581829004, 85a0627724 | **MISSING** |
| #444 | Up or Down orders listed in Tick Tock's lobby; backup banner under the FPS meter | Lobby listed every game's picks | bfcfbad23c, 44e73863f7 | **MISSING** |
| #451 | My orders columns shifted with the side (Down wider than Up) | Side column width followed its text | 970c5a5168 | **MISSING** |
| #452 | After a reload open orders were gone and no closed orders showed | Orders kept only in local storage, not read back from the seats | 970c5a5168, 6455cff554 | `packages/arena-client/test/my-orders-from-seats.test.js` |
| #453 | History totals wrapped onto two lines on a phone | Long totals text | 82183cca95 | **MISSING** |
| #457 | Leaderboard empty ('Nobody is ahead') while players won | Board counted no market winners | 12c948ad45, fc041b40d3 | **MISSING** |
| #459 | Closed orders stayed 'waiting for the result' for 1-2 min after a load | Results read late after the orders were restored | 068dd25297 | **MISSING** |
| #464 | Old closed orders flashed as 'waiting for the result' (looked like other players' orders) | Restored orders shown before their results were read | ba3bcaa3ad, 2495170bd7 | **MISSING** |
| #472 | An order took 27 s before the deposit screen | Page asked every round seat before showing the deposit | b9d4c0514b, 11588c5acc | **MISSING** |
| #610 | The game slid a few pixels up after loading | The page hid the client's own back button after the first layout | 11d65d34f5 | **MISSING** |
| #614 | Order asked to swap federations and took 20 s | Order took a round of another federation than the money's | 7da122c45a, 8ed43931bb | `packages/arena-client/test/page-money-first.test.js` |
| #615 | Bet refused: the whole balance stayed 'merging', never spendable | Held notes never counted as spendable | 5d85e982a1, 7479ed1c40 | `packages/arena-client/test/page-combine-wallets.test.js` |
| #616 | Order refused after reload ('invite names another federation'; storage quota exceeded) | Old wallet databases filled the browser storage | 3b87872ec8, dd41b8b2fc | `packages/arena-client/test/tidy-storage.test.js` |
| #620 | A round was not settled; stakes stuck | A seat missed one order of a certified batch, so seats rebuilt different settlements | 6f26e6c6a5, d17f6f32da | `packages/arena-node/test/order-batch.test.js` |
| #625 | An order took 29 s on a phone | Committee compare waited for the slowest seat | a67820d119, afbae3e6e3 | `packages/arena-client/test/committee-refuse.test.js` |
| #685 | No open window while rounds were open | Seats did not announce the game version they loaded; a short-drawn day was not reposted | 2251c7ca53, f4f1a44803 | `packages/arena-node/test/advert-self-games.test.js`<br>`packages/arena-node/test/game-live.test.js` |
| #727 | No round of one version seated all day | Stopped test nodes stayed bonded and were drawn | 62d4d38622, 40bc5edf00 | `packages/arena-node/test/duty-guard.test.js`<br>`packages/arena-node/test/heartbeat-census.test.js` |
| #961 | Bot orders refused; the chance stayed at 50 % | Bots and new deposits stood in different federations | - (no commit on this line names the card) | **MISSING** |
| #1119 | A 15-min window was unplayable | An unreachable drawn node was never seated and no reserve took its place | 2c263db13e, bfe6a2f4e2 | `packages/arena-node/test/seating-agent.test.js`<br>`packages/arena-node/test/duty-poster.test.js` |
| #1132 | 'No window is open' for ~15 s, then the market appeared | Link kept an old version's id; page read that version first | 9bdcfbb5ae, 7b28e92d37 | `packages/arena-client/test/wf1489-q90-page-hosting-1.test.js` |
| #1133 | 25 s of 'Reading the open rounds' after the loading screen on a phone | Lobby read failed nodes first and did not prefer the opened game | b5ad668ff2, b51eb68bdd | `packages/arena-client/test/lobby-failed-node-last-1133.test.js`<br>`packages/arena-client/test/lobby-prefer-game-1133.test.js` |
| #2762 | Up or Down (and RPS) could not be loaded | Per-seat games cap 32 below the 41 listed versions | - (no commit on this line names the card) | `packages/arena-client/test/games-per-seat-064.test.js` |
| #2836 | Quote 'Buy Up 2c / To win 4,950 sats' with no asks; 50 % placeholder shown as a price | Quote took the last match, not the book | 3dc621664b | **MISSING** |
| #2902 | Past orders P/L wrong after sells | P/L from the pari-mutuel table, not the book's payout | d7819c2ed5 | `packages/arena-client/test/book-claim-2902.test.js` |
| #2903 | VOID and DISPUTED orders stayed 'pending' forever | Final state set only for an attested outcome | e94651e440 | `packages/arena-client/test/void-final-2903.test.js` |
| #2908 | The '-' stepper collapsed 101 / 1,001 sats to 1 sat | Stepper took the step of v-1 | b6744d1159 | **MISSING** |
| #2919 | Orders stuck: no market rounds listed or settled | Market rounds missing from the current round list (see card) | 27d57b594a | **MISSING** |
| #2922 | One unverifiable seat blocked the result | Page checked only the first seat's outcome answer | - (no commit on this line names the card) | **MISSING** |
| #2929 | Quotes ignored the ask depth; sell quote had no no-buyer guard; stake above the balance accepted | Client kept only the best ask price | 8fcd1e15c6 | **MISSING** |
| #3009 | An unmatched order settled at +-0 but its stake never came back | Unfilled stake not collected | 2e957d0e51, 04bb787531 | `packages/arena-client/test/unfilled-collect-3009.test.js` |
| #3074 | An unmatched order showed 'waiting for the result' | Client did not know the 'refund in transit' state | 04bb787531 | **MISSING** |
| #3075 | Round shown as tradeable before the seats had it ready; order refused 'not open yet' | Client enabled Buy from the listing alone | c9e6802f37, 927613ecae | `packages/arena-node/test/hosted-updown-client-v35.test.js` (Buy is off until the seats are ready), `packages/arena-client/test/order-race-5217.test.js` (the refusal's words) |
| #3079 | 'The window starts in X' while the window ran | Join stage text mapped to the round start (= entry close) | 927613ecae | **MISSING** |
| #3080 | Cancelled and expired orders read back as open with a cancel button | Cancel kept only in session storage; seats' cancel not read | 927613ecae, c8363d0d4f | `packages/arena-node/test/cancel-read-3080.test.js` |
| #3233 | Toolbar balance not updated after a stake | Header not refreshed after the order lock | 41e368759f | `packages/arena-client/test/balance-after-stake-3233.test.js` |
| #3276 | Cancel refused; the order showed three states; refund never paid | Cancel stored before the order landed in the same batch; page state not reconciled | 2ca01efaa3 | `packages/arena-client/test/order-cancel-kept-3276.test.js` |
| #3549 | Unmatched, fully refunded order shown as 'Down won -99 sats' | Past orders treated an empty book as a loss | 8746aa89cc, 75c5b84974 | `packages/arena-client/test/unmatched-order-3549.test.js` |
| #3562 | No playable round for a window; faucet and Deposit stuck | Seats down after an outage; season reads not indexed | 759443f453 | `packages/arena-node/test/season-read-index-3562.test.js` |
| #3601 | Order showed 'placing...', then vanished with no error | A refused or dropped order was removed from the list | acefd462ba, de41687a22 | `packages/arena-client/test/order-not-placed-kept-4036.test.js` |
| #3611 | 'Price to beat' showed the previous window's value for ~1 min | Value replaced only once a new reading arrived | open | **MISSING** |
| #3614 | A double tap on Buy made two orders | No in-flight guard in the client | - (no commit on this line names the card) | `packages/arena-node/test/hosted-updown-client-v35.test.js`, `packages/arena-client/test/order-waits-for-seats-6891.test.js` (the page's own join) |
| #3666 | A refunded order stayed 'pending' for days | Past orders did not read the refund state | 35a47e5723, c1526becdd | `packages/arena-node/test/hosted-updown-past-3666.test.js` |
| #3667 | Result line showed two amounts for one refund | Stake and wallet credit printed separately | fc041b40d3 | `packages/arena-client/test/page-result-refund-3667.test.js` |
| #3668 | Past orders hid orders of a round on the previous version after a page switch | Filter by the shown game id | d6b730d05f | `packages/arena-client/test/page-market-orders-3668.test.js` |
| #3669 | Paid joins refused (census mismatch) | Posted census counted a bond template the client refuses | 95ace187f7, 35e56ce845 | `packages/arena-node/test/census-v1-rule-from-3669.test.js` |
| #3674 | No open window for 10+ hours; 'Next round in 1 h' never counted down | Page read only the newest version while the day was posted at an older one | 6e78b03bc9, e3d92f087b | `packages/arena-client/test/updown-every-version.test.js` |
| #3702 | Leaderboard windows answered by different nodes contradicted each other | Season digests differed per seat (versions, stale pages) | 22c5c3ae42, 8cc0fb2b60 | `packages/arena-node/test/season-many-versions-3702.test.js`<br>`packages/arena-node/test/season-page-again-3702.test.js` |
| #3709 | Buy showed a disabled 'Opening...' with no reason while the window counted down | Window not ready at the seats; no text | open | **MISSING** |
| #3710 | An order past its expiry still showed as open; Cancel vanished | Expiry not shown or applied in the client | open | **MISSING** |
| #3721 | Summary said 'net -0 sats' for +49 / -50 | Won, lost and net floored separately from msat | open | **MISSING** |
| #3778 | 'Order submitted ... placing' toast never hid after a refusal | Toast not cleared on refusal | 5f2c15386f, c0da179b07 | `packages/arena-client/test/wf1489-3778-order-toast.test.js` |
| #3783 | Refund row said +1,940 sat, balance never grew | Refund row shown before the refund landed | ee1bcd0f63, c0da179b07 | `packages/arena-client/test/refund-lands-3783.test.js` |
| #3787 | 'Price to beat' showed '...' for ~1 min mid-window | Last known value not kept | open | **MISSING** |
| #3791 | Explorer showed 'stake back' but the wallet had no refund row | Wallet history missed seat-side refunds | 24066ca3de | `packages/arena-client/test/rescan-owed-scan-3791.test.js`<br>`packages/arena-node/test/settled-refund-3791.test.js` |
| #3792 | Limit buy of 10 shares at 60c showed 11 shares; decimals accepted | Shares derived from sats paid; no integer check | open | **MISSING** |
| #3793 | Join tooltip cut mid-word; other text faults (variants) | Text and tile faults (see card) | 7479ed1c40, ef9349e115 | `packages/arena-client/test/retired-3992/opr-tile-plural-3793.test.js`<br>`packages/arena-node/test/feedback-earlier-cut-3793.test.js` |
| #3898 | Devnet: no paid round could be opened | Devnet tool threw for the market game; no attestors | 79269bb454, 5db92191c8 | `packages/arena-node/test/market-bot-order-3898.test.js` |
| #4014 | Buy ~3 s before close placed in the next window | joinAfterMove retargeted to the next round of the same game | 48a51bbe83 | `packages/arena-client/test/page-join-after-move-market-4014.test.js` |
| #4036 | A failed order vanished after a reload while its sats were still on their way | Not-placed orders dropped from the lists | 00b0f646ee | `packages/arena-client/test/order-not-placed-kept-4036.test.js` |
| #4901 | Every tip refused 'no market with a known fee' | Confirm frame reported ready before its game list loaded | b7a0c0a8c6, e2e8f9e7a1 | `packages/arena-client/test/census-retry-4901.test.js`<br>`packages/arena-client/test/confirm-waits-games-4901.test.js` |
| #5126 | The stake was confirmed in a new tab; the confirmation hung | Hosted client asked in its own tab | 32041a324e, aac3234c21 | `packages/arena-client/test/confirm-working-5126.test.js`<br>`packages/arena-client/test/confirm-cancel-sell-5126.test.js` |
| #5130 | WebKit: the tile opened an empty page for 240 s | No joinable round and no word about it | af967c8a9f | `packages/arena-client/test/hosted-empty-5130.test.js` |
| #5155 | 'Price to beat' missing for a whole window | Fewer than 5 seats had their own reading of the window's first moment | c2a1db9be2 | `packages/arena-node/test/price-feed-window-start-5155.test.js` |
| #5162 | A round attested but never settled | A lapsed order batch counted as pending for ever at the share door | 89b3d3e193 | `packages/arena-node/test/lapsed-late-fill-4493.test.js` |
| #5163 | No result: attestors 0 while seats ran at 70-90 % CPU | Seat CPU spent in stall ticks and presence reads | 4677ba6d1f | `packages/arena-node/test/perf-5166-stall-quiet.test.js`<br>`packages/arena-node/test/presence-close-index-5165.test.js` |
| #5174 | 'No signed result in time' under load | Order batches certified by 4 of 7 seats only; book sync fell behind | 5e70d6315a | `packages/arena-node/test/book-sync-skip-5174.test.js` |
| #5181 | Order stayed at 'Placing your order' | POST /handout with an Arena lock threw 400 in the seat's lock check | 750d0049b1 | `packages/arena-node/test/handout-arena-lock-5181.test.js` |
| #5190 | Amounts stuck as 'waiting' in the wallet | Lapsed batch blocked the return door | - | **MISSING** on this line (lapsed-return-door-5190 is not on the 2.0 line) |
| #5217 | WebKit: the second order after a cancel got the cancelled entry back | Order asked while the tab's join of that round was still going | fix branch only | **MISSING** on this line (order-race-5217 only on its fix branch; fix not in the 2.0 line) |
| #5222 | Paid orders confirmed, no signed result (attestors 0) | Seats did not attest the outcome of rounds from duplicate grids | open | `packages/arena-node/test/dup-ask-742.test.js`<br>`packages/arena-node/test/price-feed-updown-5126.test.js` |
| #5223 | Rounds of a dead grid took paid orders that could never be seated | A round of a dead grid stayed entryOpen | open | **MISSING** on this line (dead-grid-closed-5223 not on the 2.0 line) |
| #5366 | Daily play test: no paid card / no signed result | Settlement refused on every seat after the attestation (see card) | open | `packages/arena-node/test/book-sync-skip-5174.test.js` |
| #5535 | An order placed again after a cancel was shown under the cancelled order and never reached the book | Order confirmation took any pick of the round | ca7effa126 | `packages/arena-client/test/order-replace-after-cancel-5410.test.js` |
| #5827 | Hosted client read the book at a wrong origin (CSP-blocked) | Lobby handed a member endpoint with a path | 6762c32364 | `packages/arena-client/test/handoff-hosted-origins-5827.test.js` |
| #5843 | Two crossing quick orders both came back unfilled | No seat led a batch within the order's 60 s | open | **MISSING** (devnet step wanted: two crossing 60 s orders, one batch names both within 15 s) |
| #5845 | Winner read 'No payout' the moment the round was final; the money came minutes later | The tab's own look ran on its session seed, which holds no key of a framed entry | open | **MISSING** on this line (pocket-payout-shown-5845 on unmerged fix branch) |
| #5854 | Rounds died at the seating close | One blind seat signed a seating with only itself | open | **MISSING** on this line (seating-blind-close-5854 not on the 2.0 line) |
| #5866 | 'No stake could be locked' in the early rounds of a day grid; no signed result | Lock-span cap measured from the committee time; the grid names its last round's span | 0ff0765641, 516202bd15 | `packages/arena-protocol/test/lock-expiry-series-5866.test.js` |
| #5946 | An Up buy and a Down buy in one window never matched | The quick order had expired before its locks were verified and batched (test timing) | test timing (no code fault) | **MISSING** on this line (updown-fixed-orders-5949 on unmerged fix branch) |
| #5949 | Pocket mode: winner's balance never grew after settlement | Wallet frame opened the wallet through the stake's lock-span check on a collect | open | **MISSING** on this line (frame-collect-market-5949 and devnet collect-check on unmerged fix branch) |
| #5951 | Every round VOID for hours | The one price venue was down; no second venue | open | **MISSING** (needs a second price venue) |
| #5958 | A round got no attestation at all and went VOID | Open (see card) | open | **MISSING** (open) |
| #5967 | Order refused 'that round is no longer open' 12 min before the close | Confirm with no lobby row was final; no retry | 516202bd15, 3c8f5a4ddf | `packages/arena-client/test/confirm-no-row-retry-5967.test.js` |
| #5973 | New players got no welcome sats; the play test could not start | Faucet refill invoices failed INCORRECT_PAYMENT_DETAILS | open | **MISSING** (operations: faucet pool alert, card #5940) |
| #5977 | No order placed: wallet open and welcome merge took 180 s | Welcome federation slow to open; move into the round's federation | open | **MISSING** (open) |
| #5978 | 'Not spendable yet' was final; no second join once the money was in | Merge refusal ended the order instead of retrying | 455e9b6ea7 | `packages/arena-client/test/order-merge-retry-5978.test.js` |
| #5979 | The wait said 'not asked' while its join ran; entry then seated with money locked | confirmJoin gave up without the own-entry check for orders | abf853f795 | `packages/arena-client/test/order-join-past-wait-5979.test.js` |
