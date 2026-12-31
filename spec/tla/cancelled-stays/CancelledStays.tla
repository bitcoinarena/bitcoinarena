--------------------------- MODULE CancelledStays ---------------------------
(* One order of a market round, in two tabs of one browser (kanban #7814, #6086).
   Its press gets no answer, so the page says "not placed" and cancels it. From then on the order must stay cancelled: through a reload, in the other tab, for a post that was already chosen, for a yes that comes late.
   A step is what a page does between two waits. A cancel can reach the seats before the entry it cancels; it is then answered 404 and kept by nobody. *)
EXTENDS Naturals, FiniteSets
CONSTANTS Tabs, MaxReload,
  Where,     \* where the word of a given-up order stands. "record": on the lock's record, which every tab of the browser reads; "tab": in the tab's own session storage only: it outlives a reload
             \*    of that tab, no other tab sees it, and it goes with the tab; "none": in the page's memory only
  Recheck,   \* the record is read in the very step that posts; FALSE: only when the entry is chosen
  YesLooks,  \* a yes does nothing for an order with that word
  Resumes,   \* a page opened again goes on with the cancel it finds
  KeepsKey,  \* the order's key stays on the record; FALSE: gone once the order is noted as in or given up, so a page opened again cannot cancel
  OwnOnly,   \* a press gives up only an order it made; FALSE: also one it met on its way
  NoteFirst  \* the cancel is finished, and the next order let go, only once no other tab has anything left to send
VARIABLES st, cut, noted, key, has, asked, cancelled, bought, open, posts, cancels, tab, late, back, nre, ended, sentDead, saidDead, cutByOther, word
vars == <<st, cut, noted, key, has, asked, cancelled, bought, open, posts, cancels, tab, late, back, nre, ended, sentDead, saidDead, cutByOther, word>>
Idle == [pc |-> "idle", press |-> FALSE, made |-> FALSE]
Init == /\ st = "none" /\ cut = FALSE /\ noted = FALSE /\ key = TRUE /\ has = FALSE /\ asked = FALSE /\ cancelled = FALSE /\ bought = FALSE /\ open = TRUE /\ posts = 0 /\ cancels = 0
        /\ tab = [t \in Tabs |-> Idle] /\ late = {} /\ back = {} /\ nre = 0 /\ ended = FALSE /\ sentDead = FALSE /\ saidDead = FALSE /\ cutByOther = FALSE /\ word = {}
World == <<has, asked, cancelled, bought, open>>
Record == <<st, noted, key>>
Ghosts == <<sentDead, saidDead, cutByOther>>
\* `cut`: a page gave the order up. `noted`: its word stands where the rule puts it. On the record that is a step of its own, in the round's browser lock; in the tab or its memory it is the same step
Reads(t) == IF Where = "record" THEN noted ELSE Where = "tab" /\ t \in word          \* what tab t reads of it before it sends or counts
Finds(t) == Where # "none" /\ (Reads(t) \/ t \in word)                              \* what tab t finds of it when it is opened: its own session storage too

(* the seats, as one *)
Arrive == posts > 0 /\ posts' = posts - 1 /\ has' = (has \/ open) /\ UNCHANGED <<cut, asked, cancelled, bought, open, cancels, tab, late, back, nre, ended, word>> /\ UNCHANGED Record /\ UNCHANGED Ghosts
Lose == posts > 0 /\ posts' = posts - 1 /\ UNCHANGED <<cut, cancels, tab, late, back, nre, ended, word>> /\ UNCHANGED Record /\ UNCHANGED World /\ UNCHANGED Ghosts
CancelIn == cancels > 0 /\ cancels' = cancels - 1 /\ asked' = (asked \/ (has /\ open)) /\ UNCHANGED <<cut, has, cancelled, bought, open, posts, tab, late, back, nre, ended, word>> /\ UNCHANGED Record /\ UNCHANGED Ghosts
Batch == open /\ asked /\ ~cancelled /\ cancelled' = TRUE /\ UNCHANGED <<cut, has, asked, bought, open, posts, cancels, tab, late, back, nre, ended, word>> /\ UNCHANGED Record /\ UNCHANGED Ghosts
Trade == open /\ has /\ ~cancelled /\ ~bought /\ bought' = TRUE /\ UNCHANGED <<cut, has, asked, cancelled, open, posts, cancels, tab, late, back, nre, ended, word>> /\ UNCHANGED Record /\ UNCHANGED Ghosts
Close == open /\ open' = FALSE /\ UNCHANGED <<cut, has, asked, cancelled, bought, posts, cancels, tab, late, back, nre, ended, word>> /\ UNCHANGED Record /\ UNCHANGED Ghosts

(* a page: a press of the player, or its own sending of what is kept (after a reload, and every 30 s) *)
Press(t) == /\ open /\ tab[t].pc = "idle" /\ st \in {"none", "sent"} /\ ~Reads(t)
            /\ tab' = [tab EXCEPT ![t] = [pc |-> "chosen", press |-> TRUE, made |-> st = "none"]] /\ st' = "sent"
            /\ UNCHANGED <<cut, noted, key, posts, cancels, late, back, nre, ended, word>> /\ UNCHANGED World /\ UNCHANGED Ghosts
Self(t) == /\ open /\ tab[t].pc = "idle" /\ st = "sent" /\ ~Reads(t) /\ tab' = [tab EXCEPT ![t] = [pc |-> "chosen", press |-> FALSE, made |-> FALSE]]
           /\ UNCHANGED <<cut, posts, cancels, late, back, nre, ended, word>> /\ UNCHANGED Record /\ UNCHANGED World /\ UNCHANGED Ghosts
Post(t) == /\ tab[t].pc = "chosen"                                                  \* the proof is signed, the handout read: any time may have passed
           /\ IF ~open \/ (Recheck /\ Reads(t)) THEN tab' = [tab EXCEPT ![t] = Idle] /\ UNCHANGED <<posts, sentDead>>
              ELSE tab' = [tab EXCEPT ![t].pc = "wait"] /\ posts' = (IF posts < 2 THEN posts + 1 ELSE posts) /\ sentDead' = (sentDead \/ noted)
           /\ UNCHANGED <<cut, cancels, late, back, nre, ended, saidDead, cutByOther, word>> /\ UNCHANGED Record /\ UNCHANGED World
Again(t) == tab[t].pc = "wait" /\ open /\ tab' = [tab EXCEPT ![t].pc = "chosen"] /\ UNCHANGED <<cut, posts, cancels, late, back, nre, ended, word>> /\ UNCHANGED Record /\ UNCHANGED World /\ UNCHANGED Ghosts   \* one sending has many posts
Yes(t) == /\ tab[t].pc = "wait" \/ t \in late                                       \* a seat's 201, also for an entry whose cancel the seats hold; also after the join has ended. One step in the round's browser lock
          /\ has /\ ~(YesLooks /\ Reads(t)) /\ st' = "in" /\ key' = (key /\ KeepsKey) /\ saidDead' = (saidDead \/ (noted /\ ~bought))
          /\ UNCHANGED <<cut, noted, posts, cancels, tab, late, back, nre, ended, sentDead, cutByOther, word>> /\ UNCHANGED World
Owns(t) == tab[t].press /\ (tab[t].made \/ ~OwnOnly)
Ends(t) == /\ tab[t].pc = "wait" /\ (st = "in" \/ ~Owns(t)) /\ tab' = [tab EXCEPT ![t] = Idle] /\ late' = late \cup {t}     \* the join ends: placed, or nothing of its own to give up. Answers to its posts may still come
           /\ UNCHANGED <<cut, posts, cancels, back, nre, ended, word>> /\ UNCHANGED Record /\ UNCHANGED World /\ UNCHANGED Ghosts
GivesUp(t) ==                                                                       \* "not placed": no answer, or a yes of too few seats. The cancel starts at once; the join itself runs on, up to its next look
  /\ tab[t].pc # "idle" /\ Owns(t) /\ tab' = [tab EXCEPT ![t].press = FALSE]
  /\ cut' = TRUE /\ word' = word \cup {t} /\ back' = back \cup {t} /\ cutByOther' = (cutByOther \/ ~tab[t].made)
  /\ IF Where = "record" THEN UNCHANGED Record ELSE noted' = TRUE /\ key' = (key /\ KeepsKey) /\ UNCHANGED st
  /\ UNCHANGED <<posts, cancels, late, nre, ended, sentDead, saidDead>> /\ UNCHANGED World
Note(t) == /\ Where = "record" /\ t \in word /\ ~noted /\ ~ended /\ noted' = TRUE /\ key' = (key /\ KeepsKey) /\ st' = "sent"   \* onto the record; one that was noted as in is not in any more
           /\ UNCHANGED <<cut, posts, cancels, tab, late, back, nre, ended, word>> /\ UNCHANGED World /\ UNCHANGED Ghosts
Reload(t) == /\ nre < MaxReload /\ nre' = nre + 1 /\ tab' = [tab EXCEPT ![t] = Idle] /\ late' = late \ {t}
             /\ back' = (IF Resumes /\ Finds(t) /\ key /\ ~ended THEN back \cup {t} ELSE back \ {t})
             /\ UNCHANGED <<cut, posts, cancels, ended, word>> /\ UNCHANGED Record /\ UNCHANGED World /\ UNCHANGED Ghosts
Shut(t) == /\ nre < MaxReload /\ nre' = nre + 1 /\ tab' = [tab EXCEPT ![t] = Idle] /\ late' = late \ {t} /\ word' = word \ {t}        \* the tab is closed, and one is opened in its place: its session storage is gone
           /\ back' = (IF Resumes /\ Where = "record" /\ noted /\ key /\ ~ended THEN back \cup {t} ELSE back \ {t})
           /\ UNCHANGED <<cut, posts, cancels, ended>> /\ UNCHANGED Record /\ UNCHANGED World /\ UNCHANGED Ghosts
CancelOut(t) == /\ open /\ t \in back /\ ~cancelled /\ ~bought /\ cancels = 0 /\ cancels' = 1       \* again until it is certified
                /\ UNCHANGED <<cut, posts, tab, late, back, nre, ended, word>> /\ UNCHANGED Record /\ UNCHANGED World /\ UNCHANGED Ghosts
Settled(t) == /\ t \in back /\ (NoteFirst => noted \/ st = "in")                                    \* a record that says in has no press: nobody has anything left to send
              /\ \/ cancelled \/ bought                                                             \* the books show it: it had bought before its cancel, so it stands and the player is told; or its cancel is certified
                 \/ ~has /\ posts = 0                                                               \* in no book, for longer than a post can be under way
              /\ back' = back \ {t} /\ ended' = TRUE /\ st' = (IF bought THEN "in" ELSE st)
              /\ UNCHANGED <<cut, noted, key, posts, cancels, tab, late, nre, word>> /\ UNCHANGED World /\ UNCHANGED Ghosts
Next == Arrive \/ Lose \/ CancelIn \/ Batch \/ Trade \/ Close
        \/ \E t \in Tabs : Press(t) \/ Self(t) \/ Post(t) \/ Again(t) \/ Yes(t) \/ Ends(t) \/ GivesUp(t) \/ Note(t) \/ Reload(t) \/ Shut(t) \/ CancelOut(t) \/ Settled(t)
Spec == Init /\ [][Next]_vars
\* the seats answer, and a page that is open goes on; the player, the round's close and a loss promise nothing
Fair == Spec /\ WF_vars(CancelIn) /\ WF_vars(Batch) /\ \A t \in Tabs : WF_vars(CancelOut(t)) /\ WF_vars(Settled(t))

NeverSentAgain == ~sentDead                 \* no page posts an order whose word stands
NeverPlacedDead == ~saidDead                \* no yes makes an order "in" whose word stands and which has bought nothing
OnlyItsMaker == ~cutByOther                 \* no press gives up an order it did not make
EndsKnown == (st = "in" /\ noted) => bought  \* a given-up order is noted as in only when it bought
NeverLiveAfterEnd == ended => (cancelled \/ bought \/ ~has)   \* the next order was let go, and the first one goes live after all: two bets
\* an order whose word stands and which is at the seats ends cancelled or bought while the round is open, whatever is reloaded
CancelArrives == (noted /\ has) ~> (cancelled \/ bought \/ ~open)
\* a limit, it does not hold: a tab closed before its word is on the record takes the word with it
CancelFromTheSaying == (cut /\ has) ~> (cancelled \/ bought \/ ~open)
\* reached: each must fail
R_Overtaken == ~(noted /\ has /\ nre > 0 /\ cancelled)
R_LateYes == ~(noted /\ \E t \in late : has /\ ~bought /\ ~cancelled)
R_StoppedAtPost == ~(\E t \in Tabs : tab[t].pc = "chosen" /\ noted)
R_TabClosed == ~(noted /\ word = {} /\ has /\ cancelled)
R_BoughtFirst == ~(noted /\ bought /\ st = "in")
R_SecondPress == ~(\E t \in Tabs : tab[t].press /\ ~tab[t].made /\ tab[t].pc = "wait")
R_BeforeTheNote == ~(cut /\ ~noted /\ \E t \in Tabs \ word : tab[t].pc = "wait")          \* the other tab sends it between the saying and the note
R_GivenUpWhenIn == ~(cut /\ ~noted /\ st = "in" /\ ~bought)                               \* one seat said yes, too few hold it
R_InNoBook == ~(ended /\ noted /\ ~has)
=============================================================================
