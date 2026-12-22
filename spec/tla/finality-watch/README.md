# The finality watch: the loop that closes and settles a finished round at one server

Kanban #5969, #6022, #6059. Mirrors commit `31d452b6b6`; the watch and the close are unchanged since `e96a93c8b0` (PR #590).
`node/` = `packages/arena-node/src/`, `protocol/` = `packages/arena-protocol/src/`.

When a round ends, each server closes it once and then starts a watch. Every few seconds the watch looks at the round's runs
again, asks its peers for what is missing, and runs the close again when something changed. The close is what settles the round,
so a change the watch overlooks is a payout that comes late or not at all. A close too many is not free either: it holds the
server's loop, and players' pages wait.

The runs change while the code awaits a peer. Which change falls into which await decides whether the watch sees it. Four reviews
of #6022 each found one more such order by hand. This model tries all of them, within its bounds.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `P1_ClosedOnNextPass` | A pass that starts while the round can settle, on runs no settlement attempt has seen as they are now, runs the close before it ends. | the winner: paid late |
| `P1_WatchStays` | The watch never ends on such a round, and a round does not become one after the watch has ended. | the winner: not paid by this server's watch |
| `P1_PeersAsked` | A pass past the watch's end time takes the agreed re-run that a peer can hand over for a run read VOID here. | the player whose run counts at the peers and is VOID here |
| `P2_QuietStaysQuiet` | No close when no run changed since the last one and no posting or re-run is outstanding, except the one after 30 minutes. | everyone on the server: its loop is held for nothing |
| `P3_NoReadAfterShutdown` | Once the server is closed, no step reads the store. | whoever runs or tests the server: errors from a closed database |

**The next pass** is the next `ticked()` that starts after the change. A change that falls into a running pass may be seen by that
pass or by the one after it, not later. "Can settle" means that no run blocks it: `settleWaitsOn` is empty. "Has seen" compares
the runs as the settlement reads them (FINAL, void, or left out) with those of its last attempt.

Weaker forms, used where the full one is known to fail:

- `P2_QuietButN1` leaves out finding N1 below. The merged scenarios use it.
- `P3_PassNotRejected` allows a read inside a `try`. It forbids one that rejects the pass.
- `P2_Literal` drops the words "no posting or re-run is outstanding". It fails by design: a SUSPENDED or unposted run closes on every pass.

## Result

**The payout properties hold for the merged code** with one, two and three runs, in every order within the bounds, provided the
round's first close does not throw (N2). Every known fault of the earlier versions is found.

Three findings in the merged code. Each one was reproduced on the real code, at `31d452b6b6` and at `250556847f`, so none came
with #6022.

- **N1, a quiet round that is not quiet.** Objected run, agreed re-run, transcript posted, watch past its end time: the close runs
  on every pass until the re-run's own window has closed (+ 5 s). `resultFinality` answers PROVISIONALLY_FINAL there without
  `published` (`node/finality.js:583`), and `postingShort` takes a missing value for "not posted". Measured: 10 closes in 10 passes.
  Players lose nothing.
- **N2, no watch after a first close that throws.** `watchFinality` is called only when `settleTheStakes` has returned
  (`node/server.js:7429`). Measured with a store error, "database is locked": no pass, no further close, not paid.
  `retryUnsettled` may still settle such a round, see below.
- **N3, a pass that is rejected at shutdown.** The server is closed while a pass awaits one run's FINAL signatures and another run
  follows: `decidedHere()` (`node/server.js:7330`) reads the store outside every `try`. Measured: "statement has been finalized".
  With one run the pass is not rejected, but it still reads the store once inside a `try` (seen in the model only).

**#6059**, a SUSPENDED run that turns FINAL between two passes after the watch's end time: at the base the watch ends with no
close (`Q1`), at the merged code it does not (`Q2`). The real code answers the same at both versions.

## Action and definition to code

