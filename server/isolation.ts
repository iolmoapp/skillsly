import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { PluginLaunchWrap, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { ensureRuntimeBinaries, paseoHomeDir, skillslyDataDir } from "./runtime-bin";
import { materializeSkillCopy, type ParsedSkill } from "./skills";
import { replaceSkillslyCodexBlock } from "./toml";

export interface SessionIsolationPatch {
  env?: Record<string, string>;
  wrap?: PluginLaunchWrap;
}

function safeSessionKey(agentId: string): string {
  return agentId.replace(/[^A-Za-z0-9._-]/g, "_") || "default";
}

function writeFileIfChanged(filePath: string, content: string, mode = 0o600): void {
  if (existsSync(filePath)) {
    try {
      const st = lstatSync(filePath);
      if (!st.isSymbolicLink() && readFileSync(filePath, "utf8") === content) {
        return;
      }
      if (st.isSymbolicLink()) unlinkSync(filePath);
    } catch {
      // Rewrite below.
    }
  }
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmp, content, { encoding: "utf8", mode });
  renameSync(tmp, filePath);
}

function syncShadowLinks(
  sourceDir: string,
  shadowDir: string,
  excludedNames: ReadonlySet<string>,
): void {
  mkdirSync(shadowDir, { recursive: true, mode: 0o700 });

  const desiredTargets = new Map<string, string>();
  if (existsSync(sourceDir)) {
    try {
      for (const entry of readdirSync(sourceDir)) {
        if (excludedNames.has(entry)) continue;
        desiredTargets.set(entry, path.join(sourceDir, entry));
      }
    } catch {
      // Unreadable sourceDir; keep minimal shadow.
    }
  }

  try {
    for (const existing of readdirSync(shadowDir)) {
      const fullPath = path.join(shadowDir, existing);
      let st;
      try {
        st = lstatSync(fullPath);
      } catch {
        continue;
      }
      if (!st.isSymbolicLink()) continue;
      const expected = desiredTargets.get(existing);
      if (!expected) {
        try {
          unlinkSync(fullPath);
        } catch {
          // Ignore races.
        }
        continue;
      }
      try {
        if (readlinkSync(fullPath) !== expected) {
          unlinkSync(fullPath);
        }
      } catch {
        try {
          unlinkSync(fullPath);
        } catch {
          // Ignore.
        }
      }
    }
  } catch {
    // Ignore.
  }

  for (const [name, target] of desiredTargets) {
    const linkPath = path.join(shadowDir, name);
    try {
      lstatSync(linkPath);
      continue;
    } catch {
      // Create missing symlink below.
    }
    try {
      symlinkSync(target, linkPath);
    } catch {
      // Best-effort symlink.
    }
  }
}

function syncSkillLinksDir(
  skillsDir: string,
  enabledSkills: readonly ParsedSkill[],
  mode: "symlink" | "copy",
  preserveEntries?: Map<string, string>,
): void {
  if (existsSync(skillsDir)) {
    try {
      if (lstatSync(skillsDir).isSymbolicLink()) {
        unlinkSync(skillsDir);
      }
    } catch {
      // Ignore.
    }
  }
  mkdirSync(skillsDir, { recursive: true, mode: 0o700 });

  // Preserved entries stay symlinks; skills use symlinks (realpath-deduplicated) or copies (Antigravity).
  const desired = new Map<string, string>(preserveEntries ?? []);
  const copies = new Map<string, string>();
  for (const skill of enabledSkills) {
    if (mode === "copy") {
      desired.delete(skill.name);
      copies.set(skill.name, skill.dirPath);
    } else {
      desired.set(skill.name, skill.dirPath);
    }
  }

  try {
    for (const existing of readdirSync(skillsDir)) {
      const fullPath = path.join(skillsDir, existing);
      if (copies.has(existing)) continue;
      const expected = desired.get(existing);
      try {
        if (expected && lstatSync(fullPath).isSymbolicLink() && readlinkSync(fullPath) === expected) {
          continue;
        }
        rmSync(fullPath, { recursive: true, force: true });
      } catch {
        // Ignore.
      }
    }
  } catch {
    // Ignore.
  }

  for (const [name, source] of copies) {
    try {
      materializeSkillCopy(source, path.join(skillsDir, name));
    } catch (err) {
      console.warn(`[skillsly] Failed to copy skill "${name}" into ${skillsDir}:`, err);
    }
  }

  const linkType = process.platform === "win32" ? "junction" : undefined;
  for (const [name, target] of desired) {
    const linkPath = path.join(skillsDir, name);
    try {
      lstatSync(linkPath);
      continue;
    } catch {
      // Missing link; create below.
    }
    try {
      symlinkSync(target, linkPath, linkType);
    } catch {
      // Best-effort symlink.
    }
  }
}

