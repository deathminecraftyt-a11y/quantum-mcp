# 14 — Compte YourCut : préparation serveur (phase A, non déployée)

Décision Nlox : `yourcut.*` entre dans le MCP Quantum unique **en toute
dernière étape**, quand YourCut est fini et prouvé (CI verte, rendu
visuel, verdict appareil réel). Ce document décrit le code préparé
dans cette branche, **désactivé par défaut** : rien ici ne doit être
activé en production avant cette étape et une décision explicite.

Contrat source (dépôt YourCut-ai) :
`docs/connexion/spec-serveur-scopes-yourcut.md` (scopes, `/whoami`,
vecteurs 1-14) et `docs/connexion/plan-activation-serveur-final.md`
(phases A/B, porte d'entrée, rollback).

## Ce qui est codé (derrière `QUANTUM_YOURCUT_ACCOUNT=1`)

Drapeau éteint (défaut, état live actuel) : catalogue de scopes
inchangé, `GET /whoami` en 404, client officiel inconnu,
`yourcut_account: false` dans `/healthz`.

Drapeau allumé (`server/src/yourcut-account.js` + branchement
`server/src/app.js`) :

- Scopes fermés `quantum:yourcut:read|write` (write inclut read,
  `quantum:full` les inclut à partir de cette phase seulement),
  libellés FR exacts, découverte OAuth alignée (les deux endpoints
  well-known). Aucun `render|publish|admin`, aucun joker ; scope
  inconnu = `invalid_scope`, refus en bloc.
- Client officiel pré-enregistré `yourcut-natif` : public, aucun
  secret, PKCE S256, redirect loopback `127.0.0.1` port éphémère
  chemin exact `/oauth/callback`, scopes yourcut uniquement (jamais
  `quantum:full` ni un autre service, consentement limité à ces deux
  scopes), code TTL 60 s.
- `yourcut-web` : **non résolu** tant que les redirects HTTPS exactes
  (origine PWA) ne sont pas décidées — pas d'activation par omission.
- Anti-usurpation : un client DCR/CIMD nommé « YourCut AI » (ou
  variantes réservées) est libellé « — application non vérifiée »
  au consentement (`client_name_unverified: true` en réponse DCR).
- `GET /whoami` : Bearer + famille vivante + non révoqué + scope
  yourcut, sinon `401 {authenticated:false}` générique. Réponse
  `{authenticated:true, email?, role, scopes}` avec les scopes exacts
  du token. `email`/`role` ne viennent que de l'assertion de
  consentement Chat signée (champs optionnels validés, portés par
  code → access/refresh) ; absents = pas d'email, `role: "user"`
  (moindre privilège, jamais admin déduit d'un e-mail).
- Aucun outil `yourcut.*` : `tools/list` reste à 0 yourcut même avec
  le scope write accordé (phase B = branchement des outils, guide,
  connecteur, en dernier).

Preuves : `server/test/yourcut-account.test.js` (12 tests, vecteurs
1-4, 8, 10, 13, 14 + drapeau éteint + redirect strict + phase B
absente), suite complète verte drapeau éteint.

## Reste à faire le jour de l'activation (hors cette branche)

1. Porte d'entrée du plan d'activation : décision explicite de Nlox,
   YourCut fini/prouvé, origine PWA + périmètre `yourcut-web`
   tranchés, `client_id` définitifs confirmés.
2. Côté Quantum Chat : émettre `email`/`role` dans l'assertion de
   consentement (sinon `/whoami` reste sans email, role `user`), et
   afficher les libellés yourcut sur la page de consentement unique.
3. Poser `QUANTUM_YOURCUT_ACCOUNT=1` côté hébergeur, prouver en live
   les vecteurs phase A (découverte, flux natif loopback compte de
   test, DCR usurpateur libellé), sans annonce.
4. Phase B seulement ensuite : outils `yourcut.*` (source
   `yourcut/mcp/scopes.py` de YourCut-ai), enforcement
   scope → appareil lié → plan → hash → révision, guide + connecteur
   dans le même lot, vecteurs 5-7, 11-12.
5. Côté client YourCut : cocher `preuves_serveur` du manifeste une à
   une avec preuves, poser les `client_id`, relancer les suites
   connexion. Nlox ne saisit jamais de `client_id`.

Rollback : retirer `QUANTUM_YOURCUT_ACCOUNT` coupe scopes, client
officiel et `/whoami` sans toucher au produit ; aucun secret à faire
tourner (client public).
