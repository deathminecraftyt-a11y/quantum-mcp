# 12 — Révocation propagée + « Continuer avec Quantum » (contrat Chat ↔ MCP)

État 2026-12-21 (guide v1.13.0, 86 outils inchangés) : le **registre de
révocation MCP est implémenté et testé**, contrat aligné sur l'émetteur
Chat déployé (quantumIdentity.js) ; le provisioning Wiki reste à brancher
côté Wiki (contrat ci-dessous, rien n'est prétendu fait là-bas).

## 1. Registre de révocation (implémenté côté MCP)

- `POST /bridge/revocation` (alias `/bridge/revoke`, serveur-à-serveur,
  JSON `{event}` émis par Chat, form `{assertion}` accepté aussi) :
  jeton signé avec le **secret de pont existant**
  (`QUANTUM_MCP_BRIDGE_SECRET`, aucun nouveau secret) :
  `typ="quantum_revocation_event"` (historique `revocation_event` accepté),
  `iss="quantum-chat"`, `aud="quantum-mcp"`, `iat`/`exp` (Chat : 30 j,
  outbox retry ; monotonie epoch + `revoked_before` borné à la réception),
  `jti` = `event_id` (idempotence), `kind` absent = `"subject"`,
  `sub`, `kind`, `epoch` (monotone par compte), `revoked_before`
  (epoch secondes, défaut = heure de réception, jamais futur).
  - `kind="subject"` : tout le compte.
  - `kind="subject_client"` + `client_id` : un client IA du compte.
  - `kind="family"` + `fid` : une famille refresh.
  - `kind="device"` + `device_id` : appareil Quantum Search
    (tombstone `search-revoked:<id>` existant, consulté à chaque requête
    appareil).
- Réponse `200 {ok, applied, duplicate, kind, revoked_before, epoch}` ;
  rejeu du même `event_id` = `duplicate:true`, sans effet supplémentaire ;
  un événement plus ancien ne fait jamais reculer le tombstone
  (`revokedBefore`/`epoch` monotones, CAS atomique, TTL 400 j).
- **Consulté à chaque requête** : `/mcp` (même phase MGET que l'auth),
  `/token` (code + refresh), `/bridge/callback` (avant émission du code).
  Store injoignable ou tombstone illisible = fail-closed (503/401),
  jamais d'accès « en attendant ».
- Sémantique : un jeton dont `auth_time` ≤ `revoked_before` est mort.
  Une **nouvelle authentification** postérieure (auth_time supérieur,
  émise par Chat après réactivation/changement de mot de passe) fonctionne :
  la réactivation ne ressuscite aucun ancien jeton, elle en émet de
  nouveaux. Compte supprimé/désactivé : Chat n'émet plus d'assertion
  `allow`, donc rien ne renaît.

### Ce que Chat doit émettre (à brancher côté Chat)

Outbox transactionnelle + retry jusqu'à `200` sur : compte
désactivé/supprimé, mot de passe changé, e-mail changé, MFA réinitialisée
(`kind=subject`), révocation d'un client IA (`subject_client`),
« Révoquer partout » (`subject` + un `device` par appareil lié).
`epoch` = compteur monotone du compte, `revoked_before` = instant de
l'événement côté Chat. Réconciliation : au login, Chat peut ré-émettre
le dernier événement (idempotent).

## 2. « Continuer avec Quantum » (Wiki-AI) — contrat, non implémenté

Côté MCP, rien à provisionner sans secret : le client Wiki confidentiel
pré-enregistré exige un secret partagé Wiki↔MCP qui n'existe pas encore ;
le créer est une décision d'exploitation (secret côté serveur uniquement,
jamais navigateur/chat/Git). Tant qu'il n'existe pas, **aucun mapping
n'est prétendu** : la liaison Wiki reste le compte dédié de l'opérateur
(`server_dedicated_account`), et `wiki.link_start` est fail-closed sans
`QUANTUM_WIKI_LINK_OPERATOR_SUBJECTS` (voir server/README).

Contrat cible (détail : rapport propagation 2026-12-21) : racine `sub`
Chat, mapping privé unique `quantum_sub ↔ supabase_user_id`, RLS Wiki
inchangée, provisioning seulement si e-mail vérifié absent de Wiki,
conflit d'e-mail = preuve des deux côtés (jamais fusion auto), code de
remise usage unique hashé 60–120 s, aucun jeton dans l'URL, sessions Wiki
MCP par utilisateur chiffrées/rotées, déliaison = révocation `subject`
ciblée + purge du lien. La révocation §1 est la brique MCP de ce contrat.

## 3. Spaces Wiki-AI (durci côté MCP, guide v1.13.0)

`wiki.space_documents_write/delete` en **2 temps** : 1er appel sans
`approval_hash` = rien écrit/supprimé, retour `approval_pending` + hash
canonique de l'action exacte (space/doc_key/base_version/payload) ;
2e appel mêmes arguments + `approved=true` + `approval_hash`, tout
changement = `approval_hash_mismatch`. Quota création 100 documents du
compte lié (`quota_exceeded`, course résiduelle : le RPC serveur reste
l'autorité et doit imposer le même quota), payload ≤ 256 Kio, scan
anti-secret récursif, espaces interdits, `space_documents_not_deployed`
seulement sur preuve. Migration serveur toujours absente en prod au
2026-12-21 : erreur honnête, rien lu/écrit.
