// Page Quantum Control (/control) : style glace Quantum, défaut
// « Blanc neige » neutre (choix de Mahmoudi 2026-12-28 : pas de violet,
// pas de style IA générique). Couleur du glace et fond photo/vidéo
// changeables dans Paramètres → Apparence, sauvegardés sur l'appareil
// (localStorage pour le choix, IndexedDB pour le fichier : rien n'est
// envoyé sur un serveur). La page publique ne montre que le catalogue,
// GitHub public et la santé des sites ; avancement des IA et revues
// restent privés derrière les outils control.* du MCP.
import { escapeHtml } from "./public-page.js";

export const CONTROL_THEMES = [
  { id: "blanc-neige", name: "Blanc neige", note: "Défaut : glace blanche neige, neutre et lumineuse" },
  { id: "bleu-royal", name: "Bleu royal Quantum", note: "Le bleu royal Quantum #1D4ED8" },
  { id: "gris-perle", name: "Gris perle", note: "Glace grise douce et neutre" },
  { id: "menthe-glace", name: "Menthe glace", note: "Glace vert menthe très pâle" },
  { id: "sable-doux", name: "Sable doux", note: "Glace beige sable calme" },
  { id: "noir-glace", name: "Noir glace", note: "Glace sombre, texte clair" },
];
export const CONTROL_DEFAULT_THEME = "blanc-neige";

