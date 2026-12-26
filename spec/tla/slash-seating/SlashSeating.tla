---- MODULE SlashSeating ----
\* Whose signatures a holder counts on a pocket ticket and on the statement of what was locked, where a table was seated twice (kanban #6149).
\* README.md: actions and code. The round sits by one of two certificates of its table and says nowhere by which. A seating has four seats and needs three
\* signatures; three seats sit in both, one of them dishonest. Every holder knows the older one from the draw: it is the draw's first seats.
EXTENDS Naturals, FiniteSets

CONSTANTS
  Holders,   \* holders of one claim, none of them on the round
  Rule,      \* "each": every seating known counts. "first": the first certificate handed that bears the ticket stays (c718b122d7). "newest": the newest known
  Carries    \* a claim carries the certificates its ticket and its statement stand under

VARIABLES
  sits,      \* the seating the round has
  ticket, stated,  \* who signed the ticket, and the statement
  known,     \* holder -> the certificates handed to it
  kept,      \* holder -> under "first", the one that stays
  refused

vars == <<sits, ticket, stated, known, kept, refused>>
Certs == {"older", "later"}
Dishonest == "d"
Seats(c) == {"d", "s1", "s2"} \cup (IF c = "older" THEN {"left"} ELSE {"came"})
Signers(c) == {q \in SUBSET Seats(c) : Cardinality(q) >= 3}

Init ==
  /\ sits \in Certs /\ ticket \in Signers(sits) /\ stated \in Signers(sits)
  /\ known = [h \in Holders |-> {}] /\ kept = [h \in Holders |-> "none"] /\ refused = FALSE

Bears(c, by) == Cardinality(by \cap Seats(c)) >= 3
\* the seatings a holder judges by, with `more` handed to it
Uses(h, more) ==
  CASE Rule = "each" -> {"older"} \cup known[h] \cup more
    [] Rule = "newest" -> IF "later" \in known[h] \cup more THEN {"later"} ELSE {"older"}
    [] Rule = "first" -> IF kept[h] = "none" THEN {"older"} ELSE {kept[h]}
Under(h, more, by) == {c \in Uses(h, more) : Bears(c, by)}
Reads(h, more) == Under(h, more, ticket) # {} /\ Under(h, more, stated) # {}

\* a signer hands over a certificate of the table: an honest one the round's own, the dishonest one what it likes
Hands(s) == IF s = Dishonest THEN Certs ELSE {sits}
\* c718b122d7 asked only while it could not read the claim and none had stayed
MayAsk(h) == Rule # "first" \/ (~Reads(h, {}) /\ kept[h] = "none")
Fetch(h) ==
  /\ MayAsk(h)
  /\ \E s \in ticket \cup stated : \E c \in Hands(s) :
       IF Rule = "first" THEN /\ s \in ticket /\ Bears(c, ticket)
                              /\ kept' = [kept EXCEPT ![h] = c] /\ UNCHANGED known
       ELSE known' = [known EXCEPT ![h] = @ \cup {c}] /\ UNCHANGED kept
  /\ UNCHANGED <<sits, ticket, stated, refused>>

\* `a` passes its claim on, or asks `h` to sign a list with it, while no signer answers `h`
Asks(a, h) ==
  /\ a # h /\ Reads(a, {})
  /\ LET brought == IF Carries THEN (Under(a, {}, ticket) \cup Under(a, {}, stated)) ELSE {}
     IN /\ refused' = (refused \/ ~Reads(h, brought))
        /\ known' = IF Rule = "first" THEN known ELSE [known EXCEPT ![h] = @ \cup brought]
  /\ UNCHANGED <<sits, ticket, stated, kept>>

Next == \E h \in Holders : Fetch(h) \/ \E a \in Holders : Asks(a, h)
Spec == Init /\ [][Next]_vars

\* whatever was handed before, one honest signer's answer lets a holder read the claim
NeverStuck == \A h \in Holders :
  \/ Reads(h, {})
  \/ MayAsk(h) /\ (IF Rule = "first" THEN Bears(sits, ticket) /\ Bears(sits, stated) ELSE Reads(h, {sits}))
NeverRefused == ~refused
\* EMPTY CHECKS: must fail
NoLaterRead == ~\E h \in Holders : Reads(h, {}) /\ ~Bears("older", stated)
NoOlderHanded == ~(sits = "later" /\ \E h \in Holders : known[h] = Certs /\ Reads(h, {}))
====
