---- MODULE GrownClaim ----
\* One disputed claim whose statement of what was locked grows, held in two versions (kanban #6149). README.md: actions and code.
\* The list that closes a slash is signed by Need holders over one list: the honest ones must come to the same list, or nobody is paid.
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS
  Judges,   \* the honest holders that can judge the claim
  Blind,    \* the honest holders that cannot: they take it only on the holders' words
  Need,     \* the shares that sign a payout, and the words that decide a claim
  Liars,    \* the dishonest holders beside them
  Rule,     \* "held": 25280954f3, a holder insists on its version of a claim it holds alone. "nothing": a claim held alone requires nothing
  Whole     \* the larger statement names the whole ticket: nothing is owed at it

VARIABLES
  c,        \* holder -> its claim: ver (1 the earlier stamp, 2 the later), amt (the statement, 1 then 2), words over that statement, alone
  stated,   \* the largest statement the round's seats have signed
  lied,     \* the statements the dishonest holders hold deciding words over
  signed,   \* "none", or the closing list that was signed: "with" / "without" the claim
  paidAmt,  \* the statement it was signed at, 0 without the claim
  over,     \* an honest holder signed it at a smaller statement than it held
  back      \* an honest holder signed it at a later version than it held

vars == <<c, stated, lied, signed, paidAmt, over, back>>
Honest == Judges \cup Blind
Sym == Permutations(Judges)
Max(a, b) == IF a > b THEN a ELSE b
Min(a, b) == IF a < b THEN a ELSE b

None == [has |-> FALSE, ver |-> 2, amt |-> 1, words |-> FALSE, alone |-> FALSE]
Out == [with |-> FALSE, ver |-> 2, amt |-> 1]
\* a claim in a list; at the whole ticket it pays nothing and is in none
Entry(v, x) == IF Whole /\ x = 2 THEN Out ELSE [with |-> TRUE, ver |-> v, amt |-> x]

Init ==
  /\ c = [h \in Honest |-> IF h \in Judges THEN [None EXCEPT !.has = TRUE] ELSE None]
  /\ stated = 1 /\ lied = {} /\ signed = "none" /\ paidAmt = 0 /\ over = FALSE /\ back = FALSE

\* a claim at holder k's door, version v at statement x, with the holders' words over x or not: what k holds then
Door(k, v, x, w) ==
  LET was == c[k]
      up == x > was.amt
      words == IF up THEN w ELSE was.words \/ (x = was.amt /\ w)
  IN IF k \in Blind /\ ~w THEN was
     ELSE IF ~was.has THEN [has |-> TRUE, ver |-> v, amt |-> x, words |-> w, alone |-> FALSE]
     ELSE [has |-> TRUE, ver |-> Min(v, was.ver), amt |-> Max(x, was.amt), words |-> words, alone |-> was.alone /\ ~words /\ ~up]

Grow == signed = "none" /\ stated = 1 /\ stated' = 2 /\ UNCHANGED <<c, lied, signed, paidAmt, over, back>>

\* the dishonest holders gather the judges' words over a statement and add their own
Collect(x) ==
  /\ signed = "none" /\ x <= stated /\ x \notin lied
  /\ Cardinality({j \in Judges : c[j].amt = x}) + Liars >= Need
  /\ lied' = lied \cup {x} /\ UNCHANGED <<c, stated, signed, paidAmt, over, back>>

\* they post a claim to one holder; an honest holder passes on what it holds
Post(t, v, x, w) ==
  /\ signed = "none" /\ x <= stated /\ (w => x \in lied)
  /\ c' = [c EXCEPT ![t] = Door(t, v, x, w)] /\ c' # c
  /\ UNCHANGED <<stated, lied, signed, paidAmt, over, back>>
Tell(f, t) ==
  /\ signed = "none" /\ c[f].has
  /\ c' = [c EXCEPT ![t] = Door(t, c[f].ver, c[f].amt, c[f].words)] /\ c' # c
  /\ UNCHANGED <<stated, lied, signed, paidAmt, over, back>>

\* a judge asks every holder for its word over the statement it holds: the ask carries the claim, and a judge that holds no larger one gives its word
Bear(h) ==
  /\ signed = "none" /\ h \in Judges /\ ~c[h].words
  /\ LET heard == [k \in Honest |-> IF k = h THEN c[h] ELSE Door(k, c[h].ver, c[h].amt, FALSE)]
         said == Cardinality({k \in Judges : heard[k].amt = c[h].amt})
     IN \E d \in 0..Liars :
          c' = [heard EXCEPT ![h] = IF said + d >= Need THEN [@ EXCEPT !.words = TRUE, !.alone = FALSE] ELSE [@ EXCEPT !.alone = TRUE]]
  /\ c' # c /\ UNCHANGED <<stated, lied, signed, paidAmt, over, back>>

\* A DAY HAS PASSED FOR h: every pass-on reached it, and the honest holders asked again do not decide its claim
Calm(h) ==
  /\ \A f \in Honest \ {h} : c[f].has => Door(h, c[f].ver, c[f].amt, c[f].words) = c[h]
  /\ c[h].has => c[h].words \/ Cardinality({k \in Judges : c[k].amt <= c[h].amt}) < Need

Own(h) == IF c[h].has /\ ~c[h].alone THEN Entry(c[h].ver, c[h].amt) ELSE Out

\* holder h asked to sign list L, which comes with the words (lw) or not. kn: h still remembers the smaller statement it held
Agrees(h, L, lw, kn) ==
  LET me == IF L.with THEN Door(h, L.ver, L.amt, lw) ELSE c[h]
      knows == c[h].has /\ c[h].ver = L.ver /\ c[h].amt = L.amt
      took == ~L.with \/ ((h \in Judges \/ lw \/ knows) /\ ~(Whole /\ me.amt = 2 /\ ~kn))
      built == IF ~me.has \/ (~L.with /\ me.alone) THEN Out
               ELSE IF ~L.with THEN Entry(me.ver, me.amt)
               ELSE IF me.alone /\ Rule = "nothing" THEN Entry(L.ver, L.amt)
               ELSE Entry(Min(L.ver, me.ver), IF me.alone THEN L.amt ELSE Max(L.amt, me.amt))
      waits == me.has /\ me.alone /\ ~L.with /\ ~Calm(h)
  IN took /\ built = L /\ ~waits

\* a list is asked for; mine: the honest asker, none where the dishonest ask
Close(L, lw, mine) ==
  LET yes == {h \in Honest \ mine : \E kn \in BOOLEAN : Agrees(h, L, lw, kn)}
  IN /\ signed = "none"
     /\ \E d \in 0..Liars : Cardinality(yes) + Cardinality(mine) + d >= Need
     /\ signed' = IF L.with THEN "with" ELSE "without"
     /\ paidAmt' = IF L.with THEN L.amt ELSE 0
     /\ over' = (L.with /\ \E h \in yes : c[h].amt > L.amt)
     /\ back' = (L.with /\ \E h \in yes : c[h].has /\ c[h].ver < L.ver)
     /\ UNCHANGED <<c, stated, lied>>
AskHonest(a) == (c[a].alone => Calm(a)) /\ Close(Own(a), c[a].has /\ c[a].words, {a})
AskLiars == \E with \in BOOLEAN, v \in 1..2, x \in 1..stated, w \in BOOLEAN :
  (w => x \in lied) /\ Close(IF with THEN Entry(v, x) ELSE Out, w, {})

Next ==
  \/ Grow \/ AskLiars \/ \E x \in 1..2 : Collect(x)
  \/ \E h \in Honest : Bear(h) \/ AskHonest(h) \/ (\E f \in Honest : Tell(f, h)) \/ \E v \in 1..2, x \in 1..2, w \in BOOLEAN : Post(h, v, x, w)
Spec == Init /\ [][Next]_vars

\* NOTHING MORE COMES BY ITSELF: every claim is passed on and asked for, and the dishonest holders are silent from here on
Fix == \A h \in Honest : Calm(h) /\ (c[h].has /\ ~c[h].words => c[h].alone)

\* the honest holders sign one list in the end, whatever was posted before in which order; and no list waits longer than the day
OneList == signed = "none" /\ Fix =>
  \E a \in Honest : Cardinality({h \in Honest \ {a} : Agrees(h, Own(a), c[a].has /\ c[a].words, FALSE)}) + 1 >= Need
\* no honest holder signs a claim at less than the largest statement it holds: nobody is paid more than the round's seats state
NotOverpaid == ~over
\* no honest holder signs a later version of a claim than it holds: the claim keeps its place
PlaceKept == ~back
\* a claim every honest holder can judge is in the closing list, whoever asks
HonestIn == Blind = {} => signed # "without"
\* EMPTY CHECKS: must fail
NoneApart == ~(signed = "none" /\ Fix /\ \E j \in Judges, n \in Blind : c[j].alone /\ c[j].amt = 2 /\ c[n].has /\ c[n].amt = 1)
NoneGrownPaid == ~(signed = "with" /\ paidAmt = 2)
NoneWithout == signed # "without"
NoneAlone == \A j \in Judges : ~c[j].alone
NoneSettled == ~(signed = "none" /\ Fix /\ \A j \in Judges : c[j].amt = 2)
====
