// Reading what a tree makes Claude Code run: settings files, .mcp.json, skill, agent and command
// definitions. Pure functions over a Tree (list, read). Which of them needs a cover line is
// decided by hookProblems, which hook-tree.mjs runs in every landing but the first install.
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { norm, normSegments, RUN_KEYS } from './protected.mjs';

// The sha256 of a value's UTF-8 bytes, as 64 lowercase hex digits. An env value is never printed or stored; its hash is.
export function valueSha256(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex');
}

// Every other top-level key of the settings-reference index of 2026-12-16 (global-config keys apart).
export const INERT_KEYS = [
  '$schema', 'advisorModel', 'agent', 'agentPushNotifEnabled', 'allowAllClaudeAiMcps',
  'allowClaudeInChromeWithManagedMcp', 'allowedAdminConsoleOrgUUIDs', 'allowedHttpHookUrls',
  'allowedMcpServers', 'allowedProviders', 'allowManagedHooksOnly', 'allowManagedMcpServersOnly',
  'allowManagedPermissionRulesOnly', 'allowNestedModelAccessUnderForceLogin', 'alwaysThinkingEnabled',
  'askUserQuestionTimeout',
  'attribution', 'attributionProject', 'attributionProjectPolicy', 'autoCompactEnabled',
  'autoCompactWindow', 'autoContinueAtUsageLimit', 'autoMemoryDirectory', 'autoMemoryEnabled',
  'autoMode', 'autoScrollEnabled', 'autoUpdatesChannel', 'availableModels', 'availableModelsMatch',
  'awaySummaryEnabled', 'axScreenReader',
  'bashEditDiffEnabled', 'bashOutputMaxChars', 'blockedMarketplaces', 'browserExternalPageTools',
  'channelsEnabled', 'claudeMd', 'claudeMdExcludes', 'cleanupPeriodDays', 'companyAnnouncements',
  'crossSessionInbound',
  'deniedMcpServers', 'deniedModels', 'desktopMcpServersListScope', 'desktopSessionCleanupPeriodDays',
  'dialogExpiry', 'disableAgentView', 'disableAllHooks', 'disableArtifact', 'disableAutoMode',
  'disableBrowserExternalNavigation', 'disableBundledSkills', 'disableClaudeAiConnectors',
  'disableCommandPluginSources', 'disableDeepLinkRegistration', 'disableDesktopLocalSessions',
  'disableDirectMcpSkills', 'disabledMcpjsonServers', 'disableMobileSimulatorTools',
  'disableRemoteControl', 'disableRemotePreviewScripts', 'disableSideloadFlags',
  'disableSkillShellExecution', 'disableWindowsBashCommandSplit', 'disableWorkflows',
  'editorMode', 'effortLevel', 'emojiCompletionEnabled', 'enableAllProjectMcpServers',
  'enableArtifact', 'enabledMcpjsonServers', 'enableWorkflows', 'enforceAnthropicSignIn',
  'enforceAvailableModels',
  'fallbackModel', 'fastMode', 'fastModePerSessionOptIn', 'feedbackDrafts', 'feedbackSurveyRate',
  'fileCheckpointingEnabled', 'footerLinksRegexes', 'forceLoginGatewayUrl', 'forceLoginMethod',
  'forceLoginOrgUUID', 'forceRemoteSettingsRefresh', 'gatewayInternalNetworks',
  'httpHookAllowedEnvVars', 'idleCompaction', 'includeCoAuthoredBy', 'includeGitInstructions',
  'inferenceIdpOidc', 'inputNeededNotifEnabled', 'isolatePeerMachines', 'keybindingFlavor', 'language',
  'managedSourcesBehavior', 'maxEffortLevel', 'maxProseWidth', 'minimumVersion', 'model',
  'modelOverrides', 'modelPicker', 'modelPricing', 'modelSettings', 'outputStyle',
  'parentSettingsBehavior', 'permissions', 'plansDirectory', 'pluginSuggestionMarketplaces',
  'pluginTrustMessage', 'precomputeCompactionEnabled', 'preferredNotifChannel', 'prefersReducedMotion',
  'promptCacheTtl', 'promptSuggestionEnabled', 'prUrlTemplate',
  'remote', 'remoteControlAtStartup', 'requiredMaximumVersion', 'requiredMinimumVersion',
  'respectGitignore', 'respondToBashCommands', 'showClearContextOnPlanAccept', 'showThinkingSummaries',
  'showTurnDuration', 'skillListingBudgetFraction', 'skillListingMaxDescChars', 'skillOverrides',
  'skipAutoPermissionPrompt', 'skipDangerousModePermissionPrompt', 'skipWebFetchPreflight',
  'spellcheck', 'spinnerTipsEnabled', 'spinnerTipsOverride', 'spinnerVerbs', 'sshHostAllowlist',
  'strictKnownMarketplaces', 'strictPluginOnlyCustomization', 'subagentPromptCacheTtl',
  'switchModelsOnFlag', 'syntaxHighlightingDisabled',
  'teammateMode', 'terminalProgressBarEnabled', 'terminalTitleFromRename', 'theme', 'timeFormat',
  'timeZone', 'tui', 'ultracode', 'useAutoModeDuringPlan', 'verbose', 'viewMode', 'vimInsertModeRemaps',
  'voice', 'voiceEnabled', 'wheelScrollAccelerationEnabled', 'workflowKeywordTriggerEnabled',
  'workflowSizeGuideline', 'worktree', 'wslInheritsWindowsSettings',
];

