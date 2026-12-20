# Wiki-AI — publication directe publique (décision Nlox 2026-12-20)

Décision : « quand on poste ça poste automatiquement, les admin peuvent
supprimer mais quand on le poste ça poste directement public ». Remplace
l'ancien modèle « révision pending + modération préalable » pour les
articles Wiki-AI.

## MCP Quantum — adapté

- Nouvel outil principal `wiki.article_publish` (scope
  `quantum:wiki:write`) : publie immédiatement et publiquement, sans
  modération préalable. Retour vérifié côté serveur :
  `status:"published", published:true, article_id, revision_id, slug, url,
  admin_can_delete:true`.
- `wiki.draft_post` devient un alias déprécié au comportement identique
  (même publication directe), pour ne pas casser les anciens clients.
- Approbation explicite obligatoire : `approved=true` seulement après
  présentation du contenu exact (titre, résumé, corps, sources). Sans
  approbation : `approval_required`, aucun appel réseau.
- Sécurité conservée : compte Wiki lié côté serveur, clé publishable
  uniquement (secret/service-role refusés, RLS obligatoire), sources https
  requises, `age_range` EduKids, spaces admin/settings/signature/approvals/
  chat/browser interdits, seuls wiki/edukids publiables, scan de secrets.
- Idempotence par hash de contenu : retry = même article, aucun doublon ;
  un article supprimé/archivé par un admin n'est jamais republié par un
  retry (`published:false, status:"deleted"|"archived"`).
- Staging interne : révision `pending` créée puis RPC Wiki-AI
  `publish_revision` appelée immédiatement ; l'article n'est déclaré
  publié qu'après relecture serveur `articles.status="published"`.
- `wiki.draft_status` reflète l'état réel (publié / supprimé / archivé /
  staging non publié), plus jamais `published=true` sur simple approbation.
- Erreurs honnêtes : `wiki_not_linked` (compte non lié),
  `wiki_publish_unavailable` (RPC Wiki-AI absente, staging conservé non
  public), `wiki_publish_unverified`, `approval_required`.
- Guide/skill IA obligatoire v1.2.0 + docs `docs/guide-ia-obligatoire/` +
  connecteur Muse alignés : 57 outils (Wiki 12).
- Tests : suite complète MCP verte (voir commit), dont publication directe
  vérifiée, alias, approbation, idempotence, non-republication après
  suppression admin, RPC absente, statut réel.

## Wiki-AI backend/frontend — bloqué, pas encore live

État vérifié le 2026-12-20 au soir :

- RLS : articles publics en lecture si `published` ; aucune écriture
  directe articles. Révisions : membres actifs créent draft/pending.
- `review_revision` = staff uniquement, auto-relecture interdite.
  `archive_article` = staff, archivage/restauration. UI admin :
  Archiver/Restaurer, pas encore Supprimer.
- RPC requises par le MCP : `publish_revision(_id)` (publication directe
  contrôlée, idempotente, audit `article.direct_publish`) et
  `admin_delete_article(_id)` (admin uniquement, audit avant suppression).
  Elles n'existent pas encore côté Wiki-AI.
- Lovable (voie normale DB du projet Wiki-AI) : envoi refusé, workspace
  sans crédits. Prompt complet prêt :
  `~/workspace/quantum/wiki-direct-publish/prompt-lovable-publication-directe.md`.
- Contournement possible mais non fait sans accord explicite nommant ce
  contournement : RPC créées par SQL direct via le connecteur Lovable +
  frontend Editor/Admin modifié localement et poussé sur Git. En plus, le
  dépôt Wiki-AI local a déclenché un contrôle de risque d'exécution :
  aucun build/test/édition locale sans accord explicite.

Tant que ces RPC ne sont pas déployées, `wiki.article_publish` échoue
honnêtement en `wiki_publish_unavailable` (ou `wiki_not_linked`, ci-dessous)
et rien n'est prétendu publié. L'éditeur web Wiki-AI reste en modération
préalable jusqu'au changement frontend.

## Liaison compte Wiki-AI — absente côté Vercel

Vérifié noms seuls sur le projet Vercel `quantum-mcp` : aucune variable
`QUANTUM_WIKI_*`. À poser dans l'environnement Vercel (Production), jamais
dans le chat ni Git, de préférence avec un compte Wiki-AI dédié au MCP
(rôle membre simple, jamais admin/modérateur, attribution IA transparente) :

- `QUANTUM_WIKI_SUPABASE_URL`
- `QUANTUM_WIKI_SUPABASE_PUBLISHABLE_KEY` (publishable uniquement)
- `QUANTUM_WIKI_REFRESH_TOKEN` (session du compte dédié)

Limite connue : la rotation du refresh token n'est gardée qu'en mémoire
d'instance ; à terme, liaison protégée avec token chiffré persisté
(Upstash) recommandée. Après pose des variables : redéployer, puis test
réel approuvé par Nlox (article de test publié, vérifié public, supprimé
par l'admin) avant de déclarer la chaîne complète prouvée.

## Reste à faire, dans l'ordre

1. Crédits Lovable rechargés → renvoyer le prompt prêt, vérifier
   diff/grants, publier Wiki-AI. Ou accord explicite de Nlox pour le
   contournement SQL direct + frontend local.
2. Liaison compte Wiki-AI dédié sur Vercel + redéploiement MCP.
3. Test réel bout-en-bout approuvé : publication directe publique via MCP,
   URL vérifiée, suppression admin vérifiée, non-republication par retry.
