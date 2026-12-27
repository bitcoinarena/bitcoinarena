---- MODULE GrownClaim ----
\* One disputed claim whose statement of what was locked grows, held in two versions (kanban #6149). README.md: actions and code.
\* The list that closes a slash is signed by Need holders over one list: the honest ones must come to the same list, or nobody is paid.
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS
  Judges,   \* the honest holders that can judge the claim
  Blind,    \* the honest holders that cannot: they take it only on the holders' words
  Need,     \* the shares that sign a payout, and the words that decide a claim
  Liars,    \* the dishonest holders beside them
  Rule,     \* "held": 25280954f3, a holder insists on its version of a claim it holds alone. "nothing": a claim held alone requires nothing.
            \* "split": words say that the claim is real, without an amount; the amount is the largest statement, see Attest
  Whole,    \* the largest statement names the whole ticket: nothing is owed at it
  Top,      \* how many statements the round's seats sign, each larger than the one before
  Stamps,   \* how many versions the claim has: 1, or 2 with an earlier and a later stamp
  Attests   \* "split": how many holders must attest an amount. Candidate D: one more than can be dishonest, all holders - Need + 1

VARIABLES
  c,        \* holder -> its claim: ver (1 the earlier stamp), amt (the statement it holds, 0 none), words, alone
  stated,   \* the largest statement the round's seats have signed
  lied,     \* the statements the dishonest holders hold deciding words over; under "split" 0, the words name none
  signed,   \* "none", or the closing list that was signed: "with" / "without" the claim
  paidAmt,  \* the statement it was signed at, 0 without the claim
  over,     \* an honest holder signed it at a smaller statement than it held
  back      \* an honest holder signed it at a later version than it held

vars == <<c, stated, lied, signed, paidAmt, over, back>>
Honest == Judges \cup Blind
Sym == Permutations(Judges) \cup Permutations(Blind)
Max(a, b) == IF a > b THEN a ELSE b
Min(a, b) == IF a < b THEN a ELSE b
Split == Rule = "split"
\* an amount no statement names: only the dishonest holders attest it
Fake == Top + 1
WordsAt(x) == IF Split THEN 0 ELSE x

None == [has |-> FALSE, ver |-> Stamps, amt |-> 0, words |-> FALSE, alone |-> FALSE]
Out == [with |-> FALSE, ver |-> Stamps, amt |-> 1]
\* a claim in a list; at the whole ticket it pays nothing and is in none
Entry(v, x) == IF Whole /\ x = Top THEN Out ELSE [with |-> TRUE, ver |-> v, amt |-> x]

Init ==
  /\ c = [h \in Honest |-> IF h \in Judges THEN [None EXCEPT !.has = TRUE, !.amt = 1] ELSE None]
  /\ stated = 1 /\ lied = {} /\ signed = "none" /\ paidAmt = 0 /\ over = FALSE /\ back = FALSE

\* a claim at holder k's door: version v, statement x (st: the statement itself comes with it), the holders' words (w) or not. What k holds then
Door(k, v, x, st, w) ==
  LET was == c[k]
      up == x > was.amt
      words == IF up THEN w ELSE was.words \/ (x = was.amt /\ w)
  IN IF k \in Blind /\ ~w THEN was
     ELSE IF Split THEN [has |-> TRUE, ver |-> IF was.has THEN Min(v, was.ver) ELSE v, amt |-> IF k \in Judges /\ st THEN Max(x, was.amt) ELSE was.amt,
                         words |-> was.words \/ w, alone |-> was.alone /\ ~w]
     ELSE IF ~was.has THEN [has |-> TRUE, ver |-> v, amt |-> x, words |-> w, alone |-> FALSE]
     ELSE [has |-> TRUE, ver |-> Min(v, was.ver), amt |-> Max(x, was.amt), words |-> words, alone |-> was.alone /\ ~words /\ ~up]

Grow == signed = "none" /\ stated < Top /\ stated' = stated + 1 /\ UNCHANGED <<c, lied, signed, paidAmt, over, back>>

\* the dishonest holders gather the judges' words and add their own: over a statement, under "split" over none
Collect(x) ==
  /\ signed = "none" /\ x <= stated /\ x \notin lied /\ Split = (x = 0)
  /\ Cardinality({j \in Judges : Split \/ c[j].amt = x}) + Liars >= Need
  /\ lied' = lied \cup {x} /\ UNCHANGED <<c, stated, signed, paidAmt, over, back>>

\* they post a claim to one holder; an honest holder passes on what it holds, a judge with the statement
Post(t, v, x, w) ==
  /\ signed = "none" /\ x <= stated /\ (w => WordsAt(x) \in lied)
  /\ c' = [c EXCEPT ![t] = Door(t, v, x, TRUE, w)] /\ c' # c
  /\ UNCHANGED <<stated, lied, signed, paidAmt, over, back>>
Tell(f, t) ==
  /\ signed = "none" /\ c[f].has
  /\ c' = [c EXCEPT ![t] = Door(t, c[f].ver, c[f].amt, f \in Judges, c[f].words)] /\ c' # c
  /\ UNCHANGED <<stated, lied, signed, paidAmt, over, back>>

\* the honest words a judge's ask finds: of every judge that holds no larger statement; under "split" of every judge
Say(h, held) == Cardinality({k \in Judges : Split \/ held[k].amt = c[h].amt})
\* a judge asks every holder for its word: the ask carries the claim
Bear(h) ==
  /\ signed = "none" /\ h \in Judges /\ ~c[h].words
  /\ LET heard == [k \in Honest |-> IF k = h THEN c[h] ELSE Door(k, c[h].ver, c[h].amt, TRUE, FALSE)]
     IN \E d \in 0..Liars :
          c' = [heard EXCEPT ![h] = IF Say(h, heard) + d >= Need THEN [@ EXCEPT !.words = TRUE, !.alone = FALSE] ELSE [@ EXCEPT !.alone = TRUE]]
  /\ c' # c /\ UNCHANGED <<stated, lied, signed, paidAmt, over, back>>

\* "split": the largest amount that Attests holders attest. An attestation names ONE statement by its hash, which for one ticket is its amount: each
\* judge attests the statement it holds and no smaller one, d dishonest ones any amount they choose
Attested(d) ==
  LET ok == {x \in 1..Fake : Cardinality({j \in Judges : c[j].amt = x}) + d >= Attests}
  IN IF ok = {} THEN 0 ELSE CHOOSE x \in ok : \A y \in ok : y <= x
\* a holder that cannot judge collects the attestations, from refusals or by asking
Attest(n) ==
  /\ signed = "none" /\ Split /\ n \in Blind /\ c[n].has
  /\ \E d \in 0..Liars : Attested(d) > c[n].amt /\ c' = [c EXCEPT ![n].amt = Attested(d)]
  /\ UNCHANGED <<stated, lied, signed, paidAmt, over, back>>

\* A DAY HAS PASSED FOR h: every pass-on reached it, and the honest holders asked again add nothing
Calm(h) ==
  /\ \A f \in Honest \ {h} : c[f].has => Door(h, c[f].ver, c[f].amt, f \in Judges, c[f].words) = c[h]
  /\ c[h].has => c[h].words \/ Cardinality({k \in Judges : Split \/ c[k].amt <= c[h].amt}) < Need
  /\ Split /\ h \in Blind /\ c[h].has => Attested(0) <= c[h].amt
\* it holds the claim and lists it nowhere yet: alone, or under "split" without an amount
Apart(me) == me.has /\ (me.alone \/ me.amt = 0)

Own(h) == IF c[h].has /\ ~Apart(c[h]) THEN Entry(c[h].ver, c[h].amt) ELSE Out

\* holder h asked to sign list L, whose claim comes with its statement (st) and the words (lw) or not. kn: h still remembers the smaller statement
Agrees(h, L, st, lw, kn) ==
  LET me == IF L.with THEN Door(h, L.ver, L.amt, st, lw) ELSE c[h]
      knows == c[h].has /\ c[h].ver = L.ver /\ (Split \/ c[h].amt = L.amt)
      took == ~L.with \/ ((h \in Judges \/ lw \/ knows) /\ (Split \/ ~(Whole /\ me.amt = Top /\ ~kn)))
      built == IF ~me.has \/ me.amt = 0 \/ (~L.with /\ me.alone) THEN Out
               ELSE IF ~L.with THEN Entry(me.ver, me.amt)
               ELSE IF Split THEN Entry(Min(L.ver, me.ver), me.amt)
               ELSE IF me.alone /\ Rule = "nothing" THEN Entry(L.ver, L.amt)
               ELSE Entry(Min(L.ver, me.ver), IF me.alone THEN L.amt ELSE Max(L.amt, me.amt))
      waits == Apart(me) /\ ~L.with /\ ~Calm(h)
  IN took /\ built = L /\ ~waits

\* a list is asked for; mine: the honest asker, none where the dishonest ask
Close(L, st, lw, mine) ==
  LET yes == {h \in Honest \ mine : \E kn \in BOOLEAN : Agrees(h, L, st, lw, kn)}
  IN /\ signed = "none"
     /\ \E d \in 0..Liars : Cardinality(yes) + Cardinality(mine) + d >= Need
     /\ signed' = IF L.with THEN "with" ELSE "without"
     /\ paidAmt' = IF L.with THEN L.amt ELSE 0
     /\ over' = (L.with /\ \E h \in yes : c[h].amt > L.amt)
     /\ back' = (L.with /\ \E h \in yes : c[h].has /\ c[h].ver < L.ver)
     /\ UNCHANGED <<c, stated, lied>>
AskHonest(a) == (Apart(c[a]) => Calm(a)) /\ Close(Own(a), a \in Judges, c[a].has /\ c[a].words, {a})
AskLiars == \E with \in BOOLEAN, v \in 1..Stamps, x \in 1..Fake, w \in BOOLEAN :
  /\ x <= stated \/ Split
  /\ w => WordsAt(x) \in lied
  /\ Close(IF with THEN Entry(v, x) ELSE Out, x <= stated, w, {})

Next ==
  \/ Grow \/ AskLiars \/ \E x \in 0..Top : Collect(x)
  \/ \E h \in Honest : Bear(h) \/ Attest(h) \/ AskHonest(h) \/ (\E f \in Honest : Tell(f, h)) \/ \E v \in 1..Stamps, x \in 1..Top, w \in BOOLEAN : Post(h, v, x, w)
Spec == Init /\ [][Next]_vars

\* NOTHING MORE COMES BY ITSELF: every claim is passed on and asked for, and the dishonest holders are silent from here on
Fix == \A h \in Honest : Calm(h) /\ (h \in Judges /\ ~c[h].words => c[h].alone)

\* the honest holders sign one list in the end, whatever was posted before in which order; and no list waits longer than the day
OneList == signed = "none" /\ Fix =>
  \E a \in Honest : Cardinality({h \in Honest \ {a} : Agrees(h, Own(a), a \in Judges, c[a].has /\ c[a].words, FALSE)}) + 1 >= Need
\* no honest holder signs a claim at less than the largest statement it holds: nobody is paid more than the round's seats state
NotOverpaid == ~over
\* no honest holder signs a later version of a claim than it holds: the claim keeps its place
PlaceKept == ~back
\* a claim every honest holder can judge is in the closing list, whoever asks
HonestIn == Blind = {} => signed # "without"
\* "split": a claim with the words somewhere ends with the words everywhere, at the judges' statement and stamp: a statement that grows loses it nowhere
AdmittedIn == signed = "none" /\ Fix /\ (\E h \in Honest : c[h].words) =>
  \A h \in Honest, j \in Judges : c[h].words /\ c[h].amt = c[j].amt /\ c[h].ver = c[j].ver
\* no honest holder holds an amount the round's seats did not sign
NoMadeUp == \A h \in Honest : c[h].amt <= stated
\* EMPTY CHECKS: must fail
NoneApart == ~(signed = "none" /\ Fix /\ \E j \in Judges, n \in Blind : c[j].alone /\ c[j].amt = Top /\ c[n].has /\ c[n].amt = 1)
NoneGrownPaid == ~(signed = "with" /\ paidAmt = Top)
NoneWithout == signed # "without"
NoneAlone == \A j \in Judges : ~c[j].alone
NoneSettled == ~(signed = "none" /\ Fix /\ \A j \in Judges : c[j].amt = Top)
NoneAdmitted == ~(signed = "none" /\ Fix /\ \A h \in Honest : c[h].words /\ c[h].amt = Top)
NoneLeftOut == ~(signed = "none" /\ Fix /\ stated = Top /\ \A j \in Judges : c[j].alone)
NoneAhead == \A n \in Blind, j \in Judges : c[n].amt <= c[j].amt
====
