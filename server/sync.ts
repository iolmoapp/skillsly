import {
  existsSync,
  type FSWatcher,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  watch,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
  type PlatformSyncInfo,
  SYNC_PLATFORM_IDS,
  type SyncPlatformId,
  type SyncSummary,
} from "../shared/contracts";
import { buildPiDisablePatterns } from "./isolation";
import { paseoHomeDir, resolveExecutableOnHost } from "./runtime-bin";
import {
  createSkillInVault,
  deleteSkillFromVault,
  importSkillDirIntoVault,
  isSkillslyCopy,
  loadSkillsCatalog,
  materializeSkillCopy,
  parseSkillFrontmatter,
  type ParsedSkill,
  readJsonSafe,
  readSkillDetailFromVault,
  resolveSkillsDir,
  scanSkillsDirectory,
  updateSkillInVault,
} from "./skills";
import type { SkillslyStateStore } from "./state";
import { replaceSkillslyCodexBlock } from "./toml";

export interface SyncRuntimeConfig {
  skillsDir: string;
  syncCliConfigs: boolean;
  disabledSyncPlatforms: string[];
}

type MaterializationMode = "symlink" | "copy";

// CLIs that also scan ~/.agents/skills deduplicate via realpath, so copies cause collisions;
// Antigravity and Paseo Bots need real copies to avoid Antigravity's ~/.agents path boundary.
function platformMaterializationMode(id: SyncPlatformId): MaterializationMode {
  return id === "antigravity" || id === "paseo-bots" ? "copy" : "symlink";
}

const SELF_WRITE_SUPPRESS_MS = 1_800;
const WATCH_DEBOUNCE_MS = 500;

function piAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR?.trim() || path.join(homedir(), ".pi", "agent");
}

function codexHomeDir(): string {
  return process.env.CODEX_HOME?.trim() || path.join(homedir(), ".codex");
}

function openCodeConfigDir(): string {
  const fromEnv = process.env.OPENCODE_CONFIG_DIR?.trim();
  if (fromEnv) return fromEnv;
  const xdg = process.env.XDG_CONFIG_HOME?.trim() || path.join(homedir(), ".config");
  return path.join(xdg, "opencode");
}

function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(homedir(), ".claude");
}

function geminiSkillsDir(): string {
  return path.join(homedir(), ".gemini", "config", "skills");
}

function antigravitlySkillsDir(): string {
  return path.join(paseoHomeDir(), "plugin-data", "antigravitly", "skills");
}

function gemHomeDir(): string {
  return process.env.GEM_HOME?.trim() || path.join(homedir(), ".gem");
}

function gemSkillsDir(): string {
  return path.join(gemHomeDir(), "skills");
}

function paseoBotsRootDir(): string {
  return path.join(paseoHomeDir(), "plugin-data", "personal-assistants", "bots");
}

function listPaseoBotSkillsDirs(): string[] {
  const root = paseoBotsRootDir();
  if (!existsSync(root)) return [];
  const out: string[] = [];
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const ws = path.join(root, entry.name, "workspace");
      if (existsSync(ws)) {
        out.push(path.join(ws, ".agents", "skills"));
      }
    }
  } catch {
    // Ignore unreadable bots dir.
  }
  return out;
}

function shortenHome(filePath: string): string {
  const home = homedir();
  if (filePath === home) return "~";
  if (filePath.startsWith(`${home}${path.sep}`)) {
    return `~/${filePath.slice(home.length + 1).replace(/\\/g, "/")}`;
  }
  return filePath;
}

function isSameOrInside(candidate: string, parentDir: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(candidate));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function safeRealpath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function detectPlatformInstalled(id: SyncPlatformId): boolean {
  const home = homedir();
  switch (id) {
    case "pi":
      return Boolean(resolveExecutableOnHost("pi")) || existsSync(piAgentDir());
    case "antigravity":
      return Boolean(resolveExecutableOnHost("agy")) || existsSync(path.join(home, ".gemini"));
    case "antigravitly":
      return (
        existsSync(path.join(paseoHomeDir(), "plugin-data", "antigravitly")) ||
        existsSync(path.join(paseoHomeDir(), "plugins", "antigravitly"))
      );
    case "gem":
      return Boolean(resolveExecutableOnHost("gem")) || existsSync(gemHomeDir());
    case "codex":
      return Boolean(resolveExecutableOnHost("codex")) || existsSync(codexHomeDir());
    case "opencode":
      return (
        Boolean(
          resolveExecutableOnHost("opencode", [path.join(home, ".opencode", "bin", "opencode")]),
        ) || existsSync(openCodeConfigDir())
      );
    case "claude":
      return Boolean(resolveExecutableOnHost("claude")) || existsSync(claudeConfigDir());
    case "paseo-bots":
      return listPaseoBotSkillsDirs().length > 0;
  }
}

