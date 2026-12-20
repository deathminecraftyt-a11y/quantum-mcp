# QA sécurité MCP Quantum — Agent 5/5 (2026-12-20, ~16:31–16:40 CET)

Périmètre audité en lecture/tests : `quantum-mcp/server/` (OAuth stateless +
outils, candidat production Vercel), `quantum-mcp/packages/gateway|protocol|
search-adapter` (+ `service-tools` apparu en cours d'audit, lu seulement),
prototypes mission `code1-gateway`, `code2-oauth-consent`,
`code4-relais-appareils`, `code5-relais-stdio-clients`.
⚠️ D'autres agents modifiaient le code en parallèle pendant l'audit
(config gateway fail-closed, durcissement search-adapter/code2, nouveau
package service-tools, `.git` apparu) : re-vérifier chaque constat sur le
snapshot final avant correction. Aucun correctif appliqué hors zone QA.

## Preuves exécutées

- Tests existants : `quantum-mcp` racine **121/121** ; code1 **14/14**,
  code2 **17/17** (1 échec transitoire non reproduit, probable collision
  de port entre agents), code4 **23/23**, code5 **12/12**.
  ⚠️ Le `npm test` racine ne ramasse **pas** `server/test/` : les tests du
  candidat production ne tournent pas dans la suite principale.
- Tests d'abus QA : `qa-securite-2026-12-20/abus.test.mjs` (26 tests,
  comportement sûr attendu) → **22 échecs = failles prouvées**, 4 passes
  (dont 3 dues à des correctifs parallèles pendant l'audit : onglet privé
  multi-champs, fragment expurgé, DCR code2 borné ; 1 passe invalide
  corrigée après coup, non relancée). Hors globs CI racine volontairement.
- MCP Inspector officiel 2.20.0 (CLI, local) contre `server/local.js` :
  `tools/list` OK (4 outils), `tools/call hub.skills_search` OK
  (index 688 skills), sans token → découverte OAuth déclenchée
  (`auth_required` interactif) : le 401 + `resource_metadata` est reconnu.
- Smoke HTTP local : `/healthz`, les deux `/.well-known/*`, 401 `/mcp`
  avec `WWW-Authenticate: Bearer resource_metadata=…`, `GET /mcp` 405.
- Grep secrets (motifs sk-/ghp_/github_pat/AKIA/xox/AIza/glpat/clé privée/
  JWT/URL à credentials) sur `quantum-mcp` + mission : **aucun secret réel**
  (seuls des fixtures de test et une URL à credentials fictive en test).
  `.env.example` sans valeurs ; `.gitignore` couvre `.env*`. Zéro
  dépendance partout → pas de surface npm audit, mais aussi aucun
  framework durci : tout est maison.

## Bloquants production (P0) — ne pas exposer d'URL publique avant

1. **OAuth stateless `server/` : révocation impossible, persistance
   indéfinie.** Code rejouable 60 s (chaque échange = nouveau refresh
   30 j), ancien refresh jamais invalidé, `/revoke` no-op, et chaque
   refresh émet un refresh neuf de 30 j → un jeton volé se prolonge
   **indéfiniment**. Documenté dans le README mais incompatible avec le
   plan (révocation immédiate, « Connexions IA »). Correctif : store
   (KV/DB gratuit) pour codes à usage unique, familles de refresh avec
   détection de réutilisation, révocation par client/utilisateur, durée
   absolue max de session. (code2-oauth-consent fait déjà tout ça en
   mémoire : réutiliser sa logique avec un store persistant.)
