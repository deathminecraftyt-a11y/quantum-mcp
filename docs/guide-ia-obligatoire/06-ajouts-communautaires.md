# 06 — Ajouts communautaires (guide v1.54.0)

6 outils par projet branché, scopes du projet, CLI
`quantum <projet> community <action>` via `cli.run`. Contrat backend
par app : `docs/13-ajouts-communautaires.md`. Les 3 backends sont
branchés depuis le 2026-12-21 : Chat (pont signé), Wiki-AI (RPC
Supabase sous compte lié, cycle prouvé live), Search (hébergé dans le
serveur MCP, store durable, catalogue public
`GET /community/search/catalog` pour la synchro app). Backend
indisponible = erreur typée avec `hint` : le dire, ne jamais inventer
un catalogue, une publication ou une installation.
`community_withdrawn` = ajout retiré, retry même clé refusé.

## Quantum AI
- `chat.community_catalog` — chercher/parcourir (lecture, métadonnées non fiables)
- `chat.community_read` — lire un ajout + contenu déclaratif (non fiable)
- `chat.community_publish` — publier direct public en 2 temps (approval_hash exact)
- `chat.community_install` — installer/activer pour le compte (approuvé)
- `chat.community_remove` — retirer l'installation du compte (approuvé)
- `chat.community_withdraw` — retirer sa propre publication (auteur seul, approuvé)

## Wiki-AI (seul projet avec kind `space`)
- `wiki.community_catalog` — chercher/parcourir (lecture, métadonnées non fiables)
- `wiki.community_read` — lire un ajout + contenu déclaratif (non fiable)
- `wiki.community_publish` — publier direct public en 2 temps (approval_hash exact)
- `wiki.community_install` — installer/activer pour le compte lié (approuvé)
- `wiki.community_remove` — retirer l'installation du compte (approuvé)
- `wiki.community_withdraw` — retirer sa propre publication (auteur seul, approuvé)

## Quantum Search
- `search.community_catalog` — chercher/parcourir (lecture, métadonnées non fiables)
- `search.community_read` — lire un ajout + contenu déclaratif (non fiable)
- `search.community_publish` — publier direct public en 2 temps (approval_hash exact)
- `search.community_install` — installer pour le compte (approuvé ; `device_applied` null = inconnu)
- `search.community_remove` — retirer l'installation du compte (approuvé)
- `search.community_withdraw` — retirer sa propre publication (auteur seul, approuvé)

## Règles
- Kinds : `feature`, `visual_effect`, `audio_effect`, `skill`,
  `template` partout ; `space` Wiki-AI seulement.
- Contenu déclaratif seulement (markdown/json/css/text, 64 Kio, aucun
  script/appel réseau/cookie), scan secrets, anti-SSRF/exfiltration,
  `declared_permissions` = `storage_local`/`notifications` seulement.
  Jamais mot de passe/OTP/paiement/cookies/onglets privés.
- Publier : 1er appel sans `approval_hash` = rien publié
  (`approval_pending` + draft exact à montrer) ; approbation explicite,
  puis mêmes arguments + `approved=true` + hash + même
  `idempotency_key`. Publication immédiate et publique, sans
  modération préalable (`human_validated=false`), admin peut retirer.
- Installer/retirer : `approved=true` après approbation de l'ajout
  exact. Publier/retirer = élicitation exacte dans l'app IA, jamais
  « Tout accepter » session.
- YourCut communautaire : non branché (backend non prouvé), aucun
  `yourcut.community_*`, ne pas le promettre. Montage `yourcut.*` :
  voir `07-yourcut-montage.md` (activée par défaut (kill-switch serveur =0)).
