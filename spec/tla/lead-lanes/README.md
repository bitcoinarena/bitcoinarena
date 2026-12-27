# lead-lanes: what a batch's leader sends to one other seat (kanban #3757)

One seat may list 64 old batches it never handed out. The leader asks every seat to void them. All that went to a seat in one lane, one request after
another, so the new batch's set waited behind the asks and passed its limit.

What must hold: a seat has every decision made before it is asked for a late signature or handed the set (`DecisionsSeenFirst`), and no unanswered ask of
a lapsed batch holds up the late ask, the set or a decision (`NoAskHoldsUp`).

| Action | Code, `packages/arena-node/src/order-batch.js` |
|---|---|
| `Decide(j)` | `#leadOnce`, `case 'decide'` for a lapsed batch: `aside` |
| `SendAsk(j)`, `Answer(j)` | `aside.ask`, `atMost(VOID_CONCURRENCY)`; `out.go` in `#decide`. An ask still out when the lead has its result is ended (`run.endLapsed`): here it stays unanswered |
| `Decided(j)`, `SendPost(j)`, `PostThere(j)` | `toAll` in `#decide` through `aside.post`: a void or a certificate |
| `Send("late")` | `inLane.ask`: the void ask of a batch not lapsed, which a seat may answer with its late signature |
| `Send("set")` | `POST /batch`; built at any time, as `giveUp` allows |
| `Free(m)`, `There(m)` | `lanes[i]`, joined with each post by `aside.post` |

Rules: `lane` before #3757, `aside` the code, `loose` posts nothing waits for, `shared` asks and posts in one group.

Scenarios (3 lapsed batches, groups of 2): `B1_lane` is the fault. `F1_aside` holds, and `F1_reached_behind` and `F1_reached_full` show that it gets to
the states its properties speak of. `X1_loose` and `X2_shared` are the two shorter designs that fail.

Left out: time (the limit, a request's timeout), the other seats (a decision needs the threshold of them and may come without this seat's answer), what
the seat does with what it gets, the leader's own store, and a batch that lapses between its ask and its decision.
