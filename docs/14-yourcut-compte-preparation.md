# 14 — Compte YourCut : activation serveur (phase A)

Feu vert Nlox du **2026-12-22 19:54** : activer la connexion YourCut.
Ce lot complète la phase A du plan d'activation côté serveur
(`quantum-mcp`) : **actif par défaut dès le déploiement**, aucun
outil `yourcut.*` (phase B = lot séparé, guide + connecteur inclus).

Contrat source (dépôt YourCut-ai) :
`docs/connexion/spec-serveur-scopes-yourcut.md` (scopes, `/whoami`,
vecteurs 1-14) et `docs/connexion/plan-activation-serveur-final.md`
(phases A/B, rollback). Décisions tranchées le 2026-12-22 :
origines PWA `https://yourcut-web.vercel.app/` et
`https://yourcut-web-nlox.vercel.app/` (chemin `/` exact : le client
envoie `origin + pathname`, PWA à la racine — vérifié dans
`yourcut/web/app.js` `redirectUri()`) ; périmètre web **(b)** :
écosystème + yourcut, `quantum:yourcut:read` par défaut, `write`
opt-in, jamais `quantum:full`.

## Ce qui est actif (`server/src/yourcut-account.js` + `app.js`)

- Scopes fermés `quantum:yourcut:read|write` (write inclut read,
  normalisé read+write à l'émission pour les clients officiels ;
  `quantum:full` les inclut, y compris dans `scopes_effective` de
  `ecosystem.whoami`), libellés FR exacts « YourCut AI — lire vos
  projets de montage » / « … modifier et rendre vos projets de
  montage », découverte alignée sur les deux endpoints well-known.
  Aucun `render|publish|admin`, aucun joker ; scope inconnu =
  `invalid_scope`, refus en bloc.
- Client officiel `yourcut-natif` : public, aucun secret, PKCE S256
  obligatoire (`plain`/absent refusés), redirect loopback `127.0.0.1`
  port éphémère chemin exact `/oauth/callback`, scopes yourcut
  uniquement (jamais `full` ni un autre service, consentement limité
  à ces deux scopes), défaut `read`, code TTL 60 s.
- Client officiel `yourcut-web` : public, aucun secret, PKCE S256,
  redirects HTTPS **exactes** ci-dessus (tout autre hôte/chemin/query
  refusé), scopes autorisés chat/wiki/search/hub/releases
  read+write + yourcut read+write (jamais `full`, jamais
  `ecosystem`), défaut = 6 lectures dont `yourcut:read`, `write`
  opt-in, code TTL 60 s. Origines PWA exactes en CORS/Origin pour
  `/token`, `/whoami`, `/revoke` (jamais wildcard).
- Consentement : client officiel = seuls ses scopes proposés, libellés
  FR filtrés sur ces scopes, défaut lecture pré-coché quand aucun
  scope n'est demandé ; clients IA (DCR/CIMD) = catalogue entier
  yourcut inclus. Jamais au-delà des scopes autorisés du client,
  même si l'utilisateur accepterait.
- Anti-usurpation : un client DCR/CIMD nommé « YourCut AI »,
  « YourCut AI by Quantum » ou « YourCut » (casse/espaces/ponctuation
  ignorés) est libellé « — application non vérifiée » au
  consentement (`client_name_unverified: true` en réponse DCR), sans
  le nom officiel nu.
- `GET /whoami` : Bearer + famille vivante + non révoqué + scope
  yourcut, sinon `401 {authenticated:false}` générique. Réponse
  `{authenticated:true, email?, role, scopes}` avec les scopes
  exacts du token (∩ famille). `email`/`role` ne viennent que de
  l'assertion de consentement Chat signée ; absents = pas d'email,
  `role: "user"` (moindre privilège, jamais admin déduit d'un
  e-mail). Un token sans scope yourcut (autre service seul) = 401 :
  le client web doit donc garder `yourcut:read` coché pour confirmer
  sa session par `/whoami`.
- Révocation : `/revoke` (access seul ou refresh/famille), rejeu de
  code ou d'ancien refresh = famille révoquée, événement Chat
  `subject_client` (page compte) coupant whoami + refresh du client
  officiel visé, réduction write→read par refresh immédiate et
  ré-élargissement refusé (`invalid_scope`).
- Phase B (outils, relais, CLI, guide v1.22.0) fusionnée dans le même
  lot d'activation : voir `docs/15-yourcut-outils-phase-b.md`.
  Kill-switch `=0` : `tools/list` reste à 0 yourcut même avec
  `quantum:full`.

Preuves : `server/test/yourcut-account.test.js` (23 tests, vecteurs
1-5, 8-10, 13, 14 + flux web 2 origines + CORS + PKCE + révocations
+ kill-switch), suite complète verte.

## Rollback (kill-switch)

`QUANTUM_YOURCUT_ACCOUNT=0` côté hébergeur + redéploiement coupe
scopes yourcut (découverte/consentement), les deux clients officiels,
`/whoami` (404), les outils `yourcut.*`, le relais `/yourcut/*` (404)
et les origines CORS PWA, sans toucher au reste du
MCP. Aucun secret à faire tourner (clients publics + PKCE). Les
tokens déjà émis avec un scope yourcut ne servent plus à rien côté
YourCut ; `full` redevient sans yourcut en effectif.

## Reste hors ce lot (à prouver avant annonce)

1. Déploiement de ce lot, puis preuves live phases A+B : découverte,
   guide/tools/whoami/scopes, `/whoami` 401 sans token, flux natif
   loopback et flux web complets en compte de test, DCR usurpateur
   libellé, révocation effective.
2. Côté Quantum Chat : afficher le service YourCut + libellés FR sur
   la page de consentement unique, émettre `email`/`role` dans
   l'assertion (sinon `/whoami` reste sans email, role `user`).
3. Côté client YourCut : poser `clientId: "yourcut-web"` + scopes (b)
   dans la PWA, défaut natif `yourcut-natif`, cocher
   `preuves_serveur` une à une avec les preuves live.
4. Phase B dans le même lot : prouver en live les vecteurs 6, 7,
   11, 12 (outils filtrés par scope, appareil non lié honnête),
   guide + connecteur + CLI alignés.
