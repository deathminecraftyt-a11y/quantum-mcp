// CLI Quantum derrière le MCP (méthode inspirée de CLI-Anything, Apache-2.0,
// réimplémentée en propre : aucun code tiers copié, aucun shell).
//
// Principe : chaque outil MCP existant devient une commande CLI structurée
// « quantum <projet> <commande> » (ex. quantum wiki search). cli.catalog
// liste les commandes autorisées par les scopes accordés ; cli.run dispatche
// UNE commande de l'allowlist (le registre TOOLS) vers son handler MCP
// existant, après re-contrôle du scope de l'outil cible et validation de ses
// arguments contre son inputSchema. Aucune commande libre, aucun subprocess,
// aucune installation : ce n'est pas un shell déguisé. Les approbations des
// outils d'écriture (approved=true, approval_hash, approbation appareil
// Search) restent exigées par leurs handlers, inchangées.

// YourCut communauté : PRÉPARÉ seulement, backend non prouvé — ces
// commandes community ne sont pas parseables (outil inconnu). Les
// commandes d'édition « quantum yourcut <commande> », elles, sont dans
// l'allowlist ci-dessous (phase B, activée par défaut (kill-switch serveur =0) : app.js
// et cli.catalog/cli.run les masquent kill-switch =0).
export const YOURCUT_CLI_PREPARED = {
  project: "yourcut",
  deployed: false,
  commands_prepared: [
    "quantum yourcut community catalog",
    "quantum yourcut community read",
    "quantum yourcut community publish",
    "quantum yourcut community install",
    "quantum yourcut community remove",
    "quantum yourcut community withdraw",
  ],
  note: "Communauté YourCut non branchée : cli.run refuse quantum yourcut community … (outil inconnu). Édition : quantum yourcut <commande> via l'allowlist, kill-switch serveur =0 coupe la surface.",
};

export const CLI_PROJECTS = {
  chat: "Quantum AI / Quantum Chat",
  wiki: "Wiki-AI + 16 spaces",
  search: "Quantum Search",
  hub: "Hub skills Quantum",
  releases: "Releases Quantum",
  ecosystem: "Écosystème Quantum",
  cli: "CLI Quantum (méta)",
  yourcut: "YourCut AI by Quantum (montage, appareil lié)",
  control: "Quantum Control (projets, revues, avancement IA)",
};

/**
 * Nom de commande CLI d'un outil MCP :
 * wiki.space_read -> "quantum wiki space-read" ;
 * ajouts communautaires : wiki.community_publish ->
 * "quantum wiki community publish" (sous-commande community).
 */
export function cliCommandName(toolName) {
  const dot = String(toolName ?? "").indexOf(".");
  if (dot < 1) return null;
  const project = toolName.slice(0, dot);
  const restRaw = toolName.slice(dot + 1);
  if (!CLI_PROJECTS[project]) return null;
  const community = /^community_(catalog|read|publish|install|remove|withdraw)$/.exec(restRaw);
  if (community) return `quantum ${project} community ${community[1]}`;
  const rest = restRaw.replace(/_/g, "-");
  if (!/^[a-z][a-z0-9-]*$/.test(rest)) return null;
  return `quantum ${project} ${rest}`;
}

/**
 * Parse strict d'une commande CLI : exactement "quantum <projet> <commande>"
 * (tokens [a-z0-9-], aucun métacaractère shell, aucun argument dans la
 * chaîne : les arguments voyagent en JSON structuré, jamais en texte shell).
 * Rend le nom d'outil MCP cible ou null.
 */
export function parseCliCommand(command) {
  if (typeof command !== "string" || command.length > 80) return null;
  // Aligné sur le pattern inputSchema de cli.run : aucun espace de bord.
  const trimmed = command;
  // Sous-commande communautaire : quantum <projet> community <action>.
  const c = /^quantum ([a-z]+) community (catalog|read|publish|install|remove|withdraw)$/
    .exec(trimmed);
  if (c) {
    if (!CLI_PROJECTS[c[1]]) return null;
    return `${c[1]}.community_${c[2]}`;
  }
  const m = /^quantum ([a-z]+) ([a-z][a-z0-9-]*)$/.exec(trimmed);
  // « quantum <projet> community » sans action : invalide (sous-commande
  // incomplète), pas un outil wiki.community inconnu.
  if (!m || !CLI_PROJECTS[m[1]] || m[2] === "community") return null;
  return `${m[1]}.${m[2].replace(/-/g, "_")}`;
}

/**
 * Catalogue CLI : une entrée par outil MCP dont le scope est accordé
 * (filtrage par hasScope fourni par tools.js), groupable par projet.
 * Lecture seule, aucun effet de bord.
 */