2. **Mot de passe Quantum collecté sur le domaine MCP et forwardé** à
   `/api/auth/login`, sans aucun rate-limit : proxy de credential
   stuffing (toutes les tentatives partent de l'IP du serveur), page
   encadrable (pas de `frame-ancestors`/`X-Frame-Options` → clickjacking
   « Tout accepter »), pas de jeton CSRF, et les comptes « Continuer avec
   Google » (règle Nlox) n'ont pas de mot de passe → exclus. Correctif :
   déléguer la connexion à Quantum Chat (session/OIDC), ne jamais voir le
   mot de passe ; à défaut temporaire : rate-limit IP+compte, lockout,
   frame-ancestors 'none', CSRF.
3. **Aucun rate-limit dans `server/`** (+ batch JSON-RPC illimité exécuté
   en `Promise.all`) : 500 `tools/call` en une requête prouvés ; chaque
   appel peut frapper l'API GitHub (quota) ou réveiller Quantum Chat
   (`chat.status` = amplificateur). Même faille batch dans code1
   (limite comptée par requête HTTP, pas par message ; non-authentifiés
   non limités, journal fichier append illimité → remplissage disque).
4. **Relais appareils (code4) : brute-force d'appairage non compté.**
   `claim()` sans `pairingId` (code saisi) ne comptabilise aucun échec :
   essais illimités contre un code ~40 bits, prouvé par test. Et
   **pas d'authentification mutuelle** : un faux relais peut appeler
   `search.tab_read` sans prouver quoi que ce soit (prouvé) ; la preuve
   HMAC utilise le hash stocké comme clé (fuite DB = usurpation,
   pass-the-hash). Correctif : compteur global + par IP, code plus long,
   authentification du relais (TLS épinglé ou preuve serveur), E2E.
5. **Gateway `packages/gateway` fail-open par défaut** : outil sans
   `requiredScopes` appelable en anonyme (prouvé), pas de validation
   `Origin` (spec MCP anti-DNS-rebinding, prouvé), erreur d'outil renvoyée
   telle quelle au client (fuite d'infra, prouvé). Le fail-closed
   production ajouté en parallèle (token obligatoire si
   `NODE_ENV=production`/`RENDER=true`) est un progrès, mais
   `HOST=0.0.0.0` sans ces variables reste anonyme public, et le registre
   déployé par `render.yaml` est **vide** (aucun outil branché) pendant
   que `server/` (Vercel) contient les vrais outils : deux implémentations
   concurrentes, choisir une seule voie avant toute URL.

## Important (P1)

- `server/` : `resource` RFC 8707 non validée (token émis pour
  `https://evil.example/mcp`, prouvé), `aud` jamais vérifiée à `/mcp`,
  `client_id`/`redirect_uri` optionnels à `/token` (prouvé), scope inconnu
  silencieusement retiré et scope absent = **tous les scopes** cochés,
  DCR sans bornes (500 redirect_uris → client_id géant, prouvé) et crash
  sur `grant_types` non-tableau (prouvé), `client_id` signé sans
  expiration ni révocation, CORS `*` sur `/mcp`+`/token`+`/register`,
  `baseUrl` depuis `x-forwarded-host`/`Host` non fiables (empoisonnement
  issuer/resource si pas de proxy de confiance ni `QUANTUM_MCP_BASE_URL`),
  pas d'`iss` RFC 9207 dans la redirection, arguments d'outils non
  validés contre le schéma (`additionalProperties` ignoré), contenu
  externe non marqué non fiable, aucun journal d'audit, `configured`
  (état du secret) exposé sur `/healthz`, corps lu sans borne dans
  `api/index.js`/`local.js` avant le contrôle 256 Ko, `local.js` écoute
  toutes les interfaces.
- Search-adapter : navigation loopback/LAN/métadonnées cloud autorisée
  (SSRF via navigateur, prouvé) ; politique champs/clics basée sur les
  **hints fournis par l'appelant** (`{selector:"#f1"}` accepté, prouvé) —
  le host doit inspecter le vrai élément DOM ; `strictPrivacy` faux par
  défaut (onglet privé lisible si `tabs.list` absent) ; TOCTOU entre
  garde/approbation (30 s) et action ; approbation de session par origine
  trop large (tout clic/saisie sur l'origine) ; `scrubText` ne couvre ni
  IBAN ni champs imbriqués/titre/URL ; pas de borne taille lecture/capture.
- code4 device-agent : `tabs_list`/`tab_read` renvoient URL brutes
  (credentials/token/fragment, prouvé) ; `page_click` sans contrôle
  d'élément sensible (payer/supprimer) ; carte d'approbation aveugle
  (outil+site seulement, ni élément ni texte) ; grants session globaux /
  `always_site` sans expiration ; blocklist domaines par motifs
  (banques réelles non couvertes : bnpparibas, ing, kbc, belfius…) ;
  journaux non bornés ; outils `search.*` annoncés même par un desktop.
- code5 relais stdio : URL http publique acceptée avec jeton Bearer
  (prouvé) ; URL par défaut `quantum-mcp.onrender.com` — propriété à
  prouver avant d'y envoyer le moindre jeton (squatting possible), sinon
  fail-closed sans URL explicite ; réponses/stdin/SSE non bornés ;
  URL de passerelle journalisée (credentials éventuels dans l'URL).
- code1/code2 prototypes : en-têtes de sécurité absents (code1), Host
  header dans la ressource well-known (code1), token statique en clair en
  mémoire sans expiration (code1), consentement encadrable (code2,
  prouvé), DCR/token/authorize sans rate-limit et maps non bornées
  (code2, en partie durci en parallèle), `QUANTUM_DEV_MODE=1` + écoute
  toutes interfaces = usurpation si déployé par erreur (code2),
  access token non lié à la ressource (code2).
- service-tools (lu seulement, apparu en cours d'audit) : corps de réponse
  lu en entier avant contrôle de taille, cache non borné, redirection
  suivie avant contrôle d'origine (requête SSRF déjà émise),
  `decodeEntities` peut lever sur entité hors plage.

## Points sains vérifiés

PKCE S256 obligatoire et vérifié en temps constant (server + code2),
redirect_uri exacte https/loopback sans fragment, consentement
Tout accepter/refuser/Choisir avec sous-ensemble, scopes revérifiés à
chaque `tools/call` et `tools/list` filtré, secrets hashés (code2/code4),
journal sans arguments ni jetons (gateway/code1), blocages durs
privé/mot de passe/paiement avant approbation (search/code4, sous réserve
des contournements ci-dessus), erreurs internes génériques côté gateway
HTTP, `cache-control: no-store` + `nosniff` sur les réponses OAuth/MCP,
échappement HTML de la page de consentement, outils lecture seule
uniquement dans `server/`.

## Checklist avant URL publique de production

- [ ] Phase 0 compte : compte Nlox créé, inscriptions publiques fermées
      (`ALLOW_REGISTRATION=false`), clé IA ensuite, persistance prouvée.
- [ ] Une seule implémentation retenue (server Vercel **ou** gateway
      Render), l'autre archivée ; outils réellement branchés au registre.
- [ ] Store persistant : codes usage unique, refresh rotatif + détection
      réutilisation, révocation client/utilisateur/appareil effective,
      durée absolue de session, page « Connexions IA ».
- [ ] Connexion déléguée à Quantum Chat/Google — aucun mot de passe sur
      le domaine MCP ; sinon rate-limit + lockout + CSRF + frame-ancestors.
- [ ] Rate-limits : login, DCR, token, authorize, `/mcp` (par compte,
      client, IP), batch borné ou refusé, notifications sans effet.
- [ ] Validation : `resource`/`aud`, `client_id`+`redirect_uri` requis,
      scopes inconnus rejetés, défaut = aucun scope, DCR borné
      (≤10 URIs, longueurs), arguments validés contre schéma.
- [ ] Réseau : domaine à Nlox, HTTPS + HSTS, `QUANTUM_MCP_BASE_URL` fixé,
      CORS restreint, validation `Origin`, en-têtes sécurité complets,
      secret ≥32 octets aléatoires en env hébergeur + procédure rotation.
- [ ] Outils : cache GitHub/chat.status, timeouts et tailles bornés,
      contenu externe marqué non fiable, annotations `readOnlyHint`,
      journal d'audit persistant consultable et purgeable.
- [ ] Relais appareils (phase 2) : anti-brute-force appairage, auth
      mutuelle, E2E, URL expurgées, approbation informée (élément+texte),
      QSYNC1 vérifiées avant tout build Search.
- [ ] Preuves finales : suite d'abus QA verte, MCP Inspector, puis
      connexion réelle Muse + Codex + Claude (OAuth complet, révocation
      testée), scan secrets CI, mentions légales/confidentialité.
- [ ] Hébergement éveillé ou réveil accepté/documenté (Render Free ~50 s
      > timeouts clients) ; alertes et sauvegarde du store testées.

## Non vérifié

URL publique réelle (aucune déployée à auditer), flux OAuth dans
Muse/Codex/Claude, login Quantum Chat réel (aucun identifiant utilisé),
comportement sous charge, `service-tools` non exécuté (apparu en cours
d'audit), correctifs parallèles postérieurs au snapshot non re-testés.
