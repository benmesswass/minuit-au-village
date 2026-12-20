'use strict';

// Règles du jeu, sans I/O ni timers : fonctions pures sur un objet "game".
// Les joueurs agissent selon leur carte de DÉPART ; les échanges modifient les cartes ACTUELLES.
const { ROLES, NIGHT_ORDER, CENTER_SIZE } = require('./roles');
const { GameError } = require('../errors');

const CENTER_LABELS = ['gauche', 'milieu', 'droite'];
const roleName = (r) => ROLES[r].name;

function shuffle(list, rng) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function createGame({ players, names, deck, rng = Math.random }) {
  if (deck.length !== players.length + CENTER_SIZE) {
    throw new GameError('BAD_ROLES', 'Il faut exactement 3 cartes de plus que de joueurs.');
  }
  const cards = shuffle(deck, rng);
  const original = {};
  const current = {};
  const info = {};
  players.forEach((id, i) => {
    original[id] = cards[i];
    current[id] = cards[i];
    info[id] = [];
  });
  const center = cards.slice(players.length);
  return {
    players: players.slice(),
    names: { ...names },
    deck: deck.slice(),
    original,
    current,
    center,
    originalCenter: center.slice(),
    steps: NIGHT_ORDER.filter((r) => deck.includes(r)),
    acted: {},
    info, // ce que chaque joueur a appris (privé)
    log: [], // récit complet, révélé à la fin
    votes: {},
  };
}

const nameOf = (g, id) => g.names[id] || '?';
const holders = (g, role) => g.players.filter((id) => g.original[id] === role);
const listNames = (g, ids) => ids.map((id) => nameOf(g, id)).join(', ');
const tell = (g, id, text) => g.info[id].push(text);

// Informations automatiques données au réveil d'un rôle.
function beginStep(g, role) {
  const hs = holders(g, role);
  if (role === 'loup') {
    if (hs.length === 1) {
      tell(g, hs[0], 'Tu es le seul loup-garou. Tu peux regarder une carte du centre.');
    } else if (hs.length > 1) {
      for (const id of hs) tell(g, id, `Les autres loups-garous : ${listNames(g, hs.filter((x) => x !== id))}.`);
      g.log.push(`Les loups-garous ${listNames(g, hs)} se sont reconnus.`);
    }
  } else if (role === 'sbire') {
    const wolves = holders(g, 'loup');
    for (const id of hs) {
      tell(g, id, wolves.length
        ? `Les loups-garous sont : ${listNames(g, wolves)}.`
        : 'Aucun loup-garou parmi les joueurs : ils sont tous au centre.');
      g.log.push(`${nameOf(g, id)} (Sbire) a repéré les loups.`);
    }
  } else if (role === 'macon') {
    for (const id of hs) {
      const others = hs.filter((x) => x !== id);
      tell(g, id, others.length
        ? `L'autre franc-maçon : ${listNames(g, others)}.`
        : "Tu es le seul franc-maçon : l'autre carte est au centre.");
    }
    if (hs.length > 1) g.log.push(`Les francs-maçons ${listNames(g, hs)} se sont reconnus.`);
  } else if (role === 'insomniaque') {
    for (const id of hs) {
      tell(g, id, `En te réveillant, tu regardes ta carte : ${roleName(g.current[id])}.`);
      g.log.push(`${nameOf(g, id)} (Insomniaque) a vu sa carte : ${roleName(g.current[id])}.`);
      g.acted[id] = true;
    }
  }
}

// Action que le joueur peut faire pendant l'étape en cours (ou null).
function pendingAction(g, role, id) {
  if (!g.players.includes(id) || g.original[id] !== role || g.acted[id]) return null;
  switch (role) {
    case 'loup': return holders(g, 'loup').length === 1 ? 'peekCenter' : null;
    case 'voyante': return 'seer';
    case 'voleur': return 'rob';
    case 'trouble': return 'swap';
    case 'ivrogne': return 'drunk';
    default: return null;
  }
}