const STYLE = `
:root{color-scheme:light;--accent:#475569;--accent-2:#64748b;--orb:#cbd5e1;--orb-o:.35;
--bg:linear-gradient(135deg,#ffffff 0%,#f4f6f9 52%,#eef1f5 100%);
--text:#0f172a;--text-2:#334155;--muted:#5b6b82;
--glass:rgba(255,255,255,.58);--glass-2:rgba(255,255,255,.74);--btn:rgba(255,255,255,.5);
--line:rgba(255,255,255,.8);--line-2:rgba(71,85,105,.16);
--shadow:0 10px 36px rgba(15,23,42,.10),inset 0 1px 0 rgba(255,255,255,.75);
--ok:#15803d;--bad:#b91c1c;--veil:rgba(255,255,255,.45)}
html[data-theme="bleu-royal"]{--accent:#1d4ed8;--accent-2:#3b82f6;--orb:#3b82f6;--orb-o:.22;
--bg:linear-gradient(135deg,#f1f5fc 0%,#e8effc 52%,#f4f7fc 100%);--line-2:rgba(29,78,216,.16)}
html[data-theme="gris-perle"]{--accent:#52525b;--accent-2:#71717a;--orb:#a1a1aa;--orb-o:.3;
--bg:linear-gradient(135deg,#fafafa 0%,#f0f0f2 52%,#e9e9ed 100%)}
html[data-theme="menthe-glace"]{--accent:#0f766e;--accent-2:#14b8a6;--orb:#5eead4;--orb-o:.28;
--bg:linear-gradient(135deg,#f2fbf8 0%,#e6f5ef 52%,#eef8f4 100%);--line-2:rgba(15,118,110,.16)}
html[data-theme="sable-doux"]{--accent:#92600a;--accent-2:#b45309;--orb:#fcd9a8;--orb-o:.4;
--bg:linear-gradient(135deg,#fffaf2 0%,#f7efe2 52%,#faf4ea 100%);--line-2:rgba(146,96,10,.16)}
html[data-theme="noir-glace"],html[data-mode="sombre"]{color-scheme:dark;
--text:#f8fafc;--text-2:#cbd5e1;--muted:#9fb0c7;
--glass:rgba(15,23,42,.52);--glass-2:rgba(15,23,42,.72);--btn:rgba(30,41,59,.45);
--line:rgba(203,213,225,.2);--line-2:rgba(203,213,225,.18);
--shadow:0 12px 40px rgba(0,0,0,.45),inset 0 1px 0 rgba(226,232,240,.14);
--ok:#4ade80;--bad:#f87171;--veil:rgba(2,6,16,.5)}
html[data-theme="noir-glace"]{--accent:#cbd5e1;--accent-2:#94a3b8;--orb:#475569;--orb-o:.4;
--bg:linear-gradient(135deg,#060a14 0%,#0b1222 52%,#080e1c 100%)}
html[data-mode="sombre"]:not([data-theme="noir-glace"]){--bg:linear-gradient(135deg,#070b14 0%,#0d1424 52%,#090f1c 100%)}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;min-height:100dvh;color:var(--text);line-height:1.55;overflow-x:hidden;
font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--bg)}
#bg-stage{position:fixed;inset:0;z-index:0;pointer-events:none;overflow:hidden}
#bg-media{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:none}
#bg-veil{position:absolute;inset:0;background:var(--veil);display:none}
.orb{position:absolute;border-radius:9999px;background:var(--orb);opacity:var(--orb-o);
filter:blur(72px);will-change:transform}
.orb-1{width:52vw;height:52vw;top:-16%;left:-10%;animation:drift 20s ease-in-out infinite alternate}
.orb-2{width:44vw;height:44vw;top:12%;right:-12%;animation:drift 26s ease-in-out infinite alternate-reverse}
.orb-3{width:42vw;height:42vw;bottom:-18%;left:20%;animation:drift 30s ease-in-out infinite alternate}
.ribbon{position:absolute;inset:-30%;background:conic-gradient(from 120deg at 50% 50%,transparent 0deg,rgba(148,163,184,.12) 80deg,transparent 160deg,rgba(148,163,184,.09) 250deg,transparent 360deg);animation:spin 36s linear infinite}
@keyframes drift{from{transform:translate3d(0,0,0) scale(1)}to{transform:translate3d(10vw,8vh,0) scale(1.14)}}
@keyframes spin{from{transform:rotate(0)}to{transform:rotate(360deg)}}
html[data-anim="off"] .orb,html[data-anim="off"] .ribbon{animation:none}
@media (prefers-reduced-motion:reduce){.orb,.ribbon{animation:none!important}html{scroll-behavior:auto}}
.wrap{position:relative;z-index:1;max-width:1120px;margin:0 auto;padding:20px 16px 64px}
header.top{position:sticky;top:12px;z-index:5;display:flex;flex-wrap:wrap;gap:10px;align-items:center;
justify-content:space-between;padding:12px 16px;border-radius:20px;background:var(--glass);
backdrop-filter:blur(18px) saturate(160%);-webkit-backdrop-filter:blur(18px) saturate(160%);
border:1px solid var(--line);box-shadow:var(--shadow)}
.logo{display:flex;align-items:center;gap:11px;min-width:0}
.mark{flex:0 0 auto;width:42px;height:42px;border-radius:13px;display:grid;place-items:center;
font-weight:800;font-size:1.25rem;color:var(--text);background:var(--glass-2);
border:1px solid var(--line);box-shadow:var(--shadow)}
h1{font-size:1.35rem;margin:0;line-height:1.15}
.sub{color:var(--muted);margin:2px 0 0;font-size:.92rem}
nav{display:flex;flex-wrap:wrap;gap:8px}
nav a{color:var(--text);text-decoration:none;font-weight:600;font-size:.95rem;
padding:10px 14px;border-radius:999px;background:var(--btn);border:1px solid var(--line-2);
backdrop-filter:blur(12px) saturate(150%);-webkit-backdrop-filter:blur(12px) saturate(150%)}
nav a:focus-visible,button:focus-visible,input:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
section{margin-top:30px;scroll-margin-top:96px}
h2{font-size:1.5rem;margin:0 0 6px}
.lead{color:var(--text-2);margin:0 0 16px;max-width:72ch}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(320px,100%),1fr));gap:14px}
.card{border-radius:20px;padding:18px;background:var(--glass);border:1px solid var(--line);
backdrop-filter:blur(16px) saturate(155%);-webkit-backdrop-filter:blur(16px) saturate(155%);
box-shadow:var(--shadow);overflow-wrap:anywhere}
.card h3{margin:0 0 4px;font-size:1.12rem}
.kind{color:var(--muted);font-size:.9rem;margin:0 0 12px}
.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0}
.pill{display:inline-flex;align-items:center;gap:6px;padding:4px 11px;border-radius:999px;
font-size:.85rem;font-weight:650;background:var(--btn);border:1px solid var(--line-2)}
.dot{width:9px;height:9px;border-radius:50%;background:var(--muted);flex:0 0 auto}
.dot.ok{background:var(--ok)}.dot.bad{background:var(--bad)}
.small{font-size:.88rem;color:var(--text-2)}
.muted{color:var(--muted);font-size:.88rem}
a{color:var(--accent);font-weight:600}
html[data-theme="noir-glace"] a{color:#e2e8f0}
ul.clean{list-style:none;margin:10px 0 0;padding:0}
ul.clean li{padding:8px 0;border-top:1px solid var(--line-2)}
ul.clean li:first-child{border-top:0}
.locked{border-style:dashed}
.btn{font:inherit;font-weight:650;color:var(--text);cursor:pointer;border-radius:14px;
padding:12px 16px;min-height:48px;background:var(--btn);border:1px solid var(--line-2);
backdrop-filter:blur(12px) saturate(150%);-webkit-backdrop-filter:blur(12px) saturate(150%)}
.btn[aria-pressed="true"]{background:var(--glass-2);border-color:var(--accent);
box-shadow:inset 0 0 0 1px var(--accent)}
.swatches{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(200px,100%),1fr));gap:10px}
.swatch{display:flex;gap:11px;align-items:center;text-align:left;width:100%}
.chip{flex:0 0 auto;width:34px;height:34px;border-radius:11px;border:1px solid var(--line-2)}
input[type="file"]{font:inherit;color:var(--text);max-width:100%}
input[type="range"]{width:min(320px,100%)}
#bg-status{min-height:1.4em}
footer{margin-top:36px;color:var(--muted);font-size:.9rem}
@media (max-width:480px){.wrap{padding:12px 10px 48px}h1{font-size:1.15rem}
header.top{top:8px;padding:10px 12px}nav a{padding:9px 11px;font-size:.9rem}}
`;