// Environment names that change how a program loads or finds things: exact names, then prefixes.
export const LOADER_ENV = [
  'PATH', 'HOME', 'SHELL', 'ENV', 'BASH_ENV', 'ZDOTDIR',
  'JAVA_TOOL_OPTIONS', '_JAVA_OPTIONS', 'JDK_JAVA_OPTIONS', 'PROMPT_COMMAND', 'SHELLOPTS', 'BASHOPTS',
  'NODE_', 'NPM_CONFIG_', 'npm_config_', 'PYTHON', 'LD_', 'DYLD_', 'PERL5', 'RUBY', 'GIT_', 'XDG_', 'BASH_FUNC_',
  'CLAUDE_ENV_FILE', 'CLAUDE_CODE_SHELL_PREFIX', 'CLAUDE_CONFIG_DIR', 'PERLLIB', 'LUA_INIT', 'LESSOPEN', 'CLASSPATH',
  'CLAUDE_CODE_SHELL', 'CLAUDE_CODE_PROCESS_WRAPPER', 'CLAUDE_CODE_GIT_BASH_PATH', 'CLAUDE_CODE_PLUGIN_DIRS',
  'CLAUDE_CODE_PLUGIN_CACHE_DIR', 'CLAUDE_CODE_PLUGIN_SEED_DIR', 'CLAUDE_CODE_AUTOMOUNT_ROOTS',
];
const LOADER_EXACT = new Set([
  'CLAUDE_ENV_FILE', 'CLAUDE_CODE_SHELL_PREFIX', 'CLAUDE_CONFIG_DIR', 'PERLLIB', 'LUA_INIT', 'LESSOPEN', 'CLASSPATH',
  'CLAUDE_CODE_SHELL', 'CLAUDE_CODE_PROCESS_WRAPPER', 'CLAUDE_CODE_GIT_BASH_PATH', 'CLAUDE_CODE_PLUGIN_DIRS',
  'CLAUDE_CODE_PLUGIN_CACHE_DIR', 'CLAUDE_CODE_PLUGIN_SEED_DIR', 'CLAUDE_CODE_AUTOMOUNT_ROOTS',
  'PATH', 'HOME', 'SHELL', 'ENV', 'BASH_ENV', 'ZDOTDIR',
  'JAVA_TOOL_OPTIONS', '_JAVA_OPTIONS', 'JDK_JAVA_OPTIONS', 'PROMPT_COMMAND', 'SHELLOPTS', 'BASHOPTS',
]);
const LOADER_PREFIXES = LOADER_ENV.filter((n) => !LOADER_EXACT.has(n)).map((n) => n.toUpperCase());

