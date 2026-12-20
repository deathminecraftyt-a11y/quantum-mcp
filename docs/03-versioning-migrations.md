# 03 — Versioning et migrations

## Trois versions, trois rythmes

Le fichier `VERSION` à la racine du module est la source unique :

```
quantum-mcp 1.0.0        ← version du module (livraison)
protocol 2.0.0           ← version du contrat (outils, scopes, erreurs)
registry-schema 2        ← version du schéma du registre d'outils/données
```

| Version | Ce qu'elle couvre | Quand elle bouge |
|---|---|---|
| **Module** (`quantum-mcp x.y.z`) | La livraison complète : passerelle, adaptateurs, relais, doc | À chaque livraison |
| **Protocole** (`protocol x.y.z`) | Le contrat visible des clients et appareils : outils, scopes, schémas, erreurs, négociation | Seulement quand le contrat change |
| **Schéma de registre** (entier) | Le format des données persistées : registre d'outils, appairages, consentements, journal | Seulement quand le format stocké change |

Les versions des apps (Quantum-Search APK/desktop, Quantum Chat, Wiki-AI)
sont **indépendantes** : une app annonce la version de protocole qu'elle
parle, pas un numéro de module. C'est ce découplage qui permet à Search de se
mettre à jour sans toucher au MCP, et inversement.

## SemVer appliqué au contrat

- **MAJEUR** : rupture de compatibilité au sens de `02` §6 (suppression ou
  renommage d'outil/scope, schéma resserré, plancher relevé…). Exige annonce,
  période de coexistence et migration écrite. Rare, jamais surprise.
- **MINEUR** : ajouts compatibles (nouvel outil, nouveau scope, champ de
  sortie supplémentaire, paramètre optionnel, nouveau service lié).
- **PATCH** : corrections sans changement de contrat (bug, performance, doc,
  durcissement qui ne retire aucun droit accordé).

Le module suit le même rythme : un PATCH du module ne change jamais le
protocole ; un MINEUR de protocole implique au moins un MINEUR de module.

## Négociation et coexistence

- À `initialize`, client et passerelle négocient la plus haute version de
  protocole commune. La passerelle supporte la version courante **et** la
  majeure précédente pendant toute la période de coexistence annoncée.
- Même principe côté relais appareils : l'appareil annonce sa version de
  protocole relais ; la passerelle s'adapte ou répond « trop ancien » de
  façon typée (voir `02` §4).
- Aucune livraison ne relève le plancher et ne retire l'ancien comportement
  dans le même pas : d'abord on annonce et on coexiste, ensuite on retire.

## Migrations de données

Les données persistées (compte, clients OAuth, consentements/scopes,
appairages hashés, journal) survivent aux mises à jour du module **et** des
apps. Toute migration suit ces règles :

1. **Écrite avant d'être exécutée** : description, schéma avant/après,
   procédure, retour arrière — dans ce dossier ou le journal des changements
   du module, avant la livraison qui l'applique.
2. **Idempotente et reprenable** : relancer la migration après un échec ne
   corrompt rien ; l'état « migration en cours » est détectable.
3. **Sauvegarde d'abord** : export/snapshot de la base avant migration sur
   l'hébergement réel ; sur les niveaux gratuits (voir `06`), l'export est
   manuel et doit être prouvé, pas supposé.
4. **Lecture compatible pendant la transition** : le nouveau code lit
   l'ancien format ; l'ancien code n'a pas à lire le nouveau, mais le retour
   arrière (redéployer la version précédente) doit rester possible tant que
   la migration n'est pas déclarée irréversible.
5. **Jamais de perte silencieuse** : consentements, appairages et journal ne
   sont ni réinitialisés ni « nettoyés » par une migration. Si un format
   impose de révoquer (ex. changement d'algorithme de hash de secret), c'est
   annoncé, journalisé, et l'utilisateur ré-appaire/ré-approuve en
   connaissance de cause — ce n'est pas un effet de bord découvert après.
6. **Testée sur copie** : la migration tourne d'abord sur une copie des
   données (ou des fixtures représentatives) avec les tests de contrat au
   vert, avant l'hébergement réel.

Cas particulier Quantum-Search : les sauvegardes **QSYNC1** de l'app sont un
format local chiffré, pas un transport MCP. Une update Search ne doit ni les
casser ni les rendre illisibles ; leur vérification fait partie de la
checklist `04` à chaque build, avant de dire « sauvegardes vérifiées ».

## Journal des changements

Chaque livraison du module ajoute une entrée datée : version module +
protocole + schéma, ajouts, dépréciations (avec version de retrait prévue),
migrations, planchers relevés, et ce qui n'a **pas** été vérifié. Une
dépréciation sans entrée au journal n'existe pas ; un retrait sans
dépréciation préalable est un bug, pas une livraison.

## Exemple de lecture

« Module 1.2.0, protocole 1.1.0, schéma 2 » signifie : livraison mineure,
nouveaux outils/scopes compatibles ajoutés au contrat, format de données
inchangé, aucun client ni appareil existant à mettre à jour, aucune migration
à exécuter. À l'inverse, tout passage de schéma (2 → 3) ou de protocole
majeur (1.x → 2.0) déclenche la procédure complète ci-dessus.