function applyAction(g, role, id, action = {}) {
  const type = pendingAction(g, role, id);
  if (!type) throw new GameError('NO_ACTION', "Tu n'as pas d'action à faire maintenant.");
  const bad = () => { throw new GameError('INVALID_ACTION', 'Choix invalide.'); };
  const isOther = (p) => typeof p === 'string' && p !== id && g.players.includes(p);
  const isCenter = (i) => Number.isInteger(i) && i >= 0 && i < CENTER_SIZE;
  const me = `${nameOf(g, id)} (${roleName(role)})`;

  if (action.skip) {
    if (type === 'drunk') bad(); // l'Ivrogne doit échanger
    tell(g, id, "Tu as choisi de ne rien faire.");
    g.log.push(`${me} n'a rien fait.`);
    g.acted[id] = true;
    return;
  }

  switch (type) {
    case 'peekCenter': {
      if (!isCenter(action.center)) bad();
      const c = g.center[action.center];
      tell(g, id, `Carte du centre (${CENTER_LABELS[action.center]}) : ${roleName(c)}.`);
      g.log.push(`${me} a regardé une carte du centre : ${roleName(c)}.`);
      break;
    }
    case 'seer': {
      if (action.player !== undefined) {
        if (!isOther(action.player)) bad();
        const r = g.current[action.player];
        tell(g, id, `La carte de ${nameOf(g, action.player)} : ${roleName(r)}.`);
        g.log.push(`${me} a regardé la carte de ${nameOf(g, action.player)} : ${roleName(r)}.`);
      } else {
        const c = action.center;
        if (!Array.isArray(c) || c.length !== 2 || !c.every(isCenter) || c[0] === c[1]) bad();
        const seen = c.map((i) => `${CENTER_LABELS[i]} : ${roleName(g.center[i])}`).join(', ');
        tell(g, id, `Cartes du centre — ${seen}.`);
        g.log.push(`${me} a regardé deux cartes du centre — ${seen}.`);
      }
      break;
    }
    case 'rob': {
      const t = action.player;
      if (!isOther(t)) bad();
      [g.current[id], g.current[t]] = [g.current[t], g.current[id]];
      tell(g, id, `Tu as volé la carte de ${nameOf(g, t)}. Tu es maintenant : ${roleName(g.current[id])}.`);
      g.log.push(`${me} a volé la carte de ${nameOf(g, t)} et est devenu ${roleName(g.current[id])}.`);
      break;
    }
    case 'swap': {
      const ps = action.players;
      if (!Array.isArray(ps) || ps.length !== 2 || !ps.every(isOther) || ps[0] === ps[1]) bad();
      const [a, b] = ps;
      [g.current[a], g.current[b]] = [g.current[b], g.current[a]];
      tell(g, id, `Tu as échangé les cartes de ${nameOf(g, a)} et ${nameOf(g, b)}.`);
      g.log.push(`${me} a échangé les cartes de ${nameOf(g, a)} et ${nameOf(g, b)}.`);
      break;
    }
    case 'drunk': {
      const i = action.center;
      if (!isCenter(i)) bad();
      [g.current[id], g.center[i]] = [g.center[i], g.current[id]];
      tell(g, id, `Tu as pris la carte du centre (${CENTER_LABELS[i]}), sans la regarder.`);
      g.log.push(`${me} a pris la carte du centre (${CENTER_LABELS[i]}) : ${roleName(g.current[id])}.`);
      break;
    }
    default: bad();
  }
  g.acted[id] = true;
}

// Fin d'étape : action par défaut pour ceux qui n'ont pas joué à temps.
function endStep(g, role, rng = Math.random) {
  for (const id of holders(g, role)) {
    const type = pendingAction(g, role, id);
    if (!type) continue;
    if (type === 'drunk') {
      applyAction(g, role, id, { center: Math.floor(rng() * CENTER_SIZE) });
      g.info[id].push('(Choix fait au hasard : temps écoulé.)');
    } else {
      g.info[id].push("Temps écoulé : tu n'as rien fait.");
      g.log.push(`${nameOf(g, id)} (${roleName(role)}) n'a rien fait.`);
      g.acted[id] = true;
    }
  }
}

function recordVote(g, voter, target) {
  if (!g.players.includes(voter)) throw new GameError('NOT_PLAYING', 'Tu ne joues pas cette partie.');
  if (!g.players.includes(target) || target === voter) throw new GameError('INVALID_VOTE', 'Vote invalide.');
  g.votes[voter] = target;
}

// Résolution du vote et des conditions de victoire.
function resolve(g) {
  const role = (id) => g.current[id];
  const tally = Object.fromEntries(g.players.map((id) => [id, 0]));
  for (const target of Object.values(g.votes)) if (target in tally) tally[target] += 1;
  const max = Math.max(0, ...Object.values(tally));
  // Personne ne meurt si aucun joueur n'a plus d'une voix ; égalité = tous les ex æquo meurent.
  const dead = max > 1 ? g.players.filter((id) => tally[id] === max) : [];

  const deadSet = new Set(dead);
  const hunterKills = [];
  const queue = dead.slice();
  while (queue.length) {
    const d = queue.shift();
    const target = g.votes[d];
    if (role(d) === 'chasseur' && target && !deadSet.has(target)) {
      deadSet.add(target);
      queue.push(target);
      hunterKills.push({ hunter: d, target });
      g.log.push(`${nameOf(g, d)} (Chasseur) emporte ${nameOf(g, target)} dans sa chute.`);
    }
  }
  const allDead = g.players.filter((id) => deadSet.has(id));

  const wolves = g.players.filter((id) => role(id) === 'loup');
  const minions = g.players.filter((id) => role(id) === 'sbire');
  const deadWolf = allDead.some((id) => role(id) === 'loup');
  const deadTanner = allDead.some((id) => role(id) === 'tanneur');

  let village;
  let loups;
  if (wolves.length > 0) {
    village = deadWolf;
    loups = !deadWolf && !deadTanner;
  } else {
    // Aucun loup parmi les joueurs : le village gagne si personne ne meurt (ou seul le Sbire meurt).
    village = allDead.length === 0 || allDead.every((id) => role(id) === 'sbire');
    loups = minions.length > 0 && !deadTanner && allDead.some((id) => role(id) !== 'sbire');
  }

  const won = (id) => {
    const r = role(id);
    if (r === 'tanneur') return deadSet.has(id);
    return ROLES[r].team === 'loups' ? loups : village;
  };

  return {
    tally,
    dead: allDead,
    hunterKills,
    teams: { village, loups, tanneur: deadTanner },
    winners: g.players.filter(won),
  };
}

module.exports = {
  CENTER_LABELS, createGame, beginStep, pendingAction, applyAction, endStep, recordVote, resolve,
};