function platformMeta(id: SyncPlatformId): {
  label: string;
  skillsPath: string;
  dirs: string[];
} {
  switch (id) {
    case "pi": {
      const dir = path.join(piAgentDir(), "skills");
      return { label: "Pi CLI", skillsPath: dir, dirs: [dir] };
    }
    case "antigravity": {
      const dir = geminiSkillsDir();
      return { label: "Antigravity CLI", skillsPath: dir, dirs: [dir] };
    }
    case "antigravitly": {
      const dir = antigravitlySkillsDir();
      return { label: "Gemini (Antigravitly)", skillsPath: dir, dirs: [dir] };
    }
    case "gem": {
      const dir = gemSkillsDir();
      return { label: "Gem CLI", skillsPath: dir, dirs: [dir] };
    }
    case "codex": {
      const dir = path.join(codexHomeDir(), "skills");
      return { label: "Codex CLI", skillsPath: dir, dirs: [dir] };
    }
    case "opencode": {
      const dir = path.join(openCodeConfigDir(), "skills");
      return { label: "OpenCode", skillsPath: dir, dirs: [dir] };
    }
    case "claude": {
      const dir = path.join(claudeConfigDir(), "skills");
      return { label: "Claude Code CLI", skillsPath: dir, dirs: [dir] };
    }
    case "paseo-bots": {
      const dirs = listPaseoBotSkillsDirs();
      return {
        label: "Paseo Bots",
        skillsPath: dirs[0] ?? path.join(paseoBotsRootDir(), "<bot>", "workspace", ".agents", "skills"),
        dirs,
      };
    }
  }
}

export class SkillslySyncManager {
  private selfWriteUntil = new Map<string, number>();
  private watchers: FSWatcher[] = [];
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private running = false;
  private rerunRequested = false;
  private lastImportedCount = 0;
  private platformErrors = new Map<SyncPlatformId, string>();
  private platformCounts = new Map<SyncPlatformId, number>();

  constructor(
    private readonly store: SkillslyStateStore,
    private readonly readConfig: () => Promise<SyncRuntimeConfig>,
    private readonly onCatalogChanged: () => void,
  ) {}

  private runSerialized<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private markSelfWrite(targetPath: string): void {
    const resolved = path.resolve(targetPath);
    const until = Date.now() + SELF_WRITE_SUPPRESS_MS;
    this.selfWriteUntil.set(resolved, until);
    this.selfWriteUntil.set(path.dirname(resolved), until);
  }

  private isSelfWrite(targetPath: string): boolean {
    const until = this.selfWriteUntil.get(path.resolve(targetPath));
    return typeof until === "number" && Date.now() < until;
  }

  private writeAtomicIfChanged(filePath: string, content: string, mode = 0o600): boolean {
    const resolved = path.resolve(filePath);
    if (existsSync(resolved)) {
      try {
        if (readFileSync(resolved, "utf8") === content) return false;
      } catch {
        // Rewrite below.
      }
    }
    mkdirSync(path.dirname(resolved), { recursive: true, mode: 0o700 });
    this.markSelfWrite(resolved);
    const tmp = `${resolved}.skillsly.${process.pid}.tmp`;
    writeFileSync(tmp, content, { encoding: "utf8", mode });
    renameSync(tmp, resolved);
    return true;
  }

  getEnabledPlatforms(cfg: SyncRuntimeConfig): Set<SyncPlatformId> {
    if (!cfg.syncCliConfigs) return new Set();
    const disabled = new Set(cfg.disabledSyncPlatforms);
    const out = new Set<SyncPlatformId>();
    for (const id of SYNC_PLATFORM_IDS) {
      if (!disabled.has(id)) out.add(id);
    }
    return out;
  }

  async syncNow(): Promise<SyncSummary> {
    if (this.running) {
      this.rerunRequested = true;
      return this.getStatus();
    }
    return this.runSerialized(async () => {
      this.running = true;
      try {
        return await this.syncNowUnlocked();
      } finally {
        this.running = false;
        if (this.rerunRequested) {
          this.rerunRequested = false;
          this.scheduleSync();
        }
      }
    });
  }

