# 09 — Appairage + navigation directe Quantum Search (vue live)

Lot du 2026-12-20. Objectif Nlox : l'IA navigue sur internet **avec le
compte de l'utilisateur, dans son app Quantum Search**, et l'utilisateur
voit en direct tout ce que l'IA fait, comme le navigateur cloud Muse :
page réelle, curseur IA, narration, journal, Pause/Reprendre/Arrêter,
approbation par action. Module séparé/versionné : l'app ne parle que ce
contrat, le MCP survit aux updates de Search (et inversement).

## État honnête

- **Côté MCP/adapter : implémenté et testé** (adapter 1.2.0, relais
  `quantum-search-relay/1`, 21 outils `search.*`).
- **Côté app Android : pas encore intégré à l'UI.** Un module isolé prêt à
  brancher est préparé dans le dépôt app (`src/renderer/lib/mcp-live.js` +
  tests) ; l'écran d'appairage, la vue live et le pont WebView restent à
  brancher lors de l'update, puis QA appareil réel. **Ne pas publier l'app
  sans feu vert de Nlox ; QSYNC1 vérifiées à chaque build.**
- Aucun appareil lié tant que l'utilisateur n'a pas fait l'appairage dans
  l'app : les outils répondent `device_not_linked`, jamais de faux contenu.

## Flux d'appairage (QR/code)

1. IA (scope `quantum:search:write`) : `search.pairing_start` → code
   `XXXX-XXXX` + payload QR, usage unique, 10 minutes, lié au compte
   Quantum (subject OAuth). Aucun mot de passe dans le QR.
2. Utilisateur : Quantum Search → Réglages → IA / MCP → « Lier cet
   appareil » → scanne le QR ou tape le code → **confirme le compte
   affiché sur l'écran de l'app**.
3. App → `POST /search/pair/claim {code, device_name, app_version,
   capabilities}` → `{device_id, device_token}`. Le jeton est stocké dans
   le coffre de l'app, hashé côté serveur, révocable
   (`search.device_revoke`, immédiat).
4. App → polling sortant uniquement (aucun port ouvert) :
   `POST /search/device/heartbeat|poll|result|events|session` avec
   `Authorization: Bearer <device_token>` + `device_id` dans le corps.

## Navigation directe + vue live

- Commandes : `tabs.list`, `tab.read/screenshot/open/navigate/close`,
  `page.search/click/type/scroll`, `search.web`, `bookmarks.*`,
  `history.list` (outils MCP `search.*` correspondants).
- Chaque commande mutante porte `requires_approval: true` : l'app affiche
  la carte d'approbation (action exacte, site, cible ; jamais le texte
  tapé) — une fois / session / refuser, défaut = refus.
- L'app affiche en direct : la page réelle, le curseur IA, la narration
  (« Je navigue vers… », « Je clique… ») et le journal ; elle renvoie les
  événements (`narration/cursor/action/approval/blocked/page`) que l'IA
  relit via `search.live_events`. Le journal ne contient jamais de texte
  tapé ni d'URL à paramètres secrets.
- Pause/Reprendre/Arrêter : boutons dans l'app **et**
  `search.session_control` — même état serveur. En pause/arrêt, aucune
  commande n'est délivrée ; l'arrêt vide la file. Une pause pendant
  l'attente d'approbation bloque l'action même après accord (adapter).

## Blocages durs (aucune approbation ne les lève)

Onglets privés (jamais listés/lus/pilotés, `strictPrivacy` par défaut),
mots de passe/OTP, paiement (champs, boutons, pages, numéros tapés),
**cookies/captcha toujours utilisateur**, **domaines sensibles**
(banque/mail/santé/compte-auth/État : l'IA ne lit ni ne pilote, elle peut
seulement naviguer ailleurs), coffre/QSYNC1/cookies jamais exposés.
Appliqués côté app par `@quantum/search-adapter` (policy) et re-vérifiés
côté serveur avant mise en file (défense en profondeur). Contenu de page =
données non fiables (anti-injection).

## Compatibilité updates

- Capacités cœur (6 historiques) vs étendues (9 nouvelles) : un host
  ancien n'est pas « dégradé », seuls les outils étendus répondent
  `CAPABILITY_UNAVAILABLE`. Feature detection à chaque appel, aucun cache.
- Protocoles versionnés : `quantum-search-pairing/1`,
  `quantum-search-relay/1`, adapter 1.2.0. Ajouts seulement ; un outil
  absent répond proprement, il ne disparaît pas silencieusement.
- Checklist update : `docs/04-checklist-update-search.md` (QSYNC1,
  appairage conservé, blocages prouvés, tools/list dans les 3 états).

## Reste avant l'update app

1. Écran appairage (scan QR + saisie code + confirmation compte) et
   stockage du jeton au coffre.
2. Vue live dans l'app : bandeau IA (narration, curseur sur la page,
   Pause/Reprendre/Arrêter, journal) + cartes d'approbation.
3. Pont host WebView implémentant les 15 capacités (dont `fieldType` DOM
   réel pour `page.type`, fail-closed sinon) branché sur l'adapter.
4. Boucle polling/heartbeat en service au premier plan + notification
   visible + « Tout arrêter ».
5. QA appareil réel (390 px/tablette), QSYNC1 export/import, puis
   seulement publication sur feu vert de Nlox.
