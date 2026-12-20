# QA/sécurité MCP Quantum — reprise 2026-12-20 (lot fondations)

Base : `ebaa223`, resync OK (0 ahead / 0 behind avant travaux).
Suite initiale 188/188 ; abus 15/26 (11 échecs triés ci-dessous).

## Tri des 11 tests d'abus en échec

Dans ce dépôt (5, corrigés) : gateway fail-closed, gateway Origin,
gateway fuite d'erreur, search SSRF loopback/LAN, search saisie type inconnu.
Hors dépôt, prototypes mission non versionnés (6, non corrigés ici) :
code1 rate-limit batch, code2 consentement encadrable, code4 brute-force
appairage / tabs_list URL brutes / faux relais, code5 http clair avec jeton.
Ces prototypes vivent dans `../../mcp-quantum-mission-2026-12-20/`
(pas un dépôt git) : à corriger dans leur lot ou à archiver si supersédés.

## Correctifs appliqués

- Gateway : outil sans `requiredScopes` et sans `public:true` explicite
  refusé (403) et masqué de tools/list ; `gateway.status` déclaré public
  avec outputSchema ; validation Origin (absente/loopback/allowlist OK,
  étrangère/`null` 403) ; erreurs d'outils génériques sauf `expose:true`
  (ServiceToolError marqué expose, messages conçus sans secret).
- Search-adapter : `isPrivateHost` + navigation loopback/LAN/link-local/
  métadonnées/CGNAT/ULA/localhost/*.local/nom court bloquée (SSRF) ;
  saisie fail-closed si type réel du champ non vérifié par le host
  (fieldType sûr requis) ; tests existants passés au contrat type vérifié.
  Limite : DNS rebinding (nom public → IP privée) à revalider côté host.
- Service-tools : sources hôtes privés refusées même en https ;
  redirections manuelles même-origine validées avant requête (max 3) ;
  lecture en flux bornée ; cache LRU borné 64 entrées ; buckets
  rate-limit bornés 10 000 ; decodeEntities hors plage sans crash ;
  descriptions anti-injection sur outils à contenu non fiable +
  outputSchema déclaré sur chaque outil de service.
- Nouveaux tests : gateway/test/security-hardening.test.js (4),
  search-adapter/test/ssrf-hardening.test.js (2),
  service-tools/test/http-hardening.test.js (4).

## Preuves

- Zones du lot : 54/54 verts (gateway + service-tools + ssrf).
- Abus : 20/26 (les 5 du dépôt corrigés ; restent les 6 prototypes).
- Suite complète pendant travaux parallèles : 237 tests, échecs restants
  hors lot (search cookies/captcha lot navigation directe ; server
  libellé scope lot écriture Chat) — lots actifs dans le même arbre.

## Intégration (2026-12-20, intégrateur MCP)

NO-GO levé : tous les lots parallèles intégrés dans l'arbre, resync
0 ahead / 0 behind, suite complète 245/245 verte (244 + 1 régression
fragment d'URL : `redactUrlLight` serveur retire désormais credentials,
paramètres sensibles ET fragment). Abus : 20/26, les 6 échecs restants
visent les prototypes hors dépôt `mcp-quantum-mission-2026-12-20/`
(code1/2/4/5), supersédés par le code du dépôt dont les équivalents
sont vérifiés : rate-limit MCP compté par message de batch
(`server/src/app.js`), CSP `frame-ancestors 'none'`, claim d'appairage
rate-limité par IP + code 8 caractères/10 min/usage unique, résultats
appareil expurgés (credentials/token/fragment), endpoints appareil
authentifiés par jeton hashé (401 sans jeton). Les prototypes hors
dépôt ne sont ni déployés ni à corriger ici : à archiver.
