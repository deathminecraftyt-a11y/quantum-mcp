# 07 — YourCut AI montage (guide v1.55.0)

Surface **activée par défaut** (feu vert Nlox 2026-12-22 ; kill-switch
serveur `QUANTUM_YOURCUT_ACCOUNT=0`) : si `tools/list` n'expose aucun
`yourcut.*`, le scope `quantum:yourcut:read|write` n'est pas accordé
ou le kill-switch est posé — ne la promets pas. `tools/list` fait foi.

7 outils méta + 127 outils **branchés** dispatchés vers
l'appareil YourCut lié au compte Quantum (relais sortant poll/result,
projets et médias sur l'appareil), soit 134 `yourcut.*` sur 241 outils
au registre. Sans appareil lié :
`status=device_not_linked`, rien lu ni modifié, rien inventé.

**Branchés** : SoundCraft DAW (`audio_session_*`, `audio_plugin_list`,
`audio_command_list`, `audio_bounce_create`) et
`yourcut.voice_generate` / `yourcut.render_create` /
`yourcut.export_interchange` en approbation renforcée. Récents
(85 → 92 dispatch) : proxies `yourcut.asset_proxy_create` /
`yourcut.asset_proxy_status` / `yourcut.asset_proxy_toggle`,
multicam `yourcut.multicam_create` / `yourcut.multicam_get`, Lottie
`yourcut.lottie_import` / `yourcut.lottie_export` (lecture sans
approbation pour `asset_proxy_status` et `multicam_get`, écriture en
approbation renforcée pour les 5 autres ; détail ci-dessous).
**Communauté locale branchée** (audit 2026-12-26) :
`yourcut.community_item_list/get` et `yourcut.marketplace_item_list`
lisent le catalogue local de l'appareil ; aucune publication publique
promise sans backend prouvé.

## Méta (état, capacités, appairage)

- `yourcut.status`
- `yourcut.capabilities`
- `yourcut.device_status`
- `yourcut.pairing_start`
- `yourcut.pairing_status`
- `yourcut.device_revoke`
- `yourcut.command_status`

Appairage : approbation explicite → `yourcut.pairing_start` → code saisi
dans YourCut (connexion Quantum) → `yourcut.pairing_status` jusqu'à
`claimed`. Révocation : `yourcut.device_revoke` (approbation exacte).
Dispatch `pending` : suivre `yourcut.command_status`, jamais redispatched.

## Lecture (`quantum:yourcut:read`, approbation aucune)