| In the model | Code | What is mirrored |
|---|---|---|
| `t`, `Close` .. `GraceEnd` | `protocol/window.js:23` `windowsOf`; `protocol/constants.js:174` | the ends of the windows, in order; the 60 s grace |
| `View`, `ObjectedView` | `node/finality.js:273` `computeFinality`, read through `:240` `resultFinality` | state, `published`, `closesAtMs`, `holdsRound` of a run |
| `NoQuorumView` | `node/finality.js:87` `noQuorumWindow` | the same for a run without a quorum, or short of its postings |
| `Blocks`, `CanSettle` | `node/server.js:834` `settleWaitsOn` | which runs the settlement waits on |
| `Table` | `node/settlement.js:462` `entriesOnRecord` | what a settlement is made on |
| `Reading`, `Moved` | `node/server.js:841` `openReading`; `:7219` `moved` | how a run is compared with the last close's reading |
| `Unposted`, `SuspendedShort`, `NotFinalYet`, `PostingShort` | `node/server.js:7222`, `:7224`, `:7233`, `:7242` | the watch's other questions |
| `Tick` | `node/server.js:7264` `ticked` to its first await; `:7249` `stretch` | the watch's end time, its two ways to end, `pastWindow` |
| `Breathed`, `FinalGathered` | `node/server.js:7329-7338`; `:7042` `gatherFinal` | one run after the other; the VOID runs are kept for later |
| `CloseDue`, `AfterRuns` | `node/server.js:7340` `closeDue` | when the close is due |
| `AskPeers`, `PeersAsked` | `node/server.js:7343-7351`; `:6398` `rerunAndFile` | a VOID run's peers are asked when no close runs |
| `StartClose`, `CloseReads` | `node/server.js:7435` `settleTheStakes`; `:7504` `read` | re-runs are gathered, then every run is read in one step |
| `SettleDone` | `node/server.js:7569`; `node/settlement.js:3472` `settle` | the await in which more may arrive |
| `CloseThrows` | `node/server.js:7355` | a close that throws leaves no reading |
| `WatchStarts` | `node/server.js:7403` `closeLogic` | the watch starts after the first close |
| `HalfHour` | `node/server.js:847` `CLOSE_AGAIN_MS` | the close that runs whatever changed |
| `FinalSigned` | `node/server.js:20648` POST `/final-sig`; `gatherFinal` | the FINAL signatures reach their threshold |
| `RerunAgreed`, `OutcomeWritten` | `node/server.js:7121` `watchRerun`; `:6438` `noQuorumStep` | the re-run's own watch, which runs beside this one |
| `Objected`, `ObjectedAgain`, `Posted`, `PeerBack` | the server's other handlers | what a player or a peer sends |
| `Shutdown`, `AfterShutdown` | `node/server.js:22062` `shuttingDown` | what the step that was awaiting still does |

`Rule` switches the watch between the code versions: `base` `250556847f`, `r1` `8702c413a9`, `r2` `5c40073a50`, `r3` `91388363d8`,
`r4` `8acd2e6302`, `r5` `69c049b7c6`, `merged` `e96a93c8b0`. The names are the review rounds of #6022, and so are HOLD 1 to 4.

## Bounds

- One round, one server, 1 to 3 runs. With 3 runs the kinds a run may start as are fewer, see each `.cfg`.
- The clock has 9 phases: only the order of the windows' ends counts, not their length. Any number of passes fits in a phase.
- `Arrivals` limits how many pieces of evidence come, 8 with one run, 2 to 4 with more. Their order and the await they fall into are free.
- A close may throw any number of times (`Throws`). The first one only in `N2`.

## Assumptions

- Every run was signed here at the close, and this server's result signatures are gathered. `retryClose`, the `unsigned` list and
  `shortPastWindow` have no step of their own.
- What the code runs between two awaits is one step, because Node runs it without a break.
- The re-run watch of a run without a quorum takes an agreed re-run up to the end of the grace. After that only this watch does, by
  asking. Its own outcome is written only inside the grace.
