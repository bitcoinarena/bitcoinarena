// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HOME SEAT IS ONE SEAT (kanban #7028). After the stake is locked the entry went to it alone: one that refused it or stayed silent ended
// the join, and a try again went to it again. The same bytes go to the round's other seats then - a seat takes an entry twice as once, and
// one lock is still one entry. A home seat that takes it within ENTRY_HOME_HEAD_MS: nobody else is asked. AN ENTRY WITH A STAKE LOCK goes to all
// seats at once instead (`atOnce`); who the home seat is from here is decided the same way. AN EARLY POST CAN ONLY HELP: its yes is its
// seat's the moment it comes. Nothing waits for one, and any other end of it says nothing: a seat that has not said yes by its turn is asked then as ever.
import { seatsOf, seatVoice } from './seat-identity.js';

export const ENTRY_HOME_HEAD_MS = 3000;
const ENTRY_SEAT_PROOF_MS = 2000;
const ENTRY_SEATS_HEAD_MS = 15000;   // one answer's time (client.js ENTRY_ANSWER_MS)
// two seats of seven may lie: three that say the same hold an honest one, and five proven seats hold three honest ones
const ENOUGH = 3, FULL_TABLE = 5;
export const TOOK = 'took', REFUSES = 'refuses';
// a 5xx is a seat that cannot answer now (restarting, busy): silence
const entryRefused = (e) => /^the node refused the entry/.test(String(e && e.message)) && !(e.status >= 500);
const entryNotReady = (e) => /publish the handout first|that round is not seated yet/.test(e.message);   // behind on the round: no word on the entry
const reasonWithoutTimes = (e) => e.message.replace(/\d+/g, '');   // seats give one reason with their own times in it

// WHAT EACH SEAT SAID TO THE ENTRY: one seat of the round is one voice, whatever addresses it has. An address that proved no key of the round
// has none, the home seat's included: its words may be shown and its yes is something to wait on, but it ends nothing and bears nothing out.
export class EntryVotes {
  early = new Map();   // address -> its post made before its turn (`atOnce`)
  asked = new Map();   // address -> its answer, asked for once: at its turn
  unheard = new Set(); // addresses one of whose posts brought no word on the entry (silence, a 5xx): they may have it, whatever a later one says
  said = new Map();    // address -> { url, voice: TOOK | REFUSES | null, error }
  seats = [];          // [{ key, urls }], those that proved their key; none are asked to while the home seat answers in time
  /** `post(url, tries)` answers for a taken entry and throws for anything else. */
  constructor(post) { this.post = post; }

  ask(url, tries) {
    const say = (voice, error) => { this.said.set(url, { url, voice, error }); if (error) throw error; };
    if (!this.asked.has(url)) this.asked.set(url, this.#posted(url, tries).then(() => say(TOOK), (e) => say(entryRefused(e) && !entryNotReady(e) ? REFUSES : null, e)));
    return this.asked.get(url);
  }

  #send(url, tries) { return this.post(url, tries).catch((e) => { if (!entryRefused(e)) this.unheard.add(url); throw e; }); }

  // the seat's turn: its no is the one of the post made now, a yes the first of the two
  #posted(url, tries) {
    if (this.said.get(url)?.voice === TOOK) return Promise.resolve();
    const post = this.#send(url, tries), early = this.early.get(url);
    return early ? Promise.race([post, early.catch(() => post)]) : post;
  }

  /** Whether every address the entry went to refused every post of it, so that no seat has it. One that took it, or said nothing within `ms`, has not. */
  async refusedByAll(ms) {
    const posts = [...this.early, ...this.asked];
    const all = Promise.all(posts.map(([u, post]) => post.then(() => { throw new Error('taken'); }, (e) => { if (this.unheard.has(u)) throw e; }))).then(() => true, () => false);
    let timer;
    const late = new Promise((res) => { timer = setTimeout(res, ms, false); });
    try { return await Promise.race([all, late]); } finally { clearTimeout(timer); }
  }

  /** What the seats of one voice said; a seat has a voice once all its addresses answered or timed out, and none when they disagree. */
  of(voice) {
    return this.seats.filter(({ urls }) => urls.every((u) => this.said.has(u)))
      .map(({ urls }) => seatVoice(urls.map((u) => this.said.get(u)), (s) => s.voice)).filter((s) => s && s.voice === voice);
  }

  /** Whether enough seats proved themselves to count takers by seat; short of it (a phone, old seats) an address's word is taken as before. */
  get full() { return this.seats.length >= FULL_TABLE; }

  /** The reason most seats refuse with - in a tie, one the home seat did not give - or null. */
  refusal() {
    const refused = this.of(REFUSES);
    const weight = (r) => 2 * refused.filter((x) => reasonWithoutTimes(x.error) === reasonWithoutTimes(r.error)).length + (r.url === this.home ? 0 : 1);
    return refused.length ? refused.reduce((a, b) => (weight(b) > weight(a) ? b : a)).error : null;
  }