const SCRIPT = `
(function(){
"use strict";
var KEY="quantum-control-appearance-v1";
var state={theme:"blanc-neige",mode:"clair",veil:45,anim:"on"};
try{var saved=JSON.parse(localStorage.getItem(KEY)||"null");if(saved)for(var k in state)if(saved[k]!==undefined)state[k]=saved[k];}catch(e){}
var root=document.documentElement;
function save(){try{localStorage.setItem(KEY,JSON.stringify(state));}catch(e){}}
function apply(){
  root.dataset.theme=state.theme;root.dataset.mode=state.mode;root.dataset.anim=state.anim;
  root.style.setProperty("--veil",state.mode==="sombre"||state.theme==="noir-glace"
    ?"rgba(2,6,16,"+(state.veil/100)+")":"rgba(255,255,255,"+(state.veil/100)+")");
  document.querySelectorAll("[data-set-theme]").forEach(function(b){
    b.setAttribute("aria-pressed",b.dataset.setTheme===state.theme?"true":"false");});
  document.querySelectorAll("[data-set-mode]").forEach(function(b){
    b.setAttribute("aria-pressed",b.dataset.setMode===state.mode?"true":"false");});
  var animBtn=document.getElementById("anim-toggle");
  if(animBtn){animBtn.setAttribute("aria-pressed",state.anim==="on"?"true":"false");
    animBtn.textContent=state.anim==="on"?"Animation du fond : activée":"Animation du fond : coupée";}
  var veil=document.getElementById("veil-range");if(veil)veil.value=state.veil;
}
document.querySelectorAll("[data-set-theme]").forEach(function(b){
  b.addEventListener("click",function(){state.theme=b.dataset.setTheme;save();apply();});});
document.querySelectorAll("[data-set-mode]").forEach(function(b){
  b.addEventListener("click",function(){state.mode=b.dataset.setMode;save();apply();});});
var animBtn=document.getElementById("anim-toggle");
if(animBtn)animBtn.addEventListener("click",function(){
  state.anim=state.anim==="on"?"off":"on";save();apply();syncVideo();});
var veilRange=document.getElementById("veil-range");
if(veilRange)veilRange.addEventListener("input",function(){
  state.veil=Number(veilRange.value);save();apply();});
apply();
// Fond photo/vidéo : fichier local seulement, IndexedDB, jamais envoyé.
var status=document.getElementById("bg-status");
var media=document.getElementById("bg-media");
var veilEl=document.getElementById("bg-veil");
var currentUrl=null;
function say(t){if(status)status.textContent=t;}
function reduced(){return window.matchMedia("(prefers-reduced-motion: reduce)").matches;}
function syncVideo(){
  if(media&&media.tagName==="VIDEO"){
    if(reduced()||state.anim==="off")media.pause();
    else media.play().catch(function(){});
  }
}
function showBlob(blob,name,persisted){
  if(currentUrl)URL.revokeObjectURL(currentUrl);
  currentUrl=URL.createObjectURL(blob);
  var isVideo=(blob.type||"").indexOf("video/")===0;
  var el=document.createElement(isVideo?"video":"img");
  el.id="bg-media";el.setAttribute("aria-hidden","true");
  if(isVideo){el.muted=true;el.loop=true;el.playsInline=true;el.autoplay=true;}
  else el.alt="";
  el.src=currentUrl;el.style.display="block";
  media.replaceWith(el);media=el;
  veilEl.style.display="block";
  say("Fond personnalisé : "+name+(persisted
    ?" — sauvegardé sur cet appareil, restauré au rechargement."
    :" — affiché pour cette visite seulement (sauvegarde locale impossible)."));
  syncVideo();
}
function clearBg(message){
  if(currentUrl)URL.revokeObjectURL(currentUrl);currentUrl=null;
  var el=document.createElement("img");el.id="bg-media";el.alt="";el.setAttribute("aria-hidden","true");
  media.replaceWith(el);media=el;veilEl.style.display="none";say(message);
}
function idb(){
  return new Promise(function(resolve,reject){
    var req=indexedDB.open("quantum-control",1);
    req.onupgradeneeded=function(){req.result.createObjectStore("bg");};
    req.onsuccess=function(){resolve(req.result);};
    req.onerror=function(){reject(req.error);};
  });
}
function idbPut(value){
  return idb().then(function(db){return new Promise(function(resolve,reject){
    var tx=db.transaction("bg","readwrite");
    tx.objectStore("bg").put(value,"custom");
    tx.oncomplete=function(){resolve();};
    tx.onerror=function(){reject(tx.error);};
  });});
}
function idbGet(){
  return idb().then(function(db){return new Promise(function(resolve,reject){
    var req=db.transaction("bg").objectStore("bg").get("custom");
    req.onsuccess=function(){resolve(req.result||null);};
    req.onerror=function(){reject(req.error);};
  });});
}
function idbDelete(){
  return idb().then(function(db){return new Promise(function(resolve,reject){
    var tx=db.transaction("bg","readwrite");
    tx.objectStore("bg").delete("custom");
    tx.oncomplete=function(){resolve();};
    tx.onerror=function(){reject(tx.error);};
  });});
}
idbGet().then(function(saved){
  if(saved&&saved.blob)showBlob(saved.blob,saved.name||"fond",true);
}).catch(function(){});
var fileInput=document.getElementById("bg-file");
if(fileInput)fileInput.addEventListener("change",function(){
  var file=fileInput.files&&fileInput.files[0];if(!file)return;
  var okType=/^(image|video)\\//.test(file.type||"");
  if(!okType){say("Choisis une photo ou une vidéo (image/* ou video/*).");return;}
  if(file.size>100*1024*1024){
    say("Fichier trop gros ("+Math.round(file.size/1048576)+" Mo) : limite 100 Mo pour le fond local. Rien n'a été sauvegardé.");
    return;
  }
  idbPut({blob:file,name:file.name,type:file.type}).then(function(){
    showBlob(file,file.name,true);
  }).catch(function(){
    showBlob(file,file.name,false);
  });
});
var removeBtn=document.getElementById("bg-remove");
if(removeBtn)removeBtn.addEventListener("click",function(){
  idbDelete().catch(function(){}).then(function(){
    clearBg("Fond personnalisé retiré. Retour au fond glace de la couleur choisie.");
    if(fileInput)fileInput.value="";
  });
});
})();
`;

