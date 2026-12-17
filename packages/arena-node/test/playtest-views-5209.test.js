// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DAILY PLAY TEST FINDS THE FRAMED GAME AND SURVIVES AN HTML ROUNDS ANSWER (kanban #5209): the hosted client plays in a /play/ frame of the
// lobby's tab (#5126/#5131), and one seat's /rounds answered an HTML page (Next Block, 12-17 06:31Z).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playViews, roundsUrls, roundsFrom } from '../../../tools/playtest/views.mjs';

const frame = (url) => ({ url: () => url });
const tab = (url, children = []) => { const main = frame(url); return { url: () => url, mainFrame: () => main, frames: () => [main, ...children] }; };

test('#5209 the framed play page is found; a tab at /site/ alone is no play view', () => {
  const play = frame('https://mseat6.example/play/88964177');
  const lobby = tab('https://seat2.example/site/', [frame('https://seat2.example/blank'), play]);
  assert.deepEqual(playViews([lobby]), [play]);
  assert.deepEqual(playViews([tab('https://seat2.example/site/')]), []);
  const old = tab('https://mseat1.example/play/ffc4e212');
  assert.deepEqual(playViews([lobby, old]), [play, old], 'an unframed client in its own tab still counts');
});

test('#5209 the rounds urls: the asked seat first, then the fallbacks, no repeats', () => {
  assert.deepEqual(roundsUrls('https://seat3.testnet.bitcoinarena.io/rounds', 'mseat1, seat3,https://x.example/'),
    ['https://seat3.testnet.bitcoinarena.io/rounds', 'https://mseat1.testnet.bitcoinarena.io/rounds', 'https://x.example/rounds']);
  assert.deepEqual(roundsUrls('https://seat3.testnet.bitcoinarena.io/rounds', ''), ['https://seat3.testnet.bitcoinarena.io/rounds']);
});

const answer = (status, body, type) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => type }, text: async () => body });

test('#5209 an HTML answer is skipped and named; the next seat\'s JSON is used', async () => {
  const seen = [];
  const fetchFn = async (url) => { seen.push(url); return url.includes('a.') ? answer(502, '<!DOCTYPE html><html>Bad gateway', 'text/html') : answer(200, JSON.stringify({ nowMs: '1', rounds: [] }), 'application/json'); };
  const r = await roundsFrom(['https://a.example/rounds', 'https://b.example/rounds'], { fetchFn });
  assert.equal(r.url, 'https://b.example/rounds');
  assert.equal(r.tried.length, 1); assert.match(r.tried[0], /502 text\/html <!DOCTYPE/);
  assert.deepEqual(seen, ['https://a.example/rounds', 'https://b.example/rounds']);
});

test('#5209 no seat answers JSON: the error names every answer', async () => {
  const fetchFn = async (url) => { if (url.includes('b.')) throw new Error('timeout'); return answer(200, '<!DOCTYPE html>', 'text/html'); };
  await assert.rejects(roundsFrom(['https://a.example/rounds', 'https://b.example/rounds'], { fetchFn }), /a\.example\/rounds: 200 .*b\.example\/rounds: timeout/);
});
