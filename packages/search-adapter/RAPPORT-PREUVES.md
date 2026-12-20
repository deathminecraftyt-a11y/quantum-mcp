# Rapport de preuves — search-adapter 1.1.0 (2026-12-20)

Zone : `packages/search-adapter/` uniquement. Aucun autre package touché.
Module séparé, zéro dépendance, ESM, Node ≥ 18. API publique inchangée
(compatibilité ascendante) ; version `1.0.0 → 1.1.0` (`package.json`,
`ADAPTER_VERSION`), exports ajoutés seulement (`isPaymentUrl`,
`publicTab`, `scrubText`, `scrubValue`).

## Méthode

Revue adversariale de l'existant (26 tests verts) : sonde d'attaque
exécutée avant correction — 12 contournements prouvés, tous fermés,
chacun couvert par un test de `test/hardening.test.js` (15 tests) avec
un faux host futur v3 ajouté à `test/fake-hosts.js`.

## Contournements fermés

1. **Privé masqué** : `{private:false, incognito:true}` était lu comme
   public (`??`). Drapeaux combinés en OU + formes futures
   (`isIncognito`, `browsingMode`, chaînes `"true"`).
2. **Crash onglets malformés** : `null` dans la liste plantait
   `listTabs`. Entrées filtrées ; formes `{items}`/itérable tolérées.
3. **Lecture future non expurgée** : seul `data.text` était masqué.
   Expurgation récursive (content/nested/url), carte à points, IBAN.
4. **Capture/clic/saisie sur checkout déjà ouvert** : désormais bloqués
   (`payment-page`) ; lecture expurgée et navigation sortante permises.
5. **Champs renommés** : « Mot de passe », `#mdp`, « Numéro de carte »,
   « Valider ma commande », « Se connecter » passaient. Détection
   insensible accents/casse/séparateurs, sigles courts en mot entier
   (pas de faux positif sur `footprint` / « Régler les paramètres »).
6. **Carte à points** `4242.4242…` et IBAN espacé tapés : bloqués.
7. **Host hostile** : getter qui jette = crash ; manifeste async rejeté
   = unhandled rejection (crash processus). Lectures protégées,
   promesse neutralisée. Version objet `{major,minor}`, manifeste
   `Set`/`Map` reconnus.
8. **Typo d'options** : `requireApprovalFor:['navigte']` désactivait
   l'approbation en silence. Validation stricte à la construction
   (+ `approvalTimeoutMs`, `maxTypeLength`).
9. **TOCTOU** : onglet devenu privé pendant l'attente d'approbation
   était quand même piloté. Re-vérification après approbation.
10. **Fuite de jeton** : `auth_token`, fragment `#access_token=`, URL
    illisible rendue brute, URL complète dans la demande d'approbation.
    Tout est expurgé ; URL illisible → `[url masquée]`.
11. **Approbateur en erreur** : exception brute propagée. Refus typé
    `APPROVAL_DENIED/approver-error`, sans son message.
12. **Capacité perdue à tort** : « element removed from DOM » marquait
    la capacité perdue pour la session. Détection resserrée ; refus en
    chaîne (`'NOT_SUPPORTED'`) reconnu.

## Preuves (sorties réelles, 2026-12-20)

- Avant : sonde → privé lu, checkout capturé, mdp/commande/carte-points
  autorisés, crash getter + unhandled rejection, typo silencieuse,
  TOCTOU exécuté.
- Après : même sonde → `blocked private-tab / payment-page /
  password-field / payment-action / payment-secret`, santé dégradée
  propre sur host hostile, construction rejetée sur typo.
- `npm test` dans le package : **41/41 verts** (26 historiques
  inchangés + 15 durcissement).
- `npm test` à la racine `quantum-mcp` : **136/136 verts**
  (gateway + protocol + search-adapter + intégration).
- Grep secrets sur la zone : aucun.

## Non vérifié / limites honnêtes

- Aucun host Quantum-Search réel branché : seuls des faux hosts
  v1/v2/v3/v99 prouvent le contrat. L'intégration Android/relais reste
  à faire côté Search.
- La capture d'écran d'une page ordinaire n'est pas expurgée (image) ;
  seule la page de paiement est bloquée en amont.
- Approbation de session = action + origine (choix documenté) : elle
  couvre d'autres sélecteurs de la même origine, blocages durs exceptés.
- Détection de champs par indices textuels : un champ sans aucun indice
  (sélecteur opaque, aucun label) ne peut pas être reconnu — le host
  doit fournir `fieldType`/`autocomplete` pour une garantie complète.
