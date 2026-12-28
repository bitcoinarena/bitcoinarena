---------------------------- MODULE ThreeBonds ----------------------------
(* One bond of a round after the other, three bonds in one order (kanban #7530): what the end of the wait frees. *)
EXTENDS Naturals, FiniteSets

CONSTANTS Holders, Threshold,
          Filed1,      \* when bond 1's table can be sent: "any", "never"
          Ends,        \* "none": no end; "one": one end for the round, every unspent bond is given up at once; "each": bond by bond, in order,
                       \* the next only when every bond before it is spent, back or given up
          Counted      \* "mempool" or "block"

VARIABLES loss, own, ready, out, mined, counted, given
vars == <<loss, own, ready, out, mined, counted, given>>
B == 1..3
Tables == {"zero", "full"}
Bytes(x) == IF x = "blind" THEN "zero" ELSE x
Filed(b) == IF b = 1 THEN Filed1 ELSE "any"
Fact(b) == IF out[b] = "back" THEN "back" ELSE IF out[b] \in Tables /\ (Counted = "mempool" \/ mined[b]) THEN out[b] ELSE "none"
Settled(b) == Fact(b) # "none" \/ b \in given
\* a fact for every earlier bond, or it is given up: then it counts as nothing
Counts(b) == IF \E e \in B : e < b /\ ~Settled(e) THEN "wait"
             ELSE IF \E e \in B : e < b /\ Fact(e) = "full" THEN "full" ELSE "zero"

Init == /\ loss = FALSE /\ own = [b \in B |-> [h \in Holders |-> "none"]] /\ ready = [b \in B |-> {}] /\ out = [b \in B |-> "none"]
        /\ mined = [b \in B |-> FALSE] /\ counted = [b \in B |-> FALSE] /\ given = {}
LossIn == ~loss /\ loss' = TRUE /\ UNCHANGED <<own, ready, out, mined, counted, given>>
Build(h, b) == /\ out[b] = "none" /\ Counts(b) # "wait"
               /\ own' = [own EXCEPT ![b][h] = IF ~loss THEN "blind" ELSE IF Counts(b) = "zero" THEN "full" ELSE "zero"]
               /\ UNCHANGED <<loss, ready, out, mined, counted, given>>
Sign(b, S, t) == /\ out[b] = "none" /\ Cardinality(S) >= Threshold /\ Counts(b) # "wait" /\ \A h \in S : Bytes(own[b][h]) = t
                 /\ ready' = [ready EXCEPT ![b] = @ \cup {t}] /\ counted' = [counted EXCEPT ![b] = @ \/ \E h \in S : own[b][h] = "zero"]
                 /\ UNCHANGED <<loss, own, out, mined, given>>
Send(b, t) == /\ t \in ready[b] /\ out[b] = "none" /\ Filed(b) # "never" /\ out' = [out EXCEPT ![b] = t]
              /\ UNCHANGED <<loss, own, ready, mined, counted, given>>
Mine(b) == /\ out[b] \in Tables /\ ~mined[b] /\ mined' = [mined EXCEPT ![b] = TRUE] /\ UNCHANGED <<loss, own, ready, out, counted, given>>
\* the wait ends only where a bond stands in the way: one that can be filed is out long before
EndOne == /\ Ends = "one" /\ given = {} /\ (\E b \in B : Filed(b) # "any" /\ out[b] = "none") /\ given' = {b \in B : out[b] = "none"}
          /\ UNCHANGED <<loss, own, ready, out, mined, counted>>
EndEach(b) == /\ Ends = "each" /\ b \notin given /\ out[b] = "none" /\ Filed(b) # "any" /\ (\A e \in B : e < b => Settled(e))
              /\ given' = given \cup {b} /\ UNCHANGED <<loss, own, ready, out, mined, counted>>
Back(b) == /\ b \in given /\ out[b] = "none" /\ Filed(b) = "never" /\ out' = [out EXCEPT ![b] = "back"] /\ mined' = [mined EXCEPT ![b] = TRUE]
           /\ UNCHANGED <<loss, own, ready, counted, given>>
Next == \/ LossIn \/ EndOne
        \/ \E b \in B : \/ Mine(b) \/ Back(b) \/ EndEach(b)
                        \/ \E h \in Holders : Build(h, b)
                        \/ \E S \in SUBSET Holders, t \in Tables : Sign(b, S, t)
                        \/ \E t \in Tables : Send(b, t)
Spec == /\ Init /\ [][Next]_vars /\ WF_vars(EndOne)
        /\ \A b \in B : /\ \A h \in Holders : WF_vars(Build(h, b))
                        /\ WF_vars(EndEach(b)) /\ WF_vars(\E t \in Tables : Sign(b, Holders, t)) /\ WF_vars(\E t \in Tables : Send(b, t)) /\ WF_vars(Mine(b))
NeverTwice == Cardinality({b \in B : out[b] = "full"}) <= 1
NeverNothing == ~((\A b \in B : out[b] \in {"zero", "back"}) /\ (\E b \in B : out[b] = "zero" /\ counted[b]))
AllOut == <>(\A b \in B : out[b] # "none" \/ Filed(b) = "never")
=============================================================================
