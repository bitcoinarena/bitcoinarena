# One Up or Down window: the order, the batch, the result, the money

Kanban #5969. Four small models of one 15 minute window, read from the 2.0 line at `cc9a2f6c07`. The seat code named here is the same for v33
(protocol 41) and v35: a version of this game is only its client, so a red seat rule is red for both.

| Module | Question |
|---|---|
| `OrderBatch.tla` | two crossing orders, a cancel, an expiry: do all seats keep one book, and does every stake come back or get paid out once? |
| `MarketOutcome.tla` | the attestors' words, FINAL or VOID at each seat: do five seats end of one mind? |
| `BatchTurn.tla` | which seat leads a batch and when: does a 60 s order meet one (#5843)? |
| `OrderPage.tla` | the player's tab, what it says, and what he does next |

Short names: `ob` = packages/arena-node/src/order-batch.js, `ff` = forfeit.js, `st` = settlement.js, `sv` = server.js, `da` = drawn-attestor.js,
`gm` = game-market.js (same folder), `at` = packages/arena-protocol/src/attested.js, `mk` / `pl` = packages/arena-client/src/market.js / page-lock.js,
`ix` = src/arena-ui/index.html.

## What is mirrored

| In the model | Code | Rule |
|---|---|---|
| `Lock`, `Names` | `sv:18305`, `sv:18347`, `ob:353`, `ob:547` | an order is tradable at a seat from the door time of both its locks; proposed when that is before the cutoff and the close |
| `Build` | `ob:1885`, `ob:1919` | the leader takes what the threshold of proposals names, after every earlier batch is certified, void or lapsed |
| `Sign`, `Fits` | `ob:765`, `ob:842`, `ob:891` | one set per batch, nothing in two batches, no order left out that the threshold named |
| `LateSign`, `Decline`, `Void` | `ob:1264`, `ob:1320`, `ob:1550` | the next leader decides a batch whose leader died |
| `Certify`, `TakeCert` | `ob:1124`, `ob:2454` | the threshold's signatures; the leader's own stands in the record though he is dead |
| `Lapsed` | `ob:167`, `ob:2694` | 10 s undecided: passed over, its orders stay in it |
| `Return` | `ff:554`, `ob:2721` | an unfilled order goes back when cancelled or when the result is final; one held by a lapsed batch only from G |
| `Settle`, fates | `st:944`, `st:2456`, `ff:163` | a seat signs one way out of a lock, claim or return, for good |
| `Take`, `TakeLate`, `Decide` | `sv:1377`, `sv:1420`, `sv:17638`, `gm:140`, `at:376` | an attestation counts if taken before the deadline, or on the word of three peers in the 30 s after it |
| `BatchTurn` | `sv:4563` | a seat's tick takes one batch number and awaits its rounds' leads one after the other |
| `OrderPage` | `mk:148`, `ix:8339`, `ix:6420`, `sv:9901` | placed at one seat; refused after 60 s; an order's locks travel from the tab only |

`OrderBatch` runs with 4 seats and a threshold of 3 (the same rule as 7 and 5: two thresholds share more seats than may be faulty). One dead seat
there is all the faults the threshold allows, so it is stricter than one dead seat of seven. The other modules use 7 and 5.

## State of this file

The tables below are older than two of the modules. `OrderBatch.tla` was corrected in `fa3bda0715` and `OrderPage.tla` rewritten for the v35 page in
`f0f188909f` (read from the game source at `c57caa9ac7` and the page at `eaedd79329`); the P rows and every OrderBatch row must be replaced by runs of
those modules. The M and T rows stand. The line numbers in the modules are the checked ones; those in the table above are not all.

## Results

`OrderPage`, `MarketOutcome` and `BatchTurn` are complete. `OrderBatch` is OPEN: its module changed after the runs below, no row of it is final.
"red" for a `W` configuration is wanted: it shows that the model gets there.

| Configuration | Result | Distinct states | Depth |
|---|---|---|---|
| P1 up to two dead seats | green | 47 | 11 |
| P2 tab closed after the first seat took the locks | RED `StakeNotStuck` | 20 | 6 |
| P3 the same, said "placed" | RED `PlacedCanTrade` | 26 | 7 |
| P4 federation slower than 60 s, ordered again | RED `NoTwoBets` | 70 | 10 |
| P5 change: seats hand on, two die | RED `PlacedCanTrade` | 72 | 8 |
| P6 change: cancel with "not placed" | green | 169 | 13 |
| P7 change: seats hand on, "placed" at 3 seats | green | 90 | 11 |
| M1 no fault / M2 a seat dies / M3 three attestors missing | green | 96 / 343 / 159 | 28 / 29 / 21 |
| M4 last word just before the deadline | green | 303 | 28 |
| M5 the same, and a seat dies | RED `MoneyMoves` | 1121 | 22 |
| M6, M8 change: no first attestation in the last moment, one or two die | green | 343 / 761 | 29 / 30 |
| M7 a seat restarts | green | 630 | 30 |
| T1, T2, T3, T4 leads of 3.5 / 2 / 1.5 / 1 s | RED `InTime` | 116557 / 137582 / 99633 / 83802 | 121 - 123 |
| T5, T6 leads under 0.5 s, T6 with two dead seats | green | 70560 / 2298240 | 7 / 11 |
| T7, T8 change: a timer and a number for each round | green | 117392 / 919008 | 13 |
| W4, W5, W6 | red as wanted | 90 / 36 / 17 | 24 / 15 / 11 |

T: of the 5040 ways to seat the same seven in two rounds, ours never gets a batch in 1 (leads of 1 s), 2 (1.5 s), 31 (2 s), 1854 (3.5 s).

## Left out

Seats that lie (a leader with two sets, false proposals); sells in `OrderBatch`; more than two orders, and the split of a fill among many buyers
(book-ledger.js has its own tests); the claim key and the losers' secrets; the federation's own rules; the Lightning side; the price readings
themselves. Time in `OrderBatch` is an order of steps, not milliseconds; every seat has the same clock. In the half hour before G a living seat is
taken to have read every other living seat's book.

Run: `TLA_JAR=<tla2tools.jar> JAVA=<java> OUT=<new dir> MODULE=<module>.tla sh run.sh <config> ...`; a run that hits its limit is not a pass.
`probes/few-seats-event.probe.js` and `probes/order-at-three-seats.probe.js` are no models: they measure on seven real seats.
