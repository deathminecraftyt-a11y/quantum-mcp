-- =====================================================================
-- Wiki-AI — Publication directe + suppression admin (bundle versionné)
-- Version : 2026-12-20.2 — dépôt quantum-mcp, docs/sql/
-- =====================================================================
-- Décision Nlox 2026-12-20 : « quand on poste ça poste automatiquement,
-- les admin peuvent supprimer mais quand on le poste ça poste
-- directement public ».
--
-- CONTENU (verbatim, dans cet ordre, chacun dans sa transaction) :
--   Partie 1 — B1 : public.publish_revision(_id uuid)
--     Source : ~/workspace/quantum/mcp-5x5/backend-wiki/B1-publish-revision.sql
--     sha256 : 539dbf988df497f002eec162183f344d8762d4535088c711f5094c7da9583e66
--     Preuve locale : PGlite 18/18 (voir B1.md du même dossier).
--   Partie 2 — B2 : public.admin_delete_article / admin_restore_article /
--     admin_purge_article + triggers anti-contournement + policies
--     restrictives deleted.
--     Source : ~/workspace/quantum/mcp-5x5/backend-wiki/B2-admin-delete.sql
--     sha256 : a487edf064269d599a48f3dbc95376786ccf1f1ec78ab3b4670a60a49b12146f
--     Preuve locale : PGlite 29/29 (voir B2.md du même dossier).
-- Ne pas appliquer une partie sans l'autre en production : publier
-- directement sans moyen admin de supprimer casserait la décision.
-- Si la partie 2 échoue après le commit de la partie 1, NE PAS ouvrir
-- la publication : corriger et réappliquer B2 (idempotent par
-- create-or-replace / if-not-exists) avant tout usage.
--
-- ÉTAT : application directe autorisée explicitement par Nlox le
-- 2026-12-20 (« permissions blocages MCP contournement SQL Wiki compte
-- dédié etc »), sans achat ni secret dans le chat/code. Préflight prod
-- lecture seule fait le même jour : RLS activée articles/revisions/
-- comments/profiles/audit_log, aucun doublon (lang,slug), signatures
-- publiques/privées présentes, tables de purge présentes. Écart réel
-- corrigé en v2026-12-20.2 : les CHECK prod n'autorisaient pas encore
-- status='deleted' (articles published/archived, revisions
-- draft/pending/approved/rejected) ; B2 les élargit ci-dessous.
--
-- RESTE APRÈS APPLICATION :
--   1. Liaison compte Wiki MCP côté hébergeur (QUANTUM_WIKI_* : compte
--      membre simple dédié, jamais staff, clé publishable seulement,
--      jamais service-role), sinon wiki_not_linked honnête.
--   2. Tests RLS réels avec le compte dédié avant de déclarer la chaîne
--      bout-en-bout prouvée.
-- Après application : régénérer types.ts via Lovable, contrôles
-- pg_proc/grants en fin de chaque partie, puis test réel approuvé par
-- Nlox (publier -> public vérifié -> suppression admin -> retry MCP
-- sans republication -> restauration -> purge).
-- =====================================================================

