// Pages publiques grand public du MCP Quantum (zéro JavaScript).
//
// Directive Nlox (2026-12-20) : au grand public, l'utilisateur met juste
// l'URL du MCP dans son IA, ça redirige sur UNE page d'auth qui connecte
// tout (Quantum AI + Wiki-AI + Quantum Search), plus la page de
// création/connexion de compte. Pas plusieurs liens, pas de client ID,
// pas de clé à copier.
//
// Le flux réel : l'app IA découvre OAuth depuis /mcp (protected-resource
// + authorization-server), s'enregistre toute seule (DCR ou document de
// métadonnées client CIMD), puis /authorize redirige vers la page de
// consentement Quantum Chat (connexion/création de compte si besoin,
// « Tout accepter »). Ces pages-ci sont l'accueil humain et l'erreur
// lisible ; elles ne demandent jamais de mot de passe sur ce domaine.

export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export function publicPageHeaders(base) {
  return {
    "content-type": "text/html; charset=utf-8",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-frame-options": "DENY",
    "cross-origin-opener-policy": "same-origin",
    "cache-control": "no-store",
    // Aucun script, aucune ressource externe : style inline uniquement.
    "content-security-policy":
      "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; " +
      "form-action 'none'; frame-ancestors 'none'",
    ...(base?.startsWith("https://")
      ? { "strict-transport-security": "max-age=31536000; includeSubDomains" } : {}),
  };
}

// Bleu royal Quantum (#1D4ED8 / #3B82F6), verre dépoli, mobile d'abord :
// cibles tactiles >= 52px, aucun débordement à 320px, animations douces
// désactivées si l'utilisateur préfère réduire les mouvements.
const STYLE = `
:root{color-scheme:dark;--royal:#1d4ed8;--royal-2:#3b82f6;--ink:#e8eefc;
--muted:#a9b8d8;--line:rgba(147,197,253,.35)}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;min-height:100dvh;color:var(--ink);line-height:1.55;
font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
background:
radial-gradient(720px 420px at 85% -10%,rgba(59,130,246,.35),transparent 60%),
radial-gradient(640px 460px at -10% 110%,rgba(29,78,216,.30),transparent 60%),
#0b1220}
main{max-width:640px;margin:0 auto;padding:40px 20px 56px}
.logo{display:flex;align-items:center;gap:12px;margin:0 0 6px}
.mark{flex:0 0 auto;width:44px;height:44px;border-radius:13px;display:grid;
place-items:center;font-size:1.35rem;font-weight:800;color:#fff;
background:linear-gradient(145deg,var(--royal-2),var(--royal));
box-shadow:0 8px 24px rgba(29,78,216,.45)}
h1{font-size:1.9rem;line-height:1.15;margin:0}
h1 .q{color:var(--royal-2)}
.sub{color:var(--muted);margin:10px 0 26px;font-size:1.05rem}
.card{background:rgba(59,130,246,.08);border:1px solid var(--line);
border-radius:18px;padding:22px;margin:0 0 18px;
backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px)}
.card p{margin:0 0 14px}
.url{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:1rem;
overflow-wrap:anywhere;user-select:all;-webkit-user-select:all;
background:#0f1a30;border:1px dashed rgba(147,197,253,.55);
border-radius:12px;padding:15px 16px;color:#bfdbfe;margin:0 0 6px}
.hint{color:var(--muted);font-size:.9rem;margin:0 0 16px}
ol.steps{list-style:none;counter-reset:step;padding:0;margin:0}
ol.steps li{counter-increment:step;position:relative;
padding:6px 0 6px 46px;margin:8px 0;min-height:36px}
ol.steps li::before{content:counter(step);position:absolute;left:0;top:2px;
width:32px;height:32px;border-radius:50%;display:grid;place-items:center;
font-weight:700;color:#fff;background:linear-gradient(145deg,var(--royal-2),var(--royal))}
ul.services{list-style:none;padding:0;margin:0}
ul.services li{padding:10px 0;border-top:1px solid rgba(147,197,253,.18)}
ul.services li:first-child{border-top:0;padding-top:2px}
ul.services li:last-child{padding-bottom:2px}
.btn{display:flex;align-items:center;justify-content:center;text-align:center;
text-decoration:none;font-weight:650;border-radius:14px;
padding:15px 18px;margin:12px 0;min-height:54px;font-size:1.02rem;
transition:transform .15s ease,background .15s ease}
.btn:active{transform:scale(.985)}
.btn-main{background:linear-gradient(145deg,var(--royal-2),var(--royal));color:#fff;
box-shadow:0 10px 26px rgba(29,78,216,.40)}
.btn-alt{background:rgba(59,130,246,.10);color:#93c5fd;border:1px solid var(--line)}
.btn:focus-visible{outline:3px solid #93c5fd;outline-offset:3px}
.note{color:var(--muted);font-size:.95rem;margin:20px 2px 0}
.err{background:rgba(220,38,38,.12);border:1px solid rgba(248,113,113,.5);
border-radius:14px;padding:15px 16px;color:#fecaca;margin:0 0 18px}
@media (max-width:380px){main{padding:28px 16px 44px}h1{font-size:1.65rem}
.card{padding:18px}}
`;

