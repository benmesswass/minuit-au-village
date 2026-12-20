'use strict';

// Module "salles" : joueurs, hôte, phases et minuteurs. Le serveur fait autorité :
// chaque client reçoit une vue personnelle (viewFor) qui ne contient que ce qu'il a le droit de voir.
const crypto = require('crypto');
const { GameError } = require('../errors');
const roles = require('../game/roles');
const engine = require('../game/engine');

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const MAX_IN_ROOM = 24; // joueurs + spectateurs
const DEFAULT_SETTINGS = { nightStepSec: 15, discussionSec: 300, voteSec: 60 };
const SETTING_CHOICES = {
  nightStepSec: [10, 15, 20, 30],
  discussionSec: [120, 180, 300, 420, 600],
  voteSec: [30, 60, 90],
};

function createRoomService({
  logger,
  metrics,
  onChange = () => {},
  onKick = () => {},
  rng = Math.random,
  timing = {},
} = {}) {
  const msPerSec = timing.msPerSec ?? 1000;
  const introMs = timing.introMs ?? 4000;
  const hostGraceMs = timing.hostGraceMs ?? 30000;
  const idleMs = timing.idleMs ?? 2 * 60 * 60 * 1000;
  const rooms = new Map();

  // ---------- utilitaires ----------
  const fail = (code, message) => { throw new GameError(code, message); };

  function mustRoom(code) {
    const room = rooms.get(code);
    if (!room) fail('ROOM_NOT_FOUND', "Cette partie n'existe pas (ou plus).");
    return room;
  }

  function mustPlayer(room, id) {
    const p = room.players.get(id);
    if (!p) fail('NOT_IN_ROOM', "Tu ne fais pas partie de cette partie.");
    return p;
  }

  function requireHost(room, id) {
    mustPlayer(room, id);
    if (room.hostId !== id) fail('NOT_HOST', "Seul l'hôte peut faire ça.");
  }

  function requirePhase(room, ...phases) {
    if (!phases.includes(room.phase)) fail('BAD_PHASE', "Ce n'est pas le moment.");
  }

  const activePlayers = (room) => room.order.map((id) => room.players.get(id)).filter((p) => !p.spectator && !p.left);

  function changed(room) {
    room.lastActivity = Date.now();
    onChange(room);
  }

  function newCode() {
    for (;;) {
      let code = '';
      for (let i = 0; i < 4; i++) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
      if (!rooms.has(code)) return code;
    }
  }

  function nameTaken(room, name, exceptId) {
    const n = name.toLowerCase();
    return [...room.players.values()].some((p) => p.id !== exceptId && !p.left && p.name.toLowerCase() === n);
  }

  function addPlayer(room, name, socketId) {
    if (room.players.size >= MAX_IN_ROOM) fail('ROOM_FULL', 'La partie est pleine.');
    const lobby = room.phase === 'lobby';
    if (lobby && activePlayers(room).length >= roles.MAX_PLAYERS) fail('ROOM_FULL', `${roles.MAX_PLAYERS} joueurs maximum.`);
    const p = {
      id: crypto.randomBytes(6).toString('hex'),
      token: crypto.randomBytes(16).toString('hex'),
      name,
      socketId,
      connected: true,
      spectator: !lobby, // arrivé en cours de partie : joue à la prochaine
      left: false,
      ready: false,
    };
    room.players.set(p.id, p);
    room.order.push(p.id);
    return p;
  }

  function removePlayer(room, id) {
    room.players.delete(id);
    room.order = room.order.filter((x) => x !== id);
    delete room.scores[id];
  }

  function refreshAutoRoles(room) {
    if (room.rolesAuto) room.roles = roles.suggestRoles(activePlayers(room).length);
  }

  function transferHost(room) {
    const candidates = room.order.map((id) => room.players.get(id)).filter((p) => p.id !== room.hostId && !p.left);
    const next = candidates.find((p) => p.connected) || candidates[0];
    if (!next) return;
    logger.info('room.host_transferred', { room: room.code, from: room.hostId, to: next.id });
    room.hostId = next.id;
  }

  function clearTimer(room, key) {
    clearTimeout(room.timers[key]);
    room.timers[key] = null;
  }

  // Un minuteur ne doit jamais faire tomber le processus : on journalise et on continue.
  function schedule(room, ms, fn, key = 'phase') {
    clearTimer(room, key);
    room.timers[key] = setTimeout(() => {
      room.timers[key] = null;
      if (rooms.get(room.code) !== room) return;
      try {
        fn(room);
      } catch (err) {
        logger.error('timer.failed', { room: room.code, phase: room.phase, err });
        metrics.inc('timer_errors');
      }
    }, ms);
    room.timers[key].unref?.();
  }

  function deleteRoom(room) {
    for (const key of Object.keys(room.timers)) clearTimer(room, key);
    rooms.delete(room.code);
    logger.info('room.deleted', { room: room.code });
  }

  // ---------- salle ----------
  function createRoom(name, socketId) {
    const room = {
      code: newCode(),
      createdAt: Date.now(),
      lastActivity: Date.now(),
      hostId: null,
      players: new Map(),
      order: [],
      roles: {},
      rolesAuto: true,
      settings: { ...DEFAULT_SETTINGS },
      phase: 'lobby',
      phaseStartedAt: null,
      phaseEndsAt: null,
      game: null,
      night: null,
      result: null,
      timers: {},
      scores: {}, // classement de la soirée : { playerId: { wins, games } }
    };
    const player = addPlayer(room, name, socketId);
    room.hostId = player.id;
    refreshAutoRoles(room);
    rooms.set(room.code, room);
    metrics.inc('rooms_created');
    logger.info('room.created', { room: room.code, playerId: player.id });
    changed(room);
    return { room, player };
  }

  function joinRoom(code, name, token, socketId) {
    const room = mustRoom(code);
    const known = token && [...room.players.values()].find((p) => p.token === token);
    if (known) {
      known.socketId = socketId;
      known.connected = true;
      known.left = false;
      if (name && room.phase === 'lobby' && name !== known.name && !nameTaken(room, name, known.id)) known.name = name;
      if (room.hostId === known.id) clearTimer(room, 'host');
      logger.info('player.rejoined', { room: code, playerId: known.id });
      changed(room);
      return { room, player: known, rejoined: true };
    }
    if (!name) fail('NAME_REQUIRED', 'Choisis un pseudo.');
    if (nameTaken(room, name)) fail('NAME_TAKEN', 'Ce pseudo est déjà pris dans cette partie.');
    const player = addPlayer(room, name, socketId);
    refreshAutoRoles(room);
    metrics.inc('players_joined');
    logger.info('player.joined', { room: code, playerId: player.id, spectator: player.spectator });
    changed(room);
    return { room, player, rejoined: false };
  }

  function leave(code, id) {
    const room = rooms.get(code);
    const p = room?.players.get(id);
    if (!p) return;
    if (room.phase === 'lobby' || room.phase === 'results' || p.spectator) removePlayer(room, id);
    else Object.assign(p, { left: true, connected: false, socketId: null });
    if (room.hostId === id) transferHost(room);
    logger.info('player.left', { room: code, playerId: id });
    if (![...room.players.values()].some((x) => !x.left)) return deleteRoom(room);
    refreshAutoRoles(room);
    if (room.phase === 'reveal') maybeStartNight(room);
    changed(room);
  }

  function disconnect(code, id, socketId) {
    const room = rooms.get(code);
    const p = room?.players.get(id);
    if (!p || p.socketId !== socketId) return; // un autre onglet a pris le relais
    p.connected = false;
    p.socketId = null;
    if (room.hostId === id) {
      schedule(room, hostGraceMs, (r) => {
        const host = r.players.get(r.hostId);
        if (!host || !host.connected) { transferHost(r); changed(r); }
      }, 'host');
    }
    if (room.phase === 'reveal') maybeStartNight(room);
    changed(room);
  }

  function setRoles(code, id, counts) {
    const room = mustRoom(code);
    requireHost(room, id);
    requirePhase(room, 'lobby');
    const clean = {};
    for (const [r, n] of Object.entries(counts)) {
      if (!roles.ROLES[r] || !Number.isInteger(n) || n < 0 || n > roles.ROLES[r].max) fail('BAD_ROLES', 'Composition invalide.');
      if (n > 0) clean[r] = n;
    }
    room.roles = clean;
    room.rolesAuto = false;
    changed(room);
  }

  function useSuggestedRoles(code, id) {
    const room = mustRoom(code);
    requireHost(room, id);
    requirePhase(room, 'lobby');
    room.rolesAuto = true;
    refreshAutoRoles(room);
    changed(room);
  }

  function setSettings(code, id, settings) {
    const room = mustRoom(code);
    requireHost(room, id);
    requirePhase(room, 'lobby');
    for (const [key, value] of Object.entries(settings)) {
      if (!SETTING_CHOICES[key]?.includes(value)) fail('BAD_SETTINGS', 'Réglage invalide.');
    }
    Object.assign(room.settings, settings);
    changed(room);
  }

  function kick(code, id, targetId) {
    const room = mustRoom(code);
    requireHost(room, id);
    requirePhase(room, 'lobby', 'results');
    const target = mustPlayer(room, targetId);
    if (targetId === id) fail('INVALID_TARGET', 'Tu ne peux pas te retirer toi-même.');
    removePlayer(room, targetId);
    refreshAutoRoles(room);
    logger.info('player.kicked', { room: code, playerId: targetId });
    if (target.socketId) onKick(target.socketId);
    changed(room);
  }

  // ---------- déroulé d'une partie ----------
  function startGame(code, id) {
    const room = mustRoom(code);
    requireHost(room, id);
    requirePhase(room, 'lobby');
    const players = activePlayers(room);
    const error = roles.checkDeck(room.roles, players.length);
    if (error) fail('BAD_ROLES', error);
    const deck = roles.deckFromCounts(room.roles);
    room.game = engine.createGame({
      players: players.map((p) => p.id),
      names: Object.fromEntries(players.map((p) => [p.id, p.name])),
      deck,
      rng,
    });
    for (const p of room.players.values()) p.ready = false;
    room.phase = 'reveal';
    room.phaseEndsAt = null;
    room.result = null;
    metrics.inc('games_started');
    logger.info('game.started', { room: code, players: players.length, deck });
    changed(room);
  }

  function markReady(code, id) {
    const room = mustRoom(code);
    requirePhase(room, 'reveal');
    if (!room.game.players.includes(id)) fail('NOT_PLAYING', 'Tu ne joues pas cette partie.');
    room.players.get(id).ready = true;
    if (!maybeStartNight(room)) changed(room);
  }

  function maybeStartNight(room) {
    const waiting = room.game.players.some((pid) => {
      const p = room.players.get(pid);
      return p && p.connected && !p.left && !p.ready;
    });
    if (waiting) return false;
    startNight(room);
    return true;
  }

  function forceNight(code, id) {
    const room = mustRoom(code);
    requireHost(room, id);
    requirePhase(room, 'reveal');
    startNight(room);
  }

  function startNight(room) {
    room.phase = 'night';
    room.night = { index: -1, role: null };
    room.phaseStartedAt = Date.now();
    room.phaseEndsAt = room.phaseStartedAt + introMs;
    schedule(room, introMs, nextStep);
    changed(room);
  }

  function nextStep(room) {
    const g = room.game;
    if (room.night.index >= 0) engine.endStep(g, room.night.role, rng);
    room.night.index += 1;
    if (room.night.index >= g.steps.length) return startDay(room);
    room.night.role = g.steps[room.night.index];
    engine.beginStep(g, room.night.role);
    // Durée fixe, même si le rôle est au centre : le rythme ne doit rien révéler.
    const ms = room.settings.nightStepSec * msPerSec;
    room.phaseStartedAt = Date.now();
    room.phaseEndsAt = room.phaseStartedAt + ms;
    schedule(room, ms, nextStep);
    changed(room);
  }

  function nightAction(code, id, action) {
    const room = mustRoom(code);
    requirePhase(room, 'night');
    if (!room.night.role) fail('BAD_PHASE', 'La nuit commence à peine.');
    engine.applyAction(room.game, room.night.role, id, action);
    metrics.inc('night_actions');
    logger.debug('night.action', { room: code, playerId: id, role: room.night.role });
    changed(room);
  }

  function startDay(room) {
    room.phase = 'day';
    room.night = null;
    const ms = room.settings.discussionSec * msPerSec;
    room.phaseStartedAt = Date.now();
    room.phaseEndsAt = room.phaseStartedAt + ms;
    schedule(room, ms, startVote);
    changed(room);
  }

  function endDiscussion(code, id) {
    const room = mustRoom(code);
    requireHost(room, id);
    requirePhase(room, 'day');
    startVote(room);
  }

  function startVote(room) {
    room.phase = 'vote';
    const ms = room.settings.voteSec * msPerSec;
    room.phaseStartedAt = Date.now();
    room.phaseEndsAt = room.phaseStartedAt + ms;
    schedule(room, ms, finish);
    changed(room);
  }

  function castVote(code, id, targetId) {
    const room = mustRoom(code);
    requirePhase(room, 'vote');
    const g = room.game;
    engine.recordVote(g, id, targetId);
    const everyone = g.players.every((pid) => g.votes[pid] || room.players.get(pid)?.left);
    if (everyone) finish(room);
    else changed(room);
  }

  function closeVote(code, id) {
    const room = mustRoom(code);
    requireHost(room, id);
    requirePhase(room, 'vote');
    finish(room);
  }

  function finish(room) {
    clearTimer(room, 'phase');
    room.result = engine.resolve(room.game);
    for (const id of room.game.players) {
      const score = room.scores[id] || (room.scores[id] = { wins: 0, games: 0 });
      score.games += 1;
      if (room.result.winners.includes(id)) score.wins += 1;
    }
    room.phase = 'results';
    room.phaseEndsAt = null;
    metrics.inc('games_finished');
    logger.info('game.finished', {
      room: room.code,
      dead: room.result.dead.length,
      teams: room.result.teams,
      votes: Object.keys(room.game.votes).length,
    });
    changed(room);
  }

  function resetScores(code, id) {
    const room = mustRoom(code);
    requireHost(room, id);
    requirePhase(room, 'lobby', 'results');
    room.scores = {};
    logger.info('room.scores_reset', { room: code });
    changed(room);
  }

  function resetToLobby(code, id) {
    const room = mustRoom(code);
    requireHost(room, id);
    if (room.phase === 'lobby') return;
    clearTimer(room, 'phase');
    for (const p of [...room.players.values()]) {
      if (p.left) removePlayer(room, p.id);
      else Object.assign(p, { spectator: false, ready: false });
    }
    Object.assign(room, { phase: 'lobby', phaseEndsAt: null, game: null, night: null, result: null });
    refreshAutoRoles(room);
    logger.info('room.reset', { room: code });
    changed(room);
  }

  // ---------- vue par joueur (contrat envoyé au client) ----------
  function viewFor(room, id) {
    const g = room.game;
    const inGame = !!g && g.players.includes(id);
    const view = {
      now: Date.now(),
      code: room.code,
      phase: room.phase,
      phaseStartedAt: room.phaseStartedAt,
      phaseEndsAt: room.phaseEndsAt,
      hostId: room.hostId,
      you: id,
      players: room.order.map((pid) => {
        const p = room.players.get(pid);
        return {
          id: pid,
          name: p.name,
          connected: p.connected,
          spectator: p.spectator,
          left: p.left,
          ready: room.phase === 'reveal' ? p.ready : undefined,
          voted: room.phase === 'vote' ? !!g.votes[pid] : undefined,
        };
      }),
      roles: room.roles,
      rolesAuto: room.rolesAuto,
      settings: room.settings,
      settingChoices: SETTING_CHOICES,
      scores: room.scores,
      game: null,
    };
    if (!g) return view;
    view.game = {
      players: g.players,
      deck: g.deck,
      steps: g.steps,
      night: room.phase === 'night' ? { index: room.night.index, role: room.night.role, total: g.steps.length } : null,
      me: inGame ? {
        role: g.original[id],
        info: g.info[id].slice(),
        action: room.phase === 'night' && room.night.role ? engine.pendingAction(g, room.night.role, id) : null,
        vote: g.votes[id] ?? null,
      } : null,
      result: room.phase === 'results' ? {
        ...room.result,
        votes: g.votes,
        cards: g.players.map((pid) => ({ id: pid, original: g.original[pid], final: g.current[pid] })),
        center: { original: g.originalCenter, final: g.center },
        names: g.names,
        log: g.log,
      } : null,
    };
    return view;
  }

  // ---------- exploitation ----------
  function sweep() {
    const limit = Date.now() - idleMs;
    for (const room of [...rooms.values()]) {
      const someoneHere = [...room.players.values()].some((p) => p.connected);
      if (!someoneHere && room.lastActivity < limit) deleteRoom(room);
    }
  }

  function stats() {
    let connected = 0;
    const phases = {};
    for (const room of rooms.values()) {
      phases[room.phase] = (phases[room.phase] || 0) + 1;
      for (const p of room.players.values()) if (p.connected) connected += 1;
    }
    return { rooms: rooms.size, connectedPlayers: connected, phases };
  }

  function shutdown() {
    for (const room of rooms.values()) for (const key of Object.keys(room.timers)) clearTimer(room, key);
  }

  return {
    createRoom, joinRoom, leave, disconnect,
    setRoles, useSuggestedRoles, setSettings, kick,
    startGame, markReady, forceNight, nightAction, endDiscussion, castVote, closeVote, resetToLobby, resetScores,
    viewFor, getRoom: (code) => rooms.get(code), sweep, stats, shutdown,
  };
}

module.exports = { createRoomService, DEFAULT_SETTINGS, SETTING_CHOICES };
