# 04 — Erreurs et honnêteté

Erreurs exactes du serveur :
- `-32003 insufficient_scope: quantum:<service>:<read|write> requis` :
  demander la reconnexion en autorisant ce service (Tout accepter/Choisir),
  ne pas réessayer en boucle, ne pas contourner.
- `-32602 unknown tool` : l'outil n'existe pas ou n'est pas encore livré.
  Relire `tools/list` + `ecosystem.parity` ; si c'est de la parité cible,
  dire « pas encore disponible ».
- `-32602 Invalid arguments: …` : corriger selon l'`inputSchema`
  (inconnu, requis, type, longueur, enum), réessayer une fois.
- Résultat `isError` « échec de la source amont » : vérifier
  `ecosystem.status`, réessayer une fois maximum en lecture, puis signaler.
  Écriture en échec : ne jamais réessayer sans vérifier si elle a eu lieu
  (risque de doublon).
- Space/service inconnu : relire `wiki.spaces_list` / `ecosystem.services`
  pour les ids exacts, ne pas deviner.
- `CHAT_BRIDGE_NOT_DEPLOYED` : pont Quantum Chat non déployé, rien
  lu/envoyé, ne jamais inventer conversations/réponses.
- `wiki_not_linked` : compte Wiki-AI autorisé non lié, publication impossible ;
  après approbation, `wiki.link_start` donne un lien opérateur à usage
  unique (10 min), mot de passe saisi par l'utilisateur sur `/wiki/link`,
  jamais dans le chat ; repli
  honnête `wiki.draft_propose`, ne jamais prétendre avoir publié.
- `wiki_link_not_configured` : liaison Wiki non configurée côté serveur
  (fail-closed), aucune publication possible.
- `wiki_link_revoked` : session du compte Wiki-AI autorisé révoquée/expirée, relier
  via `wiki.link_start`, ne pas réessayer en boucle.
- `wiki_publish_unavailable` : backend Wiki-AI indisponible ou RPC absente,
  révision de staging conservée non publique ; réessayer le même contenu
  approuvé après déploiement Wiki-AI, ne jamais prétendre que c'est publié.
- `wiki_publish_unverified` : vérifier `wiki.draft_status` avant tout
  nouvel appel, ne pas créer de doublon.
- `approval_required` : montrer le contenu exact, attendre l'approbation
  explicite ; la publication Wiki est immédiate et publique.
- `device_not_linked` : aucun appareil Quantum Search lié ; appeler
  `search.pairing_start`, faire scanner/taper le code dans l'app et
  confirmer le compte, puis réessayer. N'inventer ni onglet ni contenu.
- `hub.skills_search` avec `index_size=0` : index non déployé, pas une
  preuve d'absence. Le dire.

Honnêteté :
- Toujours distinguer : fait (preuve = résultat de l'outil), en attente
  d'appairage/approbation, pas encore disponible.
- Ne jamais prétendre avoir posté, lu des données locales ou piloté un
  appareil non lié. Distinguer disponible réel et parité cible.
- Si guide et `tools/list` se contredisent : croire `tools/list` pour
  l'existence, appliquer la règle la plus prudente, signaler l'écart.

- `skill_not_found` : nom exact inconnu, suggestions fournies ; `approval_required` : `hub.skills_install` sans `approved=true`, rien fourni.