function isSameOrInside(candidate: string, parentDir: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(candidate));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function sessionRoot(agentId: string, provider: string): string {
  return path.join(skillslyDataDir(), "sessions", safeSessionKey(agentId), provider);
}

export function buildPiDisablePatterns(disabledSkills: readonly ParsedSkill[]): string[] {
  const out = new Set<string>();
  for (const skill of disabledSkills) {
    out.add(`!${skill.name}`);
    const dirBase = path.basename(skill.dirPath);
    if (dirBase && dirBase !== skill.name) {
      out.add(`!${dirBase}`);
    }
    out.add(`-${skill.skillFile.replace(/\\/g, "/")}`);
  }
  return [...out];
}

function preparePiShadow(
  request: PluginSessionOpenRequest,
  enabledSkills: readonly ParsedSkill[],
  disabledSkills: readonly ParsedSkill[],
): SessionIsolationPatch {
  const shadowDir = sessionRoot(request.agentId, "pi");
  const sourceDir =
    request.env?.PI_CODING_AGENT_DIR?.trim() ||
    process.env.PI_CODING_AGENT_DIR?.trim() ||
    path.join(homedir(), ".pi", "agent");
  if (isSameOrInside(sourceDir, shadowDir)) return {};

  syncShadowLinks(sourceDir, shadowDir, new Set(["skills", "settings.json"]));
  syncSkillLinksDir(path.join(shadowDir, "skills"), enabledSkills, "symlink");

  let settingsDoc: Record<string, unknown> = {};
  const srcSettings = path.join(sourceDir, "settings.json");
  if (existsSync(srcSettings)) {
    try {
      const parsed = JSON.parse(readFileSync(srcSettings, "utf8")) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        settingsDoc = { ...parsed };
      }
    } catch {
      // Keep minimal settings.
    }
  }

  const existingSkills = Array.isArray(settingsDoc.skills)
    ? settingsDoc.skills.filter((s): s is string => typeof s === "string")
    : [];
  // Strip any stale SKILLsly disables for skills that are enabled in this session.
  const enabledNames = new Set<string>();
  const enabledFiles = new Set<string>();
  for (const skill of enabledSkills) {
    enabledNames.add(skill.name);
    enabledNames.add(path.basename(skill.dirPath));
    enabledFiles.add(skill.skillFile.replace(/\\/g, "/"));
  }
  const filteredExisting = existingSkills.filter((entry) => {
    if (entry.startsWith("!") && enabledNames.has(entry.slice(1))) return false;
    if (entry.startsWith("-") && enabledFiles.has(entry.slice(1))) return false;
    return true;
  });

  const disables = buildPiDisablePatterns(disabledSkills);
  const mergedSkills = [...new Set([...filteredExisting, ...disables])];
  if (mergedSkills.length > 0) {
    settingsDoc.skills = mergedSkills;
  } else {
    delete settingsDoc.skills;
  }

  writeFileIfChanged(
    path.join(shadowDir, "settings.json"),
    `${JSON.stringify(settingsDoc, null, 2)}\n`,
    0o600,
  );

  return {
    env: { PI_CODING_AGENT_DIR: shadowDir },
  };
}

