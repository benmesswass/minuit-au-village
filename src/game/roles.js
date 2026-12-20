'use strict';

// Définition des rôles : seule source de vérité, servie aussi au client via /api/roles.
// wake = ordre de réveil la nuit (null = ne se réveille pas).
const ROLES = {
  loup: {
    name: 'Loup-garou', team: 'loups', wake: 1, max: 3,
    desc: "Se réveille avec les autres loups pour se reconnaître. Seul, il peut regarder une carte du centre.",
  },
  sbire: {
    name: 'Sbire', team: 'loups', wake: 2, max: 1,
    desc: "Voit qui sont les loups, sans qu'ils le sachent. Gagne avec eux, même s'il meurt.",
  },
  macon: {
    name: 'Franc-maçon', team: 'village', wake: 3, max: 2, pair: true,
    desc: 'Les francs-maçons se réveillent et se reconnaissent. Toujours joués par deux.',
  },
  voyante: {
    name: 'Voyante', team: 'village', wake: 4, max: 1,
    desc: "Regarde la carte d'un autre joueur, ou deux cartes du centre.",
  },
  voleur: {
    name: 'Voleur', team: 'village', wake: 5, max: 1,
    desc: "Peut échanger sa carte avec celle d'un joueur, puis regarde sa nouvelle carte.",
  },
  trouble: {
    name: 'Fauteur de troubles', team: 'village', wake: 6, max: 1,
    desc: 'Peut échanger les cartes de deux autres joueurs, sans les regarder.',
  },
  ivrogne: {
    name: 'Ivrogne', team: 'village', wake: 7, max: 1,
    desc: 'Échange sa carte avec une carte du centre, sans la regarder.',
  },
  insomniaque: {
    name: 'Insomniaque', team: 'village', wake: 8, max: 1,
    desc: 'Se réveille en dernier et regarde sa carte, pour savoir si elle a changé.',
  },
  villageois: {
    name: 'Villageois', team: 'village', wake: null, max: 6,
    desc: 'Aucun pouvoir, juste du flair.',
  },
  chasseur: {
    name: 'Chasseur', team: 'village', wake: null, max: 1,
    desc: "S'il meurt, le joueur pour qui il a voté meurt aussi.",
  },
  tanneur: {
    name: 'Tanneur', team: 'tanneur', wake: null, max: 1,
    desc: "Il déteste son métier : il gagne seulement s'il meurt.",
  },
};

const ROLE_IDS = Object.keys(ROLES);
const NIGHT_ORDER = ROLE_IDS.filter((r) => ROLES[r].wake).sort((a, b) => ROLES[a].wake - ROLES[b].wake);
const CENTER_SIZE = 3;
const MIN_PLAYERS = 3;
const MAX_PLAYERS = ROLE_IDS.reduce((sum, r) => sum + ROLES[r].max, 0) - CENTER_SIZE; // 16

// Composition proposée : on prend les N+3 premières cartes de cette liste.
const SUGGESTION = [
  'loup', 'loup', 'voyante', 'voleur', 'trouble', 'villageois', 'insomniaque', 'ivrogne',
  'tanneur', 'chasseur', 'sbire', 'macon', 'macon', 'villageois', 'villageois', 'villageois',
  'loup', 'villageois', 'villageois',
];

function countsOf(list) {
  const counts = {};
  for (const r of list) counts[r] = (counts[r] || 0) + 1;
  return counts;
}

function suggestRoles(nPlayers) {
  const n = Math.max(MIN_PLAYERS, Math.min(MAX_PLAYERS, nPlayers));
  const picked = SUGGESTION.slice(0, n + CENTER_SIZE);
  // Les francs-maçons vont par deux : un maçon isolé devient villageois.
  if (picked.filter((r) => r === 'macon').length === 1) picked[picked.indexOf('macon')] = 'villageois';
  return countsOf(picked);
}

function deckFromCounts(counts) {
  const deck = [];
  for (const r of ROLE_IDS) for (let i = 0; i < (counts[r] || 0); i++) deck.push(r);
  return deck;
}

function totalCards(counts) {
  return ROLE_IDS.reduce((sum, r) => sum + (counts[r] || 0), 0);
}

// Retourne un message d'erreur lisible, ou null si la composition est jouable.
function checkDeck(counts, nPlayers) {
  if (nPlayers < MIN_PLAYERS) return `Il faut au moins ${MIN_PLAYERS} joueurs.`;
  if (nPlayers > MAX_PLAYERS) return `${MAX_PLAYERS} joueurs maximum.`;
  for (const [r, n] of Object.entries(counts)) {
    if (!ROLES[r]) return `Rôle inconnu : ${r}.`;
    if (!Number.isInteger(n) || n < 0 || n > ROLES[r].max) return `Nombre invalide pour ${ROLES[r].name}.`;
  }
  if ((counts.macon || 0) === 1) return 'Les francs-maçons se jouent par deux.';
  const total = totalCards(counts);
  if (total !== nPlayers + CENTER_SIZE) {
    return `Il faut ${nPlayers + CENTER_SIZE} cartes (${nPlayers} joueurs + 3 au centre), il y en a ${total}.`;
  }
  return null;
}

function publicRoles() {
  return { roles: ROLES, order: ROLE_IDS, night: NIGHT_ORDER, minPlayers: MIN_PLAYERS, maxPlayers: MAX_PLAYERS };
}

module.exports = {
  ROLES, ROLE_IDS, NIGHT_ORDER, CENTER_SIZE, MIN_PLAYERS, MAX_PLAYERS,
  suggestRoles, deckFromCounts, totalCards, checkDeck, publicRoles,
};