- FINAL is never taken back, and the evidence a FINAL run no longer reads is dropped.
- The watch's end time is a phase (`OwnUntil`), the last one for a 10-minute window and an earlier one for a 60 s window (`M1h`).

## Not modelled

- **`retryUnsettled`** (`node/settlement.js:3413`). It is a second way to a settlement, on a timer of its own: a round with stake
  locks, closed for at least 15 minutes, in this server's slot of the clock. It could pay some of the rounds this watch misses,
  late. A model with it in would hide the watch's faults, so P1 speaks of the watch alone.
- What `settle` does: the other signers, the federation, the transaction. An attempt counts as made, whether it is accepted or not.
- A restart, which closes the round again and starts a new watch. The scenarios that start late stand for its first close.
- Late objections and slashing (`fileLateObjection`), and a result of FORFEIT, which the watch treats like VOID.
- Liveness. The model does not show that a pass comes, only what a pass that starts does.

## Run

TLC 1.7.4, from this folder: `java -cp tla2tools.jar tlc2.TLC -config M1_merged_one_run.cfg FinalityWatch.tla`. The first line of
each `.cfg` says what to expect. A run stopped by a time limit proves nothing. `COVERS` lists the code this model mirrors: when
one of those pieces changes, the model is checked against it again.

## Results

TLC 1.7.4 with 2 workers. Every "holds" is a complete search. "Steps" is the length of the shown bug path, or the depth of the
complete search. Time is TLC's own. In a violated scenario the counts, and now and then the path, differ a little between two runs.
M: the merged code. H: a known fault of an earlier version, with its control at the base. B: the fault #6022 was opened for.
Q: #6059. N: a finding in the merged code. L: a limit by design. W: a witness, violated when the state it asks for is reached.