  private async syncNowUnlocked(): Promise<SyncSummary> {
    const cfg = await this.readConfig();
    const canonicalDir = resolveSkillsDir(cfg.skillsDir);
    if (!cfg.syncCliConfigs) {
      return this.buildSummary(cfg, 0);
    }

    const enabledPlatforms = this.getEnabledPlatforms(cfg);
    const ledger = this.store.getSyncLedger();
    const knownSet = new Set(ledger.knownSkills);

    // Step 1: Load current canonical vault.
    let loaded = loadSkillsCatalog(cfg.skillsDir);
    const existingNames = new Set(loaded.skills.map((s) => s.name));
    const realCanonicalDir = safeRealpath(canonicalDir);

    // Step 2: Import newly added external skills from every enabled & installed platform.
    const toImport = new Map<string, string>();
    for (const id of SYNC_PLATFORM_IDS) {
      if (!enabledPlatforms.has(id) || !detectPlatformInstalled(id)) continue;
      const meta = platformMeta(id);
      for (const dir of meta.dirs) {
        if (!existsSync(dir)) continue;
        if (safeRealpath(dir) === realCanonicalDir) continue;
        let discovered: ParsedSkill[] = [];
        try {
          discovered = scanSkillsDirectory(dir);
        } catch (err) {
          this.platformErrors.set(id, err instanceof Error ? err.message : String(err));
          continue;
        }
        for (const skill of discovered) {
          const realSkillDir = safeRealpath(skill.dirPath);
          if (isSameOrInside(realSkillDir, realCanonicalDir)) continue;
          if (existingNames.has(skill.name) || knownSet.has(skill.name) || toImport.has(skill.name)) {
            continue;
          }
          toImport.set(skill.name, skill.dirPath);
        }
      }
    }

    let importedCount = 0;
    if (toImport.size > 0) {
      this.markSelfWrite(canonicalDir);
      for (const [name, srcDir] of toImport) {
        try {
          const imported = importSkillDirIntoVault(canonicalDir, name, srcDir);
          if (imported) importedCount += 1;
        } catch (err) {
          console.warn(`[skillsly] Failed to import skill "${name}" from ${srcDir}:`, err);
        }
      }
      if (importedCount > 0) {
        loaded = loadSkillsCatalog(cfg.skillsDir);
      }
    }
    this.lastImportedCount = importedCount;

    // Step 3: Fan out General Settings enabled skills (symlinks or copies per harness) + apply disabled overrides.
    const enabledSkills = loaded.skills.filter((s) => this.store.resolveDefault(s));
    const disabledSkills = loaded.skills.filter((s) => !this.store.resolveDefault(s));
    const allCanonicalNames = new Set(loaded.skills.map((s) => s.name));
    const nextExportedByPlatform: Record<string, string[]> = { ...ledger.exportedByPlatform };
    const nextDisabledByPlatform: Record<string, string[]> = {
      ...ledger.disabledAppliedByPlatform,
    };

    for (const id of SYNC_PLATFORM_IDS) {
      this.platformErrors.delete(id);
      if (!enabledPlatforms.has(id) || !detectPlatformInstalled(id)) continue;
      const meta = platformMeta(id);
      const mode = platformMaterializationMode(id);
      const prevExported = new Set(ledger.exportedByPlatform[id] ?? []);
      const prevDisabled = new Set(ledger.disabledAppliedByPlatform[id] ?? []);

      try {
        let syncedCount = 0;
        for (const targetDir of meta.dirs) {
          if (safeRealpath(targetDir) === realCanonicalDir) continue;
          syncedCount = this.syncTargetSkillsDir(
            targetDir,
            enabledSkills,
            allCanonicalNames,
            prevExported,
            realCanonicalDir,
            mode,
          );
        }

        // Also keep standalone CLI disable configs in sync for CLIs that scan ~/.agents/skills/.
        this.syncPlatformDisableOverrides(id, enabledSkills, disabledSkills, prevDisabled);

        this.platformCounts.set(id, syncedCount);
        nextExportedByPlatform[id] = enabledSkills.map((s) => s.name);
        nextDisabledByPlatform[id] = disabledSkills.map((s) => s.name);
      } catch (err) {
        this.platformErrors.set(id, err instanceof Error ? err.message : String(err));
      }
    }

    this.store.updateSyncLedger({
      knownSkills: [...allCanonicalNames].sort(),
      exportedByPlatform: nextExportedByPlatform,
      disabledAppliedByPlatform: nextDisabledByPlatform,
      lastSyncAt: new Date().toISOString(),
    });

    if (importedCount > 0) {
      this.onCatalogChanged();
    }

    return this.buildSummary(cfg, importedCount);
  }

