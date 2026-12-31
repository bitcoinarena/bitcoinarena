// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE POCKET'S SEED OF A LOBBY IN THE STAGE (kanban #8110). What a framed page keeps at the node's address is gone when the browser is quit, so the
// seed of the pocket is made and kept HERE, at the login page's origin, and handed into the frame. Only for the stage; a lobby that is the page on
// top keeps its own seed as before.
// THE LIST: STAGE_POCKET_KEY + 16 hex of the player's public key + '.' + 16 hex of sha256(node origin) -> [{ hex, at, born? }]. NOTHING HERE EVER REMOVES AN
// ENTRY (first version, kanban #8110): an entry may hold sats. A list that does not read is left as it is.
// ONE TAB PER SEED: an entry is taken only with its lock, held as long as the page lives. Two tabs on one pocket seed would spend one note twice.
// THE OTHERS, AFTER A QUIT: a tab that comes without a pocket noted (its own is not `prefer`) is told of every other entry no tab holds (`more`), so that its lobby
// collects them. Their locks are held for STAGE_POCKET_MORE_MS only, while it collects: held for the page's life, every second tab would add an entry until the list
// is full. In a full list the last of them is told but not held, so that a second tab still opens. A tab that reloads on its own pocket is told of none: the
// frame's storage has them still, and a second tab that reloads beside it needs its own back.

export const STAGE_POCKET_KEY = 'arena.login.stage.pocket.';
export const STAGE_POCKET_LOCK = 'arena.stage.pocket.';
export const STAGE_POCKET_MOST = 8;
export const STAGE_POCKET_MORE_MS = 3 * 60_000;
const KEPT_NOTHING = 'this browser keeps nothing for this page';
const HEX64 = /^[0-9a-f]{64}$/;

const sha16 = async (text) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), (x) => x.toString(16).padStart(2, '0')).join('').slice(0, 16);
/** what a tab notes of the seed it took, and hands back as `prefer`: never the seed itself */
export const stagePocketPrint = (seedHex) => sha16(seedHex);

// -> true once this page holds the lock of that name; false when another holds it
const take = (locks, name, held) => new Promise((resolve, reject) => {
  locks.request(name, { mode: 'exclusive', ifAvailable: true }, (lock) => { resolve(!!lock); return lock ? held(lock) : null; }).catch(reject);
});

// the locks of these entries, as far as they are free, each until heldMore ends -> the seeds. `spare`: the last one's is given back before this answers
// `stays`: print -> (held) => true when the lock still held here is now held as long as `held` says (stagePocketKeep): the same lock, never given back
async function takeMore({ locks, entries, heldMore, spare, stays }) {
  const got = [];
  for (const e of entries) {
    let free = null; const freed = new Promise((r) => { free = r; }); let asked = null, keeper = null, gone = false;
    const all = { request: (name, o, cb) => { asked = locks.request(name, o, cb); return asked; } };
    const until = (lock) => Promise.race([heldMore(lock), freed]).catch(() => {}).then(() => { gone = true; return keeper ? keeper(lock) : null; });
    const stay = (held) => { if (gone) return false; keeper = held; return true; };
    if (await take(all, `${STAGE_POCKET_LOCK}${e.print}`, until)) got.push({ hex: e.hex, print: e.print, stay, letGo: () => { gone = true; free(); return asked; } });
  }
  if (spare && got.length) await got[got.length - 1].letGo();
  for (const g of got) stays.set(g.print, g.stay);   // the spare one is given back: its `stay` says no
  return got.map((g) => g.hex);
}

const listOf = (raw) => {
  if (raw === null || raw === undefined) return [];
  let l = null; try { l = JSON.parse(raw); } catch { return null; }
  return Array.isArray(l) && l.every((e) => e && typeof e.hex === 'string' && HEX64.test(e.hex)) ? l : null;
};

const keyOf = async (who, origin) => `${STAGE_POCKET_KEY}${who.slice(0, 16)}.${await sha16(String(origin))}`;

/** -> true when this player's list at this node, read now, holds the pocket of that print (stagePocketPrint): one the lobby says its tab took back */
export async function stagePocketHas({ store, player, origin, print }) {
  const who = String(player || '').toLowerCase();
  if (!/^[0-9a-f]{16}/.test(who) || !origin || !/^[0-9a-f]{16}$/.test(String(print || ''))) return false;
  for (const e of listOf(store.get(await keyOf(who, origin))) || []) if (await stagePocketPrint(e.hex) === print) return true;
  return false;
}

/**
 * -> true only when the pocket of that print is in this player's list at this node AND this page holds its lock for the page's life from now on: one the lobby says
 * its tab took back. false: not kept here, or another tab has it. The page's own and one of `more` still held are not asked for again. store, locks, player, origin,
 * held, page: as for stagePocketSeed; without `page` the lock is only asked for.
 */
export async function stagePocketKeep({ store, locks, player, origin, print, held, page = null }) {
  if (!locks || typeof locks.request !== 'function' || !(await stagePocketHas({ store, player, origin, print }))) return false;
  const ask = () => take(locks, `${STAGE_POCKET_LOCK}${print}`, held);
  if (!page) return ask().catch(() => false);
  const key = await keyOf(String(player).toLowerCase(), origin), name = `kept ${key} ${print}`;
  if (!page.has(name)) {
    const run = (async () => {
      const own = await page.get(key);
      if (own && own.seed && await stagePocketPrint(own.seed) === print) return true;
      const stay = page.get(`more ${key}`)?.get(print);
      return stay && stay(held) ? true : ask();
    })().catch(() => false);
    page.set(name, run);
    run.then((ok) => { if (!ok) page.delete(name); });
  }
  return page.get(name);
}