-- =====================================================================
-- B1 — Wiki-AI : RPC publish_revision (publication directe publique)
-- Agent B1/5 Backend Wiki MCP Quantum — 2026-12-20
-- =====================================================================
-- Décision Nlox 2026-12-20 : « quand on poste ça poste automatiquement,
-- les admin peuvent supprimer mais quand on le poste ça poste
-- directement public ». Cette migration crée UNIQUEMENT
-- public.publish_revision(_id uuid). La suppression admin
-- (admin_delete_article) est un lot séparé (B2) ; ne pas appliquer
-- l'un sans l'autre en production : publier directement sans moyen
-- admin de supprimer casserait la décision.
--
-- APPLICATION : via Lovable uniquement (AGENTS.md du dépôt wiki-ai :
-- DB gérée par Lovable, ne pas éditer supabase/migrations/ à la main),
-- quand les crédits Lovable seront rechargés, OU contournement SQL
-- direct uniquement sur accord explicite de Nlox nommant ce
-- contournement. Ce fichier n'a PAS été exécuté en production.
-- Vérification locale : PGlite (Postgres embarqué, schéma mock fidèle
-- à types.ts) — voir B1.md. Aucun article public de test à créer pour
-- vérifier : introspection pg_proc/grants ou transaction + ROLLBACK.
--
-- CONTRAT MCP (server/src/wiki-write.js, lecture seule, vérifié) :
--   POST /rest/v1/rpc/publish_revision  body {"_id": "<revision uuid>"}
--   avec clé publishable + jeton du compte Wiki lié (jamais
--   service-role). Le MCP exige en retour : published === true ET
--   article_id non nul, puis relit articles (status='published',
--   slug) avant de déclarer l'article publié. HTTP 404 = RPC absente
--   -> erreur honnête wiki_publish_unavailable, staging conservé.
--   Le MCP crée la révision de staging avec : status='pending',
--   kind='create', article_id=null, category_id=null, ai_assisted=true,
--   author_id = sub du jeton, refs = [{title,url https}], lang fr/en.
--
-- SCHÉMA DE RÉFÉRENCE : src/integrations/supabase/types.ts du dépôt
-- wiki-ai (copie locale wiki-direct-publish/wiki-ai-local). Colonnes
-- utilisées, toutes présentes dans types.ts :
--   revisions(id,title,summary,content,refs,category_id,image_id,
--     lang,slug,status,kind,article_id,group_id,base_version,
--     author_id,author_name,ai_assisted,reviewed_by,reviewed_at,
--     review_note)
--   articles(id,title,summary,content,refs,category_id,image_id,lang,
--     slug,status,author_id,author_name,ai_generated,group_id,version,
--     updated_at)
--   profiles(id,display_name,banned) ; audit_log(action,actor_id,
--     target,details)
-- Fonctions existantes réutilisées (signatures types.ts) :
--   is_active_member(_user_id uuid) -> boolean
--   unaccent_text(t text) -> text
--   refresh_article_links(_id uuid) -> void
-- audit_log est écrit en direct (log_action non utilisé : contrôles
-- internes inconnus hors DB). auth.uid() = auteur, jamais un paramètre.
--
-- POINTS : aucun point en publication directe (anti-farm : publier du
-- spam supprimé ensuite par un admin ne doit rien rapporter ;
-- review_revision récompense, elle, une contribution relue).
-- Divergence assumée vs prompt Lovable (« points comme
-- review_revision ») : à trancher par Nlox/Lovable. Pour aligner,
-- ajouter après l'UPDATE de la révision :
--   perform public.award_points(_user => v_uid, _amount => <montant
--     review_revision>, _reason => 'article.direct_publish',
--     _ref => 'direct_publish:' || v_rev.id::text);
-- (l'idempotence ci-dessous empêche tout double appel au retry).
--
-- IDEMPOTENCE / NON-REPUBLICATION :
-- - Révision déjà 'approved' + article existant : retourne l'état réel
--   (published = status='published'), deduplicated=true, aucune
--   réécriture, aucun point. Archivé par un admin -> published=false,
--   jamais un faux « publié », jamais de republication.
-- - Révision 'deleted' (posée par admin_delete_article, article_id
--   remis à null, marqueur mcp-hash conservé dans comment) : refus
--   explicite 55000. Un retry MCP ne republie jamais un article
--   supprimé par un admin.
-- - Verrou SELECT ... FOR UPDATE sur la révision : deux appels
--   concurrents se sérialisent, le second voit 'approved'.
-- - Slug : verrou consultatif transactionnel par (lang, slug de base)
--   + suffixe numérique -2, -3… ; jamais d'écrasement. Index unique
--   (lang, slug) créé s'il est absent : si des doublons existent déjà
--   en production, la migration échoue proprement (rollback complet)
--   au lieu de publier avec des slugs ambigus — vérifier avant :
--     select lang, slug, count(*) from public.articles
--      group by 1,2 having count(*) > 1;
-- =====================================================================

begin;

create unique index if not exists articles_lang_slug_key
  on public.articles (lang, slug);

create or replace function public.publish_revision(_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_rev public.revisions%rowtype;
  v_art public.articles%rowtype;
  v_profile public.profiles%rowtype;
  v_article_id uuid;
  v_slug text;
  v_base_slug text;
  v_group_id uuid;
  v_ref jsonb;
  v_url text;
  v_suffix integer;
begin
  if v_uid is null then
    raise exception 'publish_revision: authentification requise'
      using errcode = '42501';
  end if;
  if _id is null then
    raise exception 'publish_revision: _id requis'
      using errcode = '22023';
  end if;

  -- Verrou ligne : sérialise les appels concurrents (idempotence).
  select * into v_rev from public.revisions where id = _id for update;
  if not found then
    raise exception 'publish_revision: révision introuvable'
      using errcode = 'P0002';
  end if;

  -- Auteur = auth.uid(), jamais un paramètre : on ne publie que sa
  -- propre révision (le compte MCP lié publie sous sa propre identité).
  if v_rev.author_id <> v_uid then
    raise exception 'publish_revision: seule la révision de l''auteur peut être publiée'
      using errcode = '42501';
  end if;

  -- Article supprimé par un admin : jamais republié par un retry.
  if v_rev.status = 'deleted' then
    raise exception 'publish_revision: article supprimé par un admin, republication refusée'
      using errcode = '55000';
  end if;

  -- Idempotence : déjà publiée -> état réel, sans rien réécrire.
  if v_rev.status = 'approved' and v_rev.article_id is not null then
    select * into v_art from public.articles where id = v_rev.article_id;
    if found then
      return jsonb_build_object(
        'status', v_art.status,
        'published', v_art.status = 'published',
        'article_id', v_art.id,
        'revision_id', v_rev.id,
        'slug', v_art.slug,
        'lang', v_art.lang,
        'url', 'https://wiki-ai.lovable.app/wiki/' || v_art.lang || '/' || v_art.slug,
        'url_path', '/wiki/' || v_art.lang || '/' || v_art.slug,
        'deduplicated', true
      );
    end if;
    raise exception 'publish_revision: article déjà supprimé, republication refusée'
      using errcode = '55000';
  end if;
  if v_rev.status not in ('draft', 'pending') then
    raise exception 'publish_revision: statut % non publiable', v_rev.status
      using errcode = '55000';
  end if;

  -- Auteur membre actif non banni.
  select * into v_profile from public.profiles where id = v_uid;
  if not found or v_profile.banned
     or not public.is_active_member(_user_id => v_uid) then
    raise exception 'publish_revision: compte inactif ou suspendu'
      using errcode = '42501';
  end if;

  -- Validation serveur du contenu (ne jamais faire confiance au client).
  -- Bornes alignées éditeur Wiki-AI / prompt Lovable ; le MCP est plus
  -- strict côté client (title 3-200, summary 10-500, body 20-20000).
  if v_rev.lang not in ('fr', 'en') then
    raise exception 'publish_revision: langue % non supportée', v_rev.lang
      using errcode = '22023';
  end if;
  if v_rev.kind not in ('create', 'edit', 'translate') then
    raise exception 'publish_revision: kind % inconnu', v_rev.kind
      using errcode = '22023';
  end if;
  if char_length(btrim(v_rev.title)) not between 2 and 200 then
    raise exception 'publish_revision: titre de 2 à 200 caractères requis'
      using errcode = '22023';
  end if;
  if char_length(btrim(v_rev.summary)) not between 10 and 600 then
    raise exception 'publish_revision: résumé de 10 à 600 caractères requis'
      using errcode = '22023';
  end if;
  if char_length(btrim(v_rev.content)) < 20
     or char_length(v_rev.content) > 30000 then
    raise exception 'publish_revision: contenu de 20 à 30000 caractères requis'
      using errcode = '22023';
  end if;
  -- Références : facultatives pour l'éditeur humain (le MCP exige ses
  -- sources côté client), mais si présentes : tableau, max 20, https
  -- sans identifiants dans l'URL.
  if v_rev.refs is null or jsonb_typeof(v_rev.refs) <> 'array' then
    raise exception 'publish_revision: refs doit être un tableau JSON'
      using errcode = '22023';
  end if;
  if jsonb_array_length(v_rev.refs) > 20 then
    raise exception 'publish_revision: 20 références maximum'
      using errcode = '22023';
  end if;
  for v_ref in select * from jsonb_array_elements(v_rev.refs) loop
    v_url := v_ref ->> 'url';
    if jsonb_typeof(v_ref) <> 'object' or v_url is null
       or v_url !~ '^https://[^/[:space:]@]+(/[^[:space:]]*)?$' then
      raise exception 'publish_revision: chaque référence doit avoir une URL https sans identifiants'
        using errcode = '22023';
    end if;
    if v_ref ? 'title' and char_length(coalesce(v_ref ->> 'title', '')) > 300 then
      raise exception 'publish_revision: titre de référence de 300 caractères maximum'
        using errcode = '22023';
    end if;
  end loop;
  if v_rev.category_id is not null
     and not exists (select 1 from public.categories where id = v_rev.category_id) then
    raise exception 'publish_revision: catégorie introuvable'
      using errcode = '22023';
  end if;
  if v_rev.image_id is not null
     and not exists (select 1 from public.media where id = v_rev.image_id) then
    raise exception 'publish_revision: image introuvable'
      using errcode = '22023';
  end if;

  if v_rev.kind = 'edit' then
    -- Édition directe de l'article cible (modèle wiki : public tout de
    -- suite, un admin peut archiver/supprimer ensuite). Un article
    -- archivé par un admin n'est jamais republié par un edit auteur.
    if v_rev.article_id is null then
      raise exception 'publish_revision: edit sans article cible'
        using errcode = '22023';
    end if;
    select * into v_art from public.articles
      where id = v_rev.article_id for update;
    if not found then
      raise exception 'publish_revision: article cible introuvable (supprimé ?)'
        using errcode = 'P0002';
    end if;
    if v_art.status <> 'published' then
      raise exception 'publish_revision: article % non republiable par un edit', v_art.status
        using errcode = '55000';
    end if;
    if v_rev.lang <> v_art.lang then
      raise exception 'publish_revision: langue différente de l''article cible'
        using errcode = '22023';
    end if;
    if v_rev.base_version is not null and v_rev.base_version <> v_art.version then
      raise exception 'publish_revision: conflit de version (base %, article %)',
        v_rev.base_version, v_art.version
        using errcode = '40001';
    end if;
    update public.articles set
      title = btrim(v_rev.title),
      summary = btrim(v_rev.summary),
      content = v_rev.content,
      refs = v_rev.refs,
      category_id = v_rev.category_id,
      image_id = v_rev.image_id,
      ai_generated = v_art.ai_generated or v_rev.ai_assisted,
      version = v_art.version + 1,
      updated_at = now()
    where id = v_art.id
    returning * into v_art;
    v_article_id := v_art.id;
    v_slug := v_art.slug; -- URL stable : le slug ne change pas en edit
    v_group_id := v_art.group_id;
  else
    -- create / translate : nouvel article, slug unique par langue.
    if v_rev.kind = 'create' and v_rev.article_id is not null then
      raise exception 'publish_revision: create avec article cible incohérent'
        using errcode = '22023';
    end if;
    if v_rev.kind = 'translate' then
      if v_rev.group_id is null then
        raise exception 'publish_revision: translate sans group_id source'
          using errcode = '22023';
      end if;
      if exists (select 1 from public.articles
                  where group_id = v_rev.group_id and lang = v_rev.lang) then
        raise exception 'publish_revision: traduction déjà existante dans cette langue'
          using errcode = '23505';
      end if;
      v_group_id := v_rev.group_id;
    else
      v_group_id := coalesce(v_rev.group_id, gen_random_uuid());
    end if;

    v_base_slug := btrim(
      regexp_replace(lower(public.unaccent_text(btrim(v_rev.title))),
                     '[^a-z0-9]+', '-', 'g'), '-');
    v_base_slug := btrim(left(v_base_slug, 80), '-');
    if v_base_slug = '' then
      v_base_slug := 'article';
    end if;
    -- Sérialise les créations de même slug/langue dans la transaction ;
    -- l'index unique (lang, slug) est le filet final.
    perform pg_advisory_xact_lock(
      hashtext('wiki-slug:' || v_rev.lang || ':' || v_base_slug));
    v_slug := v_base_slug;
    v_suffix := 1;
    while exists (select 1 from public.articles
                   where lang = v_rev.lang and slug = v_slug) loop
      v_suffix := v_suffix + 1;
      v_slug := v_base_slug || '-' || v_suffix;
    end loop;

    insert into public.articles (
      title, summary, content, refs, category_id, image_id,
      lang, slug, status, author_id, author_name, ai_generated, group_id
    ) values (
      btrim(v_rev.title), btrim(v_rev.summary), v_rev.content, v_rev.refs,
      v_rev.category_id, v_rev.image_id,
      v_rev.lang, v_slug, 'published', v_uid,
      coalesce(nullif(v_rev.author_name, ''), v_profile.display_name, ''),
      v_rev.ai_assisted, v_group_id
    )
    returning * into v_art;
    v_article_id := v_art.id;
  end if;

  -- Révision marquée approved avec note transparente (pas d'auto-
  -- approbation déguisée : publication directe assumée et auditée).
  update public.revisions set
    status = 'approved',
    article_id = v_article_id,
    slug = v_slug,
    group_id = coalesce(group_id, v_group_id),
    reviewed_by = v_uid,
    reviewed_at = now(),
    review_note = 'Publication directe automatique sans relecture préalable '
                  || '(décision 2026-12-20) ; un admin peut supprimer l''article.'
  where id = v_rev.id;

  perform public.refresh_article_links(_id => v_article_id);

  insert into public.audit_log (action, actor_id, target, details)
  values (
    'article.direct_publish', v_uid, v_article_id::text,
    jsonb_build_object(
      'revision_id', v_rev.id,
      'article_id', v_article_id,
      'kind', v_rev.kind,
      'lang', v_rev.lang,
      'slug', v_slug,
      'ai_assisted', v_rev.ai_assisted
    )
  );

  return jsonb_build_object(
    'status', 'published',
    'published', true,
    'article_id', v_article_id,
    'revision_id', v_rev.id,
    'slug', v_slug,
    'lang', v_rev.lang,
    'url', 'https://wiki-ai.lovable.app/wiki/' || v_rev.lang || '/' || v_slug,
    'url_path', '/wiki/' || v_rev.lang || '/' || v_slug,
    'deduplicated', false
  );
