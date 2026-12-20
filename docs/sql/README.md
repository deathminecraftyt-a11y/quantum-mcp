# docs/sql — SQL Wiki-AI versionné

## `wiki-publication-directe.sql` — version 2026-12-20.2, appliqué

Appliqué en production le 2026-12-20 par contournement SQL direct,
après accord explicite de Nlox nommant ce contournement et le compte
dédié, sans achat ni secret dans le chat/code.

Préflight prod lecture seule avant application :

- RLS activée sur `articles`, `revisions`, `comments`, `profiles`,
  `audit_log` ;
- aucun doublon `(lang, slug)` ;
- fonctions publiques/privées `is_active_member`, `has_role`,
  `is_staff`, plus `unaccent_text` et `refresh_article_links`,
  présentes ;
- tables de purge présentes ;
- écart corrigé en v2026-12-20.2 : les CHECK prod refusaient encore
  `status='deleted'` ; le bundle élargit `articles_status_check` et
  `revisions_status_check` dans la transaction B2.

Postflight prod vérifié :

- RPC `publish_revision`, `admin_delete_article`,
  `admin_restore_article`, `admin_purge_article` présentes,
  `SECURITY DEFINER`, `search_path=public`, EXECUTE pour
  `authenticated` seulement (ni `anon`, ni `PUBLIC`) ;
- triggers `articles_guard_deleted` et `revisions_guard_deleted` ;
- 3 policies RESTRICTIVE `deleted` (articles, revisions, comments) ;
- colonnes corbeille/tombstone présentes ;
- CHECK de statut incluant `deleted`.

Avertissement Lovable retourné à l'application : le projet enregistre
ses changements de schéma en migrations Drizzle et ce SQL direct n'est
pas enregistré comme migration. Ne pas ajouter de fichier de migration
pour ce changement dans le dépôt wiki-ai (Lovable le rejouerait) ; si
une migration Lovable ultérieure échoue parce qu'un objet existe déjà,
contacter le support Lovable. Les prochains changements de schéma
passent par l'agent Lovable du projet.

## Reste avant chaîne bout-en-bout prouvée

1. Liaison du compte Wiki-AI membre simple dédié (jamais staff) côté
   hébergeur MCP, clé publishable seulement, jamais service-role ;
   sinon `wiki_not_linked` honnête.
2. Tests RLS réels avec ce compte : insertion `approved` refusée,
   `author_id` d'autrui refusé, auto-approbation refusée, publication
   directe de sa propre révision acceptée.
3. Régénérer `src/integrations/supabase/types.ts` via Lovable quand
   les crédits le permettront.
4. UI admin Supprimer/Restaurer (spec B2 §4, non implémentée).
5. Test réel approuvé : publier via MCP → URL publique vérifiée →
   suppression admin → retry même contenu sans republication →
   restauration → purge.
