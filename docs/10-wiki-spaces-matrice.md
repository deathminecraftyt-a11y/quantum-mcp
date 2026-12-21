# Wiki-AI — matrice spaces × fonctionnalités × outils MCP (2026-12-21)

Audit du code Wiki-AI local (`src/lib/quantum/spaces.ts`, routes,
tables Supabase utilisées) croisé avec le MCP Quantum unique.
Règle : un outil n'existe que si une surface **serveur** prouvée existe
(table/RPC sous RLS du compte Wiki lié, ou page publique). Les données
`localStorage` d'un navigateur ne sont jamais lisibles par le MCP.
Écriture interdite : admin, settings, signature, approvals, chat, browser.

| Space | Fonctionnalités utilisateur | Serveur ou local | Outil MCP | Preuve |
|---|---|---|---|---|
| Store | Catalogue logiciels libres, commandes d'installation, favoris | Local (catalogue statique + favoris localStorage) | `wiki.space_read`, `wiki.page_read` (page publique) | `src/routes/store.tsx` localStorage |
| Tools | PDF, image, texte, données, mots de passe/TOTP | 100 % local (Canvas/Web APIs) | `wiki.space_read` seulement | composants `ConvertTools`, `PasswordTools`, `TotpTools` sans backend |
| AI Studio | Modèles ouverts, prompts, assistant local, archives | Local (WebLLM/clés navigateur, archives appareil) | `wiki.space_read` ; le chat Quantum passe par `chat.*` | `ai-credentials.ts`, `chat-threads.ts` localStorage |
| Navigateur | Onglets, anti-traqueurs, mode lecture | Local, **écriture interdite** | `wiki.space_read` ; pilotage réel = `search.*` (Quantum Search lié) | `browser-store.ts` localStorage |
| Creative | Palettes, SVG, canvas, filtres, motifs | 100 % local | `wiki.space_read` | composants Creative* sans backend |
| Studio Vidéo | Éditeur, génération, rendu VidéoFlow | Service auto-hébergé requis (partial) | `wiki.space_read` ; génération vidéo Quantum = `chat.video_generate` | `videoflow.ts` localStorage, statut partial |
| Office | Documents, tableur, diapos, notes, fichiers, ERP | 100 % local | `wiki.space_read` | `OfficeNotes/Writer/Calc/Slides` localStorage |
| Lab | Calculatrice, traceur, algèbre, chimie, électronique, cahier | Local (cahier localStorage) | `wiki.space_read` | `LabNotebook.tsx` localStorage |
| Signature | Signature canvas, certificat PDF horodaté | Local, **interdit** | aucun (lecture d'état du space seulement) | `signature.ts` localStorage |
| Approbations | Circuits, décisions, rapport PDF | Local, **interdit** | aucun | `approvals.ts` localStorage |
| Chat (Wiki) | Messagerie locale entre utilisateurs | Local, **interdit** | aucun ; Quantum AI = `chat.*` | `quantum-chat.ts` localStorage |
| EduKids | Fiches, quiz/QCM, flashcards, podcasts, coach | Fiches = articles serveur ; flashcards/coach locaux | `wiki.article_publish` (space edukids, age_range), `wiki.search`, `wiki.article_read`, `wiki.quiz_get`, `wiki.quiz_submit` | articles + RPC `get_quiz`/`submit_quiz` ; `study.ts` localStorage |
| Wiki AI | Articles bilingues, catégories, commentaires, favoris, historique, quiz, médias, profils, communauté, modération | **Serveur** (Supabase RLS) sauf modération/admin | voir ci-dessous | tables articles/categories/comments/favorites/revisions/media/profiles, RPC quiz |
| Paramètres | Langue, apparence, notifications, confidentialité, historique de lecture | Local + historique serveur personnel, **interdit en écriture** | aucun (historique de lecture non exposé : personnel) | `appearance.ts`, `notifications.ts` localStorage ; `reading_history` non exposé |
| Admin | Modération, utilisateurs, articles, rapports, audit | Serveur mais **interdit** | aucun outil admin/modération, jamais | `admin-tools.functions.ts`, rôles admin/moderator non exposés |

## Outils Wiki-AI (22, guide v1.7.0)

Lecture publique : `wiki.status`, `wiki.search`, `wiki.page_read`,
`wiki.spaces_list`, `wiki.space_read`.
Lecture structurée (compte Wiki lié comme transport RLS, sinon
`wiki_not_linked`) : `wiki.article_read`, `wiki.categories_list`,
`wiki.comments_list` (non masqués), `wiki.article_history`
(métadonnées, jamais `reviewed_at`), `wiki.media_list` (jamais
owner/storage_path), `wiki.profile_read` (jamais e-mail/banned),
`wiki.quiz_get` (jamais les bonnes réponses).
Compte lié : `wiki.favorites_list`, `wiki.draft_status` (scope write,
lecture seule), `wiki.link_start` (approuvé).
Écriture approuvée : `wiki.article_publish` (direct public, admin peut
supprimer), `wiki.draft_post` (alias déprécié), `wiki.comment_post`,
`wiki.favorite_add`, `wiki.favorite_remove`, `wiki.quiz_submit`
(points première tentative), `wiki.draft_propose` (hors-ligne, n'envoie rien).

Non exposés volontairement : édition/suppression d'article, réponse/
édition/suppression de commentaire, upload/suppression de média,
signalement, modération, admin, profil en écriture, historique de
lecture, points en écriture directe, flashcards et toutes les données
localStorage des spaces locaux.

## Mentions « validation humaine » côté Wiki-AI

Décision 2026-12-20 : publication directe et publique, sans modération
préalable, admin peut supprimer ensuite. Les pages `about`,
`encyclopedia` et la notice de l'éditeur promettent encore une
relecture/validation humaine avant publication : à corriger dans le
repo Wiki-AI (textes FR/EN) pour ne plus promettre ce qui n'a pas lieu.