end;
$$;

comment on function public.publish_revision(uuid) is
  'Publication directe publique (décision 2026-12-20) : l''auteur membre actif publie sa révision draft/pending immédiatement, sans modération préalable ; un admin peut supprimer ensuite (admin_delete_article). Idempotente, jamais de republication après suppression/archivage admin.';

revoke execute on function public.publish_revision(uuid) from public, anon;
grant execute on function public.publish_revision(uuid) to authenticated;

commit;

-- ---------------------------------------------------------------------
-- Contrôles après application (lecture seule, aucun article de test) :
--   select proname, prosecdef, proconfig from pg_proc
--    where proname = 'publish_revision';
--   select grantee, privilege_type from information_schema.routine_privileges
--    where routine_name = 'publish_revision';
--   select indexname from pg_indexes
--    where tablename = 'articles' and indexdef ilike '%(lang, slug)%';
-- Attendu : prosecdef = true, proconfig contient search_path=public,
-- EXECUTE pour authenticated seulement (pas anon, pas PUBLIC).
-- Puis régénérer src/integrations/supabase/types.ts via Lovable
-- (publish_revision doit apparaître dans Functions).
-- ---------------------------------------------------------------------

-- =====================================================================
-- PARTIE 2/2 — B2 suppression admin (verbatim, voir en-tête du bundle)
-- =====================================================================