- `yourcut.asset_list` — Assets d'un projet (par asset_id, jamais par chemin).
- `yourcut.asset_probe` — Probe stocké d'un asset, présence locale et hash vérifié.
- `yourcut.asset_proxy_status` — État proxy d'un asset vidéo du projet : mode de lecture actif du projet (proxy|original), source réellement servie en lecture (source_used + raison de repli), proxy présent/périmé/en ligne (preset, dimensions, hash, jamais de chemin), original (hash, dimensions). Lecture seule ; l'export reste toujours en pleine résolution originale.
- `yourcut.asset_scene_list` — Scènes et meilleurs segments animés d'un asset vidéo pour montage IA, JSON compact : cuts, durée, mouvement, freeze, texte/UI suspect, popup de fin exclu avec raison, meilleurs segments source_in/out classés par score. Source jamais modifiée ni envoyée. Exactement un de file (confiné racine) ou project_id+asset_id.
- `yourcut.audio_meter_list` — Mètres audio mesurés sur un asset audio/vidéo du projet (fenêtre start_ms/duration_ms optionnelle) : pic et RMS par canal et global (ffmpeg astats), facteur de crête, DC offset, loudness intégrée LUFS / true peak / LRA (loudnorm mesurée). Lecture seule, aucun fichier produit ; silence = valeurs nulles déclarées, jamais inventées.
- `yourcut.audio_command_list` — Catalogue complet du moteur SoundCraft (524 commandes, lecture) + opérations typées exécutables via audio_session_update. Aucun id libre n'est exécutable.
- `yourcut.audio_plugin_list` — Catalogue des 32 plugins built-in SoundCraft (EQ, compresseur, gate, de-esser, reverb, delay, chorus, saturator, pitch, instruments synthé/batterie/sampler) avec chaque paramètre id/min/max/défaut/unité. Lecture.
- `yourcut.audio_session_get` — Session audio SoundCraft du projet (pistes, clips, inserts, sends, tempo, marqueurs) ou exists=false. Lecture seule.
- `yourcut.audio_waveform` — Peaks de forme d'onde stockés, réduits à buckets ; waveform_unavailable si aucun, jamais de décodage en lecture.
- `yourcut.captions_get` — Pistes de sous-titres et cues en ticks, paginés par piste.
- `yourcut.color_scope_list` — Scopes numériques mesurés sur une image d'un asset vidéo/image du projet à at_ms (extraction en mémoire, aucun fichier produit) : niveaux par canal, histogramme 32 cases, waveform/parade par colonnes, vectorscope (Cb/Cr, saturation, teintes). Échantillon réduit à 320 px de large, déclaré dans la réponse.
- `yourcut.effect_catalog` — Catalogue des effets (bundle si présent, sinon intégré).
- `yourcut.export_preview` — Aperçu d'export sans mutation : paramètres validés, preset, taille estimée, avertissements. Le rendu réel reste render_create approuvé.
- `yourcut.history_list` — Journal d'opérations du projet (append-only, lecture).
- `yourcut.job_list` — Liste les jobs locaux récents et les kinds disponibles.
- `yourcut.job_status` — État d'un job local : statut, progression 0..1, message, résultat ou erreur typée.
- `yourcut.lut_diff_get` — Différence mesurée entre deux LUT .cube du projet (parseur borné : taille 3D, domaine, écart moyen/max par canal sur les entrées communes).
- `yourcut.lut_list` — LUT (.cube) présentes comme assets du projet : id, présence locale, hash déclaré, taille. Aucun catalogue global inventé : seuls les assets du bundle.
- `yourcut.multicam_get` — Relit la structure multicam d'une timeline créée par multicam_create : angles (asset, lag_ms mesuré, source_in_ms, score de sync), segments/coupes, durée, mode audio ; at_ms optionnel renvoie l'angle actif à cet instant. Timeline sans multicam = multicam_not_found typé.
- `yourcut.music_analyze` — Analyse complète d'une musique pour IA, JSON compact économe en tokens : BPM, grille beats/downbeats, drop, accents, sections, énergie, waveform, loudness, recommandations cuts/shakes/velocity/texte centre translucide et sfx large bande déjà présents dans le mix ([t,force,type,conf,dur_s], impact/boom/pop/whoosh/riser, distincts des beats, cuts inchangés ; sfx=false pour couper). Musique jamais modifiée ni envoyée. Exactement un de file (confiné racine) ou project_id+asset_id.
- `yourcut.preset_list` — Les 7 presets de livraison fermés (yourcut.export) + presets utilisateur du store local (preset_create, source=user).
- `yourcut.preview_contact_sheet` — Référence de planche-contact stockée et aperçus paginés.
- `yourcut.preview_frame` — Référence (id + hash) de l'aperçu stocké le plus proche ; preview_unavailable si aucun, jamais de rendu en lecture.
- `yourcut.project_get` — Détail d'un projet : réglages, documents, compteurs, révision.
- `yourcut.project_list` — Liste les projets YourCut liés (bundle local).
- `yourcut.publish_list` — Publications du projet lues au journal chaîné du bundle (événements publish.* de yourcut.export.publish) : un état par plan (preview/package_prepared/approved/started/done/failed…), plateforme, compte, titre, visibilité, url/id distant si publié, paquet local si préparé (published=false). Lecture seule : aucun compte plateforme n'est contacté.
- `yourcut.publish_metric_get` — Métriques plateforme d'une publication distante (remote_id du journal). Sans connecteur plateforme injecté côté hôte dans ce serveur local : refus typé connector_unavailable, aucune métrique inventée, aucun compte contacté.
- `yourcut.qa_catalog_list` — Presets QA et codes de contrôle réellement émis par yourcut.qa.analyze.
- `yourcut.qa_check` — Contrôles d'intégrité du bundle d'un projet (pas une analyse de rendu ; voir qa_file_check).
- `yourcut.qa_contact_sheet_generate` — Planche-contact d'un fichier rendu confiné racine (vignettes horodatées, plafond 60) pour prouver un edit sans sortir de YourCut. Artefact écrit dans le cache QA local .yourcut-qa/ seulement : aucun projet modifié, référence id + sha256, unverified obligatoire.
- `yourcut.qa_file_check` — Analyse QA réelle d'un fichier rendu confiné à la racine (ffprobe, noir/gel/silence, LUFS/true peak).
- `yourcut.qa_freeze_check` — freezedetect direct sur un fichier rendu confiné racine : intervalles gelés (noise_db, min_duration_s), statut pass si aucun gel. crop_center_square ignore letterbox.
- `yourcut.qa_report` — Rapport QA stocké, sinon contrôles d'intégrité du bundle étiquetés avec unverified explicite.
- `yourcut.qa_sync` — QA sync P0-3 : cuts planifiés vs grille beats (music_offset_s = temps musique à 0 timeline, demi-beats optionnels) et vs cuts réels détectés dans le rendu (render_file confiné racine, détection de scènes appariée au plus proche). Écarts ms/frames max/moyenne, verdict ±1 frame (tolerance_frames), détections extra rapportées. beats_s et/ou render_file requis.
- `yourcut.render_estimate_size` — Estimation de taille d'export depuis le débit du preset (duration_ms ou project_id, exactement un des deux).
- `yourcut.render_estimate_time` — Intervalle de temps de rendu estimé, modèle non calibré déclaré (duration_ms ou project_id, exactement un).
- `yourcut.render_status` — État des rendus connus du bundle (aucun rendu lancé).
- `yourcut.text_get` — Un titre à l'écran par text_id (même lecture typée validée rendu que text_list) ; absent = text_not_found typé, jamais un null muet.
- `yourcut.text_list` — Titres à l'écran du projet (section texts du bundle), lecture typée validée par le parseur de rendu (title_render) : id, piste, start/end ms, texte, position, template, reveal. Filtres track_id/position, pagination limit/truncated. Liste vide = total 0 honnête. Écriture par text_update (plan approuvé).
- `yourcut.template_list` — Catalogue réel des templates motion Quantum (validé).
- `yourcut.timeline_get` — Timeline d'un projet : pistes et clips en ticks, paginés.
- `yourcut.transition_catalog` — Catalogue des transitions (bundle si présent, sinon intégré).

