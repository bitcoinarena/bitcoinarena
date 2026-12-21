// kanban #6029: the Next Block shell asks the lobby's seat first for its start files (the lobby fetched them there on the tile tap): which origin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const ROOT = new URL('../../../', import.meta.url).pathname;
function shell() {
  const W = {};
  runInNewContext(readFileSync(join(ROOT, 'tools/hosted-nextblock/shell.js'), 'utf8'), { window: W, URL, btoa, globalThis: W });
  return W.NB_HOSTED;
}
const HERE = 'https://seat4.example.io/play/' + 'ab'.repeat(32);

test('#6029 framed in the lobby tab: the parent seat; on its own page: the referrer; never this origin, never plain http, else null', () => {
  const { lobbyOriginOf } = shell();
  assert.equal(lobbyOriginOf({ here: HERE, ancestors: ['https://seat2.example.io'], referrer: 'https://seat6.example.io/site/' }), 'https://seat2.example.io');
  assert.equal(lobbyOriginOf({ here: HERE, ancestors: [], referrer: 'https://seat6.example.io/site/?x=1' }), 'https://seat6.example.io');
  assert.equal(lobbyOriginOf({ here: HERE, referrer: 'https://seat4.example.io/site/' }), null, 'the hoster itself: nothing to gain');
  assert.equal(lobbyOriginOf({ here: HERE, referrer: 'http://seat6.example.io/' }), null);
  assert.equal(lobbyOriginOf({ here: HERE, referrer: 'https://u:p@seat6.example.io/' }), null);
  assert.equal(lobbyOriginOf({ here: HERE, referrer: 'not a url' }), null);
  assert.equal(lobbyOriginOf({ here: HERE }), null);
  assert.equal(lobbyOriginOf({ here: HERE, ancestors: ['null'], referrer: '' }), null);
});
