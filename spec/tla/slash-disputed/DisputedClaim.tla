---- MODULE DisputedClaim ----
\* One claim some honest holders can judge and others cannot, beside a good one every holder has (kanban #6149). README.md: actions and code.
\* A payout is signed by Need holders over one list, so the honest ones must come to the same list or nobody is paid.
EXTENDS Naturals, FiniteSets

CONSTANTS
  Honest,    \* the honest holders; one dishonest holder is beside them
  Need,      \* the signing threshold
  Rule,      \* "words": the words of Need holders decide the disputed claim. "insist": each holder insists on what it can judge (467dc83975)
  Carries,   \* the words travel with the claim: in a request, in a refusal, passed on
  Most       \* the honest asks after which the good claim is paid: two changes a holder (alone, then the words) and one

VARIABLES
  judges,    \* the honest holders that can judge the disputed claim
  words,     \* holder -> it holds the words of Need holders on it
  alone,     \* holder -> it asked for them and did not get enough
  asks,      \* the honest asks so far
  signed     \* the list that was signed: "none", or "with" / "without" the disputed claim. The good claim is in both

vars == <<judges, words, alone, asks, signed>>

Init ==
  /\ judges \in SUBSET Honest
  /\ words = [h \in Honest |-> FALSE] /\ alone = [h \in Honest |-> FALSE]
  /\ asks = 0 /\ signed = "none"

\* every honest judge gives its word to whoever asks; the dishonest holder to whom it likes
Enough(lie) == Cardinality(judges) + (IF lie THEN 1 ELSE 0) >= Need
Lists(h) == (h \in judges \/ words[h]) /\ ~alone[h]

\* a list with or without the claim comes to every holder, with the words or not. `lies`: whom the dishonest holder gives its word, `helps`: it signs
Round(with, brings, lies, helps) ==
  LET asksFirst(h) == Rule = "words" /\ ~with /\ h \in judges /\ ~words[h] /\ ~alone[h]
      wordsThen == [h \in Honest |-> words[h] \/ (with /\ brings) \/ (asksFirst(h) /\ Enough(lies[h]))]
      aloneThen == [h \in Honest |-> (alone[h] \/ asksFirst(h)) /\ ~wordsThen[h]]
      signs(h) == IF Rule = "insist" THEN with = (h \in judges)
                  ELSE IF with THEN h \in judges \/ wordsThen[h] ELSE ~wordsThen[h]
      ok == Cardinality({h \in Honest : signs(h)}) + (IF helps THEN 1 ELSE 0) >= Need
  IN [words |-> wordsThen, alone |-> aloneThen, signs |-> {h \in Honest : signs(h)}, ok |-> ok]

\* an honest holder asks with its own list; refused, it learns: the words of a claim it leaves out, or whether the holders decide the one it has
Ask(a) ==
  /\ signed = "none" /\ asks < Most /\ asks' = asks + 1
  /\ \E lies \in [Honest -> BOOLEAN], helps \in BOOLEAN :
       LET r == Round(Lists(a), Carries /\ words[a], lies, helps)
           handed == Carries /\ ~Lists(a) /\ \E h \in Honest : r.words[h]
           asksNow == Rule = "words" /\ Lists(a) /\ ~words[a] /\ r.signs # Honest
           has == r.words[a] \/ (~r.ok /\ (handed \/ (asksNow /\ Enough(lies[a]))))
       IN /\ signed' = IF r.ok THEN (IF Lists(a) THEN "with" ELSE "without") ELSE "none"
          /\ words' = [r.words EXCEPT ![a] = has]
          /\ alone' = [r.alone EXCEPT ![a] = ~has /\ (@ \/ (~r.ok /\ asksNow))]
  /\ UNCHANGED judges

\* the dishonest holder asks with the list it likes, and brings the words where there are enough with its own
AskDishonest ==
  /\ signed = "none"
  /\ \E with \in BOOLEAN, brings \in BOOLEAN, lies \in [Honest -> BOOLEAN] :
       /\ brings => (Rule = "words" /\ Enough(TRUE))
       /\ LET r == Round(with, brings, lies, TRUE)
          IN /\ signed' = IF r.ok THEN (IF with THEN "with" ELSE "without") ELSE "none"
             /\ words' = r.words /\ alone' = r.alone
  /\ UNCHANGED <<judges, asks>>

\* a claim alone is asked for again, and one with the words is passed on
Again(h) ==
  /\ Rule = "words" /\ signed = "none" /\ alone[h]
  /\ \E lie \in BOOLEAN : Enough(lie) /\ words' = [words EXCEPT ![h] = TRUE] /\ alone' = [alone EXCEPT ![h] = FALSE]
  /\ UNCHANGED <<judges, asks, signed>>
PassOn(h, k) ==
  /\ Carries /\ signed = "none" /\ words[h]
  /\ words' = [words EXCEPT ![k] = TRUE] /\ alone' = [alone EXCEPT ![k] = FALSE]
  /\ UNCHANGED <<judges, asks, signed>>

Next == AskDishonest \/ \E h \in Honest : Ask(h) \/ Again(h) \/ \E k \in Honest : PassOn(h, k)
Spec == Init /\ [][Next]_vars

\* the good claim is paid within Most honest asks, whoever makes them and whatever the dishonest holder does
GoodPaid == asks = Most => signed # "none"
\* a claim every honest holder can judge is in every signed list, whoever asks
HonestIn == signed = "without" => judges # Honest
\* a claim is paid only where Need holders, the dishonest one among them, said it stands
NotOnFewer == signed = "with" => Enough(TRUE)
\* EMPTY CHECKS: must fail
NoneWithout == ~(signed = "without" /\ judges # {})
NoneOnWords == ~(signed = "with" /\ judges # Honest)
====
