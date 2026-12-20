'use strict';

// Test d'intégration : vrai serveur, 4 vrais clients Socket.io, une partie complète.
// Vérifie le contrat API, l'absence de fuite des rôles et la reconnexion.
const test = require('node:test');
const assert = require('node:assert/strict');
const { io: connect } = require('socket.io-client');
const { createApp } = require('../src/server');
const { createLogger } = require('../src/observability');

const logs = [];
const logger = createLogger({ level: 'info', out: { write: (line) => logs.push(JSON.parse(line)) } });

function client(url) {
  const c = connect(url, { transports: ['websocket'], forceNew: true });
  c.states = [];
  c.on('state', (s) => c.states.push(s));
  return c;
}
// Tirage déterministe : le test ne dépend pas du hasard de la distribution.
function seeded(seed) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const call = (c, event, data = {}) => new Promise((resolve) => c.emit(event, data, resolve));
const last = (c) => c.states.at(-1);

function waitFor(c, predicate, label, ms = 4000) {
  return new Promise((resolve, reject) => {
    const check = () => {
      const s = last(c);
      if (s && predicate(s)) { clearInterval(timer); clearTimeout(limit); resolve(s); }
    };
    const timer = setInterval(check, 5);
    const limit = setTimeout(() => { clearInterval(timer); reject(new Error(`timeout: ${label}`)); }, ms);
    check();
  });
}

// Joue automatiquement l'action de nuit dès qu'elle est proposée.
function autoNight(c) {
  c.on('state', (s) => {
    const a = s.game?.me?.action;
    if (!a || c.acting) return;
    const others = s.game.players.filter((id) => id !== s.you);
    const action = {
      peekCenter: { center: 0 }, seer: { center: [0, 1] }, rob: { player: others[0] },
      swap: { players: [others[0], others[1]] }, drunk: { center: 1 },
    }[a];
    c.acting = true;
    call(c, 'night:action', { action }).then((r) => { c.acting = false; c.nightAck = r; });
  });
}

test('une partie complète à 4 joueurs', async (t) => {
  const { server, close } = createApp({ logger, rng: seeded(42), timing: { msPerSec: 10, introMs: 30, hostGraceMs: 200 } });
  await new Promise((r) => server.listen(0, r));
  const url = `http://localhost:${server.address().port}`;
  const [a, b, c, d] = [client(url), client(url), client(url), client(url)];
  t.after(async () => { for (const x of [a, b, c, d]) x.close(); await close(); });

  // Contrat d'erreur typé
  const missing = await call(a, 'room:join', { code: 'ZZZZ', name: 'Alice' });
  assert.deepEqual(missing, { ok: false, error: { code: 'ROOM_NOT_FOUND', message: "Cette partie n'existe pas (ou plus)." } });
  assert.equal((await call(a, 'room:create', { name: '   ' })).error.code, 'NAME_REQUIRED');

  const created = await call(a, 'room:create', { name: 'Alice' });
  assert.equal(created.ok, true);
  assert.match(created.code, /^[A-Z]{4}$/);
  const code = created.code;
  const joins = {};
  for (const [x, name] of [[b, 'Bob'], [c, 'Chloé'], [d, 'Dan']]) joins[name] = await call(x, 'room:join', { code, name });
  assert.equal((await call(d, 'room:join', { code, name: 'alice' })).error.code, 'NAME_TAKEN');

  const lobby = await waitFor(a, (s) => s.players.length === 4, 'lobby à 4');
  const total = Object.values(lobby.roles).reduce((x, y) => x + y, 0);
  assert.equal(total, 7, 'composition auto = joueurs + 3');

  assert.equal((await call(b, 'game:start')).error.code, 'NOT_HOST');
  assert.equal((await call(a, 'game:start')).ok, true);

  const reveals = await Promise.all([a, b, c, d].map((x) => waitFor(x, (s) => s.phase === 'reveal', 'reveal')));
  for (const s of reveals) assert.ok(s.game.me.role, 'chacun connaît sa carte');

  // Reconnexion par jeton pendant la partie : même joueur, même carte.
  const bobRole = last(b).game.me.role;
  b.disconnect();
  const b2 = client(url);
  t.after(() => b2.close());
  const back = await call(b2, 'room:join', { code, token: joins.Bob.token });
  assert.equal(back.ok, true);
  assert.equal(back.rejoined, true);
  assert.equal(back.playerId, joins.Bob.playerId);
  assert.equal((await waitFor(b2, (s) => s.phase === 'reveal', 'reveal b2')).game.me.role, bobRole);

  for (const x of [a, b2, c, d]) autoNight(x);
  for (const x of [a, b2, c, d]) await call(x, 'game:ready');

  await Promise.all([a, b2, c, d].map((x) => waitFor(x, (s) => s.phase === 'day', 'jour', 6000)));
  for (const x of [a, b2, c, d]) if (x.nightAck) assert.equal(x.nightAck.ok, true, JSON.stringify(x.nightAck));
  assert.ok([a, b2, c, d].some((x) => x.nightAck), 'au moins une action de nuit jouée');

  // Aucune vue avant les résultats ne contient la carte d'un autre joueur.
  for (const x of [a, b2, c, d]) {
    for (const s of x.states) {
      if (!s.game) continue;
      assert.equal(s.game.result, null);
      assert.ok(!('original' in s.game) && !('current' in s.game) && !('center' in s.game));
    }
  }

  assert.equal((await call(c, 'day:endDiscussion')).error.code, 'NOT_HOST');
  await call(a, 'day:endDiscussion');
  await waitFor(a, (s) => s.phase === 'vote', 'vote');

  const danId = joins.Dan.playerId;
  assert.equal((await call(d, 'vote:cast', { playerId: danId })).error.code, 'INVALID_VOTE');
  for (const x of [a, b2, c]) assert.equal((await call(x, 'vote:cast', { playerId: danId })).ok, true);
  await call(d, 'vote:cast', { playerId: created.playerId });

  const end = await waitFor(c, (s) => s.phase === 'results', 'résultats');
  const r = end.game.result;
  assert.deepEqual(r.dead.filter((id) => id !== danId).length <= 1, true); // Dan + éventuelle victime du Chasseur
  assert.ok(r.dead.includes(danId));
  assert.equal(r.cards.length, 4);
  assert.equal(r.tally[danId], 3);
  assert.ok(r.log.length > 0, 'le récit de la nuit est révélé');

  // Classement de la soirée : chaque joueur a 1 partie, les gagnants 1 victoire
  for (const c2 of r.cards) {
    assert.deepEqual(end.scores[c2.id], { wins: r.winners.includes(c2.id) ? 1 : 0, games: 1 });
  }

  // Retour au salon : le classement est conservé, puis remis à zéro par l'hôte seulement
  await call(a, 'game:reset');
  const back2 = await waitFor(d, (s) => s.phase === 'lobby' && s.game === null, 'retour salon');
  assert.equal(Object.keys(back2.scores).length, 4);
  assert.equal((await call(b2, 'scores:reset')).error.code, 'NOT_HOST');
  assert.equal((await call(a, 'scores:reset')).ok, true);
  await waitFor(d, (s) => Object.keys(s.scores).length === 0, 'scores remis à zéro');

  assert.deepEqual(logs.filter((l) => l.level === 'error'), [], 'aucune erreur serveur');
  assert.ok(logs.some((l) => l.msg === 'game.finished'), 'événement métier journalisé');
});