  /**
   * Creates a brand-new skill in the canonical vault and fans it out across every synced platform.
   */
  async createSkill(input: {
    name: string;
    description?: string;
    instructions: string;
    enabledByDefault?: boolean;
  }): Promise<string> {
    return this.runSerialized(async () => {
      const cfg = await this.readConfig();
      const canonicalDir = resolveSkillsDir(cfg.skillsDir);
      const vaultExistedBefore = existsSync(canonicalDir);

      this.markSelfWrite(canonicalDir);
      const created = createSkillInVault(cfg.skillsDir, input);

      const loaded = loadSkillsCatalog(cfg.skillsDir);
      this.store.applyDefaultUpdates(
        { [created.name]: input.enabledByDefault ?? true },
        loaded.skills,
      );

      if (cfg.syncCliConfigs) {
        await this.syncNowUnlocked();
      }
      if (!vaultExistedBefore) {
        await this.startWatchers();
      }
      this.onCatalogChanged();
      return created.name;
    });
  }

  /**
   * Edits an existing skill's SKILL.md (and handles optional renames cleanly across all platforms).
   */
  async updateSkill(input: {
    originalName: string;
    name: string;
    description?: string;
    instructions: string;
    enabledByDefault?: boolean;
  }): Promise<string> {
    return this.runSerialized(async () => {
      const cfg = await this.readConfig();
      const canonicalDir = resolveSkillsDir(cfg.skillsDir);
      const realCanonicalDir = safeRealpath(canonicalDir);
      const beforeCatalog = loadSkillsCatalog(cfg.skillsDir);
      const matched = beforeCatalog.skills.find((s) => s.name === input.originalName.trim());
      const matchedDir = matched?.dirPath ?? null;
      const matchedRealDir = matchedDir ? safeRealpath(matchedDir) : null;
      const matchedBase = matchedDir ? path.basename(matchedDir) : null;
      const matchedSkillFile = matched?.skillFile ?? null;

      this.markSelfWrite(canonicalDir);
      for (const id of SYNC_PLATFORM_IDS) {
        for (const dir of platformMeta(id).dirs) {
          this.markSelfWrite(dir);
        }
      }

      const updated = updateSkillInVault(cfg.skillsDir, input);

      if (updated.renamed) {
        for (const id of SYNC_PLATFORM_IDS) {
          const meta = platformMeta(id);
          for (const dir of meta.dirs) {
            if (!existsSync(dir) || safeRealpath(dir) === realCanonicalDir) continue;
            this.removeSkillFromTargetDir(
              dir,
              input.originalName.trim(),
              matchedBase,
              matchedDir,
              matchedRealDir,
            );
          }
          this.removeSkillFromPlatformDisableConfig(
            id,
            input.originalName.trim(),
            matchedBase,
            matchedSkillFile,
          );
        }
        this.store.renameSkill(input.originalName.trim(), updated.name);
      }

      if (typeof input.enabledByDefault === "boolean") {
        const loaded = loadSkillsCatalog(cfg.skillsDir);
        this.store.applyDefaultUpdates({ [updated.name]: input.enabledByDefault }, loaded.skills);
      }

      if (cfg.syncCliConfigs) {
        await this.syncNowUnlocked();
      }
      this.onCatalogChanged();
      return updated.name;
    });
  }

  /**
   * Permanently deletes a skill from the canonical vault, every installed CLI/Bot directory,
   * every platform disable config, and persisted state so watchers can never re-import it.
   */
  async deleteSkillEverywhere(skillName: string): Promise<void> {
    return this.runSerialized(async () => {
      const trimmed = skillName.trim();
      if (!trimmed || trimmed === "." || trimmed === "..") {
        throw new Error("Invalid skill name.");
      }

      const cfg = await this.readConfig();
      const canonicalDir = resolveSkillsDir(cfg.skillsDir);
      const realCanonicalDir = safeRealpath(canonicalDir);
      const beforeCatalog = loadSkillsCatalog(cfg.skillsDir);
      const matched = beforeCatalog.skills.find((s) => s.name === trimmed);
      const matchedDir = matched?.dirPath ?? null;
      const matchedRealDir = matchedDir ? safeRealpath(matchedDir) : null;
      const matchedBase = matchedDir ? path.basename(matchedDir) : null;
      const matchedSkillFile = matched?.skillFile ?? null;

      // Suppress watcher noise across canonical and every platform directory before mutating disk.
      this.markSelfWrite(canonicalDir);
      for (const id of SYNC_PLATFORM_IDS) {
        for (const dir of platformMeta(id).dirs) {
          this.markSelfWrite(dir);
        }
      }

      // Step 1: Purge from every installed platform (even if currently paused) before syncing.
      for (const id of SYNC_PLATFORM_IDS) {
        const meta = platformMeta(id);
        for (const dir of meta.dirs) {
          if (!existsSync(dir)) continue;
          if (safeRealpath(dir) === realCanonicalDir) continue;
          this.removeSkillFromTargetDir(dir, trimmed, matchedBase, matchedDir, matchedRealDir);
        }
        this.removeSkillFromPlatformDisableConfig(id, trimmed, matchedBase, matchedSkillFile);
      }

      // Step 2: Permanently delete from the canonical vault.
      deleteSkillFromVault(cfg.skillsDir, trimmed);

      // Step 3: Clean persisted defaults, session maps, and sync ledger.
      this.store.purgeSkill(trimmed);

      // Step 4: Refresh counts and ledger cleanly across enabled platforms.
      if (cfg.syncCliConfigs) {
        await this.syncNowUnlocked();
      }
      this.onCatalogChanged();
    });
  }