const CHIP_COLORS = {
  "blanc-neige": "linear-gradient(135deg,#ffffff,#e2e8f0)",
  "bleu-royal": "linear-gradient(135deg,#dbeafe,#3b82f6)",
  "gris-perle": "linear-gradient(135deg,#f4f4f5,#a1a1aa)",
  "menthe-glace": "linear-gradient(135deg,#ecfdf5,#6ee7b7)",
  "sable-doux": "linear-gradient(135deg,#fff7ed,#fcd9a8)",
  "noir-glace": "linear-gradient(135deg,#1e293b,#020617)",
};

function fmtDate(iso) {
  if (!iso) return "date inconnue";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString("fr-BE", { timeZone: "Europe/Brussels" });
}

function siteRow(site) {
  const h = site.health;
  const dot = h ? (h.ok ? "ok" : "bad") : "";
  const label = h
    ? (h.ok ? `en ligne (${h.http_status}, ${h.latency_ms} ms)` : `pas de réponse claire (${h.http_status ?? h.error ?? "erreur"}, ${h.latency_ms} ms)`)
    : "non relu";
  return `<li><span class="dot ${dot}" aria-hidden="true"></span>
    <a href="${escapeHtml(site.url)}">${escapeHtml(site.url)}</a>
    <span class="small">— ${escapeHtml(site.role)} : ${escapeHtml(label)}</span>
    ${h?.note ? `<div class="muted">${escapeHtml(h.note)}</div>` : ""}
    <div class="muted">Source : ${escapeHtml(site.health_source)}${h ? `, vérifié ${escapeHtml(fmtDate(h.checked_at))}` : ""}</div></li>`;
}