const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isLoaderName = (name) => {
  const up = norm(name).toUpperCase();
  return LOADER_EXACT.has(up) || up.includes('%') || LOADER_PREFIXES.some((p) => up.startsWith(p));
};

// YAML aliases, anchors and merge keys, found by token position in a front matter line.
// Only space and tab are YAML white space, so no \s here.
const LEAD = String.raw`^[ \t]*(?:[-?][ \t]+)*`;
const TOKEN_START = String.raw`(?:${LEAD}|:[ \t]*|[\[{,][ \t]*)`;
const TAG = String.raw`(?:![^ \t]*[ \t]+)?`;
const ALIAS_ANY = new RegExp(TOKEN_START + String.raw`\*[^ \t]`);
const ANCHOR_RE = new RegExp(TOKEN_START + TAG + String.raw`&([^ \t,\[\]{}]+)`, 'g');
const MERGE_RE = new RegExp(String.raw`(?:${LEAD}|[\[{,][ \t]*)${TAG}["']?<<["']?[ \t]*(?::|$)`);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Whether a block leaves a flow map, a flow list or a quote open at its last line. A { [ " ' counts only
// where a value starts (the start of a line, or after : - , [ {), and the lines of a block scalar are skipped.
function leavesOpen(chunk) {
  let depth = 0;
  let quote = null;
  let scalarIndent = -1;
  for (const line of chunk) {
    const indent = line.length - line.trimStart().length;
    if (quote === null && depth === 0 && scalarIndent >= 0) {
      if (line.trim() === '' || indent > scalarIndent) continue;
      scalarIndent = -1;
    }
    let valueStart = quote === null && depth === 0;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quote !== null) {
        if (ch === quote) {
          if (quote === "'" && line[i + 1] === "'") i++;
          else quote = null;
        } else if (ch === '\\' && quote === '"') i++;
        continue;
      }
      if (ch === ' ' || ch === '\t') continue;
      const atStart = valueStart;
      valueStart = ch === ':' || ch === '-' || ch === ',' || ch === '[' || ch === '{';
      if (ch === '#' && (i === 0 || line[i - 1] === ' ' || line[i - 1] === '\t')) break;
      if ((ch === '!' || ch === '&') && atStart) {
        // a tag or an anchor before the value: skip it, the value start stays
        while (i + 1 < line.length && line[i + 1] !== ' ' && line[i + 1] !== '\t') i++;
        valueStart = true;
        continue;
      }
      if (ch === ':' || ch === '-' || ch === '?') {
        // a value starts after a colon, dash or explicit-key mark only when white space or the line end follows
        valueStart = i + 1 >= line.length || line[i + 1] === ' ' || line[i + 1] === '\t';
        if (ch !== ':' && i > 0 && !/^[ \t?-]*$/.test(line.slice(0, i))) valueStart = false;
        continue;
      }
      if (ch === '[' || ch === '{') {
        if (atStart || depth > 0) depth++;
        continue;
      }
      if (ch === ']' || ch === '}') {
        if (depth > 0) depth--;
        continue;
      }
      if ((ch === '"' || ch === "'") && (atStart || depth > 0)) quote = ch;
      if (ch === ',') valueStart = true;
    }
    if (quote === null && depth === 0 && /(?:^|[\s:-])[|>][+-]?\d*[ \t]*(?:#.*)?$/.test(line)) scalarIndent = indent;
  }
  return quote !== null || depth > 0;
}

function hasAliasOrMerge(chunk, allLines) {
  if (chunk.some((l) => ALIAS_ANY.test(l) || MERGE_RE.test(l))) return true;
  return chunk.some((l) => [...l.matchAll(ANCHOR_RE)].some((m) => {
    const use = new RegExp(String.raw`\*${escapeRe(m[1])}(?:[ \t,\[\]{}]|$)`);
    return allLines.some((x) => use.test(x));
  }));
}

// Compact JSON, object keys sorted by code unit, at every depth.
export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (isObject(value)) {
    return '{' + Object.keys(value).sort(byCode).map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}

// A command that may pass without a cover line: `true` or `:` alone, or followed by a space and
// then only letters, digits, space and . / - _ : , = + @ %. echo and printf always need a cover line.
export function passesBare(text) {
  if (typeof text !== 'string') return false;
  return /^(?:true|:)(?: [A-Za-z0-9 ./_:,=+@%-]*)?$/.test(text);
}

const PLAIN_KEYS = new Set(['type', 'command', 'timeout', 'statusMessage', 'once', 'if', 'async', 'asyncRewake', 'onFailure', 'shell']);
const isPlainHandler = (h) =>
  isObject(h) && h.type === 'command' && typeof h.command === 'string' &&
  Object.keys(h).every((k) => PLAIN_KEYS.has(k)) && (h.shell === undefined || h.shell === 'bash');

// What "the command" is for a value.
function commandOf(file, value) {
  if (typeof value === 'string') return { file, text: value, bare: passesBare(value) };
  if (isPlainHandler(value)) return { file, text: value.command, bare: passesBare(value.command) };
  return { file, text: canonical(value), bare: false };
}
const whole = (file, value) => ({ file, text: canonical(value), bare: false });

// Whether an object key exactly `env` lies anywhere in a value.
function hasEnvKey(v) {
  if (Array.isArray(v)) return v.some(hasEnvKey);
  if (isObject(v)) return Object.keys(v).some((k) => k === 'env' || hasEnvKey(v[k]));
  return false;
}
// A value printed whole holds no env: an env value would be part of the printed command, so nothing is
// pushed and one line says so. Otherwise the commands are pushed.
function pushRun(r, file, value, ...commands) {
  if (hasEnvKey(value)) {
    r.problems.push(`${file} sets env inside what it runs, which cannot be read`);
    return;
  }
  r.commands.push(...commands);
}

export function kindOf(path) {
  const segs = normSegments(path);
  const last = segs[segs.length - 1];
  if (segs.length >= 2 && segs[segs.length - 2] === '.claude' && (last === 'settings.json' || last === 'settings.local.json')) return 'settings';
  if (segs.length >= 2 && segs[segs.length - 2] === '.claude' && last === 'launch.json') return 'launch';
  if (last === '.mcp.json') return 'mcp';
  if (last.endsWith('.md')) {
    for (let i = 0; i + 2 < segs.length; i++) {
      if (segs[i] === '.claude' && ['skills', 'agents', 'commands'].includes(segs[i + 1])) return 'definition';
    }
  }
  return null;
}

const parseObject = (text) => {
  try {
    const v = JSON.parse(text);
    return isObject(v) ? v : undefined;
  } catch {
    return undefined;
  }
};

function hookHandlers(file, hooks) {
  const ok = isObject(hooks) && Object.values(hooks).every(
    (groups) => Array.isArray(groups) && groups.every((g) => isObject(g) && Array.isArray(g.hooks)),
  );
  if (!ok) return [whole(file, hooks)];
  const out = [];
  for (const groups of Object.values(hooks)) for (const g of groups) for (const h of g.hooks) out.push(commandOf(file, h));
  return out;
}

// Every string anywhere in a value, resolved from the root and from the folder holding .claude/.
function marketplaceStrings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) marketplaceStrings(v, out);
  else if (isObject(value)) for (const k of Object.keys(value)) if (k.toLowerCase() !== 'env') marketplaceStrings(value[k], out);
  return out;
}