function prepareCodexShadow(
  request: PluginSessionOpenRequest,
  enabledSkills: readonly ParsedSkill[],
  disabledSkills: readonly ParsedSkill[],
): SessionIsolationPatch {
  const shadowDir = sessionRoot(request.agentId, "codex");
  const sourceDir =
    request.env?.CODEX_HOME?.trim() ||
    process.env.CODEX_HOME?.trim() ||
    path.join(homedir(), ".codex");
  if (isSameOrInside(sourceDir, shadowDir)) return {};

  syncShadowLinks(sourceDir, shadowDir, new Set(["skills", "config.toml"]));

  const preserve = new Map<string, string>();
  const systemSkillsDir = path.join(homedir(), ".codex", "skills", ".system");
  if (existsSync(systemSkillsDir)) {
    preserve.set(".system", systemSkillsDir);
  }
  syncSkillLinksDir(path.join(shadowDir, "skills"), enabledSkills, "symlink", preserve);

  const srcToml = path.join(sourceDir, "config.toml");
  const baseToml = existsSync(srcToml) ? readFileSync(srcToml, "utf8") : "";
  const nextToml = replaceSkillslyCodexBlock(
    baseToml,
    disabledSkills.map((s) => s.name),
  );
  writeFileIfChanged(path.join(shadowDir, "config.toml"), nextToml, 0o600);

  return {
    env: { CODEX_HOME: shadowDir },
  };
}

function prepareOpenCodeShadow(
  request: PluginSessionOpenRequest,
  enabledSkills: readonly ParsedSkill[],
  disabledSkills: readonly ParsedSkill[],
): SessionIsolationPatch {
  const shadowDir = sessionRoot(request.agentId, "opencode");
  const xdgConfig =
    request.env?.XDG_CONFIG_HOME?.trim() ||
    process.env.XDG_CONFIG_HOME?.trim() ||
    path.join(homedir(), ".config");
  const sourceDir =
    request.env?.OPENCODE_CONFIG_DIR?.trim() ||
    process.env.OPENCODE_CONFIG_DIR?.trim() ||
    path.join(xdgConfig, "opencode");
  if (isSameOrInside(sourceDir, shadowDir)) return {};

  syncShadowLinks(sourceDir, shadowDir, new Set(["skills", "opencode.json", "opencode.jsonc"]));
  syncSkillLinksDir(path.join(shadowDir, "skills"), enabledSkills, "symlink");

  let shadowDoc: Record<string, unknown> = {};
  const srcConfig = path.join(sourceDir, "opencode.json");
  if (existsSync(srcConfig)) {
    try {
      const parsed = JSON.parse(readFileSync(srcConfig, "utf8")) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        shadowDoc = { ...parsed };
      }
    } catch {
      // Keep clean doc.
    }
  }

  const existingPerm =
    shadowDoc.permission && typeof shadowDoc.permission === "object" && !Array.isArray(shadowDoc.permission)
      ? { ...(shadowDoc.permission as Record<string, unknown>) }
      : {};
  const skillPerm: Record<string, string> = { "*": "allow" };
  for (const skill of disabledSkills) {
    skillPerm[skill.name] = "deny";
  }
  existingPerm.skill = skillPerm;
  shadowDoc.permission = existingPerm;

  writeFileIfChanged(
    path.join(shadowDir, "opencode.json"),
    `${JSON.stringify(shadowDoc, null, 2)}\n`,
    0o600,
  );

  const bins = !request.wrap ? ensureRuntimeBinaries() : null;
  return {
    env: { OPENCODE_CONFIG_DIR: shadowDir },
    ...(bins ? { wrap: [bins.nodeBin, bins.wrapScript, "--passthrough"] as PluginLaunchWrap } : {}),
  };
}