function repoRow(repo) {
  const g = repo.github;
  if (!g) return `<li><strong>${escapeHtml(repo.owner)}/${escapeHtml(repo.name)}</strong>
    <span class="small">— ${escapeHtml(repo.role)}</span>
    <div class="muted">GitHub non relu à cet instant (aucun chiffre inventé).</div></li>`;
  return `<li><a href="${escapeHtml(g.url)}">${escapeHtml(g.full_name)}</a>
    <span class="small">— ${escapeHtml(repo.role)}</span>
    <div class="small">Dernier push : ${escapeHtml(fmtDate(g.pushed_at))} · ${escapeHtml(g.language ?? "langage non déclaré")}
    · issues + PR ouvertes : ${escapeHtml(g.open_issues_and_prs ?? "?")}${g.fork ? " · fork" : ""}</div>
    <div class="muted">Source : ${escapeHtml(repo.github_source)}</div></li>`;
}

function projectCard(p) {
  return `<article class="card"><h3>${escapeHtml(p.name)}</h3>
    <p class="kind">${escapeHtml(p.kind)}</p>
    ${p.repos.length ? `<ul class="clean">${p.repos.map(repoRow).join("")}</ul>` : ""}
    ${p.sites.length ? `<ul class="clean">${p.sites.map(siteRow).join("")}</ul>` : ""}
    <ul class="clean">${p.sources.map((s) => `<li class="small">
      <span class="pill">${escapeHtml(s.type)}</span>
      ${s.connected ? "branché" : "<strong>non branché</strong>"} — ${escapeHtml(s.note)}</li>`).join("")}
    </ul></article>`;
}

