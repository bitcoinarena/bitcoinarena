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
| `F1_guardians_without_42_6048` | violates `P4_NewMoneyVerified` | 1274 | 833 | 2 s | #6048: new money goes to a federation that the 42 round's census cannot verify |
| `F2_guardians_name_42_first` | holds | 2920 | 1714 | 2 s | the guardians name 42 before the census height |
| `F3_status_on_paying_census` | holds | 27297 | 16317 | 4 s | the status read on the paying round's census |
| `G1_confirmed_after_census_6043` | violates `P5_TakenWhenPushed` | 33 | 26 | 1 s | #6043: the free line is refused at the push after the confirmation |
| `G2_free_line_taken_late` | holds | 252658 | 147142 | 5 s | it is taken once the beacon is deep, by the second push at the latest |
| `H1_P1_as_the_code_is` | violates `P1_ListedInOwnCensus` | 2 | 2 | 2 s | P1: listed at 41, written at 42, unlisted there |
| `H2_P2_as_the_code_is` | violates `P2_TilePlayable` | 7135 | 4861 | 3 s | P2: the tile offers the unlisted version over the listed one |
| `H3_P3_as_the_code_is` | violates `P3_NoMoneyBeforeRefusal` | 41895 | 27298 | 4 s | P3: the money moves, then the refusal (#6052) |
| `H4_post_only_if_listed` | holds | 18339166 | 10557619 | 514 s | P1, P2, P3 with the posting rule alone |
| `H5_tile_newest_listed` | holds | 708833 | 417044 | 34 s | P2, P3 with the tile rule alone |
| `H6_both_fixes` | holds | 705377 | 414740 | 34 s | P1, P2, P3 with both |
| `H7_check_before_money` | holds | 710369 | 418580 | 9 s | P3 with the check first |
| `W1_witness` | violates `Witness` | 142991 | 85370 | 3 s | expected: an entry in a round of the new version is reachable |

Traces turned into tests, red at this commit: `packages/arena-node/test/duty-lists-what-it-writes-6050.test.js` (H1) and
`packages/arena-client/test/tile-offers-listed-6050.test.js` (H2, H3).