function prepareClaudeShadow(
  request: PluginSessionOpenRequest,
  enabledSkills: readonly ParsedSkill[],
  disabledSkills: readonly ParsedSkill[],
): SessionIsolationPatch {
  const shadowDir = sessionRoot(request.agentId, "claude");
  const customDir =
    request.env?.CLAUDE_CONFIG_DIR?.trim() || process.env.CLAUDE_CONFIG_DIR?.trim();
  const sourceDir = customDir || path.join(homedir(), ".claude");
  if (isSameOrInside(sourceDir, shadowDir)) return {};

  syncShadowLinks(sourceDir, shadowDir, new Set(["skills", "settings.json"]));
  syncSkillLinksDir(path.join(shadowDir, "skills"), enabledSkills, "symlink");

  let settingsDoc: Record<string, unknown> = {};
  const srcSettings = path.join(sourceDir, "settings.json");
  if (existsSync(srcSettings)) {
    try {
      const parsed = JSON.parse(readFileSync(srcSettings, "utf8")) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        settingsDoc = { ...parsed };
      }
    } catch {
      // Keep minimal settings.
    }
  }

  const existingOverrides =
    settingsDoc.skillOverrides &&
    typeof settingsDoc.skillOverrides === "object" &&
    !Array.isArray(settingsDoc.skillOverrides)
      ? { ...(settingsDoc.skillOverrides as Record<string, unknown>) }
      : {};
  for (const skill of enabledSkills) {
    if (existingOverrides[skill.name] === "off") delete existingOverrides[skill.name];
  }
  for (const skill of disabledSkills) {
    existingOverrides[skill.name] = "off";
  }
  if (Object.keys(existingOverrides).length > 0) {
    settingsDoc.skillOverrides = existingOverrides;
  } else {
    delete settingsDoc.skillOverrides;
  }

  const existingPerms =
    settingsDoc.permissions &&
    typeof settingsDoc.permissions === "object" &&
    !Array.isArray(settingsDoc.permissions)
      ? { ...(settingsDoc.permissions as Record<string, unknown>) }
      : {};
  const currentDeny = Array.isArray(existingPerms.deny)
    ? existingPerms.deny.filter((d): d is string => typeof d === "string")
    : [];
  const enabledDenyTokens = new Set<string>();
  for (const s of enabledSkills) {
    enabledDenyTokens.add(`Skill(skill:${s.name})`);
    enabledDenyTokens.add(`Skill(${s.name})`);
  }
  const nextDeny = currentDeny.filter((d) => !enabledDenyTokens.has(d));
  for (const s of disabledSkills) {
    const a = `Skill(skill:${s.name})`;
    const b = `Skill(${s.name})`;
    if (!nextDeny.includes(a)) nextDeny.push(a);
    if (!nextDeny.includes(b)) nextDeny.push(b);
  }
  if (nextDeny.length > 0) {
    existingPerms.deny = nextDeny;
    settingsDoc.permissions = existingPerms;
  }

  writeFileIfChanged(
    path.join(shadowDir, "settings.json"),
    `${JSON.stringify(settingsDoc, null, 2)}\n`,
    0o600,
  );

  return {
    env: { CLAUDE_CONFIG_DIR: shadowDir },
  };
}