export function renderControlPage(data, { nonce = "" } = {}) {
  const agents = data.agents.map((a) => `<article class="card">
    <h3>${escapeHtml(a.name)}</h3><p class="kind">${escapeHtml(a.role)}</p>
    <p class="small">Avancement : <strong>privé</strong>. Il se lit via l'outil
    <code>control.agents_list</code> du MCP Quantum avec le scope
    <code>quantum:control:read</code>, jamais sur cette page publique.</p></article>`).join("");
  const themes = CONTROL_THEMES.map((t) => `
    <button type="button" class="btn swatch" data-set-theme="${escapeHtml(t.id)}"
      aria-pressed="${t.id === CONTROL_DEFAULT_THEME ? "true" : "false"}">
      <span class="chip" style="background:${CHIP_COLORS[t.id]}" aria-hidden="true"></span>
      <span>${escapeHtml(t.name)}<br><span class="muted">${escapeHtml(t.note)}</span></span>
    </button>`).join("");
  return `<!doctype html>
<html lang="fr" data-theme="${CONTROL_DEFAULT_THEME}" data-mode="clair" data-anim="on">
<head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#ffffff">
<title>Quantum Control — tous tes projets</title><style>${STYLE}</style></head>
<body>
<div id="bg-stage" aria-hidden="true">
  <img id="bg-media" alt="">
  <div class="orb orb-1"></div><div class="orb orb-2"></div><div class="orb orb-3"></div>
  <div class="ribbon"></div><div id="bg-veil"></div>
</div>
<div class="wrap">
<header class="top">
  <div class="logo"><div class="mark" aria-hidden="true">Q</div>
    <div><h1>Quantum Control</h1>
    <p class="sub">Tous tes projets, sites, données, revues et IA — vérifié ${escapeHtml(fmtDate(data.checked_at))}</p></div>
  </div>
  <nav aria-label="Écrans Quantum Control">
    <a href="#royalis">Vue Royalis</a><a href="#projets">Projets</a>
    <a href="#revues">Revues</a><a href="#donnees">Données</a>
    <a href="#parametres">Paramètres</a>
  </nav>
</header>

<section id="royalis"><h2>Vue Royalis</h2>
<p class="lead">Omni, Solarus, Rex et Dividestrus et Claude Code déclarent leur avancement
dans le MCP Quantum (<code>control.progress_report</code> : statut, %, blocage, preuve).
Ces rapports sont privés, par compte : reconnecte ton IA avec les scopes
<code>quantum:control:read</code> et <code>quantum:control:write</code> pour les lire et les écrire.
En local (Claude Code), ils sont actifs par défaut, sans OAuth.</p>
<div class="grid">${agents}</div></section>

<section id="projets"><h2>Projets</h2>
<p class="lead">${data.projets.length} projets regroupés. Catalogue vérifié le
${escapeHtml(fmtDate(data.catalogue_verified_at))} (API publique GitHub + tests HTTP réels),
relu en direct avec cache anti-quota. Chaque chiffre affiche sa source et sa date.</p>
<div class="grid">${data.projets.map(projectCard).join("")}</div></section>

<section id="revues"><h2>Revues</h2>
<div class="grid">
<article class="card locked"><h3>Revues privées</h3>
<p class="small">Code à relire, bugs, décisions en attente de ton feu vert et avis :
ils vivent dans <code>control.reviews_list</code> / <code>control.review_add</code>,
privés par compte, jamais affichés ici en public.</p></article>
<article class="card"><h3>GitHub public</h3>
<p class="small">Les issues + PR ouvertes de chaque repo public sont affichées
dans les cartes Projets ci-dessus, avec leur source GitHub datée.</p></article>
</div></section>

<section id="donnees"><h2>Données</h2>
<div class="grid">
<article class="card"><h3>Branchées</h3><ul class="clean">
<li class="small">GitHub public : ${data.github_total_public_repos ?? "non relu"} repos publics
(deathminecraftyt-a11y), cache 10 min.</li>
<li class="small">Santé HTTP des sites : test réel, cache 5 min, aucun polling agressif.</li>
<li class="small">Rapports des IA : via les outils control.* du MCP, privés par compte.</li>
</ul></article>
<article class="card locked"><h3>Non branchées</h3>
<p class="small">Vercel (déploiements/stats), Lovable (édition/stats), Render (logs),
Upstash (quota), YouTube (analytics) : aucune connexion ne donne encore de chiffre réel,
donc aucun chiffre n'est affiché pour elles. Elles se brancheront une par une, avec preuve.</p></article>
</div></section>

<section id="parametres"><h2>Paramètres — Apparence</h2>
<p class="lead">Style glace Quantum, défaut <strong>Blanc neige</strong>. Choisis une autre
couleur du même style glace, ou mets ta photo ou ta vidéo en fond : tout reste sur cet
appareil, rien n'est envoyé sur un serveur.</p>
<div class="card">
<h3>Couleur du style glace</h3>
<div class="swatches">${themes}</div>
<div class="row" style="margin-top:14px">
<button type="button" class="btn" data-set-mode="clair" aria-pressed="true">Mode clair</button>
<button type="button" class="btn" data-set-mode="sombre" aria-pressed="false">Mode sombre</button>
<button type="button" class="btn" id="anim-toggle" aria-pressed="true">Animation du fond : activée</button>
</div>
<p class="muted">Choix sauvegardé sur cet appareil et restauré au rechargement.</p>
</div>
<div class="card" style="margin-top:14px">
<h3>Fond photo ou vidéo</h3>
<p class="small">Ajoute une photo ou une vidéo de ton appareil en arrière-plan.
Vidéo en muet et en boucle, pause si ton appareil demande moins d'animations.
Limite : 100 Mo. Le fichier est gardé dans le navigateur de cet appareil
(IndexedDB) ; si le navigateur refuse la sauvegarde, la page le dit et le fond
ne vaut que pour la visite.</p>
<div class="row">
<input type="file" id="bg-file" accept="image/*,video/*" aria-label="Choisir une photo ou une vidéo de fond">
<button type="button" class="btn" id="bg-remove">Retirer le fond</button>
</div>
<div class="row"><label for="veil-range">Voile de lisibilité</label>
<input type="range" id="veil-range" min="0" max="85" step="5" value="45"></div>
<p id="bg-status" class="small" role="status"></p>
</div>
</section>

<footer>Quantum Control tourne sur ton MCP Quantum unique. Page publique : catalogue,
GitHub public et santé des sites seulement. Avancement des IA et revues : privés,
via les outils control.* après reconnexion avec les scopes quantum:control:read/write
(local Claude Code : actifs par défaut).</footer>
</div>
<script nonce="${escapeHtml(nonce)}">${SCRIPT}</script>
</body></html>`;
}

export function controlPageHeaders(base, nonce) {
  return {
    "content-type": "text/html; charset=utf-8",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-frame-options": "DENY",
    "cross-origin-opener-policy": "same-origin",
    "cache-control": "no-store",
    // Script inline unique protégé par nonce ; images/vidéos de fond en
    // blob: local uniquement, aucune ressource externe.
    "content-security-policy":
      `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; ` +
      "img-src blob: data:; media-src blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    ...(base?.startsWith("https://")
      ? { "strict-transport-security": "max-age=31536000; includeSubDomains" } : {}),
  };
}