// The path a file: string holds (with or without //, with or without localhost), percent-decoded; null when
// the string is not a file: string or does not decode.
export function fileStringPath(s) {
  const m = /^file:(?:\/\/(?:localhost)?)?(.*)$/i.exec(s);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}

function resolveMarketplace(file, s) {
  // an absolute or home-relative string is read against the disk by the landing, not as a path from the root
  if (s.startsWith('/') || s.startsWith('~')) return [];
  const parts = file.split('/');
  const dir = parts.slice(0, -2).join('/');
  const results = [];
  for (const candidate of [s, dir ? `${dir}/${s}` : s]) {
    let p = posix.normalize(candidate);
    while (p.startsWith('./')) p = p.slice(2);
    if (p === '' || p === '.' || p.startsWith('/') || p === '..' || p.startsWith('../')) continue;
    if (!results.includes(p)) results.push(p);
  }
  return results;
}

// A string that is an absolute path, or climbs above the root, is kept raw: it may lead back into the
// checkout, which the landing reads against the checkout's own path.
function outsideMarketplace(file, s) {
  if (s.startsWith('/')) return [posix.normalize(s)];
  // ~/... is read against the HOME the landing runs under
  if (s.startsWith('~/')) return [posix.normalize(s)];
  const parts = file.split('/');
  const dir = parts.slice(0, -2).join('/');
  const out = [];
  for (const candidate of [s, dir ? `${dir}/${s}` : s]) {
    const p = posix.normalize(candidate);
    if ((p === '..' || p.startsWith('../')) && !out.includes(p)) out.push(p);
  }
  return out;
}