| Scenario | Result | States | Distinct | Steps | Time | Meaning |
|---|---|---|---|---|---|---|
| `M1_merged_one_run` | holds | 1,674,895 | 519,419 | 27 | 8 s | the merged code, one run: every order of everything that can arrive |
| `M1h_merged_one_run_head_to_head` | holds | 1,679,183 | 520,970 | 27 | 8 s | the same with a 60 s window, whose watch passes its end time before the grace ends |
| `M2a_merged_two_runs_from_the_end` | holds | 12,569,050 | 4,000,072 | 33 | 59 s | the merged code, two runs, closed at the round's end |
| `M2b_merged_two_runs_reopened` | holds | 11,424,023 | 3,741,372 | 32 | 57 s | the merged code, two runs, first closed in the re-run window |
| `M2c_merged_two_runs_after_the_grace` | holds | 3,022,957 | 885,666 | 28 | 15 s | the merged code, two runs, first closed past the re-run window: a restarted seat |
| `M3a_merged_three_runs_from_the_end` | holds | 243,903 | 84,673 | 25 | 2 s | the merged code, three runs, closed at the round's end |
| `M3b_merged_three_runs_reopened` | holds | 1,478,366 | 516,437 | 42 | 11 s | the merged code, three runs, first closed after the grace |
| `M3c_merged_three_runs_in_the_rerun_window` | holds | 1,310,343 | 489,741 | 31 | 8 s | the merged code, three runs, first closed in the re-run's own window |
| `H1_r1_direct_final` | violates `P1_WatchStays` | 60 | 46 | 10 | <1 s | HOLD 1: one ask takes the agreed re-run and its FINAL signatures, no close, and the watch ends |
| `H2_control_base` | holds | 435 | 213 | 19 | <1 s | HOLD 2's pushed FINAL at the base, which closes on every pass |
| `H2_r2_pushed_final` | violates `P1_ClosedOnNextPass` | 525 | 347 | 15 | <1 s | HOLD 2: a FINAL is POSTed for one run while the other run's peers are asked |
| `H2_r2_shutdown_one_run` | violates `P3_PassNotRejected` | 51 | 39 | 7 | <1 s | HOLD 2, second point: the ask loop reads the store before it looks at shuttingDown |
| `H3_control_base_P7b` | holds | 9,897 | 3,366 | 19 | <1 s | HOLD 3's P7b at the base, once the watch is past its end time (as in the probe, a watch of 500 ms) |
| `H3_r3_P3_close_throws` | violates `P1_WatchStays` | 1,663 | 1,061 | 23 | <1 s | HOLD 3, P3: a close throws, then the other run takes its re-run and FINAL in one ask |
| `H3_r3_P7b_second_objection` | violates `P1_ClosedOnNextPass` | 8,424 | 3,160 | 12 | <1 s | HOLD 3, P7b: a waiting re-run turns VOID on a second objection after its own window closed |
| `H4_base_late_posting_alone` | violates `P1_PeersAsked` | 106 | 65 | 7 | <1 s | HOLD 4's late posting with no other run, at the base: never asked for either |
| `H4_control_base_beside_a_quiet_run` | holds | 850 | 534 | 26 | <1 s | HOLD 4's late posting beside a quiet run, at the base |
| `H4_r4_jump_to_a_rerun` | violates `P1_ClosedOnNextPass` | 126 | 96 | 5 | <1 s | HOLD 4: objected and re-run between two passes, the run reads the same as before |
| `H4_r4_late_posting` | violates `P1_PeersAsked` | 616 | 384 | 10 | <1 s | HOLD 4: a run posted late is not asked for, beside a quiet one |
| `H5_r5_grace_ends` | violates `P1_ClosedOnNextPass` | 6,381 | 3,268 | 10 | <1 s | found at r5: the grace ends on a waiting run whose window has closed (holdsRound) |
| `B1_base_closes_every_pass_6022` | violates `P2_QuietStaysQuiet` | 21 | 13 | 5 | <1 s | the card: a seat that first looks after the grace closes a VOID run on every pass |
| `Q1_base_suspended_then_final_6059` | violates `Q6059_SuspendedThenFinal` | 27,575 | 14,959 | 21 | 1 s | #6059 at the base: SUSPENDED at the last close, FINAL before the next pass, the watch past its end time |
| `Q2_merged_suspended_then_final_6059` | holds | 87,826 | 37,590 | 26 | 1 s | #6059 at the merged code |
| `N1_merged_objected_rerun_closes_every_pass` | violates `P2_QuietStaysQuiet` | 7,796 | 4,190 | 12 | <1 s | finding N1: an objected run on its posted re-run runs the close on every pass past the watch's end time |
| `N2_merged_first_close_throws` | violates `P1_WatchStays` | 23 | 20 | 2 | <1 s | finding N2: the round's first close throws, no watch starts |
| `N3_merged_any_read_after_shutdown` | violates `P3_NoReadAfterShutdown` | 16 | 14 | 2 | <1 s | property 3 to the letter: the step that was awaiting reads the store once more, inside a try |
| `N3_merged_shutdown_one_run` | holds | 682,054 | 411,219 | 26 | 4 s | with one run the merged code's pass is never rejected |
| `N3_merged_shutdown_rejects_the_pass` | violates `P3_PassNotRejected` | 46 | 38 | 5 | <1 s | finding N3: closed while a pass awaits one run, the next run's decidedHere() reads the store outside a try |
| `L1_merged_not_quiet_by_design` | violates `P2_Literal` | 86 | 73 | 3 | <1 s | by design: a SUSPENDED or unposted run closes on every pass |
| `W1_witness_settled_after_late_rerun` | violates `W_NeverSettledOnLateRerun` | 111 | 75 | 12 | <1 s | expected: a round settles on a re-run that arrived after the grace |
| `W2_witness_quiet` | violates `W_NeverQuiet` | 33 | 20 | 7 | <1 s | expected: a pass over a quiet round asks the peers and runs no close |
