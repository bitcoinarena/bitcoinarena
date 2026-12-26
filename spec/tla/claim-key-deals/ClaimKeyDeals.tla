--------------------------- MODULE ClaimKeyDeals ---------------------------
(* What a seat keeps of one dishonest dealer, and whether the committee's claim key forms by the numbered attempts. See README.md. *)
EXTENDS Naturals, FiniteSets, Sequences, TLC

CONSTANTS
  Honest,         \* the honest members that are up
  Bad,            \* the dishonest member
  N, T,           \* seated members, threshold
  First, Second, Third, \* the honest members of the lowest ranks, in the order of their keys
  Place,          \* how many honest members propose before Bad does
  Attempts,       \* attempts until the end (at most 3)
  Rule,           \* "refuse" | "replace" | "replace_always"
  SignedDeals,    \* the deals Bad hands out signed
  UnsignedDeals,  \* the deals it hands out unsigned
  SignedLate,     \* it hands out signed deals after D as well
  InTime,         \* what a seat held signed before D is relayed to every seat before D
  LossUntil,      \* attempts below this one may end before every push and relay arrived
  BadProposes,    \* "all": silent, or one proposal to every seat | "some": any proposal to any seat
  Below40,        \* seats start with a round below version 40
  Restarts,       \* how many times a seat stops (it forgets the round's version until its next run)
  OneWrite,       \* a replace is one transaction
  Short,          \* the deals of Bad that are not dealt to exactly the committee
  LeftOut,        \* the honest members a short deal has no share for
  JudgesDeals,    \* a short deal counts as no deal: it is kept as the evidence, and no reader sees it
  StaleRuns,      \* a run acts on the deal it read before it waited, with the signature kept now
  TakeWrites      \* "atomic": a take is one step | it waits while the deal is opened, then "read_again": reads what is kept | "as_decided": it does so only from version 40

VARIABLES k, phase, kept, read, atD, pair, prop, sign, aband, key, v40, stops, open
vars == <<k, phase, kept, read, atD, pair, prop, sign, aband, key, v40, stops, open>>

\* Turn[k + 1] proposes attempt k
Turn == SubSeq(CASE Place = 0 -> <<Bad, First, Second>>
                 [] Place = 1 -> <<First, Bad, Second>>
                 [] Place = 2 -> <<First, Second, Bad>>
                 [] OTHER -> <<First, Second, Third>>, 1, Attempts)
Last == Attempts - 1
Tries == 0..Last
None == [d |-> "-", s |-> FALSE]
NoKey == [k |-> 99, q |-> "-"]
Need == N - T + 1
Free == Honest \ {Turn[i] : i \in 1..Attempts}
Sym == Permutations(Free)
\* where two of them have no share of the short deal (B2)
SymLeftOut == Permutations(Free \ LeftOut) \cup Permutations(LeftOut)

Init ==
  /\ k = 0 /\ phase = "deal"
  /\ kept = [h \in Honest |-> None]
  /\ read = [h \in Honest |-> "-"]
  /\ atD = [h \in Honest |-> FALSE]
  /\ pair = {}
  /\ prop = [j \in Tries |-> "-"]
  /\ sign = [h \in Honest |-> [j \in Tries |-> "-"]]
  /\ aband = [h \in Honest |-> {}]
  /\ key = [h \in Honest |-> NoKey]
  /\ v40 = [h \in Honest |-> ~Below40]
  /\ stops = 0
  /\ open = [h \in Honest |-> "-"]

(* ---- take() ---- *)
\* what every reader of the kept deals takes for a deal
Whole(d) == JudgesDeals => d \notin Short
\* without the rule: a member the deal has no share for opens nothing, so it keeps nothing, and has nothing to complain with
CannotOpen(h, d) == ~JudgesDeals /\ d \in Short /\ h \in LeftOut
Named(h, d) == \E j \in Tries : sign[h][j] = d \/ (Turn[j + 1] = h /\ prop[j] = d)
MayReplace(h) ==
  /\ v40[h]
  /\ \/ Rule = "replace_always"
     \/ Rule = "replace" /\ key[h] = NoKey /\ ~Named(h, kept[h].d)

\* what h keeps after a signed deal d reached it: <<kept, holds the pair>>
Signed(h, d) ==
  IF h \in pair THEN {<<kept[h], TRUE>>}
  ELSE IF kept[h].s /\ kept[h].d # d THEN {<<kept[h], TRUE>>}
  ELSE IF CannotOpen(h, d) THEN {<<kept[h], FALSE>>}
  ELSE IF kept[h].d = "-" \/ kept[h].d = d THEN {<<[d |-> d, s |-> TRUE], FALSE>>}
  ELSE IF MayReplace(h) THEN {<<[d |-> d, s |-> TRUE], FALSE>>}
         \cup (IF OneWrite THEN {} ELSE {<<[d |-> kept[h].d, s |-> TRUE], FALSE>>})
  ELSE {<<kept[h], FALSE>>}

Take(h, d) == \E r \in Signed(h, d) :
  /\ kept' = [kept EXCEPT ![h] = r[1]]
  /\ pair' = IF r[2] THEN pair \cup {h} ELSE pair

GiveSigned(h, d) ==
  /\ phase = "deal" \/ (phase = "try" /\ SignedLate)
  /\ d \in SignedDeals
  /\ Take(h, d)
  /\ UNCHANGED <<k, phase, atD, prop, sign, aband, key, v40, stops, read, open>>

\* the same in two steps: the take decides and waits, then writes
Opens(h, d) ==
  /\ TakeWrites # "atomic" /\ open[h] = "-" /\ h \notin pair
  /\ phase = "deal" \/ (phase = "try" /\ SignedLate)
  /\ d \in SignedDeals
  /\ kept[h].d = "-" \/ (kept[h].d # d /\ ~kept[h].s /\ MayReplace(h))
  /\ open' = [open EXCEPT ![h] = d]
  /\ UNCHANGED <<k, phase, kept, atD, pair, prop, sign, aband, key, v40, stops, read>>

Written(h, d) ==
  IF TakeWrites = "as_decided" /\ ~v40[h] /\ kept[h].d \notin {"-", d} THEN {<<[d |-> kept[h].d, s |-> TRUE], h \in pair>>}
  ELSE Signed(h, d)

Writes(h) ==
  /\ open[h] # "-"
  /\ \E r \in Written(h, open[h]) :
       /\ kept' = [kept EXCEPT ![h] = r[1]]
       /\ pair' = IF r[2] THEN pair \cup {h} ELSE pair
  /\ open' = [open EXCEPT ![h] = "-"]
  /\ UNCHANGED <<k, phase, atD, prop, sign, aband, key, v40, stops, read>>

GiveUnsigned(h, d) ==
  /\ phase \in {"deal", "try"} /\ d \in UnsignedDeals
  /\ kept[h].d = "-" /\ h \notin pair /\ key[h] = NoKey /\ Whole(d) /\ ~CannotOpen(h, d)
  /\ kept' = [kept EXCEPT ![h] = [d |-> d, s |-> FALSE]]
  /\ UNCHANGED <<k, phase, atD, pair, prop, sign, aband, key, v40, stops, read, open>>

\* a run of g: its signed deals to every peer, a short one too; its bundle with both halves of a pair
Relay(g, h) ==
  /\ phase \in {"deal", "try"} /\ g # h
  /\ IF g \in pair THEN pair' = pair \cup {h} /\ UNCHANGED kept
     ELSE kept[g].s /\ Take(h, kept[g].d)
  /\ UNCHANGED <<k, phase, atD, prop, sign, aband, key, v40, stops, read, open>>

Relayed == \A g, h \in Honest : g # h =>
  /\ g \in pair => h \in pair
  /\ g \notin pair /\ kept[g].s => \A r \in Signed(h, kept[g].d) : r[1] = kept[h] /\ (r[2] <=> h \in pair)

NextRun(h) == phase \in {"deal", "try"} /\ ~v40[h] /\ v40' = [v40 EXCEPT ![h] = TRUE]
  /\ UNCHANGED <<k, phase, kept, atD, pair, prop, sign, aband, key, stops, read, open>>
Stop(h) == phase \in {"deal", "try"} /\ stops < Restarts /\ v40[h] /\ stops' = stops + 1 /\ v40' = [v40 EXCEPT ![h] = FALSE]
  /\ open' = [open EXCEPT ![h] = "-"]
  /\ UNCHANGED <<k, phase, kept, atD, pair, prop, sign, aband, key, read>>
\* an earlier clock of a later key epoch, before D: the version is forgotten and a take that waits goes on
Forget(h) == phase = "deal" /\ TakeWrites # "atomic" /\ stops < Restarts /\ v40[h] /\ stops' = stops + 1 /\ v40' = [v40 EXCEPT ![h] = FALSE]
  /\ UNCHANGED <<k, phase, kept, atD, pair, prop, sign, aband, key, read, open>>

Deadline ==
  /\ phase = "deal"
  /\ InTime => Relayed /\ \A h \in Honest : v40[h]
  /\ phase' = "try"
  /\ atD' = [h \in Honest |-> kept[h].s /\ h \notin pair /\ Whole(kept[h].d)]
  /\ UNCHANGED <<k, kept, pair, prop, sign, aband, key, v40, stops, read, open>>

(* ---- finishAttempts() ---- *)
\* a run reads the kept deals, then waits for its peers
Read(h) == /\ StaleRuns /\ phase = "try" /\ read[h] # kept[h].d /\ read' = [read EXCEPT ![h] = kept[h].d]
  /\ UNCHANGED <<k, phase, kept, atD, pair, prop, sign, aband, key, v40, stops, open>>
DealOf(h) == IF StaleRuns THEN read[h] ELSE kept[h].d
Counts(h) == h \notin pair /\ DealOf(h) # "-" /\ Whole(DealOf(h)) /\ (kept[h].s \/ (~v40[h] /\ Cardinality(Honest) < T))
Quit(j) == {h \in Honest : j \in aband[h]}
\* Bad signs or holds back its ABANDON as it likes
MayBeDead(j) == Cardinality(Quit(j)) + 1 >= Need
IsDead(j) == Cardinality(Quit(j)) >= Need
LastSigned(h) == {j \in Tries : sign[h][j] # "-" /\ \A i \in Tries : i > j => sign[h][i] = "-"}

ProposesQ(p, q) == IF p = Bad THEN q \in {"no"} \cup SignedDeals \cup UnsignedDeals
  ELSE \/ q = DealOf(p) /\ Counts(p)
       \/ q = "no" /\ (~Counts(p) \/ ~atD[p]) /\ Cardinality(Honest) >= T

Propose(q) ==
  /\ phase = "try" /\ prop[k] = "-"
  /\ Turn[k + 1] = Bad => BadProposes = "all"
  /\ Turn[k + 1] # Bad => key[Turn[k + 1]] = NoKey
  /\ k > 0 => MayBeDead(k - 1)
  /\ ProposesQ(Turn[k + 1], q)
  /\ prop' = [prop EXCEPT ![k] = q]
  /\ UNCHANGED <<k, phase, kept, atD, pair, sign, aband, key, v40, stops, read, open>>

MaySign(h, q, dead(_)) ==
  /\ key[h] = NoKey /\ sign[h][k] = "-"
  /\ \A j \in LastSigned(h) : k >= j + 2 /\ dead(j)
  /\ IF q = "no" THEN ~atD[h] \/ h \in pair ELSE Counts(h) /\ DealOf(h) = q

Shown(q) == IF Turn[k + 1] = Bad /\ BadProposes = "some"
            THEN q \in {"no"} \cup SignedDeals \cup UnsignedDeals /\ (k > 0 => MayBeDead(k - 1)) ELSE q # "-" /\ prop[k] = q

\* the push carries the dealing it names
Pushed(h, q) ==
  /\ phase = "try" /\ Shown(q) /\ q \in SignedDeals /\ key[h] = NoKey
  /\ Turn[k + 1] # Bad => kept[Turn[k + 1]].s
  /\ Take(h, q)
  /\ UNCHANGED <<k, phase, atD, prop, sign, aband, key, v40, stops, read, open>>

\* a proposal counts only with its proposer's own SIGN (ruling #4352 B3)
ProposerSigned(h, q) == Turn[k + 1] \notin {Bad, h} => sign[Turn[k + 1]][k] = q

Answer(h, q) ==
  /\ phase = "try" /\ Shown(q) /\ ProposerSigned(h, q) /\ MaySign(h, q, MayBeDead)
  /\ sign' = [sign EXCEPT ![h][k] = q]
  /\ UNCHANGED <<k, phase, kept, atD, pair, prop, aband, key, v40, stops, read, open>>

Signers(j, q) == {h \in Honest : sign[h][j] = q}
Formed(j, q) == \E h \in Honest : key[h] = [k |-> j, q |-> q]
\* Bad's own SIGN counts only where it is in Q, and only if it shows it
MayForm(j, q) == Cardinality(Signers(j, q)) + (IF q = "no" THEN 0 ELSE 1) >= T
MustForm(j, q) == Cardinality(Signers(j, q)) >= T \/ Formed(j, q)
Has(h, q) == q = "no" \/ (h \notin pair /\ kept[h].d = q /\ Whole(q))

Form(h, j, q) ==
  /\ phase = "try" /\ key[h] = NoKey /\ MayForm(j, q) /\ Has(h, q)
  /\ key' = [key EXCEPT ![h] = [k |-> j, q |-> q]]
  /\ UNCHANGED <<k, phase, kept, atD, pair, prop, sign, aband, v40, stops, read, open>>

\* every message between honest seats arrived in this window
Arrived ==
  /\ Relayed /\ \A h \in Honest : v40[h]
  /\ Turn[k + 1] # Bad /\ key[Turn[k + 1]] = NoKey /\ (k > 0 => IsDead(k - 1))
       /\ (Counts(Turn[k + 1]) \/ Cardinality(Honest) >= T) => prop[k] # "-"
  /\ \A q \in {"no", "A", "B"} : (BadProposes = "all" \/ Turn[k + 1] # Bad) /\ prop[k] = q =>
       \A h \in Honest : /\ ~(ProposerSigned(h, q) /\ MaySign(h, q, IsDead))
                         /\ q \in SignedDeals /\ key[h] = NoKey => \A r \in Signed(h, q) : r[1] = kept[h] /\ (r[2] <=> h \in pair)
  /\ \A j \in Tries, q \in {"no", "A", "B"}, h \in Honest : MustForm(j, q) /\ Has(h, q) => key[h] # NoKey

WindowEnds ==
  /\ phase = "try"
  /\ k >= LossUntil => Arrived
  /\ aband' = [h \in Honest |-> IF sign[h][k] = "-" /\ key[h] = NoKey THEN aband[h] \cup {k} ELSE aband[h]]
  /\ IF k = Last THEN phase' = "end" /\ UNCHANGED k ELSE k' = k + 1 /\ UNCHANGED phase
  /\ UNCHANGED <<kept, atD, pair, prop, sign, key, v40, stops, read, open>>

Next ==
  \/ Deadline \/ WindowEnds
  \/ \E q \in {"no", "A", "B"} : Propose(q)
  \/ \E h \in Honest :
       \/ NextRun(h) \/ Stop(h) \/ Forget(h) \/ Read(h) \/ Writes(h)
       \/ \E d \in {"A", "B"} : GiveSigned(h, d) \/ GiveUnsigned(h, d) \/ Opens(h, d)
       \/ \E g \in Honest : Relay(g, h)
       \/ \E q \in {"no", "A", "B"} : Pushed(h, q) \/ Answer(h, q)
       \/ \E j \in Tries, q \in {"no", "A", "B"} : Form(h, j, q)

Spec == Init /\ [][Next]_vars

(* ---- properties ---- *)
Holders == {h \in Honest : key[h] # NoKey}
\* at the end at least T honest members hold a share
P1_KeyForms == phase = "end" => Cardinality(Holders) >= T
\* two honest seats never hold two keys
P2_OneKey == \A g, h \in Holders : key[g] = key[h]
\* a seat still holds the deal of every set it signed or proposed, and of the key it holds
P3_KeepsWhatItNamed == \A h \in Honest \ pair :
  /\ \A j \in Tries : sign[h][j] \in {"A", "B"} => kept[h].d = sign[h][j]
  /\ key[h].q \in {"A", "B"} => kept[h].d = key[h].q
\* what a seat takes for signed is a deal the dealer signed
P4_SignatureFits == \A h \in Honest : kept[h].s => kept[h].d \in SignedDeals
\* from version 40 no honest seat names or signs an unsigned deal
P5_OnlySignedNamed == \A h \in Honest, j \in Tries : sign[h][j] \in {"A", "B"} => sign[h][j] \in SignedDeals

\* no honest seat signs a set with a short deal, or holds a share made with one
P6_OnlyWholeNamed == \A h \in Honest : key[h].q \notin Short /\ \A j \in Tries : sign[h][j] \notin Short

(* ---- "this never happens", for the *_reached partners ---- *)
W_NoSplit == ~(phase = "try" /\ Cardinality({h \in Honest : kept[h].s}) >= 3 /\ Cardinality({h \in Honest : kept[h].d # "-" /\ ~kept[h].s}) >= 3)
W_NoReplace == [][\A h \in Honest : kept[h].d # "-" => kept'[h].d = kept[h].d]_vars
W_NoneLeftOut == ~(phase = "end" /\ Cardinality(Holders) = Cardinality(Honest) /\ pair = Honest)
W_NoKeyWithBad == \A h \in Honest : key[h].q \notin {"A", "B"}
W_NotForgottenInATake == \A h \in Honest : ~(open[h] # "-" /\ ~v40[h] /\ kept[h].d # "-" /\ ~kept[h].s)
W_NoShortKept == ~(phase = "end" /\ Cardinality(Holders) = Cardinality(Honest) /\ \A h \in Honest : h \notin pair /\ kept[h].d \in Short)
W_NotShortFirst == \A h \in Honest : pair = {h} => kept[h].d \notin Short
W_NotShortSecond == \A h \in Honest : pair = {h} => kept[h].d \in Short
W_NoUnsignedNamed == \A h \in Honest, j \in Tries : sign[h][j] # "B"
=============================================================================