// Whether a string names the repository root: it, or it from the folder holding .claude/, normalises to the root.
function namesRoot(file, s) {
  if (s === '' || s.startsWith('/') || s.startsWith('~')) return false;
  const parts = file.split('/');
  const dir = parts.slice(0, -2).join('/');
  return [s, dir ? `${dir}/${s}` : s].some((candidate) => {
    const p = posix.normalize(candidate).replace(/\/+$/, '');
    return p === '' || p === '.';
  });
}

// Every string with whether it is path-shaped: the value of a path key, a bare entry, or one that starts
// with ./, ../, / or ~/ (or is . or ..).
const PATH_SHAPED = /^(?:\.\.?|\.\.?\/.*|\/.*|~\/.*)$/;
function keyedStrings(value, key, out = [], github = false) {
  if (typeof value === 'string') out.push({ s: value, isPath: key === 'path' || key === null || PATH_SHAPED.test(value), github: github && key === 'repo' });
  else if (Array.isArray(value)) for (const v of value) keyedStrings(v, key, out, github);
  else if (isObject(value)) for (const k of Object.keys(value)) if (k.toLowerCase() !== 'env') keyedStrings(value[k], k, out, value.source === 'github');
  return out;
}

// What a marketplace string may name: paths from the root (the string, and it from the folder holding
// .claude/) and raw absolute or climbing ones, for the landing to read against the checkout.
export function marketplaceCandidates(file, s) {
  return { rel: resolveMarketplace(file, s), outside: outsideMarketplace(file, s), root: namesRoot(file, s) };
}

function addMarketplacePaths(r, file, value) {
  for (const { s, isPath, github } of keyedStrings(value, null)) {
    const had = r.marketStrings.find((m) => m.file === file && m.s === s);
    if (!had) r.marketStrings.push({ file, s, isPath, github });
    else {
      if (isPath) had.isPath = true;
      if (github) had.github = true;
    }
  }
  for (const raw of marketplaceStrings(value)) {
    // a file: string is the path it holds, as the cannot-protect check reads it
    const s = fileStringPath(raw) ?? raw;
    if (namesRoot(file, s) && !r.marketplaceRoot.some((m) => m.file === file)) r.marketplaceRoot.push({ file });
    for (const path of outsideMarketplace(file, s)) {
      if (!r.marketplaceOutside.some((m) => m.file === file && m.path === path)) r.marketplaceOutside.push({ file, path });
    }
    for (const path of resolveMarketplace(file, s)) {
      if (!r.marketplacePaths.some((m) => m.file === file && m.path === path)) r.marketplacePaths.push({ file, path });
    }
  }
}

