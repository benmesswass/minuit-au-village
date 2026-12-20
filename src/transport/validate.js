'use strict';

// Validation stricte des entrées client. Tout ce qui arrive du réseau est suspect.
const { GameError } = require('../errors');

const invalid = (message = 'Requête invalide.') => new GameError('INVALID_INPUT', message);
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function name(v) {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v !== 'string') throw invalid('Pseudo invalide.');
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 20);
}

function code(v) {
  const s = typeof v === 'string' ? v.trim().toUpperCase() : '';
  if (!/^[A-Z]{4}$/.test(s)) throw new GameError('ROOM_NOT_FOUND', 'Code de partie invalide.');
  return s;
}

const token = (v) => (typeof v === 'string' && /^[a-f0-9]{32}$/.test(v) ? v : null);

function playerId(v) {
  if (typeof v !== 'string' || !/^[a-f0-9]{12}$/.test(v)) throw invalid();
  return v;
}

function counts(v) {
  if (!isPlainObject(v) || Object.keys(v).length > 20) throw invalid('Composition invalide.');
  return v; // le contenu est vérifié par le module salles (rôles connus, bornes)
}

function settings(v) {
  if (!isPlainObject(v)) throw invalid('Réglage invalide.');
  const out = {};
  for (const key of ['nightStepSec', 'discussionSec', 'voteSec']) if (key in v) out[key] = v[key];
  return out;
}

function action(v) {
  if (!isPlainObject(v)) throw invalid('Action invalide.');
  const out = {};
  if (v.skip === true) out.skip = true;
  if ('player' in v) out.player = playerId(v.player);
  if ('players' in v) {
    if (!Array.isArray(v.players) || v.players.length !== 2) throw invalid('Action invalide.');
    out.players = v.players.map(playerId);
  }
  if ('center' in v) {
    const c = v.center;
    const ok = Number.isInteger(c) || (Array.isArray(c) && c.length === 2 && c.every(Number.isInteger));
    if (!ok) throw invalid('Action invalide.');
    out.center = c;
  }
  return out;
}

module.exports = { name, code, token, playerId, counts, settings, action };
