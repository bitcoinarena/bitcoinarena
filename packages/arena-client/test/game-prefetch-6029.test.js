// kanban #6029: the lobby fetches a hosted game's start files once from one fixed seat, so every seat's play page finds them in the cache.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prefetchListOf, prefetchGame } from '../src/game-prefetch.js';

const H = (c) => c.repeat(64);
const HTML = `<!doctype html><script src="/asset/${H('a')}"></script><script src="/asset/${H('b')}" integrity="x"></script>`
  + `<script src="https://elsewhere.example/x.js"></script><script>var NB={"core":"${H('c')}","build":{"loader":"/asset/${H('d')}","framework":"/asset/${H('e')}",`
  + `"frameworkBytes":5,"code":"/asset/${H('f')}","data":"/asset/${H('1')}","dataAstc":"/asset/${H('2')}"}}</script>`;

test('#6029 the start files of a hosted client: its scripts, then loader, framework, code, data; nothing that is not /asset/<hash>', () => {
  assert.deepEqual(prefetchListOf(HTML), [H('a'), H('b'), H('d'), H('e'), H('f'), H('1')].map((h) => `/asset/${h}`));
  assert.equal(prefetchListOf(HTML, { astc: true }).at(-1), `/asset/${H('2')}`);
  assert.deepEqual(prefetchListOf('<html>nothing</html>'), []);
  assert.deepEqual(prefetchListOf('"build":{not json}'), []);
});

test('#6029 prefetchGame asks one seat for the client, then each file, cors + force-cache; once per game; a failure throws nothing', async () => {
  const asked = [];
  const fetcher = async (url, init) => {
    asked.push([url, init.mode, init.cache]);
    if (url.includes('/hosting/client')) return new Response(HTML);
    if (url.endsWith(H('e'))) throw new Error('gone');
    return new Response(new Uint8Array(10));
  };
  const done = new Set(), seat = 'https://seat3.example/', game = H('9');
  const got = await prefetchGame({ seat, gameId: game, fetcher, done });
  assert.deepEqual(got, { files: 5, bytes: 50 });
  assert.equal(asked[0][0], `https://seat3.example/hosting/client?game=${game}`);
  assert.ok(asked.every(([u, m, c]) => u.startsWith('https://seat3.example/') && m === 'cors' && c === 'force-cache'));
  assert.equal(await prefetchGame({ seat, gameId: game, fetcher, done }), null, 'once per game');
  assert.equal(await prefetchGame({ seat, gameId: 'zz', fetcher, done: new Set() }), null);
  assert.equal(await prefetchGame({ seat, gameId: H('8'), fetcher: async () => { throw new Error('offline'); }, done: new Set() }), null);
});
