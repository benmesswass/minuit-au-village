'use strict';

// Règles métier critiques : échanges de cartes, ordre de nuit, mort au vote, conditions de victoire.
const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../src/game/engine');
const roles = require('../src/game/roles');

// Distribution fixée à la main : deck[i] va au joueur i, les 3 dernières cartes au centre.
function game(deck, players = ['a', 'b', 'c']) {
  const names = Object.fromEntries(players.map((p) => [p, p.toUpperCase()]));
  const g = engine.createGame({ players, names, deck });
  players.forEach((p, i) => { g.original[p] = deck[i]; g.current[p] = deck[i]; });
  g.center = deck.slice(players.length);
  g.originalCenter = g.center.slice();
  return g;
}

test('suggestion de composition : toujours N+3 cartes et maçons par deux', () => {
  for (let n = roles.MIN_PLAYERS; n <= roles.MAX_PLAYERS; n++) {
    const counts = roles.suggestRoles(n);
    assert.equal(roles.checkDeck(counts, n), null, `composition invalide pour ${n} joueurs`);
  }
});

test('checkDeck refuse un nombre de cartes faux et un maçon seul', () => {
  assert.match(roles.checkDeck({ loup: 2, voyante: 1 }, 3), /6 cartes/);
  assert.match(roles.checkDeck({ loup: 2, macon: 1, voyante: 1, voleur: 1, villageois: 1 }, 3), /par deux/);
});

test("ordre de nuit : seuls les rôles du paquet se réveillent, dans l'ordre", () => {
  const g = game(['insomniaque', 'voleur', 'loup', 'loup', 'voyante', 'villageois']);
  assert.deepEqual(g.steps, ['loup', 'voyante', 'voleur', 'insomniaque']);
});

test("le Voleur échange sa carte et l'Insomniaque voit sa carte finale", () => {
  const g = game(['voleur', 'insomniaque', 'loup', 'loup', 'villageois', 'voyante']);
  engine.beginStep(g, 'voleur');
  engine.applyAction(g, 'voleur', 'a', { player: 'b' });
  assert.equal(g.current.a, 'insomniaque');
  assert.equal(g.current.b, 'voleur');
  engine.beginStep(g, 'insomniaque');
  assert.match(g.info.b.at(-1), /Voleur/);
  assert.throws(() => engine.applyAction(g, 'voleur', 'a', { player: 'c' }), { code: 'NO_ACTION' });
});

test("le Fauteur de troubles ne peut échanger que deux AUTRES joueurs", () => {
  const g = game(['trouble', 'loup', 'voyante', 'villageois', 'villageois', 'loup'], ['a', 'b', 'c']);
  assert.throws(() => engine.applyAction(g, 'trouble', 'a', { players: ['a', 'b'] }), { code: 'INVALID_ACTION' });
  engine.applyAction(g, 'trouble', 'a', { players: ['b', 'c'] });
  assert.equal(g.current.b, 'voyante');
  assert.equal(g.current.c, 'loup');
});

test("l'Ivrogne qui n'a pas joué échange quand même au hasard", () => {
  const g = game(['ivrogne', 'loup', 'voyante', 'tanneur', 'villageois', 'loup']);
  engine.endStep(g, 'ivrogne', () => 0);
  assert.equal(g.current.a, 'tanneur');
  assert.equal(g.center[0], 'ivrogne');
});

test('loup seul : peut regarder une carte du centre ; deux loups : non', () => {
  const solo = game(['loup', 'voyante', 'villageois', 'loup', 'voleur', 'trouble']);
  assert.equal(engine.pendingAction(solo, 'loup', 'a'), 'peekCenter');
  const duo = game(['loup', 'loup', 'villageois', 'voyante', 'voleur', 'trouble']);
  assert.equal(engine.pendingAction(duo, 'loup', 'a'), null);
});

test("personne ne meurt si chacun n'a qu'une voix", () => {
  const g = game(['loup', 'voyante', 'villageois', 'loup', 'voleur', 'trouble']);
  Object.assign(g.votes, { a: 'b', b: 'c', c: 'a' });
  const r = engine.resolve(g);
  assert.deepEqual(r.dead, []);
  assert.equal(r.teams.loups, true);
  assert.equal(r.teams.village, false);
});

test('un loup tué : victoire du village', () => {
  const g = game(['loup', 'voyante', 'villageois', 'loup', 'voleur', 'trouble']);
  Object.assign(g.votes, { a: 'b', b: 'a', c: 'a' });
  const r = engine.resolve(g);
  assert.deepEqual(r.dead, ['a']);
  assert.deepEqual(r.winners, ['b', 'c']);
});

test('le Chasseur emporte celui pour qui il a voté', () => {
  const g = game(['chasseur', 'loup', 'villageois', 'voyante', 'voleur', 'loup']);
  Object.assign(g.votes, { a: 'b', b: 'a', c: 'a' });
  const r = engine.resolve(g);
  assert.deepEqual(r.dead.sort(), ['a', 'b']);
  assert.equal(r.teams.village, true);
});

test('le Tanneur tué gagne seul et prive les loups de victoire', () => {
  const g = game(['tanneur', 'loup', 'villageois', 'voyante', 'voleur', 'loup']);
  Object.assign(g.votes, { a: 'c', b: 'a', c: 'a' });
  const r = engine.resolve(g);
  assert.deepEqual(r.winners, ['a']);
  assert.deepEqual(r.teams, { village: false, loups: false, tanneur: true });
});

test('aucun loup parmi les joueurs : le village gagne seulement si personne ne meurt', () => {
  const g = game(['voyante', 'villageois', 'voleur', 'loup', 'loup', 'trouble']);
  Object.assign(g.votes, { a: 'b', b: 'c', c: 'a' });
  assert.equal(engine.resolve(g).teams.village, true);
  Object.assign(g.votes, { a: 'b', c: 'b' });
  assert.equal(engine.resolve(g).teams.village, false);
});

test("le résultat dépend de la carte FINALE, pas de la carte de départ", () => {
  const g = game(['voleur', 'loup', 'villageois', 'voyante', 'trouble', 'loup']);
  engine.applyAction(g, 'voleur', 'a', { player: 'b' }); // a devient loup, b devient voleur
  Object.assign(g.votes, { a: 'b', b: 'a', c: 'a' });
  const r = engine.resolve(g);
  assert.deepEqual(r.dead, ['a']);
  assert.equal(r.teams.village, true); // a est mort en loup-garou
  assert.deepEqual(r.winners.sort(), ['b', 'c']);
});
