# @quantum/search-adapter

Adaptateur **découplé et versionné** entre Quantum MCP et le navigateur
Quantum-Search. JavaScript pur (ESM), **zéro dépendance**, Node ≥ 18.

Le host (pont natif Android, relais, WebSocket…) est **injecté** : ce package
ne connaît ni le transport, ni Android, ni le serveur MCP. Il expose une
interface minimale et stable par-dessus n'importe quelle version du host.

## Interface host minimale

Capacités cœur (6) : `tabs.list`, `page.read`, `page.screenshot`,
`page.navigate`, `page.click`, `page.type`. Capacités étendues (1.2.0,
navigation directe) : `tabs.open`, `tabs.close`, `page.scroll`,
`page.search`, `search.web`, `bookmarks.list/add/remove`, `history.list`
— un host ancien sans elles n'est pas dégradé, seuls ces outils répondent
`CAPABILITY_UNAVAILABLE`.

## Appairage + vue live (1.2.0)

- `PairingRegistry` : code QR/code à usage unique (10 min), jeton
  d'appareil hashé, révocation immédiate, heartbeat/online.
- `LiveSession` : état running/paused/stopped, journal séquencé
  (narration, curseur IA, actions, approbations, blocages — jamais de
  texte tapé), gate pause/arrêt avant chaque action, y compris après
  approbation. `adapter.pause()/resume()/stop()`, `adapter.live`.
- Blocages ajoutés : domaines sensibles (banque/mail/santé/compte/État),
  cookies/captcha toujours utilisateur.
- Contrat relais serveur + outils MCP : `docs/09-appairage-navigation-directe-search.md`.

Deux formes reconnues (feature detection, voir `src/detect.js`) :

```js
// v1 — plat
host = { version: '1.4.0', listTabs, readPage, screenshot, navigate, click, typeText }

// v2 — namespaces + manifeste optionnel
host = {
  describe: () => ({ version: '2.1.0', capabilities: ['tabs.list', 'page.read', /* … */] }),
  tabs: { list },
  page: { read, screenshot, navigate, click, type },
}
```

Toutes les méthodes host peuvent être sync ou async. Les onglets sont des
objets `{ id, url, title, active, private? }`.

Formes futures tolérées (1.1.0) : version objet `{ major, minor }`,
manifeste tableau/`Set`/`Map`, onglets en `{ items }` ou itérable,
drapeau privé renommé (`isIncognito`, `browsingMode`…), lecture en
`{ content, nested }`, getters qui jettent, manifeste async (ignoré,
promesse neutralisée). Les entrées malformées sont filtrées, jamais de crash.

## Usage

```js
import { createSearchAdapter } from '@quantum/search-adapter';

const adapter = createSearchAdapter(host, {
  // Approbation utilisateur pour navigate/click/type (défaut sûr : sans
  // approbateur, les actions mutantes sont refusées).
  approval: async (demande) => {
    // demande = { action, capability, tabId, url?, selector?, label?,
    //             textLength?, origin?, adapterVersion, hostVersion, requestedAt }
    // Le texte tapé n'y figure jamais.
    return { approved: true, scope: 'session' }; // ou true / false
  },
});

adapter.health();        // { ok, degraded, hostVersion, available, missing, warnings }
adapter.capabilities();  // sonde détaillée par capacité
await adapter.listTabs();                    // onglets publics, URL nettoyées
await adapter.read('tab-1');                 // contenu, cartes masquées
await adapter.screenshot('tab-1');
await adapter.navigate('tab-1', 'https://exemple.fr/');
await adapter.click('tab-1', { selector: '#menu', label: 'Menu' });
await adapter.type('tab-1', '#q', 'quantum');
```

Chaque action retourne une enveloppe
`{ ok, action, capability, data, meta: { adapterVersion, hostVersion, degraded, privacyVerified } }`
ou lève une erreur typée avec `code` stable :
`CAPABILITY_UNAVAILABLE`, `POLICY_BLOCKED`, `APPROVAL_DENIED`, `VALIDATION_ERROR`.

## Dégradation gracieuse

- La détection sonde les **fonctions réellement présentes à chaque appel**
  (aucun cache) : ni le numéro de version ni le manifeste déclaré ne font foi.
