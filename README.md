# Minuit au Village

Loup-garou en une seule nuit, en ligne : chaque joueur sur son téléphone, on rejoint avec un lien ou un code à 4 lettres, sans compte. De 3 à 16 joueurs.

Rôles : Loup-garou, Sbire, Franc-maçon, Voyante, Voleur, Fauteur de troubles, Ivrogne, Insomniaque, Villageois, Chasseur, Tanneur.

## Lancer en local

```bash
npm install
npm start            # http://localhost:3000
npm test             # règles + partie complète à 4 clients
```

Pour tester à plusieurs sur le même Wi-Fi : ouvre `http://<ip-de-ton-pc>:3000` sur les téléphones.

## Mettre en ligne (Render, gratuit, ~5 min)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/benmesswass/minuit-au-village)

Le bouton ci-dessus fait tout en un clic. À la main :

1. Pousse ce dossier dans un dépôt GitHub (privé ou public).
2. Sur [render.com](https://render.com) : **New → Blueprint**, choisis le dépôt. Le fichier `render.yaml` configure tout (build, démarrage, `/healthz`).
3. Render te donne une adresse `https://minuit-au-village-xxxx.onrender.com` : partage-la.

À savoir sur l'offre gratuite : le serveur s'endort après 15 min sans visite (le premier chargement prend alors ~1 min) et les parties en cours sont perdues à chaque redémarrage. Pour un usage régulier, l'offre payante la moins chère supprime la mise en veille.

Railway, Fly.io ou n'importe quel hébergeur Node marchent aussi : `npm start`, port lu dans `PORT`, WebSockets nécessaires.

## Architecture

Monolithe modulaire, aucune base de données (l'état des parties vit en mémoire).

```
src/
  game/roles.js         rôles, compositions, validation du paquet
  game/engine.js        règles pures : distribution, actions de nuit, vote, victoire
  rooms/roomService.js  salles, hôte, phases et minuteurs, vue personnelle par joueur
  transport/            API Socket.io : validation des entrées, erreurs typées
  observability.js      logs JSON structurés + compteurs
  server.js             Express (fichiers statiques, /healthz, /api/roles) + Socket.io
public/                 client mobile en JS natif, sans build
test/                   node:test (règles + partie complète en multi-clients)
```

Le serveur fait autorité : chaque client ne reçoit que sa propre vue. Personne ne reçoit la carte d'un autre avant les résultats (vérifié par le test d'intégration). Chaque étape de la nuit dure le même temps, même quand le rôle est au centre, pour que le rythme ne trahisse rien.

### Contrat d'API (Socket.io)

Chaque événement répond `{ ok: true, ... }` ou `{ ok: false, error: { code, message } }`. L'état complet est poussé par l'événement `state` après chaque changement.

| Événement | Données | Qui |
|---|---|---|
| `room:create` | `{ name }` → `{ code, playerId, token }` | tous |
| `room:join` | `{ code, name, token? }` → idem + `rejoined` | tous |
| `room:leave` | – | tous |
| `lobby:setRoles` / `lobby:autoRoles` / `lobby:setSettings` / `lobby:kick` | `{ roles }` / – / `{ settings }` / `{ playerId }` | hôte |
| `game:start` / `game:forceNight` / `game:reset` | – | hôte |
| `game:ready` | – | joueurs |
| `night:action` | `{ action: { player? , players?, center?, skip? } }` | joueur dont c'est le tour |
| `day:endDiscussion` / `vote:close` | – | hôte |
| `vote:cast` | `{ playerId }` | joueurs |

Codes d'erreur : `ROOM_NOT_FOUND`, `NAME_REQUIRED`, `NAME_TAKEN`, `ROOM_FULL`, `NOT_HOST`, `NOT_IN_ROOM`, `NOT_PLAYING`, `BAD_PHASE`, `BAD_ROLES`, `BAD_SETTINGS`, `NO_ACTION`, `INVALID_ACTION`, `INVALID_VOTE`, `INVALID_INPUT`, `INTERNAL`.

Reconnexion : le client garde un jeton dans le navigateur ; si le téléphone se met en veille ou si la page est rechargée, il revient dans la partie avec la même carte.

### Exploitation

- `GET /healthz` : nombre de salles, joueurs connectés, phases en cours, compteurs (parties lancées/terminées, erreurs).
- Logs : une ligne JSON par événement métier (`room.created`, `game.started`, `game.finished`, `player.rejoined`…) avec le code de salle et l'id joueur. `LOG_LEVEL=debug` ajoute les actions de nuit et les requêtes refusées.
- Les salles inactives sans joueur connecté sont supprimées après 2 h.

### Quand faire évoluer

Une seule instance suffit pour des centaines de parties simultanées. Il ne faudra changer l'architecture que si une instance ne suffit plus (charge mesurée via `/healthz`) ou si les parties doivent survivre aux redémarrages : on ajoutera alors Redis (état + adaptateur Socket.io).

## Règles en bref

Chacun reçoit une carte, trois restent au centre. La nuit, les rôles se réveillent dans l'ordre et agissent ; les échanges changent les cartes sans que leurs propriétaires le sachent. Le jour, on débat puis on vote : le plus désigné meurt (égalité : tous les ex æquo ; une voix maximum chacun : personne). C'est la carte finale qui compte.

- Village : gagne si un loup-garou meurt (s'il n'y a aucun loup parmi les joueurs : si personne ne meurt).
- Loups-garous et Sbire : gagnent si aucun loup ne meurt et que le Tanneur survit.
- Tanneur : gagne s'il meurt.
- Chasseur : s'il meurt, celui pour qui il a voté meurt aussi.
