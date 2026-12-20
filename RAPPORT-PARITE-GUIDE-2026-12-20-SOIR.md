# Rapport — Parité/guide MCP Quantum (2026-12-20 soir)

Zone : dérive guide v1.2.0 ↔ `tools/list` réel (57 outils), parité restante
médias/commentaires/image-vidéo. Guide passé en **v1.3.0**.

## Dérives trouvées et corrigées
1. **État Search faux** : guide + docs disaient « Quantum Search lecture
   seulement / appairage futur / aucun pilotage » alors que 23 outils
   `search.*` existent (12 écritures). Corrigé partout (guide servi, docs
   01/02/05, README/SKILL du dossier) : appairage + navigation implémentés
   côté MCP, pilotage seulement appareil lié + approbation sur l'appareil,
   sinon `device_not_linked`.
2. **Catalogue `ecosystem.services` incomplet** : 10 outils Search absents
   (device_revoke, command_status, tab_screenshot, page_search,
   history_search, bookmarks_list, tab_close, page_scroll, bookmark_add,
   bookmark_remove) → liste complète des 57. `search.capabilities`
   `tools_read` complété (status/capabilities) et `device_linked` ne vaut
   plus `false` figé : il reflète l'appareil réel du compte.
3. **Exemples** : 19/57 outils, dont 3 invalides contre l'`inputSchema`
   (placeholders `approval_hash`/`revision_id`/`article_id` hors format,
   `idempotency_key` masquée). → **57 exemples, un par outil, tous valides**
   contre `validateToolArguments` (placeholders au format réel, à remplacer).
4. **Descriptions de propriétés** : 1/123 arguments décrits, 0/67 champs de
   sortie explicites. → dictionnaire `PROPERTY_DESCRIPTIONS` (+ surcharges
   par outil) dans `server/src/tools.js` : **190/190 propriétés décrites**
   dans `tools/list`.
5. **outputSchema** : 16/57 détaillés (chat compte 10 + wiki écriture 6),
   41 génériques `{type:object, additionalProperties:true}` posés par
   `app.js` (résultat amont/appareil non figé : honnête, pas de schéma
   inventé qui casserait `structuredContent`). Le guide explique désormais
   cette sémantique + forme d'erreur `{error:{code,message,retryable}}`.
6. **Parité cible périmée** : conversations/image/vidéo (Chat) et
   lecture/recherche/articles/commentaire/favoris (Wiki) figuraient encore
   en cible alors qu'ils sont disponibles → cible nettoyée, reste réel
   ci-dessous. Docs 03 (écritures Search absentes de la liste d'approbation)
   et 04 (`device_not_linked` absent) corrigées ; sections Search dupliquées
   en fin de docs 01/02 fusionnées ; README racine réaligné (état déployé,
   57 outils, docs 07/08/09/guide, `server/` dans la structure).

## Parité restante (honnête, dans `ecosystem.parity`)
- **Médias Chat** : génération image/vidéo disponible ; restent upload de
  pièces jointes, statut/polling d'un job vidéo (`job_id` rendu, aucun outil
  de polling — ne jamais relancer la génération pour vérifier),
  lister/éditer/supprimer les médias générés.
- **Commentaires Wiki** : seul `wiki.comment_post` (approuvé, visible
  immédiatement) ; restent lire/lister, répondre, éditer, supprimer.
  Favoris : add/remove seulement (pas de liste). Articles : pas
  d'édition/suppression via MCP. **Upload média Wiki : aucun outil.**
- **Chat** : profil/quota, partage, projects/library/deep-research/writing/
  connectors/marketplace/memories/agents/skills/prompts/settings.
- **Search** : groupes/workspaces, reader, téléchargements, Shields, Flow,
  QR ; `search.shields_status`/`downloads_list`/`backup_status` planifiés.
- **Wiki** : quiz/flashcards EduKids.

## Anti-dérive (server/test/guide-parity.test.js, +6 tests)
Exemple unique par outil + validité des arguments ; description réelle de
chaque propriété d'entrée/sortie explicite ; outputSchema explicites bien
formés ; `ecosystem.services` et `search.capabilities` = outils réels
exactement ; `device_linked` réel ; aucun état périmé (« lecture seulement »,
« appairage futur ») dans guide/docs ; version du guide synchronisée
README/SKILL ; nombre d'outils du README racine = réel.

## Preuves
- `npm test` : suite complète verte (voir commit ; baseline 250 avant lot).
- Allowlist connecteur Muse (`custom.quantum-mcp`, hors dépôt) : les 57
  outils réels y sont cités (vérifié par extraction), rien à changer.
- Non vérifié ici : rendu `tools/list` en production après déploiement
  (push ≠ déploiement Vercel), appareil Search réel lié.