-- =====================================================================
-- B2 — Wiki-AI : suppression admin d'article (soft-delete + restauration
--      + purge définitive séparée)
-- Agent B2/5 Backend Wiki MCP Quantum — 2026-12-20
-- =====================================================================
-- Décision Nlox 2026-12-20 : « quand on poste ça poste automatiquement,
-- les admin peuvent supprimer mais quand on le poste ça poste
-- directement public ». Publication directe = lot B1
-- (publish_revision) ; ce fichier crée UNIQUEMENT le côté suppression :
--   public.admin_delete_article(_id uuid, _reason text default null)
--   public.admin_restore_article(_id uuid)
--   public.admin_purge_article(_id uuid, _reason text default null)
-- Ne pas appliquer B1 sans B2 en production : publier directement sans
-- moyen admin de supprimer casserait la décision.
--
-- CHOIX SOFT vs HARD (raisonné, voir B2.md) :
-- - admin_delete_article = SOFT-delete : status='deleted', article
--   retiré du public immédiatement, mais restaurable par un admin
--   (erreur de modération, spam supprimé trop vite, article MCP
--   supprimé par erreur). Le slug reste occupé (pas de réutilisation/
--   détournement d'URL), commentaires/favoris/quiz/liens sont conservés
--   pour une restauration fidèle, et la ligne sert de tombstone.
-- - admin_purge_article = HARD-delete, étape séparée et irréversible,
--   possible UNIQUEMENT depuis l'état 'deleted' (jamais directement
--   sur un article en ligne) et avec un motif obligatoire : contenu
--   illégal, données personnelles, demande d'effacement. Elle supprime
--   l'article et ses dépendances et expurge le contenu des révisions.
-- - Divergence assumée vs le brouillon antérieur
--   quantum/wiki-direct-publish/20261220_wiki_direct_publish.sql, où
--   admin_delete_article était un hard-delete immédiat : NE PAS
--   appliquer les deux définitions ; B2 remplace cette partie (le
--   contrat MCP reste satisfait, voir ci-dessous). Aucune purge
--   automatique programmée ici : une rétention (ex. purge après 90 j
--   en corbeille) est une décision Nlox séparée, pas un défaut silencieux.
--
-- CONTRAT MCP (server/src/wiki-write.js, lecture seule, vérifié) :
-- - Le MCP ne supprime jamais ; il promet admin_can_delete:true et,
--   au retry du même contenu (marqueur mcp-hash:<hash> dans
--   revisions.comment), il cherche les révisions de l'auteur en
--   status pending/approved/deleted. Révision 'deleted' => retour
--   published:false, status:'deleted', AUCUNE republication.
-- - Donc admin_delete_article passe les révisions liées en
--   status='deleted' avec article_id=null (les révisions 'approved'
--   sont lisibles publiquement : le contenu supprimé ne doit pas
--   rester public via la table revisions), en CONSERVANT comment
--   (marqueur mcp-hash) : un retry MCP ne republie jamais un article
--   supprimé par un admin, même après purge. B1 refuse aussi toute
--   publish_revision sur une révision 'deleted' (55000).
-- - Après restauration admin, la révision redevient 'approved' avec
--   son article_id : un retry MCP retrouve l'article publié
--   (deduplicated), sans doublon. Cohérent.
--
-- APPLICATION : via Lovable uniquement (AGENTS.md du dépôt wiki-ai :
-- DB gérée par Lovable, ne pas éditer supabase/migrations/ à la main),
-- quand les crédits Lovable seront rechargés, OU contournement SQL
-- direct uniquement sur accord explicite de Nlox nommant ce
-- contournement. Ce fichier n'a PAS été exécuté en production
-- (aucun SQL prod, aucun push, aucun déploiement dans ce lot).
-- Vérification locale : PGlite (Postgres embarqué, schéma mock fidèle
-- à types.ts) — résultats dans B2.md. Aucun article public de test à
-- créer pour vérifier en prod : introspection pg_proc/grants/policies
-- ou transaction + ROLLBACK.
--
-- SCHÉMA DE RÉFÉRENCE : src/integrations/supabase/types.ts du dépôt
-- wiki-ai. Colonnes utilisées, toutes présentes dans types.ts :
--   articles(id,title,slug,lang,status,author_id,author_name,content,
--     updated_at) ; status est du texte libre (published/archived
--     observés), pas un enum : 'deleted' s'ajoute sans migration d'enum.
--   revisions(id,status,article_id,comment,review_note,title,summary,
--     content,refs,author_name,slug,lang)
--   audit_log(action,actor_id,target,details)
--   dépendances purge : article_links(source_id,target_id),
--     comments/favorites/ai_cache/quiz_questions/quiz_attempts/
--     reading_history(article_id), ai_article_jobs(article_id null),
--     reports(target_id)
-- Fonctions existantes réutilisées (signatures types.ts) :
--   has_role(_user_id uuid, _role app_role) -> boolean
--   is_staff(_user_id uuid) -> boolean   (policies restrictives)
-- audit_log est écrit en direct (log_action non utilisé : contrôles
-- internes inconnus hors DB). auth.uid() = admin, jamais un paramètre.
-- Colonnes ajoutées par cette migration (add column if not exists) :
--   articles.deleted_at / deleted_by / deletion_reason /
--     status_before_delete
--   revisions.deleted_article_id (sans FK : survit à la purge comme
--     tombstone) / status_before_delete
-- Après application : régénérer src/integrations/supabase/types.ts
-- via Lovable (nouvelles colonnes + 3 RPC), sinon le frontend typé ne
-- connaîtra ni les RPC ni deleted_at.
--
-- PRÉFLIGHT (lecture seule, avant application — résultats à joindre
-- au rapport d'application) :
--   -- RLS réellement activée ? (sinon les policies ci-dessous sont
--   -- inertes et le soft-delete fuirait : bloquant, ne pas appliquer
--   -- sans traiter la RLS d'abord)
--   select relname, relrowsecurity, relforcerowsecurity
--     from pg_class where relname in ('articles','revisions');
--   -- Policies SELECT existantes (vérifier qu'aucune ne rend
--   -- 'deleted' public : articles published-only, revisions
--   -- approved-only attendus)
--   select tablename, policyname, cmd, roles, qual
--     from pg_policies where tablename in ('articles','revisions');
--   -- Statuts réellement présents (status_before_delete doit pouvoir
--   -- les restaurer ; autre chose que published/archived = à revoir)
--   select status, count(*) from public.articles group by 1;
--   select status, count(*) from public.revisions group by 1;
--   -- Fonctions qui lisent les articles sans passer par la RLS
--   -- (SECURITY DEFINER) : vérifier qu'elles filtrent
--   -- status='published' et n'exposent jamais 'deleted' :
--   -- search_articles, export_public_content, record_view, get_quiz,
--   -- submit_quiz, publish_local_ai_article, review_revision,
--   -- archive_article (voir aussi le garde-fou trigger ci-dessous).
--   select proname, prosecdef from pg_proc
--    where proname in ('search_articles','export_public_content',
--      'record_view','get_quiz','submit_quiz','review_revision',
--      'archive_article','publish_local_ai_article');
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- Colonnes de corbeille / tombstone
-- ---------------------------------------------------------------------
alter table public.articles
  add column if not exists deleted_at timestamptz,
  add column if not exists deleted_by uuid,
  add column if not exists deletion_reason text,
  add column if not exists status_before_delete text;

alter table public.revisions
  add column if not exists deleted_article_id uuid,
  add column if not exists status_before_delete text;

-- Préflight prod 2026-12-20 : status n'est pas du texte libre, des CHECK
-- existent et refusent 'deleted'. Les élargir sans retirer les statuts
-- actuels, dans la même transaction que les RPC/triggers/policies.
alter table public.articles
  drop constraint if exists articles_status_check;
alter table public.articles
  add constraint articles_status_check
  check (status = any (array['published'::text, 'archived'::text, 'deleted'::text]));

alter table public.revisions
  drop constraint if exists revisions_status_check;
alter table public.revisions
  add constraint revisions_status_check
  check (status = any (array['draft'::text, 'pending'::text, 'approved'::text, 'rejected'::text, 'deleted'::text]));

-- Liste admin « Corbeille » : tri par suppression récente.
create index if not exists articles_deleted_idx
  on public.articles (deleted_at desc) where status = 'deleted';
create index if not exists revisions_deleted_article_idx
  on public.revisions (deleted_article_id) where status = 'deleted';

-- ---------------------------------------------------------------------
-- Garde-fou anti-contournement (trigger) :
-- archive_article(_id,_archive) est staff (modérateur inclus) et remet
-- status='published' : sans garde-fou, un modérateur pourrait
-- « restaurer » un article supprimé par un admin, et review_revision
-- pourrait republier une révision 'deleted'. Les transitions
-- deleted -> autre (articles et révisions) et autre -> deleted
-- (articles) sont donc réservées aux RPC de ce fichier, qui posent un
-- drapeau de transaction (set_config local, impossible à poser via
-- PostgREST : aucun RPC générique ne l'expose). Un accès SQL direct
-- (DBA/Lovable) peut toujours le poser : c'est un accès admin DB,
-- hors modèle de menace applicatif.
-- Effet de bord assumé : restore_public_content / import de sauvegarde
-- qui réécrirait un statut 'deleted' devra poser le drapeau ou passer
-- par admin_restore_article — à vérifier au préflight si un import est
-- prévu.
-- ---------------------------------------------------------------------
create or replace function public.guard_deleted_status_transition()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_table_name = 'articles' then
    if old.status = 'deleted' and new.status <> 'deleted'
       and coalesce(current_setting('app.wiki_admin_restore', true), '') <> 'on' then
      raise exception 'article supprimé par un admin : restauration via admin_restore_article uniquement'
        using errcode = '55000';
    end if;
    if old.status <> 'deleted' and new.status = 'deleted'
       and coalesce(current_setting('app.wiki_admin_delete', true), '') <> 'on' then
      raise exception 'suppression via admin_delete_article uniquement'
        using errcode = '55000';
    end if;
  elsif tg_table_name = 'revisions' then
    if old.status = 'deleted' and new.status <> 'deleted'
       and coalesce(current_setting('app.wiki_admin_restore', true), '') <> 'on' then
      raise exception 'révision supprimée par un admin : restauration via admin_restore_article uniquement'
        using errcode = '55000';
    end if;
  end if;
  return new;
end;
$$;

revoke execute on function public.guard_deleted_status_transition()
  from public, anon, authenticated;

drop trigger if exists articles_guard_deleted on public.articles;
create trigger articles_guard_deleted
  before update of status on public.articles
  for each row execute function public.guard_deleted_status_transition();

drop trigger if exists revisions_guard_deleted on public.revisions;
create trigger revisions_guard_deleted
  before update of status on public.revisions
  for each row execute function public.guard_deleted_status_transition();

-- ---------------------------------------------------------------------
-- Policies RESTRICTIVES de défense en profondeur (s'ajoutent en AND
-- aux policies existantes, ne les remplacent pas) :
-- - articles 'deleted' : invisibles sauf staff (l'admin doit voir la
--   corbeille pour restaurer ; l'auteur MCP ne voit pas la ligne,
--   son retry retombe sur status:'deleted' côté MCP, sans
--   republication).
-- - révisions 'deleted' : invisibles sauf leur auteur (le retry MCP
--   doit retrouver le marqueur mcp-hash de SA révision) et staff.
--   L'auteur relit son propre contenu supprimé, jamais celui d'autrui.
-- Si la RLS n'est pas activée sur ces tables, ces policies sont
-- inertes : préflight bloquant ci-dessus.
-- ---------------------------------------------------------------------
drop policy if exists articles_deleted_staff_only on public.articles;
create policy articles_deleted_staff_only on public.articles
  as restrictive for select to anon, authenticated
  using (
    status <> 'deleted'
    or coalesce(public.is_staff(_user_id => auth.uid()), false)
  );

drop policy if exists revisions_deleted_author_staff_only on public.revisions;
create policy revisions_deleted_author_staff_only on public.revisions
  as restrictive for select to anon, authenticated
  using (
    status <> 'deleted'
    or author_id = auth.uid()
    or coalesce(public.is_staff(_user_id => auth.uid()), false)
  );

-- Commentaires : la policy existante (« Visible comments public »,
-- not hidden) ne regarde pas le statut de l'article — sans ceci, les
-- commentaires d'un article supprimé resteraient lisibles en direct
-- par article_id. Restrictive ciblée 'deleted' uniquement (le
-- comportement actuel sur les articles archivés est inchangé).
-- article_links et ai_cache filtrent déjà status='published'
-- (migration 0003), favorites/reading_history sont own-only.
drop policy if exists comments_deleted_article_staff_only on public.comments;
create policy comments_deleted_article_staff_only on public.comments
  as restrictive for select to anon, authenticated
  using (
    exists (select 1 from public.articles a
             where a.id = article_id and a.status <> 'deleted')
    or author_id = auth.uid()
    or coalesce(public.is_staff(_user_id => auth.uid()), false)
  );

-- ---------------------------------------------------------------------
-- admin_delete_article(_id, _reason) : SOFT-delete, admin uniquement
-- (pas modérateur, pas auteur). Idempotent : déjà supprimé -> retour
-- deduplicated=true sans second audit. Audit AVANT mutation (même
-- transaction : audit et suppression sont atomiques).
-- L'appel MCP/historique {"_id": ...} reste valide (_reason optionnel).
-- ---------------------------------------------------------------------
drop function if exists public.admin_delete_article(uuid);

create or replace function public.admin_delete_article(
  _id uuid,
  _reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_art public.articles%rowtype;
  v_reason text := nullif(btrim(coalesce(_reason, '')), '');
  v_revisions integer;
begin
  if v_uid is null
     or not public.has_role(_user_id => v_uid, _role => 'admin'::public.app_role)
     or exists (select 1 from public.profiles p
                 where p.id = v_uid and p.banned) then
    raise exception 'admin_delete_article: rôle admin requis'
      using errcode = '42501';
  end if;
  if v_reason is not null and char_length(v_reason) > 500 then
    raise exception 'admin_delete_article: motif de 500 caractères maximum'
      using errcode = '22023';
  end if;

  -- Verrou ligne : delete/restore/purge concurrents se sérialisent.
  select * into v_art from public.articles where id = _id for update;
  if not found then
    raise exception 'admin_delete_article: article introuvable'
      using errcode = 'P0002';
  end if;

  if v_art.status = 'deleted' then
    return jsonb_build_object(
      'status', 'deleted',
      'deleted', true,
      'deduplicated', true,
      'restorable', true,
      'article_id', v_art.id,
      'slug', v_art.slug,
      'lang', v_art.lang,
      'deleted_at', v_art.deleted_at
    );
  end if;

  insert into public.audit_log (action, actor_id, target, details)
  values (
    'article.admin_delete', v_uid, v_art.id::text,
    jsonb_build_object(
      'article_id', v_art.id,
      'slug', v_art.slug,
      'lang', v_art.lang,
      'title', v_art.title,
      'author_id', v_art.author_id,
      'author_name', v_art.author_name,
      'status_before_delete', v_art.status,
      'reason', v_reason,
      'soft_delete', true
    )
  );

  perform set_config('app.wiki_admin_delete', 'on', true);

  -- Révisions liées -> 'deleted', article_id=null (contenu non public),
  -- comment conservé (marqueur mcp-hash = anti-republication au retry),
  -- deleted_article_id + status_before_delete = restauration fidèle.
  update public.revisions set
    status_before_delete = status,
    deleted_article_id = _id,
    status = 'deleted',
    article_id = null,
    updated_at = now()
  where article_id = _id and status <> 'deleted';
  get diagnostics v_revisions = row_count;

  update public.articles set
    status_before_delete = v_art.status,
    status = 'deleted',
    deleted_at = now(),
    deleted_by = v_uid,
    deletion_reason = v_reason,
    updated_at = now()
  where id = _id
  returning * into v_art;

  return jsonb_build_object(
    'status', 'deleted',
    'deleted', true,
    'deduplicated', false,
    'restorable', true,
    'article_id', v_art.id,
    'slug', v_art.slug,
    'lang', v_art.lang,
    'status_before_delete', v_art.status_before_delete,
    'deleted_at', v_art.deleted_at,
    'revisions_marked_deleted', v_revisions
  );
end;
$$;

revoke execute on function public.admin_delete_article(uuid, text)
  from public, anon;
grant execute on function public.admin_delete_article(uuid, text)
  to authenticated;

-- ---------------------------------------------------------------------
-- admin_restore_article(_id) : restauration admin depuis la corbeille.
-- Revient au statut d'avant suppression (published -> public à
-- nouveau ; archived -> reste archivé, jamais de republication
-- surprise d'un article qui était archivé). Statut inconnu -> archived
-- (le choix sûr : non public). Révisions restaurées à leur statut
-- d'avant (approved/pending/draft...) avec leur article_id.
-- ---------------------------------------------------------------------
create or replace function public.admin_restore_article(_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_art public.articles%rowtype;
  v_target text;
  v_revisions integer;
begin
  if v_uid is null
     or not public.has_role(_user_id => v_uid, _role => 'admin'::public.app_role)
     or exists (select 1 from public.profiles p
                 where p.id = v_uid and p.banned) then
    raise exception 'admin_restore_article: rôle admin requis'
      using errcode = '42501';
  end if;

  select * into v_art from public.articles where id = _id for update;
  if not found then
    raise exception 'admin_restore_article: article introuvable (purgé ?)'
      using errcode = 'P0002';
  end if;
  if v_art.status <> 'deleted' then
    raise exception 'admin_restore_article: article % non supprimé, rien à restaurer',
      v_art.status
      using errcode = '55000';
  end if;

  v_target := case
    when v_art.status_before_delete in ('published', 'archived')
      then v_art.status_before_delete
    else 'archived'
  end;

  insert into public.audit_log (action, actor_id, target, details)
  values (
    'article.admin_restore', v_uid, v_art.id::text,
    jsonb_build_object(
      'article_id', v_art.id,
      'slug', v_art.slug,
      'lang', v_art.lang,
      'title', v_art.title,
      'author_id', v_art.author_id,
      'restored_status', v_target,
      'deleted_at', v_art.deleted_at,
      'deleted_by', v_art.deleted_by,
      'deletion_reason', v_art.deletion_reason
    )
  );

  perform set_config('app.wiki_admin_restore', 'on', true);

  update public.articles set
    status = v_target,
    deleted_at = null,
    deleted_by = null,
    deletion_reason = null,
    status_before_delete = null,
    updated_at = now()
  where id = _id
  returning * into v_art;

  update public.revisions set
    status = coalesce(status_before_delete, 'approved'),
    article_id = _id,
    status_before_delete = null,
    deleted_article_id = null,
    updated_at = now()
  where deleted_article_id = _id and status = 'deleted';
  get diagnostics v_revisions = row_count;

  return jsonb_build_object(
    'status', v_art.status,
    'published', v_art.status = 'published',
    'restored', true,
    'article_id', v_art.id,
    'slug', v_art.slug,
    'lang', v_art.lang,
    'url_path', '/wiki/' || v_art.lang || '/' || v_art.slug,
    'revisions_restored', v_revisions
  );
end;
$$;

revoke execute on function public.admin_restore_article(uuid)
  from public, anon;
grant execute on function public.admin_restore_article(uuid)
  to authenticated;

-- ---------------------------------------------------------------------
-- admin_purge_article(_id, _reason) : HARD-delete définitif, admin
-- uniquement, UNIQUEMENT depuis 'deleted' (deux étapes volontaires),
-- motif obligatoire. Audit avant suppression avec empreinte md5 du
-- contenu (référence d'intégrité, pas le contenu). Dépendances
-- nettoyées explicitement (ne pas dépendre des ON DELETE inconnus
-- hors DB). Révisions expurgées (titre/résumé/contenu/refs effacés)
-- mais tombstone conservé : id, auteur, slug, lang, comment avec
-- marqueur mcp-hash -> un retry MCP ne republie jamais, même après
-- purge. Non concernés, décisions séparées : image media (partageable,
-- nettoyage d'orphelins à part), point_events (pas de reprise de
-- points silencieuse), audit_log (conservé).
-- ---------------------------------------------------------------------
create or replace function public.admin_purge_article(
  _id uuid,
  _reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_art public.articles%rowtype;
  v_reason text := nullif(btrim(coalesce(_reason, '')), '');
  v_revisions integer;
begin
  if v_uid is null
     or not public.has_role(_user_id => v_uid, _role => 'admin'::public.app_role)
     or exists (select 1 from public.profiles p
                 where p.id = v_uid and p.banned) then
    raise exception 'admin_purge_article: rôle admin requis'
      using errcode = '42501';
  end if;
  if v_reason is null or char_length(v_reason) > 500 then
    raise exception 'admin_purge_article: motif obligatoire (500 caractères maximum)'
      using errcode = '22023';
  end if;

  select * into v_art from public.articles where id = _id for update;
  if not found then
    raise exception 'admin_purge_article: article introuvable'
      using errcode = 'P0002';
  end if;
  if v_art.status <> 'deleted' then
    raise exception 'admin_purge_article: supprimer d''abord (admin_delete_article), purge ensuite'
      using errcode = '55000';
  end if;

  insert into public.audit_log (action, actor_id, target, details)
  values (
    'article.admin_purge', v_uid, v_art.id::text,
    jsonb_build_object(
      'article_id', v_art.id,
      'slug', v_art.slug,
      'lang', v_art.lang,
      'title', v_art.title,
      'author_id', v_art.author_id,
      'author_name', v_art.author_name,
      'content_md5', md5(coalesce(v_art.content, '')),
      'deleted_at', v_art.deleted_at,
      'deleted_by', v_art.deleted_by,
      'deletion_reason', v_art.deletion_reason,
      'purge_reason', v_reason
    )
  );

  update public.ai_article_jobs set article_id = null where article_id = _id;

  -- Expurger le contenu des révisions, garder le tombstone anti-retry.
  update public.revisions set
    title = '[supprimé]',
    summary = '',
    content = '',
    refs = '[]'::jsonb,
    author_name = '',
    review_note = '',
    status = 'deleted',
    article_id = null,
    status_before_delete = null,
    deleted_article_id = _id,
    updated_at = now()
  where article_id = _id or deleted_article_id = _id;
  get diagnostics v_revisions = row_count;

  delete from public.article_links where source_id = _id or target_id = _id;
  delete from public.comments where article_id = _id;
  delete from public.favorites where article_id = _id;
  delete from public.ai_cache where article_id = _id;
  delete from public.quiz_questions where article_id = _id;
  delete from public.quiz_attempts where article_id = _id;
  delete from public.reading_history where article_id = _id;
  delete from public.reports where target_id::text = _id::text;

  delete from public.articles where id = _id;

  return jsonb_build_object(
    'status', 'purged',
    'deleted', true,
    'purged', true,
    'restorable', false,
    'article_id', v_art.id,
    'slug', v_art.slug,
    'lang', v_art.lang,
    'revisions_scrubbed', v_revisions
  );
end;
$$;

revoke execute on function public.admin_purge_article(uuid, text)
  from public, anon;
grant execute on function public.admin_purge_article(uuid, text)
  to authenticated;

commit;

-- ---------------------------------------------------------------------
-- Contrôles après application (lecture seule, aucun article de test) :
--   select proname, prosecdef, proconfig from pg_proc
--    where proname in ('admin_delete_article','admin_restore_article',
--                      'admin_purge_article');
--   select routine_name, grantee, privilege_type
--     from information_schema.routine_privileges
--    where routine_name in ('admin_delete_article',
--      'admin_restore_article','admin_purge_article');
--   select tgname from pg_trigger
--    where tgname in ('articles_guard_deleted','revisions_guard_deleted');
--   select tablename, policyname, permissive from pg_policies
--    where policyname in ('articles_deleted_staff_only',
--      'revisions_deleted_author_staff_only',
--      'comments_deleted_article_staff_only');
-- Attendu : prosecdef = true, proconfig contient search_path=public,
-- EXECUTE pour authenticated seulement (pas anon, pas PUBLIC),
-- 2 triggers, 3 policies RESTRICTIVE. Puis régénérer types.ts.
-- Test réel bout-en-bout (article de test approuvé par Nlox,
-- publié via MCP, supprimé par l'admin, URL publique vérifiée en 404/
-- non public, retry MCP sans republication, restauration vérifiée)
-- avant de déclarer la chaîne prouvée — voir B2.md.
-- ---------------------------------------------------------------------
