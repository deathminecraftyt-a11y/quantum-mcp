# @quantum-mcp/service-tools — outils lecture hub / releases / chat / wiki

Outils MCP Quantum **en lecture seule**, namespacés par service, branchés sur
des **sources réelles gratuites, sans aucun secret** (ni clé, ni jeton, ni
cookie transportés ou journalisés par ce package).

| Outil | Scope | Source réelle |
|---|---|---|
| `hub.skills_search`, `hub.skill_read`, `hub.agents_list`, `hub.commands_list` | `quantum:hub:read` | Checkout local du hub (`QUANTUM_HUB_DIR`, option `hubDir`, ou `~/workspace/nlox-ai-hub`) ; à défaut dossier de skills installé (`~/workspace/custom-skills`, étiqueté `local-skills-fallback`). Le dépôt `nlox-ai-hub` est **privé** : l'API GitHub sans secret répond 404, on ne prétend pas le lire en ligne et aucun jeton n'est demandé. Sans source locale, les outils `hub.*` ne sont pas exposés. |
| `releases.list`, `releases.latest`, `releases.download_link` | `quantum:releases:read` | API GitHub publique `deathminecraftyt-a11y/Quantum-Releases` (sans jeton, quota anonyme GitHub ; cache 60 s). Brouillons exclus, URL de téléchargement validée `github.com/.../releases/download/...`. |
| `chat.status` | `quantum:chat:read` | `GET https://quantum-chat-8wlu.onrender.com/api/config` public, champs en liste blanche seulement. |
| `chat.models_list` | `quantum:chat:read` | `GET /api/models` : aujourd'hui HTTP 401 sans compte → erreur typée `AUTH_REQUIRED`. Avec compte lié, l'hôte injecte `chatAuthenticatedFetch`. |
| `chat.conversations_list`, `chat.conversation_read` | `quantum:chat:read` | **Exposés seulement si l'hôte injecte `chatAuthenticatedFetch`** (fetcher déjà authentifié par le compte Quantum lié, couche OAuth). Le secret reste dans la closure de l'hôte, jamais dans ce package. Contenu marqué non fiable, tronqué. |
| `wiki.status`, `wiki.search`, `wiki.page_read` | `quantum:wiki:read` | `https://wiki-ai.lovable.app` public : sitemap (même origine uniquement) + pages HTML assainies (scripts/styles ôtés, texte tronqué, contenu non fiable). |

Scopes d'écriture et accès complet : `quantum:hub:write`,
`quantum:releases:write`, `quantum:chat:write`, `quantum:wiki:write`
(`WRITE_SCOPES`) et `quantum:full` (`FULL_SCOPE`), libellés français dans
`SCOPE_LABELS`. Un scope write implique la lecture du même service et
`quantum:full` implique tous les scopes `quantum:*` : les handlers
ci-dessus acceptent donc aussi ces grants (défense en profondeur, même
règle que la passerelle et le serveur OAuth).

## Garde-fous (chaque appel)

- **Scope** vérifié dans le handler (défense en profondeur ; la passerelle
  filtre aussi `tools/list` et refuse `tools/call` sans scope).
- **Rate-limit** par sujet+outil (défaut 60/min, configurable, `false` pour
  couper ; la passerelle a en plus son limiteur global).
- **Journal** sans arguments, requête, contenu ni secret : outil, service,
  sujet, résultat, code d'erreur, durée. Injecter `{ journal }` (fonction ou
  `{ record }`, compatible `Journal` de la passerelle).
- **HTTP borné** : HTTPS obligatoire (http = localhost tests seulement),
  identifiants/paramètres secrets dans l'URL refusés, timeout 15 s, réponse
  ≤ 1 Mio, redirection hors origine refusée, cache TTL.
- **Hub** : lecture `.md` uniquement, anti-traversée de chemin, ≤ 64 Kio.
- Erreurs typées : `AUTH_REQUIRED`, `FORBIDDEN_SCOPE`, `RATE_LIMITED`,
  `NOT_FOUND`, `INVALID_ARGUMENT`, `SOURCE_UNAVAILABLE`, `TIMEOUT`,
  `RESPONSE_TOO_LARGE`, `UPSTREAM_ERROR`.
- Annotations MCP : `readOnlyHint: true`, `destructiveHint: false` ;
  `metadata: { service, risk: "read", untrustedContent }`.

## Branchement

```js
import { createGateway } from "../gateway/src/index.js"; // ou passerelle déployée
import { registerServiceTools } from "./src/index.js";

// Registre passerelle/protocole existant :
await registerServiceTools(registry, { journal });

// Ou liste d'outils pour createGatewayServer({ tools }) :
import { createServiceTools } from "./src/index.js";
const tools = await createServiceTools({ journal });
```

Options : `hubDir` (ou `false`), `releasesRepo`, `chatBaseUrl`,
`wikiBaseUrl` (chacun `false` pour désactiver le service),
`chatAuthenticatedFetch`, `journal`, `rateLimit`, `timeoutMs`, `fetchImpl`
(tests).

## Preuves

```bash
node --test            # 12 tests (fakes + intégration passerelle/protocole)
node scripts/live-probe.mjs   # vraies sources publiques, résumés seulement
```

État honnête : voir `RAPPORT-2026-12-20.md` (résultats réels, limites :
hub privé non lu en ligne, conversations non prouvées sur compte réel,
quota anonyme GitHub, sommeil Render).
