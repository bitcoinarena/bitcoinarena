----------------------------- MODULE SlashTurn -----------------------------
(* One long reading of a slash at a time, and who waits for it (kanban #7530). README.md: what each action is in the code. *)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS Asks,        \* the asks for the losses of a slash: each is one asker with one job, who may ask again
          RoundOf,     \* the round each asks about
          JobOf,       \* all that an ask names: its round, and the bond or the proofs its asker chose
          Long,        \* the rounds whose seats answer more than a small reading takes
          Pass,        \* the asks of this seat's own pass, for a table's losses or for the closing it builds itself: each waits in line for its reading
          Hostile,     \* the asks that come again for ever, also once answered: a stranger's at the door, or the pass until its bond is mined
          Keep,        \* how many answers wait for their asker in all
          KeepRound,   \* how many of them of one round
          Remember,    \* how many jobs of the door are remembered behind a round's place
          Wait,        \* how many turns may end while an ask of the pass waits in line
          Changes,     \* TRUE: what the round's seats show changes once (a record comes in, a lock settles)
          Rule         \* "code", or "code" with one fault

VARIABLES st,          \* ask -> "out" | "reads" | "line" | "told" | "answered"
          queue,       \* the places that wait, in the order they came
          run,         \* the place that is read in full now
          then,        \* round -> the jobs that asked while the round had its place: each gets the round's next place, the first first
          kept,        \* what the door's turns gave, the oldest first: [round, job, val], each until its job asks next
          waited,      \* ask -> the turns that ended while it waits in line
          truth,       \* what the round's seats show now: 0 before the change, 1 after it
          got          \* ask -> what it was handed last: 2 nothing yet, 3 for the pass an answer that was read before the seats changed

vars == <<st, queue, run, then, kept, waited, truth, got>>
Rounds == {RoundOf[a] : a \in Asks}
PlaceOf(a) == [round |-> RoundOf[a], job |-> JobOf[a]]
Same(p, a) == IF Rule = "by_job" THEN p.job = JobOf[a] ELSE p.round = RoundOf[a]
Waiting == {queue[i] : i \in 1..Len(queue)}
Has(a) == \E p \in Waiting \cup run : Same(p, a)
At == 1..Len(kept)
KeptOf(a) == {i \in At : kept[i].job = JobOf[a]}
Jobs(s) == {s[i] : i \in 1..Len(s)}
\* the pass waits for its reading. The fault: it is told to ask again, as the door is, and takes the kept answer at its next ask
Waits(a) == a \in Pass /\ Rule # "pass_told"
\* the jobs behind the round's place once `a` has asked for one: the pass's goes first, the door's last and only while there is room
Behind(a) == LET r == RoundOf[a]
                 j == JobOf[a]
             IN IF (\E p \in Waiting \cup run : p.job = j) \/ j \in Jobs(then[r]) THEN then
                ELSE IF Waits(a) /\ Rule # "pass_last" THEN [then EXCEPT ![r] = <<j>> \o @]
                ELSE IF Rule # "no_order" /\ Len(then[r]) < Remember THEN [then EXCEPT ![r] = Append(@, j)]
                ELSE then

Init == /\ st = [a \in Asks |-> "out"] /\ queue = <<>> /\ run = {} /\ then = [r \in Rounds |-> <<>>] /\ kept = <<>>
        /\ waited = [a \in Asks |-> 0] /\ truth = (IF Changes THEN 0 ELSE 1) /\ got = [a \in Asks |-> 2]

\* next(): the first that waits is read, in the step that made either ready
Start(q, r) == IF r = {} /\ q # <<>> THEN queue' = Tail(q) /\ run' = {Head(q)} ELSE queue' = q /\ run' = r

DropAt(s, i) == SubSeq(s, 1, i - 1) \o SubSeq(s, i + 1, Len(s))
Oldest(S) == CHOOSE x \in S : \A y \in S : x <= y
\* room for a new answer: a round with more than KeepRound loses its oldest, and with more than Keep in all the oldest of all goes
Room(s, r) == LET of == {i \in 1..Len(s) : s[i].round = r}
                  t == IF Cardinality(of) > KeepRound THEN DropAt(s, Oldest(of)) ELSE s
              IN IF Len(t) > Keep THEN Tail(t) ELSE t

\* an ask: the door's job takes what its turn gave, and that answer is gone with it; a round that has its place is not read beside it:
\* the door is told so at once, the pass waits behind it; any other ask starts as a small reading, beside whatever is read in full
Ask(a) ==
  /\ st[a] = "out"
  /\ LET mine == IF Waits(a) THEN {} ELSE KeptOf(a)
     IN /\ st' = [st EXCEPT ![a] = IF mine # {} THEN "answered" ELSE IF ~Has(a) THEN "reads" ELSE IF Waits(a) THEN "line" ELSE "told"]
        /\ kept' = IF mine = {} \/ Rule = "keeps_handed" THEN kept ELSE SelectSeq(kept, LAMBDA x : x.job # JobOf[a])
        /\ got' = IF mine = {} THEN got
                  ELSE [got EXCEPT ![a] = LET v == kept[CHOOSE i \in mine : TRUE].val IN IF a \in Pass /\ v # truth THEN 3 ELSE v]
        /\ then' = IF mine = {} /\ Has(a) THEN Behind(a) ELSE then
  /\ UNCHANGED <<queue, run, waited, truth>>
SmallEnds(a) == /\ st[a] = "reads" /\ RoundOf[a] \notin Long /\ st' = [st EXCEPT ![a] = "answered"] /\ got' = [got EXCEPT ![a] = truth]
                /\ UNCHANGED <<queue, run, then, kept, waited, truth>>
\* it passes what a small reading takes: what was read is let go, and its round takes a place at the end or has one
Over(a) ==
  /\ st[a] = "reads" /\ RoundOf[a] \in Long
  /\ st' = [st EXCEPT ![a] = IF Waits(a) THEN "line" ELSE "told"]
  /\ IF Has(a) THEN then' = Behind(a) /\ UNCHANGED <<queue, run>>
               ELSE then' = then /\ Start(Append(queue, PlaceOf(a)), run)
  /\ UNCHANGED <<kept, waited, truth, got>>
\* the full reading ends. The pass that waited for it has what the seats show now; the door's is kept for its job. The place is free, and the
\* first job behind it takes a new place for the round, at the end
Ends ==
  /\ run # {}
  /\ LET p == CHOOSE x \in run : TRUE
         who == {a \in Asks : Waits(a) /\ st[a] = "line" /\ JobOf[a] = p.job}
         more == then[p.round]
     IN /\ st' = [a \in Asks |-> IF a \in who THEN "answered" ELSE st[a]]
        /\ got' = [a \in Asks |-> IF a \in who THEN truth ELSE got[a]]
        /\ waited' = [a \in Asks |-> IF st[a] = "line" /\ a \notin who THEN (IF waited[a] > Wait THEN waited[a] ELSE waited[a] + 1) ELSE 0]
        /\ kept' = IF who # {} \/ Rule = "no_keep" THEN kept
                   ELSE Room(Append(SelectSeq(kept, LAMBDA x : x.job # p.job), [round |-> p.round, job |-> p.job, val |-> truth]), p.round)
        /\ then' = IF more = <<>> THEN then ELSE [then EXCEPT ![p.round] = Tail(more)]
        /\ Start(IF more = <<>> THEN queue ELSE Append(queue, [round |-> p.round, job |-> Head(more)]), {})
  /\ UNCHANGED truth
\* an asker that was told to ask again does; so does one whose answer the seats have overtaken (a refusal, losses of before the change),
\* and a hostile one also when it has its answer
Again(a) ==
  /\ st[a] = "told" \/ (st[a] = "answered" /\ (a \in Hostile \/ got[a] \in {0, 3}))
  /\ st' = [st EXCEPT ![a] = "out"]
  /\ UNCHANGED <<queue, run, then, kept, waited, truth, got>>
\* the record is in, the lock is settled: the round's seats show other losses than before
Settles == truth = 0 /\ truth' = 1 /\ UNCHANGED <<st, queue, run, then, kept, waited, got>>

Next == \/ \E a \in Asks : Ask(a) \/ SmallEnds(a) \/ Over(a) \/ Again(a)
        \/ Ends
        \/ Settles

\* a full reading that never ends
HungSpec == Init /\ [][Next]_vars /\ \A a \in Asks : WF_vars(Ask(a)) /\ WF_vars(SmallEnds(a)) /\ WF_vars(Over(a)) /\ WF_vars(Again(a))
Spec == HungSpec /\ WF_vars(Ends)

\* the rounds whose long answers this seat holds
Holds == run \cup (IF Rule = "keeps_read" THEN Waiting ELSE {})
P1_OneInMemory == Cardinality(Holds) <= 1
P2_PlaceNotLost == queue # <<>> => run # {}
P3_OnePlacePerRound == Len(queue) = Cardinality(Waiting) /\ \A p, q \in Waiting \cup run : p.round = q.round => p = q
\* nobody stands at the door for a place: only the seat's own pass waits, and it is one
P4_DoorNeverWaits == \A a \in Asks \ Pass : st[a] # "line"
P5_HonestAnswered == \A a \in Asks \ Hostile : <>(st[a] = "answered")
P6_SmallNeverWaits == \A a \in Asks \ Hostile : RoundOf[a] \notin Long => <>(st[a] = "answered")
\* one answer for a job, no more of them than there is room for, no more of the door's jobs remembered than fit behind a place
P7_KeptInBounds == /\ \A i, j \in At : kept[i].job = kept[j].job => i = j
                   /\ Len(kept) <= Keep /\ \A i \in At : Cardinality({j \in At : kept[j].round = kept[i].round}) <= KeepRound
                   /\ \A r \in Rounds : Cardinality(Jobs(then[r])) = Len(then[r])
                                        /\ Cardinality({j \in Jobs(then[r]) : \A a \in Pass : JobOf[a] # j}) <= Remember
\* the pass builds only on what the seats showed when its own reading ended: never on an answer that was kept
P8_PassReadsAnew == \A a \in Pass : got[a] # 3
\* once the round's seats show the losses, who goes on asking is handed them: a refusal is handed out once
P9_GetsWhatIsThere == \A a \in Asks : (truth = 1) ~> (got[a] = 1)
\* the pass waits for the rounds in front of it when it came, and once more for them where its own round had a place already
P10_PassWaitBounded == \A a \in Pass : waited[a] <= Wait
\* the pass goes on: each of its asks is answered again and again
P11_PassGoesOn == \A a \in Pass \cap Hostile : []<>(st[a] = "answered")

\* the states the properties are about are reached
R_NeverTwoWait == Len(queue) < 2
R_NeverLongAnswered == \A a \in Asks \ Hostile : RoundOf[a] \in Long => st[a] # "answered"
R_NeverSmallBeside == ~(run # {} /\ \E a \in Asks : RoundOf[a] \notin Long /\ st[a] = "answered")
R_NeverFull == Len(kept) < Keep
R_NeverWaitsThatLong == \A a \in Pass : waited[a] < Wait
R_NeverRefusalHanded == \A a \in Asks : got[a] # 0
R_NeverBehindTheDoor == \A a \in Pass : ~(st[a] = "line" /\ \E r \in Rounds : Len(then[r]) > 1 /\ Head(then[r]) = JobOf[a])
\* the pass's job stands behind a place where every job of the door that is remembered stands too
R_NeverInFrontOfFull == \A a \in Pass : ~(st[a] = "line" /\ Len(then[RoundOf[a]]) = Remember + 1 /\ Head(then[RoundOf[a]]) = JobOf[a])
\* scenario A: two hostile slashes of two rounds at the door, an honest long one (g) and a small one (s)
RoundA == [h1 |-> "one", h2 |-> "two", g |-> "four", s |-> "five"]
JobA == [h1 |-> "one", h2 |-> "two", g |-> "four", s |-> "five"]
\* scenario B: two asks of ONE escrow's closing that name different proofs (b1, b2), an honest long one (g) and a small one (s)
RoundB == [b1 |-> "one", b2 |-> "one", g |-> "two", s |-> "three"]
JobB == [b1 |-> "one/a", b2 |-> "one/b", g |-> "two", s |-> "three"]
\* scenario D: a hostile ask (c1) and an honest one (g) that name different proofs of one round
RoundD == [c1 |-> "one", g |-> "one", s |-> "two"]
JobD == [c1 |-> "one/a", g |-> "one/b", s |-> "two"]
\* scenario D2: the hostile asker names more proofs of that round (c1, c2, c3) than are remembered behind a place
RoundD2 == [c1 |-> "one", c2 |-> "one", c3 |-> "one", g |-> "one"]
JobD2 == [c1 |-> "one/a", c2 |-> "one/c", c3 |-> "one/d", g |-> "one/b"]
\* scenario D3: that round and those hostile asks, and the closing (g) is the one this seat's own pass builds
RoundD3 == RoundD2
JobD3 == JobD2
\* scenario E: the pass asks for a bond of its own round on and on (o), behind two hostile rounds at the door (h1, h2)
RoundE == [h1 |-> "one", h2 |-> "two", o |-> "three", s |-> "four"]
JobE == [h1 |-> "one", h2 |-> "two", o |-> "three/o", s |-> "four"]
\* scenario Q: the pass asks for a bond (o) of a round whose closing two hostile asks name with different proofs (c1, c2); another round (h)
RoundQ == [c1 |-> "one", c2 |-> "one", o |-> "one", h |-> "two"]
JobQ == [c1 |-> "one/a", c2 |-> "one/b", o |-> "one/o", h |-> "two"]
=============================================================================