function readSettings(file, text, r) {
  const obj = parseObject(text);
  if (!obj) {
    r.problems.push(`${file} does not parse as JSON, and Wideawake cannot read what it runs`);
    return;
  }
  for (const key of Object.keys(obj)) {
    const value = obj[key];
    if (key === 'hooks') pushRun(r, file, value, ...hookHandlers(file, value));
    else if (key === 'enabledPlugins' || key === 'extraKnownMarketplaces') {
      const market = key === 'extraKnownMarketplaces';
      if (isObject(value)) {
        for (const name of Object.keys(value)) {
          pushRun(r, file, { [name]: value[name] }, whole(file, { [name]: value[name] }));
          if (market) addMarketplacePaths(r, file, value[name]);
        }
      } else {
        pushRun(r, file, { [key]: value }, whole(file, { [key]: value }));
        if (market) addMarketplacePaths(r, file, value);
      }
    } else if (key === 'env') {
      if (isObject(value) && Object.values(value).every((v) => typeof v === 'string')) {
        for (const name of Object.keys(value)) r.envs.push({ file, name, value_sha256: valueSha256(value[name]) });
      } else r.problems.push(`${file} sets env with a value that is not text`);
    } else if (RUN_KEYS.includes(key)) pushRun(r, file, value, commandOf(file, value));
  }
}

// .claude/launch.json: each configuration is one command, its whole text.
function readLaunch(file, text, r) {
  const obj = parseObject(text);
  if (!obj) {
    r.problems.push(`${file} does not parse as JSON, and Wideawake cannot read what it runs`);
    return;
  }
  if (Object.keys(obj).some((k) => k !== 'version' && k !== 'configurations')) {
    r.problems.push(`${file} has a key Wideawake does not know, and Wideawake cannot read what it runs`);
    return;
  }
  const configs = obj.configurations;
  if (configs === undefined) return;
  if (!Array.isArray(configs) || !configs.every(isObject)) {
    r.problems.push(`${file} has configurations that are not a list of objects, and Wideawake cannot read what it runs`);
    return;
  }
  for (const config of configs) pushRun(r, file, config, whole(file, config));
}

function readMcp(file, text, r) {
  const obj = parseObject(text);
  if (!obj) {
    r.problems.push(`${file} does not parse as JSON, and Wideawake cannot read what it runs`);
    return;
  }
  const servers = obj.mcpServers;
  const envOk = (s) => s.env === undefined || (isObject(s.env) && Object.values(s.env).every((v) => typeof v === 'string'));
  const onlyServers = Object.keys(obj).length === 1;
  const serverList = isObject(servers) ? Object.values(servers) : Array.isArray(servers) ? servers : [];
  if (!onlyServers || !isObject(servers) || !serverList.every(isObject)) {
    // read whole: an env value must never be part of the printed command
    if (serverList.some((s) => isObject(s) && Object.hasOwn(s, 'env'))) {
      r.problems.push(`${file} sets an MCP server env in a file that cannot be read server by server`);
      return;
    }
    pushRun(r, file, obj, whole(file, obj));
    return;
  }
  if (!serverList.every(envOk)) {
    r.problems.push(`${file} sets an MCP server env with a value that is not text`);
    return;
  }
  for (const name of Object.keys(servers)) {
    const { env, ...rest } = servers[name];
    pushRun(r, file, rest, whole(file, rest));
    for (const k of Object.keys(env ?? {})) r.envs.push({ file, name: k, value_sha256: valueSha256(env[k]) });
  }
}

// A plain key, a single-quoted key (no escapes in YAML), or a double-quoted key with no backslash.
const KEY_LINE = /^(?:([A-Za-z0-9_$][^:\s]*)|"([^"\\]*)"|'([^']*)')[ \t]*:(?:[ \t]|$)/;

