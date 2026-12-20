# 07 — Déploiement Render de la passerelle (runbook)

État au 2026-12-20 : passerelle **prête à déployer**, pas encore déployée.
Vérifié le 2026-12-20 : `https://quantum-mcp.onrender.com/health` répond
**404** (aucun service Quantum MCP à cette adresse pour l'instant).
URL cible une fois le service créé avec le nom `quantum-mcp` :
`https://quantum-mcp.onrender.com/mcp` — à confirmer dans le tableau de
bord Render après création, le nom peut être déjà pris par un tiers.

## Ce qui est livré dans le dépôt

| Fichier | Rôle |
|---|---|
| `render.yaml` | Blueprint Render : service web `quantum-mcp`, runtime Node, **plan free**, région Frankfurt, health check `/health`, déploiement manuel (`autoDeploy: false`) |
| `package.json` / `package-lock.json` | `npm start` = passerelle ; zéro dépendance, `npm ci --ignore-scripts` suffit comme build |
| `packages/gateway/src/config.js` | Parsing d'environnement testé, **fail-closed** : production sans jeton = le processus refuse de démarrer |
| `packages/gateway/src/status-tool.js` | Outil `gateway.status` pour prouver le chemin complet dès le premier déploiement |
| `.env.example` | Variables attendues, aucun secret |
| `.gitignore` | `.env*` (sauf l'exemple) et `node_modules/` hors Git |

Pas de Dockerfile : le runtime Node natif de Render suffit pour un service
sans dépendance, et un Dockerfile non testé serait une surface de plus à
maintenir. L'auto-hébergement reste possible avec `npm start` partout.

## Sécurité du déploiement (pré-OAuth, temporaire)

- **Aucun secret dans le dépôt.** `QUANTUM_GATEWAY_TOKEN` est généré par
  Render (`generateValue: true`) et ne vit que dans l'environnement du
  service. Il ne se copie ni dans le code, ni dans un chat, ni dans un
  client IA grand public.
- Ce jeton est un **jeton opérateur temporaire**, pas l'authentification
  utilisateur du plan (OAuth 2.1 + consentement « Tout accepter », phase 1).
  Tant qu'OAuth n'est pas branché, `/mcp` n'est pas à donner aux
  utilisateurs : il sert à prouver le déploiement et à tester les outils
  lecture.
- Scopes du jeton : lecture seule (`journal:read`, `quantum:hub:read`,
  `quantum:releases:read`, `quantum:chat:read`, `quantum:wiki:read`,
  `quantum:desktop:read`). Aucun scope d'action.
- Fail-closed : `NODE_ENV=production` ou `RENDER=true` sans jeton (ou jeton
  < 16 caractères) → sortie code 2, le déploiement échoue visiblement au
  lieu d'exposer un `/mcp` anonyme.
- `HOST=0.0.0.0` dans le blueprint (et par défaut si `RENDER=true`) ;
  `PORT` est injecté par Render, jamais fixé.
- Rate-limit 120 requêtes/minute/appelant sur `/mcp` et `/journal`
  (clé = sujet authentifié ; les tentatives non authentifiées partagent
  l'IP du proxy Render, ce qui borne aussi les abus anonymes).
- Rotation du jeton : régénérer la variable dans Render puis redéployer ;
  l'ancien jeton meurt au redémarrage (comparaison par empreinte SHA-256,
  jamais stocké ni journalisé en clair).

## Déployer (une fois, gratuit)

Prérequis : le module `quantum-mcp/` poussé dans un dépôt GitHub auquel
Render a accès, avec `render.yaml` à la racine du dépôt **ou** le champ
« Root Directory » du service pointé sur `quantum-mcp/`.

1. Render → **New → Blueprint**, choisir le dépôt : Render lit
   `render.yaml`, propose le service `quantum-mcp` en plan **free**.
   Vérifier qu'aucun plan payant n'est sélectionné, puis appliquer.
2. Render génère `QUANTUM_GATEWAY_TOKEN` tout seul. Ne pas le recopier
   ailleurs que, si besoin de test, dans un terminal local éphémère.
3. Attendre le déploiement, puis vérifier (remplacer `<jeton>` par la
   valeur lue dans Render → Environment, sans la partager) :

```sh
curl -s https://quantum-mcp.onrender.com/health
# {"status":"ok","name":"quantum-mcp-gateway",...}

curl -s -o /dev/null -w '%{http_code}\n' -X POST \
  https://quantum-mcp.onrender.com/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}'
# 401 (anonyme refusé)

curl -s -X POST https://quantum-mcp.onrender.com/mcp \
  -H 'content-type: application/json' \
  -H 'authorization: Bearer <jeton>' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"gateway.status","arguments":{}}}'
# result.structuredContent.status == "ok"
```

4. Noter l'URL réelle affichée par Render (si le nom `quantum-mcp` était
   pris, elle différera) et la reporter dans le plan/README — ne jamais
   annoncer l'URL cible comme active avant ces trois réponses.

## Limites assumées (voir aussi doc 06)

- **Sommeil Render Free** : après inactivité, le premier appel prend
  ~50 s et peut dépasser le timeout de certains clients IA ; le réessai
  passe une fois le service réveillé. Pas de ping permanent de contournement.
- **Outils** : au premier déploiement, `tools/list` ne contient que
  `gateway.status`. Les outils `hub.*`, `chat.*`, `search.*`… arrivent
  quand chaque service est branché ; un service non branché n'expose rien.
- **Journal en mémoire** : perdu à chaque redémarrage/redéploiement, borné
  à 1000 entrées. La persistance (Atlas) vient avec la phase compte/OAuth.
- **Pas de SSE** : `GET /mcp` → 405, transport Streamable HTTP en POST
  JSON-RPC uniquement, comme les clients MCP actuels l'acceptent.
- Redéploiements manuels (`autoDeploy: false`) tant qu'OAuth n'est pas en
  place : Render → Manual Deploy après chaque push validé.

## Preuves locales (2026-12-20)

- `npm test` : suite complète verte, dont `packages/gateway/test/deploy.test.js`
  (config fail-closed, hôte Render, démarrage réel du processus en mode
  production : `/health` 200, `/mcp` anonyme 401, mauvais jeton 401,
  `initialize` + `tools/list` + `tools/call gateway.status` avec jeton).
- Simulation exacte des commandes Render : `npm ci --ignore-scripts`
  puis `npm start` avec `RENDER=true NODE_ENV=production HOST=0.0.0.0` —
  mêmes réponses que ci-dessus.
- `render.yaml` parsé et asserté (plan free, `generateValue`, health check).
- Non vérifié : le déploiement réel sur Render (pas de push sans dépôt
  cible confirmé), la disponibilité du nom `quantum-mcp`, le comportement
  d'un client IA réel face au réveil du plan gratuit.