- Une mise à jour du navigateur qui **supprime** une capacité (fonction
  retirée, ou refus `NOT_SUPPORTED`/`ENOSYS`/« no longer supported » à
  l'exécution) rend cette seule capacité indisponible
  (`CapabilityUnavailableError`, échec rapide ensuite) ; les autres continuent.
- Un **host futur** (version majeure inconnue) est signalé
  `hostSupported: false, degraded: true` mais ses capacités reconnues restent
  utilisables ; les champs/capacités inconnus sont ignorés.
- Capacité déclarée mais absente, présente mais non déclarée, manifeste qui
  jette : avertissements dans `health().warnings`, jamais de crash.
- `adapter.reset()` oublie les capacités perdues et les accords de session
  (ex. après mise à jour du host).

## Blocages durs (aucune approbation ne les lève)

- **Onglets privés/incognito** : jamais listés, jamais lus ni pilotés.
  Option `strictPrivacy: true` : si `tabs.list` est indisponible et que la
  confidentialité d'un onglet n'est donc pas vérifiable, tout est refusé
  (sinon `meta.privacyVerified: false` le signale).
- **Mots de passe / OTP** : `type` refusé sur champ `password`,
  `current-password`, `new-password`, `one-time-code`, sélecteur contenant
  `password`/`mot-de-passe`…
- **Paiement** : champs carte/CVV/IBAN, clics « payer / commander /
  checkout… », navigation vers une page de checkout/paiement, clic/saisie/
  capture sur une page de paiement déjà ouverte, texte tapé contenant un
  numéro de carte (Luhn, séparateurs espace/tiret/point) ou un IBAN.
  Cartes et IBAN présents dans un contenu lu sont masqués récursivement
  (toute forme de réponse host) ; les paramètres d'URL sensibles
  (`token`, `auth_token`, `password`, `api_key`…, y compris en fragment)
  sont expurgés de `listTabs`, des demandes d'approbation et des réponses.
  Une URL illisible n'est jamais rendue brute.
- **Identifiants** : clic « se connecter / sign in » et champs mot de passe
  bloqués ; détection insensible aux accents/séparateurs (« mot de passe »,
  `mdp`, `motDePasse`…).
- **URL** : http/https uniquement, identifiants embarqués interdits.

## Approbations

- Requises par défaut pour `navigate`, `click`, `type`
  (`requireApprovalFor` configurable, peut inclure `read`/`screenshot`/`tabs`).
- Sans approbateur configuré : actions mutantes **refusées** (défaut sûr).
  `approvalMode: 'never'` désactive explicitement — les blocages durs restent.
- Réponse : `true`/`false` ou `{ approved, scope: 'once'|'session', reason }`.
  `scope: 'session'` mémorise l'accord par (action + origine).
- Timeout configurable (`approvalTimeoutMs`, défaut 30 s) → `APPROVAL_DENIED`
  avec `reason: 'timeout'`. Un approbateur qui jette vaut refus typé
  (`reason: 'approver-error'`), sans fuite de son message.
- L'onglet est **re-vérifié après l'approbation** (privé/paiement) : un
  changement pendant l'attente de l'utilisateur bloque l'action (TOCTOU).
- Options validées à la construction : une faute de frappe dans
  `requireApprovalFor` lève `VALIDATION_ERROR` au lieu de désactiver
  silencieusement l'approbation.

## Tests

```sh
npm test   # node:test, faux hosts v1 / v2 / futur v3 / v99 dégradé (test/fake-hosts.js) + durcissement
```

## Fichiers

| Fichier | Rôle |
|---|---|
| `src/adapter.js` | `QuantumSearchAdapter`, approbations, garde-onglet, enveloppes |
| `src/detect.js` | Feature detection, versions supportées, capacité perdue |
| `src/policy.js` | Blocages privé / mot de passe / paiement, expurgations (fonctions pures) |
| `src/errors.js` | Erreurs typées à `code` stable |
| `src/index.js` | Exports publics |
| `test/` | Faux hosts v1/v2/futur v3/v99 + suites `node:test` (contrat + durcissement) |
| `RAPPORT-PREUVES.md` | Rapport de preuves de la passe de durcissement 1.1.0 |