function page({ title, body }) {
  return `<!doctype html>
<html lang="fr">
<head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#0b1220">
<title>${escapeHtml(title)}</title><style>${STYLE}</style></head>
<body><main>${body}</main></body></html>`;
}

const header = `
<div class="logo"><div class="mark" aria-hidden="true">Q</div>
<h1><span class="q">Quantum</span> MCP</h1></div>`;

/** Accueil humain : une seule URL à copier, trois étapes, compte Quantum. */
export function renderLandingPage({ base, chatBase }) {
  const mcpUrl = `${base}/mcp`;
  return page({
    title: "Quantum MCP — connecte ton IA à tout Quantum",
    body: `
${header}
<p class="sub">Une seule URL pour connecter ton IA à tout l'écosystème
Quantum. Pas de clé, pas de client ID, pas d'autre lien.</p>
<div class="card">
<p><strong>Copie cette URL dans ton IA</strong> (ajout de connecteur MCP) :</p>
<p class="url">${escapeHtml(mcpUrl)}</p>
<p class="hint">Appuie longuement sur l'URL pour la copier.</p>
<ol class="steps">
<li>Colle l'URL ci-dessus dans ton application IA.</li>
<li>La page Quantum s'ouvre toute seule : connecte-toi ou crée ton
compte Quantum.</li>
<li>Appuie sur <strong>« Tout accepter »</strong> : ton IA est connectée
à tout Quantum.</li>
</ol>
</div>
<div class="card">
<p><strong>Un seul compte connecte tout :</strong></p>
<ul class="services">
<li><strong>Quantum AI</strong> — conversations, modèles, image et vidéo</li>
<li><strong>Wiki-AI</strong> — les spaces (EduKids, Wiki…) et la publication</li>
<li><strong>Quantum Search</strong> — navigation avec ton compte, en direct</li>
</ul>
</div>
<a class="btn btn-main" href="${escapeHtml(chatBase)}/login">Se connecter à mon compte Quantum</a>
<a class="btn btn-alt" href="${escapeHtml(chatBase)}/register">Créer un compte Quantum</a>
<p class="note">Si ton application te demande un « client ID », laisse le
champ vide : l'enregistrement est automatique. Ton mot de passe n'est
demandé que sur la page Quantum, jamais ici.</p>`,
  });
}

/** Erreur lisible par un humain (jamais du JSON brut) : /authorize, 404… */
export function renderAuthorizeErrorPage({ base, chatBase, message, title }) {
  return page({
    title: title ?? "Quantum MCP — connexion à recommencer",
    body: `
${header}
<p class="sub">La connexion n'a pas pu démarrer.</p>
<p class="err">${escapeHtml(message)}</p>
<div class="card">
<p>Le plus simple : supprime le connecteur dans ton application IA, puis
rajoute uniquement cette URL — l'enregistrement et la page d'autorisation
se font tout seuls, sans client ID ni clé :</p>
<p class="url">${escapeHtml(base)}/mcp</p>
<p class="hint">Appuie longuement sur l'URL pour la copier.</p>
</div>
<a class="btn btn-main" href="${escapeHtml(base)}/">Voir les étapes de connexion</a>
<a class="btn btn-alt" href="${escapeHtml(chatBase)}/login">Se connecter à mon compte Quantum</a>
<a class="btn btn-alt" href="${escapeHtml(chatBase)}/register">Créer un compte Quantum</a>`,
  });
}