function prepareAntigravityShadow(
  request: PluginSessionOpenRequest,
  enabledSkills: readonly ParsedSkill[],
): SessionIsolationPatch {
  const sourceGemini = path.join(homedir(), ".gemini");
  const shadowGemini = sessionRoot(request.agentId, "gemini");
  const shadowConfig = path.join(shadowGemini, "config");

  if (existsSync(shadowConfig)) {
    try {
      if (lstatSync(shadowConfig).isSymbolicLink()) {
        unlinkSync(shadowConfig);
      }
    } catch {
      // Ignore.
    }
  }

  syncShadowLinks(sourceGemini, shadowGemini, new Set(["config"]));
  // Preserve MCPsly's empty mcp_config.json when MCPsly already wrapped this Antigravity session.
  const mcpslyMcpShadow = path.join(
    paseoHomeDir(),
    "plugin-data",
    "mcpsly",
    "shadow",
    "gemini",
    "config",
    "mcp_config.json",
  );
  const hasMcpslyWrap =
    Boolean(request.wrap?.some((arg) => arg.replace(/\\/g, "/").includes("/mcpsly/"))) &&
    existsSync(mcpslyMcpShadow);

  syncShadowLinks(
    path.join(sourceGemini, "config"),
    shadowConfig,
    new Set(hasMcpslyWrap ? ["skills", "mcp_config.json"] : ["skills"]),
  );

  if (hasMcpslyWrap) {
    const destMcp = path.join(shadowConfig, "mcp_config.json");
    try {
      const st = lstatSync(destMcp);
      if (!st.isSymbolicLink() || readlinkSync(destMcp) !== mcpslyMcpShadow) {
        unlinkSync(destMcp);
        symlinkSync(mcpslyMcpShadow, destMcp);
      }
    } catch {
      try {
        symlinkSync(mcpslyMcpShadow, destMcp);
      } catch {
        // Ignore.
      }
    }
  }

  syncSkillLinksDir(path.join(shadowConfig, "skills"), enabledSkills, "copy");

  // Always pass PASEO_AGY_GEMINI_DIR so cooperative wrappers (MCPsly or SKILLsly) honor our per-session dir.
  const envPatch: Record<string, string> = { PASEO_AGY_GEMINI_DIR: shadowGemini };
  if (request.wrap) {
    return { env: envPatch };
  }
  const bins = ensureRuntimeBinaries();
  if (!bins) return { env: envPatch };

  return {
    env: envPatch,
    wrap: [bins.nodeBin, bins.wrapScript, "--gemini-dir", shadowGemini] as PluginLaunchWrap,
  };
}

function prepareAntigravitlyShadow(
  request: PluginSessionOpenRequest,
  enabledSkills: readonly ParsedSkill[],
): SessionIsolationPatch {
  const sessionSkillsDir = path.join(sessionRoot(request.agentId, "antigravitly"), "skills");
  syncSkillLinksDir(sessionSkillsDir, enabledSkills, "symlink");
  return {
    env: { SKILLSLY_SKILLS_DIR: sessionSkillsDir },
  };
}

export function prepareSessionSkillIsolation(
  request: PluginSessionOpenRequest,
  allSkills: readonly ParsedSkill[],
  sessionMap: Record<string, boolean>,
  enabledPlatforms: ReadonlySet<string>,
): SessionIsolationPatch {
  const enabledSkills = allSkills.filter((s) => sessionMap[s.name] !== false);
  const disabledSkills = allSkills.filter((s) => sessionMap[s.name] === false);

  try {
    switch (request.provider) {
      case "pi":
        return enabledPlatforms.has("pi")
          ? preparePiShadow(request, enabledSkills, disabledSkills)
          : {};
      case "codex":
        return enabledPlatforms.has("codex")
          ? prepareCodexShadow(request, enabledSkills, disabledSkills)
          : {};
      case "opencode":
        return enabledPlatforms.has("opencode")
          ? prepareOpenCodeShadow(request, enabledSkills, disabledSkills)
          : {};
      case "claude":
        return enabledPlatforms.has("claude")
          ? prepareClaudeShadow(request, enabledSkills, disabledSkills)
          : {};
      case "antigravity":
        return enabledPlatforms.has("antigravity")
          ? prepareAntigravityShadow(request, enabledSkills)
          : {};
      case "antigravitly":
        return prepareAntigravitlyShadow(request, enabledSkills);
      default:
        return {};
    }
  } catch (error) {
    console.warn(`[skillsly] Per-session shadow isolation skipped for ${request.provider}:`, error);
    return {};
  }
}

export function cleanupSessionShadowDir(agentId: string): void {
  const dir = path.join(skillslyDataDir(), "sessions", safeSessionKey(agentId));
  if (existsSync(dir)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup.
    }
  }
}