## Écriture (`quantum:yourcut:write`, inclut la lecture)

Scope ≠ approbation. **plan** : `yourcut.plan_preview` (dry-run) → diff
exact montré → approbation humaine dans YourCut → outil avec `plan_id`,
`plan_hash`, `expected_revision`, `idempotency_key` unique.
**enhanced** : 1er appel = demande déposée (`approval_required` +
`approval_request_id`) → approbation humaine hors MCP → réappel à
l'identique. Élicitation exacte dans l'app IA en plus pour plan/enhanced,
jamais « Tout accepter » session. Un hash fourni par l'IA ne vaut jamais
approbation. `approval_required` = rien exécuté.

- `yourcut.asset_import` (approbation enhanced) — Enregistre dans le projet un asset déjà déposé par l'utilisateur dans le registre confiné (CLI locale : yourcut import deposit), par asset_id, kind et sha256 exacts (jamais de chemin ni d'URL libre). Approbation renforcée par approval_request_id : premier appel = demande déposée avec les paramètres exacts validés (dépôt, kind et hash vérifiés avant), réappel après approbation humaine hors MCP = enregistrement unique (média copié dans le bundle, visible via asset_list). kind=police : refus typé, aucun sniff de police.
- `yourcut.asset_proxy_create` (approbation enhanced) — Crée le proxy de lecture d'un asset vidéo du projet (preset fermé proxy-540p = 960x540, transcode FFmpeg synchrone borné après approbation, publié dans le bundle par hash, relu par asset_proxy_status). Asset non vidéo/hors ligne/hash divergent = refus typé avant approbation. Rejeu même source+preset = already_created sans re-transcode. N'active pas le mode proxy (asset_proxy_toggle) et ne change jamais l'export, toujours en pleine résolution originale. Approbation renforcée signée par approval_request_id : premier appel = demande déposée avec les paramètres exacts, réappel après approbation humaine hors MCP = exécution unique (artefact dans le bundle, id + sha256).
- `yourcut.asset_proxy_toggle` (approbation enhanced) — Bascule le mode de lecture du projet entre proxy (basse résolution pour les assets avec proxy non périmé) et original (pleine résolution). Bascule projet, pas par clip ; aucun fichier supprimé ; mode=proxy sans proxy utilisable = refus typé proxy_missing/proxy_stale nommant asset_proxy_create. L'export/rendu final reste toujours en pleine résolution originale, quel que soit le mode. Approbation renforcée signée par approval_request_id : premier appel = demande déposée avec les paramètres exacts, réappel après approbation humaine hors MCP = exécution unique (artefact dans le bundle, id + sha256).
- `yourcut.audio_dialogue_restore_create` (approbation enhanced) — Restauration dialogue réelle (passe-haut, anti-hum 50/60 Hz, déclick, réduction de bruit spectrale, limiteur ; moteur ffmpeg du dépôt), WAV publié dans le bundle avec mesures avant/après. Approbation renforcée signée par approval_request_id : premier appel = demande déposée avec les paramètres exacts, réappel après approbation humaine hors MCP = exécution unique (artefact dans le bundle, id + sha256).
- `yourcut.audio_ducking_create` (approbation enhanced) — Mixage ducking sidechain réel (musique sous la voix, moteur ffmpeg du dépôt) + loudnorm mesurée, WAV publié dans le bundle avec mesures avant/après. Approbation renforcée signée par approval_request_id : premier appel = demande déposée avec les paramètres exacts, réappel après approbation humaine hors MCP = exécution unique (artefact dans le bundle, id + sha256).
- `yourcut.audio_mix_update` (approbation plan) — Modifie le gain audio d'un clip en dB (audio.set_gain). Exige un plan approuvé par l'utilisateur (plan_preview avec les mêmes opérations, approbation hors MCP), puis plan_id/plan_hash/expected_revision/idempotency_key.
- `yourcut.audio_normalize_create` (approbation enhanced) — Normalisation loudness deux passes mesurée (loudnorm ffmpeg) d'un asset audio du projet vers target_lufs / true_peak_dbtp, WAV publié dans le bundle avec LUFS avant/après mesurés. Approbation renforcée signée par approval_request_id : premier appel = demande déposée avec les paramètres exacts, réappel après approbation humaine hors MCP = exécution unique (artefact dans le bundle, id + sha256).
- `yourcut.captions_generate` (approbation enhanced) — Transcrit un asset audio/vidéo du projet en captions (faster-whisper local, moteur engines/captions) : artefact JSON du bundle (spans + QA), rien n'est appliqué à la timeline. Exige le provisionnement hôte YOURCUT_CAPTIONS_PYTHON (venv faster-whisper) et poids locaux (YOURCUT_CAPTIONS_MODEL_DIR) : sans lui, refus engine_unavailable avant toute approbation, rien n'est téléchargé. Approbation renforcée signée par approval_request_id : premier appel = demande déposée avec les paramètres exacts, réappel après approbation humaine hors MCP = exécution unique (artefact dans le bundle, id + sha256).
- `yourcut.captions_update` (approbation plan) — Crée/modifie (action=set : start_ms, end_ms, text) ou retire (action=remove) un sous-titre (caption.set/remove). Exige un plan approuvé par l'utilisateur (plan_preview avec les mêmes opérations, approbation hors MCP), puis plan_id/plan_hash/expected_revision/idempotency_key.
- `yourcut.clip_move` (approbation plan) — Déplace un clip sur une piste à start_ms (clip.move). Exige un plan approuvé par l'utilisateur (plan_preview avec les mêmes opérations, approbation hors MCP), puis plan_id/plan_hash/expected_revision/idempotency_key.
- `yourcut.clip_speed_set` (approbation plan) — Pose la vitesse constante rationnelle exacte d'un clip (opération clip.set_speed : speed_num/speed_den réduits, ratio borné [1/8, 8] ; durée timeline inchangée, span source consommé = duration_ms × vitesse, appliqué au rendu local setpts/atempo). Exige un plan approuvé par l'utilisateur (plan_preview avec l'opération clip.set_speed exacte, approbation hors MCP), puis plan_id/plan_hash/expected_revision/idempotency_key.
- `yourcut.clip_split` (approbation plan) — Coupe un clip en deux à at_ms (opération clip.split ; le segment droit garde l'offset source exact de la coupe). Exige un plan approuvé par l'utilisateur (plan_preview avec les mêmes opérations, approbation hors MCP), puis plan_id/plan_hash/expected_revision/idempotency_key.
- `yourcut.clip_trim` (approbation plan) — Raccourcit/allonge un clip (clip.trim ; start_ms, duration_ms et/ou source_in_ms — source_in_ms avance le point d'entrée dans le média, ex. trim de tête). source_duration_ms pose la borne du média source (depuis asset_probe) : allonger au-delà est alors refusé. Exige un plan approuvé par l'utilisateur (plan_preview avec les mêmes opérations, approbation hors MCP), puis plan_id/plan_hash/expected_revision/idempotency_key.
- `yourcut.color_match_apply` (approbation enhanced) — Correspondance couleur mesurée entre un asset et un asset de référence du projet : moyenne/écart-type par canal sur images échantillonnées à at_ms/reference_at_ms, transformée affine par canal (strength 0..1) matérialisée en LUT .cube puis appliquée (ffmpeg lut3d), artefact MP4/PNG + mesures avant/référence/après. Méthode statistique globale déclarée, pas un étalonnage perceptuel. Approbation renforcée signée par approval_request_id : premier appel = demande déposée avec les paramètres exacts, réappel après approbation humaine hors MCP = exécution unique (artefact dans le bundle, id + sha256).
- `yourcut.color_update` (approbation plan) — Étalonnage couleur d'un clip (effet color, intensity 0..1 ; créé ou remplacé en lot atomique). Exige un plan approuvé par l'utilisateur (plan_preview avec les mêmes opérations, approbation hors MCP), puis plan_id/plan_hash/expected_revision/idempotency_key.
- `yourcut.effect_add` (approbation plan) — Ajoute un effet du catalogue à un clip (effect.add). Exige un plan approuvé par l'utilisateur (plan_preview avec les mêmes opérations, approbation hors MCP), puis plan_id/plan_hash/expected_revision/idempotency_key.
- `yourcut.effect_update` (approbation plan) — Modifie un effet existant (lot atomique effect.remove + effect.add du même effect_id ; le plan_preview doit porter ces deux opérations). Exige un plan approuvé par l'utilisateur (plan_preview avec les mêmes opérations, approbation hors MCP), puis plan_id/plan_hash/expected_revision/idempotency_key.
- `yourcut.history_redo` (approbation plan) — Refait le dernier lot annulé. Approbation par approval_request_id.
- `yourcut.history_undo` (approbation plan) — Annule le dernier lot appliqué (révision monotone). Approbation par approval_request_id, comme project_create.
- `yourcut.interchange_import` (approbation enhanced) — Importe un fichier d'échange confiné à la racine locale (OTIO JSON, EDL CMX 3600 ou FCPXML, parseurs bornés) en timeline JSON normalisée publiée comme artefact du bundle, avec pertes explicites. La timeline du projet n'est pas modifiée : aucun clip n'est appliqué sans plan approuvé. Approbation renforcée signée par approval_request_id : premier appel = demande déposée avec les paramètres exacts, réappel après approbation humaine hors MCP = exécution unique (artefact dans le bundle, id + sha256).
- `yourcut.job_cancel` (approbation none) — Annule un job (coopératif : en file = jamais démarré, en cours = arrêt au prochain point de contrôle, aucun résultat partiel publié).
- `yourcut.job_priority_set` (approbation none) — Pose la priorité d'un job local en file (queued) : entier -10..10, plus haut = exécuté plus tôt, FIFO à priorité égale, aucun vieillissement automatique. Réordonne réellement la file du serveur local et persiste avant retour (previous_priority + queue_position renvoyés). Job en cours/terminé : refus typé job_not_queued, rien n'est simulé. Scope write, sans approbation d'artefact comme job_cancel ; suivre avec job_status/job_list (priority + queue_position).
- `yourcut.job_start` (approbation none) — Démarre un job local long (kind allowlisté par le serveur, ex. qa_report) sans bloquer l'appel ; suivre avec job_status, annuler avec job_cancel, réordonner la file avec job_priority_set (priority initiale optionnelle -10..10, défaut 0). Jobs persistés (store local relu au redémarrage). Les kinds à approbation renforcée (render) sont refusés ici : passer par l'outil dédié approuvé (render_create).
- `yourcut.keyframe_set` (approbation plan) — Pose/modifie (upsert par propriété+at_ms relatif au début du clip) une image-clé sur une propriété d'effet (keyframe.set ; value bornée par propriété, 3 décimales max). Rendu local : scale/rotation/opacity animés (x/y = fraction du canvas) ; intensity/gain_db = refus dès la pose (core), pas au rendu. Exige un plan approuvé par l'utilisateur (plan_preview avec les mêmes opérations, approbation hors MCP), puis plan_id/plan_hash/expected_revision/idempotency_key.
- `yourcut.lottie_export` (approbation enhanced) — Exporte une composition du projet EffectCraft du bundle en Lottie JSON (format=json) ou dotLottie (format=lottie) dans exports/ via le moteur réel file.exportLottie ; comp_id opaque de lottie_import, absent = composition active. Approbation renforcée par approval_request_id. Retourne export_id, format, bytes, sha256 et warnings (pertes non exprimables), jamais de chemin ni de contenu, jamais d'écrasement.
- `yourcut.lottie_import` (approbation enhanced) — Importe une animation Lottie (.json ou .lottie dotLottie) déjà déposée par l'utilisateur (CLI locale : yourcut import deposit --kind lottie, contenu sondé), par asset_id et sha256 exacts (jamais de chemin ni d'URL libre), dans le projet EffectCraft du bundle via le moteur réel file.importLottie. Approbation renforcée par approval_request_id : premier appel = demande déposée après validation complète (dépôt, kind, hash, moteur présent), réappel après approbation humaine = import unique. Retourne comp_id opaque, items_count et warnings moteur. Le rendu timeline de la comp n'est pas promis.
- `yourcut.lut_apply` (approbation enhanced) — Applique une LUT .cube du projet (lut_asset_id) à un asset vidéo/image du projet (ffmpeg lut3d, intensity 0..1 mélangée à l'original), artefact MP4/PNG publié dans le bundle avec id + sha256. L'asset source n'est pas modifié. Approbation renforcée signée par approval_request_id : premier appel = demande déposée avec les paramètres exacts, réappel après approbation humaine hors MCP = exécution unique (artefact dans le bundle, id + sha256).
- `yourcut.multicam_create` (approbation enhanced) — Crée une timeline multicam synchronisée depuis 2 à 9 assets vidéo du projet (angle 0 = référence) : method=audio mesure l'offset de chaque angle par corrélation d'enveloppe RMS du son commun (mesurée sur les 120 premières secondes, décalage ±30 s max, précision ±25 ms, score de fiabilité renvoyé, sync non fiable = refus typé), method=in suppose les angles déjà alignés au début. cuts=[{angle, at_ms}] pose les changements d'angle (first_angle au départ) ; le résultat est une NOUVELLE timeline aplatie V1 rendable par render_create (source_in synchronisés), structure conservée et relisible par multicam_get. audio_mode=switch : le son suit l'angle actif ; camera1 : son continu de l'angle 0 (V1 à -60 dB, borne du modèle, pas un silence exact). Ce n'est pas une structure multicam FilmCraft : coupes figées à la création, refaire l'appel pour changer d'angles. Approbation renforcée signée par approval_request_id : premier appel = demande déposée avec les paramètres exacts (sync déjà mesurée, refus avant demande si non fiable), réappel après approbation humaine hors MCP = exécution unique, révision +1.
- `yourcut.plan_preview` (approbation none) — Prépare un plan d'écriture réel (diff + hash d'approbation) et dépose la demande d'approbation locale (effet de bord : chaque appel crée un nouveau plan). summary_fr est hors hash, non approuvé. L'utilisateur approuve hors MCP, puis l'outil d'écriture est appelé avec le même lot d'opérations.
- `yourcut.preset_create` (approbation enhanced) — Crée un preset de livraison utilisateur (id user-*, dérivé d'un preset du catalogue fermé, surcharges bornées) dans le store local de la racine : listé par preset_list, utilisable par render_estimate_size/time. Le rendu réel (render_create/render_batch_create) reste au catalogue fermé, déclaré. Approbation renforcée signée par approval_request_id : premier appel = demande déposée avec les paramètres exacts, réappel après approbation humaine hors MCP = exécution unique (artefact dans le bundle, id + sha256).
- `yourcut.preset_delete` (approbation enhanced) — Supprime un preset utilisateur du store local (id user-* uniquement ; le catalogue fermé est insupprimable). Approbation renforcée signée par approval_request_id : premier appel = demande déposée avec les paramètres exacts, réappel après approbation humaine hors MCP = exécution unique (artefact dans le bundle, id + sha256).
- `yourcut.project_create` (approbation enhanced) — Crée un projet YourCut (bundle local). Approbation renforcée par approval_request_id : premier appel = demande déposée, réappel après approbation humaine = création unique. expected_revision doit valoir 0.
- `yourcut.project_snapshot` (approbation plan) — Crée un instantané nommé du projet (copie du document maître, jamais d'écrasement). Approbation par approval_request_id.
- `yourcut.publish_cancel` (approbation enhanced) — Annulerait une publication distante via un connecteur plateforme hôte + approbation step-up en ligne. Les deux sont absents de ce serveur local : refus typé connector_unavailable avant toute approbation, rien n'est annulé à distance.
- `yourcut.publish_create` (approbation enhanced) — Prépare un PAQUET LOCAL de publication (décision P1-10 A) : ZIP approuvé signé renforcé contenant la vidéo rendue (artifact_id, hash revérifié), metadata.json exact (plateforme/compte/titre/description/hashtags/visibilité/preset), manifest.json (plan_hash + sha256) et miniature optionnelle (thumbnail_artifact_id). NE PUBLIE RIEN : aucun connecteur plateforme n'est branché dans ce serveur local, aucun envoi réseau, statut package_prepared avec published=false ; l'utilisateur téléverse manuellement. L'envoi direct exigera connecteur hôte + step-up en ligne (yourcut.publish.approve, fermé hors-ligne). Approbation renforcée signée par approval_request_id : premier appel = demande déposée avec les paramètres exacts, réappel après approbation humaine hors MCP = exécution unique (artefact dans le bundle, id + sha256).
- `yourcut.publish_metadata_generate` (approbation enhanced) — Génère des métadonnées de publication (titres, description, hashtags) par gabarit déterministe depuis le projet (nom, durée, captions) et topic/keywords fournis, artefact JSON du bundle. Aucune plateforme contactée, aucune IA revendiquée : texte à relire avant publish_create (paquet local, aucun envoi). Approbation renforcée signée par approval_request_id : premier appel = demande déposée avec les paramètres exacts, réappel après approbation humaine hors MCP = exécution unique (artefact dans le bundle, id + sha256).
- `yourcut.publish_update` (approbation enhanced) — Modifierait les métadonnées d'une publication distante via un connecteur plateforme hôte + approbation step-up en ligne. Les deux sont absents de ce serveur local : refus typé connector_unavailable avant toute approbation, rien n'est modifié (le paquet local se reprépare avec publish_create).
- `yourcut.render_batch_create` (approbation enhanced) — Lot de rendus (1 à 8 presets du catalogue fermé, mêmes paramètres que render_create par item) démarrés comme jobs persistants après une seule approbation renforcée portant sur le lot exact ; suivre chaque job avec job_status, annuler avec job_cancel. Approbation renforcée signée par approval_request_id : premier appel = demande déposée avec les paramètres exacts, réappel après approbation humaine hors MCP = exécution unique (artefact dans le bundle, id + sha256).
- `yourcut.template_render_create` (approbation enhanced) — Rend un template motion du catalogue fermé (template_list) en PNG statique état final (formes + textes validés contre les props du template, format landscape_16_9/portrait_9_16/square_1_1) publié dans le bundle. L'animation ressort n'est pas rendue : image fixe déclarée. Approbation renforcée signée par approval_request_id : premier appel = demande déposée avec les paramètres exacts, réappel après approbation humaine hors MCP = exécution unique (artefact dans le bundle, id + sha256).
- `yourcut.text_update` (approbation plan) — Crée/modifie (action=set : track_id, start_ms, end_ms, text, template_id/position optionnels en enums fermés) ou retire (action=remove) un titre/texte à l'écran (opérations core text.set/text.remove, section texts du bundle ; chevauchement sur la même piste refusé). Exige un plan approuvé par l'utilisateur (plan_preview avec l'opération text.set/text.remove exacte, approbation hors MCP), puis plan_id/plan_hash/expected_revision/idempotency_key. Rendu local : titre incrusté (title_render, style fermé du template).
- `yourcut.thumbnail_generate` (approbation enhanced) — Miniature PNG extraite d'un asset vidéo du projet à at_ms (moteur previews du dépôt, largeur bornée), publiée dans le bundle avec id + sha256. Approbation renforcée signée par approval_request_id : premier appel = demande déposée avec les paramètres exacts, réappel après approbation humaine hors MCP = exécution unique (artefact dans le bundle, id + sha256).
- `yourcut.timeline_apply_operations` (approbation plan) — Applique un lot atomique d'opérations de timeline (un seul pas d'undo). Exige un plan approuvé par l'utilisateur (plan_preview avec les mêmes opérations, approbation hors MCP), puis plan_id/plan_hash/expected_revision/idempotency_key.
- `yourcut.transition_set` (approbation plan) — Pose/modifie (upsert par transition_id) une transition entre deux clips adjacents de la même piste (transition.set ; direction requise ssi wipe/slide, cut => duration_ms 0, durée ≤ plus petit clip). État documentaire branché (section transitions du bundle) ; le rendu local n'applique pas encore les transitions. Exige un plan approuvé par l'utilisateur (plan_preview avec les mêmes opérations, approbation hors MCP), puis plan_id/plan_hash/expected_revision/idempotency_key.
- `yourcut.voice_synthesize` (approbation enhanced) — Synthétise une voix Kokoro prédéfinie du catalogue fermé (ff_siwis fr, af_heart/am_michael/am_adam en ; aucun clonage), WAV publié dans le bundle. Exige le provisionnement hôte YOURCUT_KOKORO_PYTHON + YOURCUT_KOKORO_MODEL_DIR (poids de l'utilisateur) : sans lui, refus engine_unavailable avant toute approbation. Approbation renforcée signée par approval_request_id : premier appel = demande déposée avec les paramètres exacts, réappel après approbation humaine hors MCP = exécution unique (artefact dans le bundle, id + sha256).

## CLI

`quantum yourcut <commande>` via `cli.run` pour les 134 `yourcut.*`
(7 méta + 127 dispatch ; allowlist = registre, scope cible re-contrôlé,
arguments JSON séparés, aucun shell, mêmes approbations appareil).
Exemple : `quantum yourcut project-list`.
`quantum yourcut community …` = inconnu (non branché).

## Erreurs

- `device_not_linked` : aucun appareil lié, proposer l'appairage approuvé.
- `approval_required` (+ `details.approval_request_id`) : rien exécuté,
  faire approuver dans YourCut, réappeler à l'identique.
- `tool_not_available` : outil non branché, refus typé, aucun faux succès.
- `unsupported_action` : capacité non annoncée par l'appareil lié.
- `insufficient_scope` : scope `quantum:yourcut:*` manquant, reconnecter.
- `yourcut.audio_bounce_create` (approbation enhanced) — Bounce SoundCraft du mix ou des stems (wav/aiff/flac, loudness_preset shorts-youtube|podcast|broadcast-ebu-r128 = -14 LUFS Shorts/YouTube), artefacts publiés dans le bundle avec LUFS/true-peak mesurés par le moteur. Approbation renforcée signée par approval_request_id : premier appel = demande déposée avec les paramètres exacts, réappel après approbation humaine hors MCP = exécution unique (artefact dans le bundle, id + sha256).
- `yourcut.audio_session_create` (approbation enhanced) — Crée la session DAW SoundCraft du projet (multipiste, sample_rate/bit_depth). replace=true recrée et perd la session actuelle. Approbation renforcée signée par approval_request_id : premier appel = demande déposée avec les paramètres exacts, réappel après approbation humaine hors MCP = exécution unique (artefact dans le bundle, id + sha256).
- `yourcut.audio_session_update` (approbation enhanced) — Édition pro musique/son SoundCraft : lot ordonné d'opérations typées appliqué en une approbation. kinds: track_create{track_kind audio|aux|master|midi|instrument|vca|folder,name,format,instrument}, track_mix{track_id,volume_db,pan,mute,solo}, track_input{track_id,input}, bus_create{name,format}, clip_import{asset_id,track_id,at_s}, clip_gain{clip_id,gain_db}, fade_create{clip_id,side in|out,length_samples,shape}, insert_create{track_id,slot,plugin_id,params}, insert_update{track_id,slot,params}, insert_delete{track_id,slot}, send_create{track_id,slot,bus,level_db,pre_fader}, send_update{track_id,slot,level_db}, automation_set{track_id,param,at_samples,value}, tempo_set{bpm,at_s}, marker_create{name,at_s}, midi_clip_create{track_id,start_samples,length_samples}, midi_note_create{clip_id,pitch,start_ticks,length_ticks,velocity,channel}, process_apply{process normalize|reverse|invert|gain|duplicate|time_stretch|pitch_shift|varispeed|speed_ramp|signal_generator|<plugin_id>,clip_id,params}, undo, redo. Ids piste/clip = ceux retournés par audio_session_get / engine_commands, jamais devinés. Approbation renforcée signée par approval_request_id : premier appel = demande déposée avec les paramètres exacts, réappel après approbation humaine hors MCP = exécution unique (artefact dans le bundle, id + sha256).
- `yourcut.export_interchange` (approbation enhanced) — Exporte un fichier d'échange (OTIO/EDL/FCPXML/SRT/VTT) dans le bundle (exports/), avec rapport de pertes obligatoire dans le résultat (id + hash, jamais de chemin ni de contenu). Approbation renforcée par approval_request_id, comme render_create.
- `yourcut.render_create` (approbation enhanced) — Lance un rendu vidéo local de la timeline (preset du catalogue fermé, CRF recommandé par défaut ou crf borné 12-32, loudnorm deux passes, QA loudness/débit/décodage, aperçu avant/après sauf include_before_after=false). Approbation renforcée par approval_request_id : premier appel = demande déposée avec les paramètres exacts, réappel après approbation humaine hors MCP = job persistant démarré (suivre avec job_status, annuler avec job_cancel). L'artefact est publié dans le bundle (exports/) seulement après QA structurelle ; le résultat donne id + hash, jamais de chemin.
- `yourcut.voice_generate` (approbation enhanced) — Génère une voix Kokoro locale (voix prédéfinie du catalogue fermé, poids externes provisionnés par l'hôte ; aucun clonage par cet outil). Approbation renforcée par approval_request_id, comme render_create : premier appel = demande déposée avec les paramètres exacts, réappel après approbation humaine hors MCP = génération unique (rejeu par idempotency_key). Sans provisionnement hôte, refus typé write_not_available sans demande d'approbation.

## L2/L4 (guide v1.55.0) — scopes/sujet par commande, honnêteté

- Chaque commande dispatchée porte `granted_scopes` (filtrés
  `quantum:yourcut:read|write`, `quantum:full`), `subject_hash`
  (HMAC-SHA256 salé opaque, jamais le sujet brut ni `sha256(sujet)`)
  et `expires_at` = dispatch + 600 s ; expirée = `command_expired`,
  jamais servie. Le claim d'appairage et
  `POST /yourcut/device/subject-hash` (jeton d'appareil) rendent le
  même hash ; seule l'empreinte 12 hex est exposée côté compte
  (`yourcut.status`/`device_status.subject_fingerprint`).
- Écriture refusée côté appareil tant que le sujet n'est pas lié
  (`subject_unbound`) ; aucun opt-in write actif par défaut.
- `yourcut.status` : `ok` seulement si un appareil lié est en ligne,
  sinon `degraded` avec `relay_available`, `devices_online`,
  `announced_tools` réels (`wired_tools=127` = catalogue serveur dispatch).
  Sans relais, l'appairage est impossible : ne propose pas
  `pairing_start`. Relais injoignable = `relay_unavailable` typé.
- `transitions_not_applied` sur `render_create`,
  `render_batch_create`, `template_render_create` seulement ;
  `export_preview` estime/valide, ne rend pas.
- Matrice YourCut : **555/1323 — harnais local, D1 tranchée, réserve 44+8**
  (560/555 possibles selon D1, lignes Lottie non comptées dans le
  dénominateur 1320 ; jamais annoncer un total « utilisable par une
  IA » sur cette base), écritures live approuvées
  non testées, téléphone écran verrouillé non prouvé ; paramètres
  vague 39 = motifs `geq` déclarés sur un clip, aucun graphe de
  calques ni multi-pistes réel. Cloud YourCut `waiting_pairing`
  (0 capacité) ; seul le relais machine Muse répond (lecture
  prouvée, tombe après redémarrage VM).


## Audit MCP unique 2026-12-26 (guide v1.55.0)

127 outils dispatch : 92 historiques + 17 candidats hors cœur branchés + 10 modes unifiés 7 modes (ci-dessous)
(collaboration locale `collab_*`/`comment_*`/`share_link_*` — magasin
local par projet, lien de partage sans URL publique tant qu'aucun
serveur de partage n'existe —, `marketplace_item_list`, `plugin_list`,
`system_capability_list`, `integration_account_list`) + 8 surfaces CLI
(`community_item_list/get`, `asset_deposit_list`, `asset_credit_get`,
`asset_proof_get`, `stock_search`, `stock_import_create`,
`source_catalog_list`). Descriptions de paramètres en français simple,
y compris imbriquées. Sans élicitation déclarée par le client, les
écritures YourCut plan/enhanced sont dispatchées vers l'appareil et
l'approbation humaine signée locale reste obligatoire
(`approval_required` tant qu'elle n'a pas eu lieu) ; les autres outils
sensibles restent fail-closed. `job_start.kind` et
`audio_session_update` operations[].kind sont des listes fermées.

Outils ajoutés par l'audit (noms complets) :
`yourcut.collab_member_list`, `yourcut.collab_member_update`,
`yourcut.collab_permission_check`, `yourcut.comment_create`,
`yourcut.comment_list`, `yourcut.comment_update`,
`yourcut.share_link_create`, `yourcut.share_link_list`,
`yourcut.share_link_revoke`, `yourcut.collab_lock_acquire`,
`yourcut.collab_lock_release`, `yourcut.collab_review_create`,
`yourcut.collab_review_decide`, `yourcut.marketplace_item_list`,
`yourcut.plugin_list`, `yourcut.system_capability_list`,
`yourcut.integration_account_list`, `yourcut.community_item_list`,
`yourcut.community_item_get`, `yourcut.asset_deposit_list`,
`yourcut.asset_credit_get`, `yourcut.asset_proof_get`,
`yourcut.stock_search`, `yourcut.stock_import_create`,
`yourcut.source_catalog_list`.

## Modes unifiés 7 modes (2026-12-26)

Un seul logiciel YourCut à 7 modes (Montage central connecté, Animation,
Sound, Photo & Design, VFX & 3D, YourCut CapCut, YourCut Motion), export
dans chaque mode, aucun mode IA/MCP ni Export séparé. Lectures
(`quantum:yourcut:read`, approbation none) : `yourcut.mode_list` (les
7 modes + mode actif), `yourcut.project_unified_get` (projet central
unifié, distinct de `yourcut.project_get`), `yourcut.template_unified_list`
(templates des 7 modes, filtrables par mode, distinct de
`yourcut.template_list`), `yourcut.template_apply` (brouillon de template
texte/paramètres modifiés, sans enregistrer), `yourcut.export_format_list`
(formats d'export de chaque mode). Écritures
(`quantum:yourcut:write`, approbation renforcée sur l'appareil,
`idempotency_key` requis) : `yourcut.mode_set` (changer de mode actif,
bouton rond flottant), `yourcut.clip_create` (ajouter un clip au Montage
central), `yourcut.clip_update` (modifier un clip), `yourcut.clip_delete`
(supprimer un clip), `yourcut.template_montage_create` (appliquer un
template et ajouter le résultat au Montage). Sans appareil lié :
`device_not_linked`, rien inventé.