/**
 * THE FIRST POINT OF A POCKET (kanban #8375), beside its seed: `n` an item of the federation's history before anything of this wallet, told by the lobby. -> whether it is kept. Kept once, and only
 * for a seed `drew` says this page load made, under ten minutes ago. n = 0: the player reads everything again; the point is void and none is taken after it.
 */
export async function stagePocketBorn({ store, locks, player, origin, print, federation, n, drew, page = null, now = () => Date.now() }) {
  const key = await keyOf(String(player).toLowerCase(), origin), own = await page?.get(key);
  if (n === 0 && own) delete own.born;   // a second run of this page hands it no more
  return locks.request(`${STAGE_POCKET_LOCK}list.${key.slice(STAGE_POCKET_KEY.length)}`, { mode: 'exclusive' }, async () => {
    const list = listOf(store.get(key)) || [], prints = await Promise.all(list.map((e) => stagePocketPrint(e.hex))), e = list[prints.indexOf(print)], age = e ? now() - e.at : -1;
    if (!e || (n > 0 && (!drew || e.born || !(age >= 0 && age < 600_000)))) return false;
    e.born = { federation, n }; const json = JSON.stringify(list); store.set(key, json);
    return store.get(key) === json;
  });
}

async function choose({ store, locks, key, random, held, heldMore, prefer, stays }) {
  const list = listOf(store.get(key));
  if (!list) return { stop: 'the kept list of this pocket does not read' };
  const entries = await Promise.all(list.map(async (e) => ({ hex: e.hex, born: e.born, print: await stagePocketPrint(e.hex) })));
  // the entry this tab took before comes first: a reload gets its own pocket again, also beside a second tab that reloads
  const first = entries.filter((e) => e.print === prefer), rest = entries.filter((e) => e.print !== prefer);
  for (const e of [...first, ...rest]) {
    if (!(await take(locks, `${STAGE_POCKET_LOCK}${e.print}`, held))) continue;
    const more = e.print === prefer ? [] : await takeMore({ locks, entries: entries.filter((x) => x !== e), heldMore, spare: list.length >= STAGE_POCKET_MOST, stays });
    return { seed: e.hex, again: true, ...(e.born && e.born.n > 0 ? { born: e.born } : {}), ...(more.length ? { more } : {}) };
  }
  if (list.length >= STAGE_POCKET_MOST) return { stop: 'every pocket of this wallet here is open in another tab' };
  const made = Array.from(random(32), (x) => x.toString(16).padStart(2, '0')).join('');
  if (!HEX64.test(made)) return { stop: 'no random seed here' };
  const json = JSON.stringify([...list, { hex: made, at: Date.now() }]);
  store.set(key, json);
  if (store.get(key) !== json) return { stop: KEPT_NOTHING };
  if (!(await take(locks, `${STAGE_POCKET_LOCK}${await stagePocketPrint(made)}`, held))) return { stop: 'the new pocket is taken by another tab' };
  return { seed: made, again: false };
}

/**
 * -> { seed, again, more } the pocket seed for this tab at this node (`again`: kept from before, its store in the frame may be lost; `more`: the seeds of the other
 * pockets kept here that no tab holds, only when there are some), or { stop: why }.
 * store { get, set }; locks: navigator.locks; player: the wallet's PUBLIC player key in hex; origin: the node's; random(n) -> n random bytes;
 * held(lock) -> the promise that keeps a lock; heldMore(lock) -> the one that keeps the lock of one of `more`; prefer: stagePocketPrint of the seed this tab took before, or null; page: a Map this page keeps, so
 * that a second run in the same page takes what the page already holds instead of a further pocket.
 */
export async function stagePocketSeed({ store, locks, player, origin, random, held, heldMore = () => new Promise((r) => { setTimeout(r, STAGE_POCKET_MORE_MS); }), prefer = null, page = null }) {
  if (!locks || typeof locks.request !== 'function') return { stop: 'this browser cannot keep two tabs apart' };
  const who = String(player || '').toLowerCase();
  if (!/^[0-9a-f]{16}/.test(who) || !origin) return { stop: 'no player or node named' };
  const key = await keyOf(who, origin);
  const had = page && page.get(key);
  if (had) return had;
  const stays = new Map();
  if (page) page.set(`more ${key}`, stays);
  // one tab at a time reads, takes and writes this list: two that add at the same moment would drop one entry, and no tab takes an entry before its maker
  const run = Promise.resolve().then(() => locks.request(`${STAGE_POCKET_LOCK}list.${key.slice(STAGE_POCKET_KEY.length)}`, { mode: 'exclusive' }, () => choose({ store, locks, key, random, held, heldMore, prefer, stays })))
    .catch(() => ({ stop: 'the pocket could not be taken here' }));
  if (page) { page.set(key, run); run.then((r) => { if (r.stop) page.delete(key); }); }
  return run;
}