  /** The refusal that stands against a join shown: three seats refuse it and fewer than three took it. */
  against() { return this.of(REFUSES).length >= ENOUGH && this.of(TOOK).length < ENOUGH ? this.refusal() : null; }

  // For GET /entry: whether the addresses found holding it make it a joined entry - three seats, where three `agreed` against it or the table
  // is full, else one address. A holder is not posted to again; one that gave no answer and does not hold it is.
  heldBy(agreed) {
    const bySeat = agreed || this.full;
    return (holders) => {
      for (const url of holders) { this.said.set(url, { url, voice: TOOK }); this.asked.set(url, Promise.resolve()); }
      if (bySeat ? this.of(TOOK).length < ENOUGH : !holders.length) return false;
      for (const { url, voice } of this.said.values()) if (!voice) this.asked.delete(url);
      return true;
    };
  }

  // The entry to the home seat and, when it refuses or is silent, to `others`: one more seat at a time while they refuse, all addresses once one
  // is silent for `headMs`. Answers the home seat from here: the first proven seat that took it, else `home`. Throws the refusal of three seats
  // (`agreed`), or, once every address has answered or timed out, the seats' reason, else the home seat's word; `unheard`: not its refusal.
  // `waitedMs`: how long the home seat was waited for before, with this same post (a free entry, kanban #7690)
  // `homeTries` 1: a home seat known to sit outside the round is not waited for until it is ready (kanban #5956)
  async take({ home, homeTries, others, keys, verify, fetcher, bound = false, headMs = ENTRY_HOME_HEAD_MS, waitedMs = 0, atOnce = false }) {
    this.home = home;
    const atHome = this.ask(home, homeTries).then(() => home);
    if (atOnce) for (const url of others) { const post = this.#send(url, 1); post.then(() => { this.said.set(url, { url, voice: TOOK }); }, () => {}); this.early.set(url, post); }
    // the home seat's yes and nothing else: its no leaves the others to speak
    const homeTakes = atHome.catch(() => new Promise(() => {}));
    let timer;
    const soon = await Promise.race([atHome.catch(() => 'no'), new Promise((res) => { timer = setTimeout(res, Math.max(0, headMs - waitedMs), null); })]);
    clearTimeout(timer);
    if (!others.length || soon === home) return atHome;

    // the proofs never hold back the home seat's own yes
    const proofs = seatsOf([home, ...others], { keys, verify, fetcher, bound, ms: ENTRY_SEAT_PROOF_MS, ask: true })
      .then((seats) => { this.seats = seats.filter((s) => s.key); });
    if (await Promise.race([proofs, homeTakes])) return home;
    const seatUrls = new Set(this.seats.flatMap((s) => s.urls));
    const own = this.seats.find((s) => s.urls.includes(home));
    const turns = this.seats.filter((s) => s !== own).map((s) => s.urls);
    // the home seat's other addresses are heard beside the next seat: they hold nobody up
    if (own && own.urls.length > 1) turns[0] = [...own.urls.filter((u) => u !== home), ...(turns[0] || [])];
    const rest = others.filter((u) => !seatUrls.has(u));

    return new Promise((resolve, reject) => {
      let open = 0, homeError = null, held = false, wait = null, done = false;
      const end = (how, value) => { done = true; clearTimeout(timer); clearTimeout(wait); how(value); };
      const agreed = () => this.of(REFUSES).length >= ENOUGH && this.of(TOOK).length < ENOUGH;   // as against()
      const refuse = () => end(reject, Object.assign(this.refusal() || homeError, { agreed: agreed(), unheard: !entryRefused(homeError) }));
      const settle = () => {
        // the home seat's silence is not its refusal (kanban #3673): no verdict before it has said or timed out
        if (homeError && agreed()) refuse();
        else if (held && homeError && [...seatUrls].every((u) => this.said.has(u))) end(resolve, home);
        else if (!open && !turns.length && !rest.length) refuse();
        else if (!open) one();
      };
      const watch = (url) => {
        const mayBeHome = url === home || seatUrls.has(url);
        open++;
        // one address of a seat is asked again while the seat is not ready, any other once
        this.ask(url, url === home || this.seats.some((s) => s.urls[0] === url) ? undefined : 1).then(() => {
          open--;
          if (done || mayBeHome) return done || end(resolve, url);
          // a proven seat that takes it too is the one the run goes to: it has `headMs`, or one answer's time where enough of them are proven
          if (!held) { held = true; wait = setTimeout(() => { if (!agreed()) end(resolve, home); }, this.full ? ENTRY_SEATS_HEAD_MS : headMs); }
          settle();
        }, (error) => {
          open--; if (url === home) homeError = error;
          if (!done) settle();
        });
      };
      const all = () => { clearTimeout(timer); for (const url of [...turns.splice(0).flat(), ...rest.splice(0)]) watch(url); };
      const one = () => {
        if (!turns.length) return all();
        clearTimeout(timer);
        turns.shift().forEach(watch);
        timer = setTimeout(all, headMs);
      };
      watch(home);
      if (!soon) all();
    });
  }
}