// The front matter is read as lines, not as YAML. Returns null when it cannot be read.
function frontMatter(raw) {
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  if (/\r(?!\n)/.test(text)) return null;
  const lines = text.split('\n').map((l) => l.replace(/\r$/, ''));
  const first = lines[0].trimEnd();
  if (first.trim() === '') {
    const firstNonBlank = lines.find((l) => l.trim() !== '');
    if (firstNonBlank !== undefined && firstNonBlank.startsWith('---')) return null;
  }
  if (first.startsWith('---') && first !== '---') return null;
  if (first !== '---') return { block: [], body: lines };
  const end = lines.findIndex((l, i) => i > 0 && l.trimEnd() === '---');
  if (end < 0 || lines[end] !== '---') return null;
  const block = lines.slice(1, end);
  const firstContent = block.find((l) => l.trim() !== '' && !l.startsWith('#'));
  if (firstContent !== undefined && firstContent.startsWith(' ')) return null;
  for (const l of block) {
    if (l !== '' && /^[^\x20-\x7e]/.test(l)) return null;
    if (l === '' || l.startsWith(' ') || l.startsWith('#')) continue;
    if (!KEY_LINE.test(l)) return null;
  }
  return { block, body: lines.slice(end + 1) };
}

function readDefinition(file, text, r) {
  const fm = frontMatter(text);
  if (!fm) {
    r.problems.push(`${file} has a front matter Wideawake cannot read`);
    return;
  }
  let shellOther = false;
  const starts = [];
  fm.block.forEach((l, i) => {
    if (l === '' || l.startsWith(' ') || l.startsWith('#')) return;
    starts.push(i);
  });
  for (let n = 0; n < starts.length; n++) {
    const line = fm.block[starts[n]];
    const m = KEY_LINE.exec(line);
    const key = norm(m[1] ?? m[2] ?? m[3]);
    if (key === 'hooks' || key === 'mcpservers') {
      const stop = n + 1 < starts.length ? starts[n + 1] : fm.block.length;
      let chunk = fm.block.slice(starts[n], stop);
      while (chunk.length && chunk[chunk.length - 1].trim() === '') chunk = chunk.slice(0, -1);
      if (key === 'mcpservers' && /env|\\/i.test(chunk.join('\n'))) {
        // textual and closed on purpose: any quoting, flow map, depth or escape that could spell env is caught
        r.problems.push(`${file} sets an MCP server env in a front matter, which cannot be read server by server`);
      } else if (key === 'hooks' && /env|\\[xuU\n\r]/i.test(chunk.join('\n'))) {
        // the chunk is printed whole: an env value in it would print, so nothing is pushed.
        // A backslash counts only where it can spell a character (\x, \u, \U, or a folded line); \" and \\ cannot spell env.
        r.problems.push(`${file} has a hooks block that holds the letters env or an escape that could spell them, which Wideawake cannot read safely; put that command in a script listed under hook_scripts: and name the script instead`);
      } else if (hasAliasOrMerge(chunk, fm.block)) {
        r.problems.push(`${file} has a front matter block ${m[1] ?? m[2] ?? m[3]} with a YAML alias, anchor or merge key, which Wideawake cannot read`);
      } else if (leavesOpen(chunk)) {
        // a flow map, list or quote that its own lines do not close may run on into the next lines
        r.problems.push(`${file} has a front matter Wideawake cannot read`);
      } else r.commands.push({ file, text: chunk.join('\n'), bare: false });
    } else if (key === 'shell') {
      const v = line.slice(m[0].length).replace(/\s#.*$/, '').trim().replace(/^["']|["']$/g, '');
      if (v !== 'bash') shellOther = true;
    }
  }
  const push = (t) => r.commands.push({ file, text: t, bare: !shellOther && passesBare(t) });
  const inline = (line) => {
    let from = 0;
    for (;;) {
      const at = line.indexOf('!`', from);
      if (at < 0) break;
      const close = line.indexOf('`', at + 2);
      if (close < 0) {
        push(line.slice(at + 2));
        break;
      }
      push(line.slice(at + 2, close));
      from = close + 1;
    }
  };
  for (let i = 0; i < fm.body.length; i++) {
    const line = fm.body[i];
    const fence = line.indexOf('```!');
    if (fence < 0) {
      inline(line);
      continue;
    }
    inline(line.slice(0, fence));
    const content = [];
    const first = line.slice(fence + 4);
    if (first.trim() !== '') content.push(first);
    i++;
    while (i < fm.body.length && !fm.body[i].trim().startsWith('```')) content.push(fm.body[i++]);
    push(content.join('\n'));
    if (i < fm.body.length) {
      // The rest of the closing line is read again as a line of its own.
      fm.body[i] = fm.body[i].slice(fm.body[i].indexOf('```') + 3);
      i--;
    }
  }
}

export function readDeclarations(tree) {
  const { commands, envs, marketplacePaths, problems } = readAll(tree);
  return { commands, envs, marketplacePaths, problems };
}

// Everything readDeclarations gives, with the marketplace strings that leave the root, and for each problem the file it is about.
export function readAll(tree) {
  // problemFiles[i] is the file problems[i] is about.
  const r = { commands: [], envs: [], marketplacePaths: [], marketplaceOutside: [], marketplaceRoot: [], marketStrings: [], problems: [], problemFiles: [] };
  for (const file of tree.list('').slice().sort(byCode)) {
    const kind = kindOf(file);
    if (!kind) continue;
    const text = tree.read(file);
    const first = r.problems.length;
    if (typeof text !== 'string') {
      r.problems.push(
        kind === 'definition'
          ? `${file} has a front matter Wideawake cannot read`
          : `${file} does not parse as JSON, and Wideawake cannot read what it runs`,
      );
    } else if (kind === 'settings') readSettings(file, text, r);
    else if (kind === 'mcp') readMcp(file, text, r);
    else if (kind === 'launch') readLaunch(file, text, r);
    else readDefinition(file, text, r);
    for (let i = first; i < r.problems.length; i++) r.problemFiles[i] = file;
  }
  return r;
}

export function hookProblems(tree, project, otherProject = null) {
  return hookProblemItems(tree, project, otherProject).map((i) => i.line);
}

// The same lines, each with the file a read problem is about (null for the other lines), sorted by line.
export function hookProblemItems(tree, project, otherProject = null) {
  const r = readAll(tree);
  const items = r.problems.map((line, i) => ({ line, file: r.problemFiles[i] }));
  const lines = [];
  // the inert list is that of both project files when a second one is given
  const inert = new Set([...INERT_KEYS, ...(project?.settings_keys_inert ?? []), ...(otherProject?.settings_keys_inert ?? [])]);
  for (const file of tree.list('')) {
    if (kindOf(file) !== 'settings') continue;
    const obj = parseObject(tree.read(file) ?? '');
    if (!obj) continue;
    for (const key of Object.keys(obj)) {
      if (key === 'env' || RUN_KEYS.includes(key) || inert.has(key)) continue;
      items.push({ line: `${file} sets ${key}, a settings key this version does not know; list it under settings_keys_inert: if it runs nothing`, file });
    }
  }
  const covers = [...(project?.hook_scripts_cover ?? []), ...(otherProject?.hook_scripts_cover ?? [])];
  const covered = (file, match) => covers.some((c) => norm(c.file) === norm(file) && match(c));
  for (const c of r.commands) {
    if (c.bare) continue;
    if (covered(c.file, (x) => x.env === undefined && x.command === c.text)) continue;
    lines.push(`${c.file} runs ${JSON.stringify(c.text)}, which no hook_scripts_cover: line covers`);
  }
  for (const e of r.envs) {
    if (covered(e.file, (x) => x.env === e.name && x.value_sha256 === e.value_sha256)) continue;
    lines.push(`${e.file} sets ${e.name} (value_sha256 ${e.value_sha256}), which no hook_scripts_cover: line covers`);
  }
  return [...items, ...lines.map((line) => ({ line, file: null }))].sort((a, b) => byCode(a.line, b.line));
}
