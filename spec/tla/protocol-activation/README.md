# Protocol activation: adverts, a grid's census, its posting, the tile, and the player's money

Kanban #5969, #6050 step 4 (faults #6043, #6048, #6052). Mirrors commit `3f59030eb`. `node/` = `packages/arena-node/src/`,
`client/` = `packages/arena-client/src/`, `protocol/` = `packages/arena-protocol/src/`.

## Action and definition to code

| In the model | Code | What is mirrored |
|---|---|---|
| `Census`, `Speaks`, `Hosts` | `protocol/census.js:1951`; `protocol/client-committee.js:297` | a node's newest advert at or below the census height decides; it is in a protocol's census only if that advert names the protocol |
| `Listed` | `protocol/game-listing.js:25` | enough nodes and 34 % of the census's bonded capital name the version |
| `Post`: census height | `node/duty-day.js:241` | tip - 6 at posting |
| `Post`: version | `node/duty-day.js:190`; `node/duty-guard.js:131`; `node/duty-poster.js:624, 924` | the newest version listed in the census read with the HELD template's protocol |
| `Post`: protocol | `node/duty-poster.js:220, 658` | the highest protocol whose census draws the committee and whose nodes hold 80 % of the capital; the listing is not asked again |
| `Push` | `node/duty-day.js:550`; `node/grid-build.js:126`; `node/server.js:10797, 10828`; `node/main.js:753` | a paid line is funded by its operator, a free one only by its publication inside the round's view; the view is extended by an ask after the beacon is deep, and that ask still gets the old view |
| `Dead` | `node/duty-guard.js:375` | the beacon came while the posting was unconfirmed |
| `Tile` | `client/games.js:203, 217` | the newest version with live rounds, listed or not |
| `PageH`, `PageP`, `Known` | `client/committee.js:937`; `protocol/known-game.js:63` | the page judges every version by the one newest census it checked |
| `Verified`, `NewMoney`, `Bases` | `protocol/federation-record.js:304`; `client/federations.js:304`; `node/federation-records.js:587`; `src/arena-ui/index.html:4970` | a record needs its threshold of guardians in the census it is read against; seats read it on the newest height, whatever that round's protocol |
| `JoinStep` | `index.html:5673` then `:5863`; `client/join.js:1648` | e-cash is moved into the round's federation, then `stakeFor` asks whether the game may take a stake |

`Prepare` mirrors `ARENA_PREPARE_FUNDS` (`index.html:7895` at `f8ddff3c7d`); `PrepareRule = "offered"` and
`TileRule = "listed"` are the v15 page (`client/handoff.js:853`, `index.html:10792`), `PostRule = "written"` is an upgrade grid of
the seats at `b6ac4a2a07` (`node/duty-guard.js:151`, `node/duty-poster.js:735`). A day's own grid is posted even when unlisted.

## V15Roll: the roll over 14 seats

`V15Roll.tla` is a model of its own: two seats at a time get v15, each advert is mined later, the day grid goes out by itself,
the upgrade grids for both days when they may. Run it with `runroll.sh`.

| In the model | Code |
|---|---|
| `Listed`, `Total` | `protocol/game-listing.js:25`: 7 nodes and 34 %. Bonds measured in a census of 12-21: seven large (12 to 15 % each, 92.7 % together), seven small (1.04 % each); here 12 to 1 |
| an advert adds a version, v14 stays named | `tools/testnet4-advert-update.mjs` `appsWith` |
| `Pool`, `DrawMost`, `Need` | `protocol/census.js:197`, `protocol/sortition.js:77`, `protocol/seating.js`: one draw for both roles, only nodes that name the version, 9 drawn, 5 sign |
| `Up22`, `Up23`, `Guard` | `node/duty-day.js` `publish` with `upgradeIds`; `node/duty-guard.js:151` |
| `Day` | `node/duty-day.js`: the newest listed version at tip - 6 |
| `Seen`, `Offers`, `Settled` | `client/committee.js:937`; `client/handoff.js:853`; `index.html:13267` |

Depth, opening lag and the hour of the day are scaled: only the order of events counts.

## Constants

| Constant | Code | Here |
|---|---|---|
| `ListMin` | 7 nodes | 3 of 6 seats |
| `DrawMin` | the network's census minimum | 2 |
| `FedNeed` | 5 of 7 guardians | 2 of 3 |
| `Depth` | 6 blocks | 2 |
| `BeaconLead`, `BeaconDepth` | set by the posting's lead; 6 blocks | 3, 2 |
| `BondL`, `BondM` | not in the code: chosen so that L holds the 80 % protocol 42 asks for, as it must have for the 12-21 grid | 5, 1 |

`PostRule`, `TileRule`, `JoinRule` and `FedRule` switch one rule each between the code as it is (`"template"`, `"newest"`,
`"money"`, `"any"`) and a rule the properties hold with (`"written"`, `"listed"`, `"check"`, `"paying"`).

## Assumptions

