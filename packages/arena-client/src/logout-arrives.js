// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8110: A LOG OUT ARRIVES AT THE LOGIN PAGE (?logout=1). Every login kept at this origin is forgotten, and only then does the word leave the address: a reload after
// the next sign-in is not read as a log out again, and a visit that ends before the forgetting is done still carries the word and forgets on the next load.
// kvs: one function per store that opens it (or gives null: nothing kept there); forget: forgetLogin. True when this visit is a log out.
export async function logoutArrives({ search, kvs, forget, history, location }) {
  if (new URLSearchParams(search).get('logout') !== '1') return false;
  // each store in its own try: one that cannot be opened or emptied does not stop the other
  await Promise.all(kvs.map(async (open) => { try { const kv = open(); if (kv) await forget(kv); } catch { /* nothing to be had there */ } }));
  // the address as it is NOW (the page may have changed it meanwhile); every other word, the hash and the entry's state stay as they are
  try {
    const rest = location.search.slice(1).split('&').filter((w) => w && !new URLSearchParams(w).has('logout')).join('&');
    history.replaceState(history.state, '', `${location.pathname}${rest ? `?${rest}` : ''}${location.hash}`);
  } catch { /* kept in the address */ }
  return true;
}