  private removeSkillFromTargetDir(
    targetDir: string,
    skillName: string,
    matchedBase: string | null,
    matchedDir: string | null,
    matchedRealDir: string | null,
  ): void {
    const resolvedTarget = path.resolve(targetDir);
    try {
      for (const entry of readdirSync(resolvedTarget)) {
        if (entry.startsWith(".")) continue;
        const fullPath = path.join(resolvedTarget, entry);
        let shouldDelete = entry === skillName || (matchedBase !== null && entry === matchedBase);

        if (!shouldDelete) {
          try {
            const st = lstatSync(fullPath);
            if (st.isSymbolicLink()) {
              const linkTarget = readlinkSync(fullPath);
              const resolvedLink = safeRealpath(fullPath);
              if (
                (matchedDir &&
                  path.resolve(resolvedTarget, linkTarget) === path.resolve(matchedDir)) ||
                (matchedRealDir && resolvedLink === matchedRealDir)
              ) {
                shouldDelete = true;
              }
            }
          } catch {
            // Ignore broken entry.
          }
        }

        if (shouldDelete) {
          this.markSelfWrite(resolvedTarget);
          rmSync(fullPath, { recursive: true, force: true });
        }
      }

      // Catch nested copies whose SKILL.md frontmatter declares the same skill name.
      for (const found of scanSkillsDirectory(resolvedTarget)) {
        if (found.name !== skillName) continue;
        const rel = path.relative(resolvedTarget, path.resolve(found.dirPath));
        if (rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel)) {
          this.markSelfWrite(resolvedTarget);
          rmSync(found.dirPath, { recursive: true, force: true });
        }
      }
    } catch {
      // Best-effort per-platform cleanup.
    }
  }

  private removeSkillFromPlatformDisableConfig(
    id: SyncPlatformId,
    skillName: string,
    matchedBase: string | null,
    matchedSkillFile: string | null,
  ): void {
    try {
      if (id === "pi") {
        const settingsPath = path.join(piAgentDir(), "settings.json");
        if (!existsSync(settingsPath)) return;
        const doc = readJsonSafe<Record<string, unknown>>(settingsPath);
        if (!doc || !Array.isArray(doc.skills)) return;
        const clearNames = new Set<string>([skillName, ...(matchedBase ? [matchedBase] : [])]);
        const normalizedFile = matchedSkillFile?.replace(/\\/g, "/") ?? null;
        const nextList = doc.skills.filter((entry): entry is string => {
          if (typeof entry !== "string") return false;
          if (entry.startsWith("!") && clearNames.has(entry.slice(1))) return false;
          if (normalizedFile && entry === `-${normalizedFile}`) return false;
          return true;
        });
        if (nextList.length === doc.skills.length) return;
        const nextDoc = { ...doc };
        if (nextList.length > 0) nextDoc.skills = nextList;
        else delete nextDoc.skills;
        this.writeAtomicIfChanged(settingsPath, `${JSON.stringify(nextDoc, null, 2)}\n`, 0o600);
        return;
      }

      if (id === "codex") {
        const tomlPath = path.join(codexHomeDir(), "config.toml");
        if (!existsSync(tomlPath)) return;
        const existing = readFileSync(tomlPath, "utf8");
        if (!existing.includes("# skillsly:start")) return;
        const prevDisabled = (this.store.getSyncLedger().disabledAppliedByPlatform.codex ?? []).filter(
          (item) => item !== skillName,
        );
        const nextToml = replaceSkillslyCodexBlock(existing, prevDisabled);
        this.writeAtomicIfChanged(tomlPath, nextToml, 0o600);
        return;
      }

      if (id === "opencode") {
        const cfgPath = path.join(openCodeConfigDir(), "opencode.json");
        if (!existsSync(cfgPath)) return;
        const doc = readJsonSafe<Record<string, unknown>>(cfgPath);
        if (!doc || typeof doc.permission !== "object" || !doc.permission || Array.isArray(doc.permission)) {
          return;
        }
        const perm = { ...(doc.permission as Record<string, unknown>) };
        if (typeof perm.skill !== "object" || !perm.skill || Array.isArray(perm.skill)) return;
        const skillPerm = { ...(perm.skill as Record<string, unknown>) };
        if (!(skillName in skillPerm)) return;
        delete skillPerm[skillName];
        const remainingKeys = Object.keys(skillPerm).filter((k) => k !== "*");
        if (remainingKeys.length === 0) {
          delete perm.skill;
          if (Object.keys(perm).length === 0) delete doc.permission;
          else doc.permission = perm;
        } else {
          perm.skill = skillPerm;
          doc.permission = perm;
        }
        this.writeAtomicIfChanged(cfgPath, `${JSON.stringify(doc, null, 2)}\n`, 0o600);
        return;
      }

      if (id === "claude") {
        const settingsPath = path.join(claudeConfigDir(), "settings.json");
        if (!existsSync(settingsPath)) return;
        const doc = readJsonSafe<Record<string, unknown>>(settingsPath);
        if (
          !doc ||
          typeof doc.skillOverrides !== "object" ||
          !doc.skillOverrides ||
          Array.isArray(doc.skillOverrides)
        ) {
          return;
        }
        const overrides = { ...(doc.skillOverrides as Record<string, unknown>) };
        if (!(skillName in overrides)) return;
        delete overrides[skillName];
        const nextDoc = { ...doc };
        if (Object.keys(overrides).length > 0) nextDoc.skillOverrides = overrides;
        else delete nextDoc.skillOverrides;
        this.writeAtomicIfChanged(settingsPath, `${JSON.stringify(nextDoc, null, 2)}\n`, 0o600);
      }
    } catch {
      // Best-effort disable config cleanup.
    }
  }

  private syncTargetSkillsDir(
    targetDir: string,
    enabledSkills: readonly ParsedSkill[],
    allCanonicalNames: ReadonlySet<string>,
    previouslyExported: ReadonlySet<string>,
    realCanonicalDir: string,
    mode: MaterializationMode,
  ): number {
    mkdirSync(targetDir, { recursive: true, mode: 0o755 });
    const enabledByName = new Map(enabledSkills.map((s) => [s.name, s]));
    let mutated = false;

    // Step A: Remove disabled/deleted skills managed by SKILLsly (never touch hidden entries like .system).
    try {
      for (const entry of readdirSync(targetDir)) {
        if (entry.startsWith(".")) continue;
        const fullPath = path.join(targetDir, entry);
        const wanted = enabledByName.get(entry);
        let st;
        try {
          st = lstatSync(fullPath);
        } catch {
          continue;
        }

        const pointsIntoCanonical =
          st.isSymbolicLink() && isSameOrInside(safeRealpath(fullPath), realCanonicalDir);
        const managedCopy = isSkillslyCopy(fullPath);

        if (!wanted) {
          if (
            pointsIntoCanonical ||
            managedCopy ||
            allCanonicalNames.has(entry) ||
            previouslyExported.has(entry)
          ) {
            if (!mutated) {
              this.markSelfWrite(targetDir);
              mutated = true;
            }
            rmSync(fullPath, { recursive: true, force: true });
          }
          continue;
        }

        if (mode === "symlink") {
          if (st.isSymbolicLink()) {
            try {
              if (
                readlinkSync(fullPath) === wanted.dirPath ||
                safeRealpath(fullPath) === safeRealpath(wanted.dirPath)
              ) {
                continue;
              }
            } catch {
              // Broken symlink; recreate in Step B.
            }
            if (!mutated) {
              this.markSelfWrite(targetDir);
              mutated = true;
            }
            rmSync(fullPath, { recursive: true, force: true });
          } else if (st.isDirectory()) {
            // Migrate SKILLsly copies or duplicated real directories into realpath-deduplicated symlinks.
            if (
              managedCopy ||
              (existsSync(path.join(wanted.dirPath, "SKILL.md")) &&
                safeRealpath(fullPath) !== safeRealpath(wanted.dirPath))
            ) {
              if (!mutated) {
                this.markSelfWrite(targetDir);
                mutated = true;
              }
              rmSync(fullPath, { recursive: true, force: true });
            }
          }
          continue;
        }

        // Copy mode: replace legacy symlinks or duplicated real directories with self-contained copies.
        if (st.isSymbolicLink()) {
          if (!mutated) {
            this.markSelfWrite(targetDir);
            mutated = true;
          }
          rmSync(fullPath, { recursive: true, force: true });
        } else if (st.isDirectory() && !managedCopy) {
          if (
            existsSync(path.join(wanted.dirPath, "SKILL.md")) &&
            safeRealpath(fullPath) !== safeRealpath(wanted.dirPath)
          ) {
            if (!mutated) {
              this.markSelfWrite(targetDir);
              mutated = true;
            }
            rmSync(fullPath, { recursive: true, force: true });
          }
        }
      }
    } catch {
      // Ignore transient readdir error.
    }

    // Step B: Materialize every enabled skill using the platform's chosen mode.
    if (mode === "symlink") {
      const linkType = process.platform === "win32" ? "junction" : undefined;
      for (const skill of enabledSkills) {
        const linkPath = path.join(targetDir, skill.name);
        try {
          lstatSync(linkPath);
          continue;
        } catch {
          // Missing symlink; create below.
        }
        if (!mutated) {
          this.markSelfWrite(targetDir);
          mutated = true;
        }
        try {
          symlinkSync(skill.dirPath, linkPath, linkType);
        } catch (err) {
          console.warn(`[skillsly] Failed to link skill "${skill.name}" into ${targetDir}:`, err);
        }
      }
      return enabledSkills.length;
    }

    for (const skill of enabledSkills) {
      const destPath = path.join(targetDir, skill.name);
      try {
        if (lstatSync(destPath).isDirectory() && !isSkillslyCopy(destPath)) continue; // User-owned dir.
      } catch {
        // Missing; copy below.
      }
      try {
        materializeSkillCopy(skill.dirPath, destPath, () => {
          if (!mutated) {
            this.markSelfWrite(targetDir);
            mutated = true;
          }
        });
      } catch (err) {
        console.warn(`[skillsly] Failed to copy skill "${skill.name}" into ${targetDir}:`, err);
      }
    }

    return enabledSkills.length;
  }

  private syncPlatformDisableOverrides(
    id: SyncPlatformId,
    enabledSkills: readonly ParsedSkill[],
    disabledSkills: readonly ParsedSkill[],
    prevDisabled: ReadonlySet<string>,
  ): void {
    const disabledNames = disabledSkills.map((s) => s.name);

    if (id === "pi") {
      const settingsPath = path.join(piAgentDir(), "settings.json");
      if (disabledSkills.length === 0 && prevDisabled.size === 0) return;
      const doc = readJsonSafe<Record<string, unknown>>(settingsPath) ?? {};
      const current = Array.isArray(doc.skills)
        ? doc.skills.filter((s): s is string => typeof s === "string")
        : [];
      const clearNames = new Set<string>([...prevDisabled]);
      const clearFiles = new Set<string>();
      for (const s of enabledSkills) {
        clearNames.add(s.name);
        clearNames.add(path.basename(s.dirPath));
        clearFiles.add(s.skillFile.replace(/\\/g, "/"));
      }
      const cleaned = current.filter((entry) => {
        if (entry.startsWith("!") && clearNames.has(entry.slice(1))) return false;
        if (entry.startsWith("-") && clearFiles.has(entry.slice(1))) return false;
        return true;
      });
      const nextList = [...new Set([...cleaned, ...buildPiDisablePatterns(disabledSkills)])];
      const nextDoc = { ...doc };
      if (nextList.length > 0) nextDoc.skills = nextList;
      else delete nextDoc.skills;
      this.writeAtomicIfChanged(settingsPath, `${JSON.stringify(nextDoc, null, 2)}\n`, 0o600);
      return;
    }

    if (id === "codex") {
      const tomlPath = path.join(codexHomeDir(), "config.toml");
      if (disabledNames.length === 0 && prevDisabled.size === 0) return;
      const existing = existsSync(tomlPath) ? readFileSync(tomlPath, "utf8") : "";
      const nextToml = replaceSkillslyCodexBlock(existing, disabledNames);
      this.writeAtomicIfChanged(tomlPath, nextToml, 0o600);
      return;
    }

    if (id === "opencode") {
      const cfgPath = path.join(openCodeConfigDir(), "opencode.json");
      if (disabledNames.length === 0 && prevDisabled.size === 0) return;
      const doc = readJsonSafe<Record<string, unknown>>(cfgPath) ?? {};
      const perm =
        doc.permission && typeof doc.permission === "object" && !Array.isArray(doc.permission)
          ? { ...(doc.permission as Record<string, unknown>) }
          : {};
      const existingSkillPerm =
        perm.skill && typeof perm.skill === "object" && !Array.isArray(perm.skill)
          ? { ...(perm.skill as Record<string, unknown>) }
          : {};
      for (const s of enabledSkills) {
        if (existingSkillPerm[s.name] === "deny") delete existingSkillPerm[s.name];
      }
      for (const prev of prevDisabled) {
        if (!disabledNames.includes(prev) && existingSkillPerm[prev] === "deny") {
          delete existingSkillPerm[prev];
        }
      }
      if (disabledNames.length > 0) {
        const nextSkillPerm: Record<string, unknown> = { "*": "allow", ...existingSkillPerm };
        for (const name of disabledNames) nextSkillPerm[name] = "deny";
        perm.skill = nextSkillPerm;
        doc.permission = perm;
      } else {
        // Clean up empty skill perm map if SKILLsly was the only writer.
        const remainingKeys = Object.keys(existingSkillPerm).filter((k) => k !== "*");
        if (remainingKeys.length === 0) {
          delete perm.skill;
          if (Object.keys(perm).length === 0) delete doc.permission;
          else doc.permission = perm;
        } else {
          perm.skill = existingSkillPerm;
          doc.permission = perm;
        }
      }
      this.writeAtomicIfChanged(cfgPath, `${JSON.stringify(doc, null, 2)}\n`, 0o600);
      return;
    }

    if (id === "claude") {
      const settingsPath = path.join(claudeConfigDir(), "settings.json");
      if (disabledNames.length === 0 && prevDisabled.size === 0) return;
      const doc = readJsonSafe<Record<string, unknown>>(settingsPath) ?? {};
      const overrides =
        doc.skillOverrides &&
        typeof doc.skillOverrides === "object" &&
        !Array.isArray(doc.skillOverrides)
          ? { ...(doc.skillOverrides as Record<string, unknown>) }
          : {};
      for (const s of enabledSkills) {
        if (overrides[s.name] === "off") delete overrides[s.name];
      }
      for (const prev of prevDisabled) {
        if (!disabledNames.includes(prev) && overrides[prev] === "off") delete overrides[prev];
      }
      for (const name of disabledNames) overrides[name] = "off";
      if (Object.keys(overrides).length > 0) doc.skillOverrides = overrides;
      else delete doc.skillOverrides;
      this.writeAtomicIfChanged(settingsPath, `${JSON.stringify(doc, null, 2)}\n`, 0o600);
    }
  }

  private buildSummary(cfg: SyncRuntimeConfig, importedCount: number): SyncSummary {
    const enabledPlatforms = this.getEnabledPlatforms(cfg);
    const ledger = this.store.getSyncLedger();
    const platforms: PlatformSyncInfo[] = SYNC_PLATFORM_IDS.map((id) => {
      const meta = platformMeta(id);
      const installed = detectPlatformInstalled(id);
      const enabled = cfg.syncCliConfigs && enabledPlatforms.has(id);
      const syncedCount =
        this.platformCounts.get(id) ?? (ledger.exportedByPlatform[id]?.length ?? 0);
      return {
        id,
        label: meta.label,
        skillsPath: shortenHome(meta.skillsPath),
        installed,
        enabled,
        syncedCount: installed && enabled ? syncedCount : 0,
        lastError: this.platformErrors.get(id) ?? null,
      };
    });

    return {
      enabled: cfg.syncCliConfigs,
      lastSyncAt: ledger.lastSyncAt,
      importedCount,
      platforms,
    };
  }

  async getStatus(): Promise<SyncSummary> {
    const cfg = await this.readConfig();
    return this.buildSummary(cfg, this.lastImportedCount);
  }

  scheduleSync(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.syncNow().catch((err) => {
        console.warn("[skillsly] Background skill sync failed:", err);
      });
    }, WATCH_DEBOUNCE_MS);
  }

  async startWatchers(): Promise<void> {
    this.stopWatchers();
    const cfg = await this.readConfig();
    const canonicalDir = path.resolve(resolveSkillsDir(cfg.skillsDir));
    const dirsToWatch = new Set<string>();

    if (existsSync(canonicalDir)) dirsToWatch.add(canonicalDir);
    for (const id of SYNC_PLATFORM_IDS) {
      if (!detectPlatformInstalled(id)) continue;
      for (const dir of platformMeta(id).dirs) {
        if (existsSync(dir)) dirsToWatch.add(path.resolve(dir));
      }
    }

    for (const dir of dirsToWatch) {
      try {
        // Canonical watch is recursive so edits inside a skill refresh the fanned-out copies.
        const watcher = watch(dir, { persistent: false, recursive: dir === canonicalDir }, (_eventType, filename) => {
          const name = typeof filename === "string" ? filename : "";
          if (name.startsWith(".skillsly-") || name === ".DS_Store") return;
          if (this.isSelfWrite(dir) || (name && this.isSelfWrite(path.join(dir, name)))) return;
          if (dir === canonicalDir) {
            this.onCatalogChanged();
          }
          this.scheduleSync();
        });
        watcher.on("error", () => {
          // Ignore transient watcher errors.
        });
        this.watchers.push(watcher);
      } catch {
        // Best-effort directory watch.
      }
    }
  }

  stopWatchers(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    for (const watcher of this.watchers) {
      try {
        watcher.close();
      } catch {
        // Ignore.
      }
    }
    this.watchers = [];
  }
}