- The held template of the day is of protocol 41 (`Census(h, 1)` in `Takes`), and the M seats name version 2 in the adverts they had.
- Federation B has the lower load, so it is picked whenever it is verified; the rounds name federation A.
- Every seat's own software hosts both versions; only the adverts differ. The seats take a pushed line together.
- The page has checked the census of every open grid. An older grid of version 1 stays open all day.
- One new grid, one player, no reorg.

## Bounds

6 seats, one advert update per seat, 10 or 12 blocks. Not covered: absent nodes left out of a census, a second repost, seats
that disagree on the chain, a version that seats stop hosting while its rounds are open.

## Run

As `../nextblock-round/README.md`.

## Results

| Scenario | Result | States | Distinct | Time | Meaning |
|---|---|---|---|---|---|
| `F1_guardians_without_42_6048` | violates `P4_NewMoneyVerified` | 1656 | 1084 | 2 s | #6048: new money goes to a federation that the 42 round's census cannot verify |
| `F2_guardians_name_42_first` | holds | 2920 | 1714 | 1 s | the guardians name 42 before the census height |
| `F3_status_on_paying_census` | holds | 27297 | 16317 | 2 s | the status read on the paying round's census |
| `G1_confirmed_after_census_6043` | violates `P5_TakenWhenPushed` | 30 | 25 | 1 s | #6043: the free line is refused at the push after the confirmation |
| `G2_free_line_taken_late` | holds | 252658 | 147142 | 3 s | it is taken once the beacon is deep, by the second push at the latest |
| `H1_P1_as_the_code_is` | violates `P1_ListedInOwnCensus` | 2 | 2 | 1 s | P1: listed at 41, written at 42, unlisted there |
| `H2_P2_as_the_code_is` | violates `P2_TilePlayable` | 5193 | 3556 | 2 s | P2: the tile offers the unlisted version over the listed one |
| `H3_P3_as_the_code_is` | violates `P3_NoMoneyBeforeRefusal` | 27825 | 18269 | 1 s | P3: the money moves, then the refusal (#6052) |
| `H4_post_only_if_listed` | holds | 705377 | 414740 | 17 s | P1, P2, P3 with the posting rule alone |
| `H5_tile_newest_listed` | holds | 708833 | 417044 | 23 s | P2, P3 with the tile rule alone |
| `H6_both_fixes` | holds | 705377 | 414740 | 29 s | P1, P2, P3 with both |
| `H7_check_before_money` | holds | 710369 | 418580 | 6 s | P3 with the check first |
| `K1_ahead_as_before` | violates `P3b_NothingAheadForRefused` | 941616 | 521364 | 9 s | money moved ahead for a round the page refuses (#6052, before the fix) |
| `K2_v15_page` | holds | 1341386 | 738338 | 52 s | the v15 page with the day's own grid: P2, P3, P3b |
| `K3_v15_page_upgrade_grid` | holds | 1338698 | 736034 | 62 s | the v15 page with a checked upgrade grid: P1, P2, P3, P3b |
| `W1_witness` | violates `Witness` | 143139 | 85448 | 3 s | expected: an entry in a round of the new version is reachable |
| `R1_guard_any_order` | holds | 1217905 | 267181 | 80 s | seats that check the listing, any order: listed, no refusal, no gap, v15 replaces v14, all rounds sign |
| `R1b_one_more_seat_down` | holds | 1217905 | 267181 | 146 s | the same with two more seats down |
| `R2_seven_two_failures` | holds | 1217905 | 267181 | 24 s | a v15 grid at 7 seats, two of them down |
| `R3_seven_three_failures` | violates `SignsV15` | 72521 | 12227 | 4 s | three of them down: no signatures |
| `R4_eight_three_failures` | holds | 669906 | 147349 | 8 s | upgrade grids from 8 seats, three down |
| `R4b_eight_day_grid_after_roll` | violates `SignsV15` | 31510 | 4382 | 5 s | the same, but the day's own grid goes out while exactly 7 are named |
| `R5_unguarded_six` | violates `ListedOwn` | 27185 | 6849 | 4 s | a poster without the check, 6 seats: unlisted |
| `R6_unguarded_seven_any` | violates `ListedOwn` | 73311 | 12490 | 6 s | the same, 7 seats with too little bond: unlisted |
| `R7_witness_open` | violates `NeverV15Open` | 324911 | 59289 | 7 s | expected: v15 rounds of both days open |
| `R8_witness_day_grid_v15` | violates `NeverDayV15` | 24154 | 3780 | 4 s | expected: the day's own grid at v15 is reachable |
| `R9_v15_open_day_later` | holds | 1117495 | 321959 | 38 s | the day's grid late in the roll, for a page that has checked a round of that day |
| `R9b_page_with_older_census` | violates `NoGapAtAll` | 69669 | 14988 | 5 s | a page that has only an older census sees no round of a day with v15 alone, until it checks one |

Traces turned into tests, red before #6051 and #6052 were fixed: `packages/arena-node/test/duty-lists-what-it-writes-6050.test.js` (H1) and
`packages/arena-client/test/unlisted-version-not-offered-6051.test.js` (H2, H3).
