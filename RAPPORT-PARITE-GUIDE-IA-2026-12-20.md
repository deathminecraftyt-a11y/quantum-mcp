# Rapport — Lots MCP parité utilisateur + dossier obligatoire IA (2026-12-20)

Objectif Nlox : à la fin, l'IA peut utiliser tout l'écosystème Quantum comme
l'utilisateur, avec un petit dossier obligatoire pour bien utiliser toutes
les commandes et fonctionnalités.

## Intégré et testé
- **Dossier obligatoire IA** `docs/guide-ia-obligatoire/` (README + 01
  démarrage/commandes, 02 fonctionnalités/parité, 03 sécurité/interdits,
  04 erreurs/honnêteté), servi aussi par le MCP : outil `ecosystem.guide`,
  ressource `quantum://guide-ia`, prompt `guide-ia-obligatoire`, et
  `instructions` d'initialize qui impose sa lecture en premier.
- **Parité utilisateur** : outil `ecosystem.parity` + ressource
  `quantum://parite-utilisateur` — Quantum AI, Wiki-AI 15 spaces (EduKids,
  Wiki…), Quantum Search, hub/releases : disponible, cible, interdits.
- **20 outils** (avant 18), `outputSchema` sur tous les outils de tools/list,
  capacités resources/prompts déclarées.
- **Sécurité lot** : brouillon Wiki — écriture interdite admin/settings/
  signature/approvals/chat/browser, scan secrets élargi (github_pat, AKIA,
  Bearer, password=), corps hors URL, libellé honnête « rien n'est envoyé ».
  Search adapter : `strictPrivacy` vrai par défaut (onglet privé non
  vérifiable = refus).
- **CI** GitHub Actions `npm test` sur push/PR (manquait).
- Connecteur Muse aligné : allowlist 20 outils dont guide/parity.

## Preuves
- `npm test` : **188/188 verts** (avant 187, +1 guide/parité/brouillon durci).

## Reste honnêtement (parité complète = cible, pas encore livrée)
- Écriture réelle Quantum AI (conversations, envoi, image/vidéo via MCP),
  posting Wiki serveur en révision, appairage Quantum Search + navigation
  compte utilisateur + vue en direct : à construire par lots
  fondations → sécurité → lecture → écriture, QA verte avant déploiement.
- 11 tests d'abus prototypes hors suite : triés partiellement par ce lot
  (brouillon, strict Search) ; le reste vise gateway/prototypes non déployés.
- Ne pas publier l'app Quantum Search sans feu vert Nlox ; QSYNC1 à chaque build.
