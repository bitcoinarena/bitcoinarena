---------------------------- MODULE OneAfterOther ----------------------------
(* One bond of a round after the other (kanban #7530): a later bond's table is built, signed and offered only when the earlier one is spent in a block, back
   with its owner, or given up. README.md says what each scenario shows and what the model takes as given. *)
EXTENDS Naturals, FiniteSets

CONSTANTS Holders, Threshold,
          Rev,         \* the holders that count bond 2 before bond 1; every other holder counts bond 1 first
          Offences,    \* 1: both bonds are slashed for one offence and read one loss; 2: each for its own, read apart
          Counted,     \* when a spend of the earlier hold counts: "mempool" (on its way) or "block"
          Drops,       \* how often the nodes drop a spend that is on its way
          Reorgs,      \* how often a replaced tip has another table of a hold in its block
          Filed1, Filed2,  \* when that bond's table can be sent: "any", "never", "afterEnd"
          Ends,        \* the wait has an end
          After        \* what an earlier bond that is still unspent counts as after the end: "nothing", or "build" (this holder's newest build of it)

VARIABLES loss,        \* bond -> its offence's loss is read
          own,         \* bond -> holder -> its newest build of that bond's table: "blind" built before the loss was read, "zero" built with it read and an
                       \* earlier payment counted (both pay the player nothing: the same bytes), "full" pays the whole loss
          ready,       \* bond -> the tables with the threshold: signatures stay on offer, whoever gathered a table can send it while the hold is unspent
          out,         \* bond -> what spent its hold: a table, "back" with its owner, or "none"
          mined,
          counted,     \* bond -> somebody signed its table that pays nothing with the loss read: it counted an earlier payment
          drops, reorgs, ended

vars == <<loss, own, ready, out, mined, counted, drops, reorgs, ended>>
B == {1, 2}
Other(b) == 3 - b
Tables == {"zero", "full"}
Bytes(x) == IF x = "blind" THEN "zero" ELSE x
Filed(b) == IF b = 1 THEN Filed1 ELSE Filed2
First(h) == IF h \in Rev THEN 2 ELSE 1
\* what spent bond b's hold, as a holder's own node shows it
Fact(b) == IF out[b] = "back" THEN "back" ELSE IF out[b] \in Tables /\ (Counted = "mempool" \/ mined[b]) THEN out[b] ELSE "none"
\* what h counts as paid before bond b: nothing before its first; a fact for the other; a wait while that one is unspent and the wait has not ended
Counts(h, b) == IF b = First(h) THEN "zero"
                ELSE IF Fact(Other(b)) # "none" THEN (IF Fact(Other(b)) = "full" THEN "full" ELSE "zero")
                ELSE IF ~ended THEN "wait"
                ELSE IF After = "nothing" THEN "zero"
                ELSE IF own[Other(b)][h] = "none" THEN "wait" ELSE Bytes(own[Other(b)][h])

Init == /\ loss = [b \in B |-> FALSE] /\ own = [b \in B |-> [h \in Holders |-> "none"]] /\ ready = [b \in B |-> {}]
        /\ out = [b \in B |-> "none"] /\ mined = [b \in B |-> FALSE] /\ counted = [b \in B |-> FALSE] /\ drops = 0 /\ reorgs = 0 /\ ended = FALSE

LossIn(b) == /\ ~loss[b] /\ loss' = IF Offences = 1 THEN [x \in B |-> TRUE] ELSE [loss EXCEPT ![b] = TRUE]
             /\ UNCHANGED <<own, ready, out, mined, counted, drops, reorgs, ended>>
\* a pass builds the table: each build reads the loss for itself
Build(h, b) == /\ out[b] = "none" /\ Counts(h, b) # "wait"
               /\ own' = [own EXCEPT ![b][h] = IF ~loss[b] THEN "blind" ELSE IF Counts(h, b) = "zero" THEN "full" ELSE "zero"]
               /\ UNCHANGED <<loss, ready, out, mined, counted, drops, reorgs, ended>>
\* a filer asks: who has that table as its own, and does not wait, signs it
Sign(b, S, t) == /\ out[b] = "none" /\ Cardinality(S) >= Threshold /\ \A h \in S : Bytes(own[b][h]) = t /\ Counts(h, b) # "wait"
                 /\ ready' = [ready EXCEPT ![b] = @ \cup {t}]
                 /\ counted' = [counted EXCEPT ![b] = @ \/ \E h \in S : own[b][h] = "zero"]
                 /\ UNCHANGED <<loss, own, out, mined, drops, reorgs, ended>>
Send(b, t) == /\ t \in ready[b] /\ out[b] = "none" /\ Filed(b) # "never" /\ (Filed(b) = "afterEnd" => ended)
              /\ out' = [out EXCEPT ![b] = t]
              /\ UNCHANGED <<loss, own, ready, mined, counted, drops, reorgs, ended>>
Mine(b) == /\ out[b] \in Tables /\ ~mined[b] /\ mined' = [mined EXCEPT ![b] = TRUE]
           /\ UNCHANGED <<loss, own, ready, out, counted, drops, reorgs, ended>>
Drop(b) == /\ out[b] \in Tables /\ ~mined[b] /\ drops < Drops /\ out' = [out EXCEPT ![b] = "none"] /\ drops' = drops + 1
           /\ UNCHANGED <<loss, own, ready, mined, counted, reorgs, ended>>
\* a replaced tip: the block has another table of that hold, one that had the threshold too
Replace(b) == /\ mined[b] /\ out[b] \in Tables /\ reorgs < Reorgs /\ reorgs' = reorgs + 1
              /\ \E t \in ready[b] \ {out[b]} : out' = [out EXCEPT ![b] = t]
              /\ UNCHANGED <<loss, own, ready, mined, counted, drops, ended>>
End == /\ Ends /\ ~ended /\ ended' = TRUE /\ UNCHANGED <<loss, own, ready, out, mined, counted, drops, reorgs>>
\* the owner's leaf opens after the end of the wait
Back(b) == /\ ended /\ out[b] = "none" /\ out' = [out EXCEPT ![b] = "back"] /\ mined' = [mined EXCEPT ![b] = TRUE]
           /\ UNCHANGED <<loss, own, ready, counted, drops, reorgs, ended>>

Next == \/ End
        \/ \E b \in B : \/ LossIn(b) \/ Mine(b) \/ Drop(b) \/ Replace(b) \/ Back(b)
                        \/ \E h \in Holders : Build(h, b)
                        \/ \E S \in SUBSET Holders, t \in Tables : Sign(b, S, t)
                        \/ \E t \in Tables : Send(b, t)
Spec == /\ Init /\ [][Next]_vars /\ WF_vars(End)
        /\ \A b \in B : /\ \A h \in Holders : WF_vars(Build(h, b))
                        /\ WF_vars(\E t \in Tables : Sign(b, Holders, t)) /\ WF_vars(\E t \in Tables : Send(b, t)) /\ WF_vars(Mine(b))

\* no two bonds pay the loss
NeverTwice == ~(out[1] = "full" /\ out[2] = "full")
\* no bond pays the loss, though somebody signed a table that pays nothing with the loss read: it counted a payment that never went out.
\* (A table every signer built before the loss was read can still go out after it: a signer's table is as old as its last pass.)
NeverNothing == ~((\A b \in B : out[b] \in {"zero", "back"}) /\ (\E b \in B : out[b] = "zero" /\ counted[b]))
\* every bond that can be filed goes out
AllOut == <>(\A b \in B : out[b] # "none" \/ Filed(b) = "never")
=============================================================================
