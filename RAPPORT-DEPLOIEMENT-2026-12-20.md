# Quantum MCP déployé — 2026-12-20
URL unique: https://quantum-mcp-nlox.vercel.app/mcp
Repo: https://github.com/deathminecraftyt-a11y/quantum-mcp (public, open source)
Hébergement: Vercel projet quantum-mcp (team nlox), root server/, protection SSO désactivée, secret serveur en env sensitive (jamais affiché).
OAuth: compte Quantum réel (login forwardé quantum-chat, 2FA), Tout accepter/Tout refuser/Choisir, DCR sans client ID, PKCE S256, scopes lecture hub/releases/chat.
Outils: hub.skills_search (688 skills index), releases.latest (GitHub public), chat.status, chat.models.
Preuves: tests serveur 12/12; live well-known 200, authorization-server 200, /mcp sans token 401+WWW-Authenticate, DCR client_id émis; MCP Inspector live: auth_required reconnu; Inspector local flux complet mock login Tout accepter -> token -> tools/list 4 outils -> hub.skills_search design résultats.
Limites: login réel Nlox non testé (mot de passe/2FA à lui), révocation stateless (access 15min, rotation secret révoque tout), chat lecture = statut/modèles pas conversations, plan Vercel gratuit non prouvé par API (aucun achat).