export function buildCliCatalog(tools, grantedScopes, hasScope, project = null) {
  const commands = [];
  const seen = new Set();
  let excludedNonDispatchable = 0;
  let skippedInvalid = 0;
  for (const tool of tools) {
    const prefix = tool.name.slice(0, tool.name.indexOf("."));
    if (project && prefix !== project) continue;
    if (!hasScope(grantedScopes ?? [], tool.scope)) continue;
    // Compte honnête (audit 2026-12-23, agent 12) : cli.catalog/cli.run
    // ne sont PAS dispatchables via cli.run (récursion interdite) ; les
    // annoncer gonflait le total (199 annoncées, 197 réelles).
    if (prefix === "cli") { excludedNonDispatchable++; continue; }
    const command = cliCommandName(tool.name);
    if (!command || seen.has(command)) { skippedInvalid++; continue; }
    seen.add(command);
    commands.push({
      command,
      tool: tool.name,
      dispatchable: true,
      project: prefix,
      project_label: CLI_PROJECTS[prefix] ?? prefix,
      title: tool.title ?? tool.name,
      scope: tool.scope,
      read_only: tool.annotations?.readOnlyHint === true,
      arguments: Object.keys(tool.inputSchema?.properties ?? {}),
      required: tool.inputSchema?.required ?? [],
    });
  }
  commands.sort((a, b) => a.command.localeCompare(b.command, "fr"));
  const projects = [...new Set(commands.map((c) => c.project))].map((p) => ({
    project: p,
    label: CLI_PROJECTS[p] ?? p,
    commands: commands.filter((c) => c.project === p).length,
  }));
  return {
    cli: "quantum",
    format: "quantum <projet> <commande> (ajouts communautaires : quantum <projet> community <catalog|read|publish|install|remove|withdraw>) + arguments JSON structurés (cli.run)",
    shell: false,
    note: "CLI structurée derrière le MCP : aucune commande libre, aucun subprocess, aucune installation. total = commandes réellement dispatchables via cli.run (cli.catalog/cli.run exclus : récursion interdite, à appeler directement). cli.run re-contrôle le scope de l'outil cible et ses approbations ; un outil absent du catalogue n'est pas autorisé par les scopes accordés.",
    total: commands.length,
    total_dispatchable: commands.length,
    excluded_non_dispatchable: excludedNonDispatchable,
    skipped_invalid: skippedInvalid,
    projects,
    commands,
  };
}

/**
 * Résolution + garde-fous de cli.run, avant dispatch par tools.js :
 * commande parseable, outil réel de l'allowlist, pas de récursion cli.*,
 * scope de la cible accordé, arguments valides contre l'inputSchema cible.
 * Rend { tool } ou lève une erreur typée sûre (code + message).
 */
export function resolveCliRun(command, args, { tools, grantedScopes, hasScope, validateToolArguments }) {
  const fail = (code, message) => {
    const err = new Error(message);
    err.code = code; err.safe = true; err.retryable = false;
    throw err;
  };
  const toolName = parseCliCommand(command);
  if (!toolName) fail("cli_command_invalid", "Commande CLI invalide : format exact « quantum <projet> <commande> » (voir cli.catalog), arguments en JSON séparé, jamais de texte shell.");
  if (toolName.startsWith("cli.")) fail("cli_recursion_forbidden", "cli.run ne peut pas appeler un outil cli.* (récursion interdite) : appelle cli.catalog directement.");
  const tool = tools.find((t) => t.name === toolName);
  if (!tool) fail("cli_command_unknown", `Commande CLI inconnue : ${command}. Voir cli.catalog pour les commandes réelles.`);
  if (!hasScope(grantedScopes ?? [], tool.scope)) {
    fail("insufficient_scope", `Scope ${tool.scope} non accordé pour ${tool.name} : la CLI ne contourne pas les autorisations MCP. Reconnecter en autorisant ce service.`);
  }
  // Arguments non-objets refusés typés, jamais coercés en {} (un outil
  // sans argument requis mais à effet s'exécuterait sinon en silence).
  if (args !== undefined && (!args || typeof args !== "object" || Array.isArray(args)))
    fail("cli_arguments_invalid", `Arguments invalides pour ${tool.name} : objet JSON requis (arguments), jamais une chaîne/tableau.`);
  const cleanArgs = args ?? {};
  const argsError = validateToolArguments(tool, cleanArgs);
  if (argsError) fail("cli_arguments_invalid", `Arguments invalides pour ${tool.name} : ${argsError}`);
  return { tool, args: cleanArgs };
}
