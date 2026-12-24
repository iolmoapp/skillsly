import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { DEFAULT_SKILLS_DIR } from "../shared/contracts";

export interface ParsedSkill {
  name: string;
  description?: string;
  pack?: string;
  dirPath: string;
  skillFile: string;
  relPath: string;
  defaultEnabled: boolean;
}

export interface LoadedSkillsCatalog {
  skillsDir: string;
  dirExists: boolean;
  skills: ParsedSkill[];
}

const MAX_SCAN_DEPTH = 3;
const SKIP_DIR_NAMES = new Set(["node_modules", ".git", ".hg", ".svn", "__pycache__"]);

export function expandHomePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return path.join(homedir(), ".agents", "skills");
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(homedir(), trimmed.slice(2));
  }
  return trimmed;
}

export function resolveSkillsDir(configuredDir?: string): string {
  const fromEnv = process.env.SKILLSLY_DIR?.trim();
  if (fromEnv) return expandHomePath(fromEnv);
  return expandHomePath(configuredDir?.trim() || DEFAULT_SKILLS_DIR);
}

export function readJsonSafe<T>(filePath: string): T | undefined {
  if (!existsSync(filePath)) return undefined;
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as T;
  } catch {
    return undefined;
  }
}

function unquoteYaml(raw: string): string {
  const t = raw.trim();
  if (
    (t.startsWith('"') && t.endsWith('"') && t.length >= 2) ||
    (t.startsWith("'") && t.endsWith("'") && t.length >= 2)
  ) {
    return t.slice(1, -1).trim();
  }
  return t;
}

export function parseSkillFrontmatter(markdown: string): {
  name?: string;
  description?: string;
} {
  const match = markdown.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return {};
  const yaml = match[1] ?? "";
  const lines = yaml.split(/\r?\n/);

  let name: string | undefined;
  let description: string | undefined;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1]!.toLowerCase();
    const rawVal = kv[2]!.trim();

    if (key !== "name" && key !== "description") continue;

    if (rawVal === ">" || rawVal === "|-" || rawVal === "|" || rawVal === ">-") {
      const collected: string[] = [];
      while (i + 1 < lines.length && (/^\s+/.test(lines[i + 1]!) || lines[i + 1]!.trim() === "")) {
        i += 1;
        const part = lines[i]!.trim();
        if (part) collected.push(part);
      }
      const joined = collected.join(" ").replace(/\s+/g, " ").trim();
      if (key === "name" && joined) name = joined;
      if (key === "description" && joined) description = joined;
    } else if (rawVal) {
      const cleaned = unquoteYaml(rawVal).replace(/\s+/g, " ").trim();
      if (key === "name" && cleaned) name = cleaned;
      if (key === "description" && cleaned) description = cleaned;
    }
  }

  return { name, description };
}

function sanitizeSkillName(raw: string, fallback: string): string {
  const cleaned = raw.trim().replace(/[\\/]/g, "-");
  if (!cleaned || cleaned === "." || cleaned === "..") return fallback;
  return cleaned;
}

export function scanSkillsDirectory(rootDir: string): ParsedSkill[] {
  if (!existsSync(rootDir)) return [];
  const byName = new Map<string, ParsedSkill>();
  const seenRealDirs = new Set<string>();

  function walk(dir: string, depth: number, topPack?: string): void {
    if (depth > MAX_SCAN_DEPTH) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.name.startsWith(".") || SKIP_DIR_NAMES.has(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      let isDir = entry.isDirectory();
      if (entry.isSymbolicLink()) {
        try {
          isDir = statSync(fullPath).isDirectory();
        } catch {
          // Skip broken symlinks safely.
          continue;
        }
      }
      if (!isDir) continue;

      const skillFile = path.join(fullPath, "SKILL.md");
      if (existsSync(skillFile)) {
        let realDir = fullPath;
        try {
          realDir = realpathSync(fullPath);
        } catch {
          // Keep fullPath if realpath fails.
        }
        if (seenRealDirs.has(realDir)) continue;
        seenRealDirs.add(realDir);

        let meta: { name?: string; description?: string } = {};
        try {
          meta = parseSkillFrontmatter(readFileSync(skillFile, "utf8"));
        } catch {
          // Ignore unreadable frontmatter; still index by directory name.
        }

        const name = sanitizeSkillName(meta.name || entry.name, entry.name);
        if (byName.has(name)) continue;

        const relPath = path.relative(rootDir, fullPath).replace(/\\/g, "/");
        byName.set(name, {
          name,
          ...(meta.description ? { description: meta.description } : {}),
          ...(topPack ? { pack: topPack } : {}),
          dirPath: fullPath,
          skillFile,
          relPath,
          defaultEnabled: true,
        });
      } else {
        walk(fullPath, depth + 1, depth === 0 ? entry.name : topPack);
      }
    }
  }

  walk(rootDir, 0);
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function loadSkillsCatalog(configuredDir?: string): LoadedSkillsCatalog {
  const skillsDir = resolveSkillsDir(configuredDir);
  const dirExists = existsSync(skillsDir);
  if (!dirExists) {
    return { skillsDir, dirExists: false, skills: [] };
  }
  return {
    skillsDir,
    dirExists: true,
    skills: scanSkillsDirectory(skillsDir),
  };
}

export const VALID_SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function validateSkillName(raw: string): string {
  const trimmed = raw.trim();
  if (!VALID_SKILL_NAME.test(trimmed) || trimmed === "." || trimmed === "..") {
    throw new Error(
      "Skill name must start with a letter or digit and use only letters, digits, '.', '_', or '-' (max 64 chars).",
    );
  }
  return trimmed;
}

function isStrictlyInsideDir(candidate: string, parentDir: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(candidate));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function buildSkillMarkdown(name: string, description: string | undefined, rawInstructions: string): string {
  const trimmedBody = rawInstructions.trim();
  const frontmatterMatch = trimmedBody.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  let body = trimmedBody;
  let effectiveDescription = description?.trim() || undefined;

  if (frontmatterMatch) {
    const parsed = parseSkillFrontmatter(trimmedBody);
    if (!effectiveDescription && parsed.description) {
      effectiveDescription = parsed.description;
    }
    body = trimmedBody.slice(frontmatterMatch[0].length).trim();
  }

  const lines = ["---", `name: ${name}`];
  if (effectiveDescription) {
    lines.push(`description: ${JSON.stringify(effectiveDescription)}`);
  }
  lines.push("---", "");
  if (body) lines.push(body, "");
  return lines.join("\n");
}

/**
 * Creates a brand-new skill atomically inside the canonical vault directory.
 */
export function createSkillInVault(
  configuredDir: string | undefined,
  input: { name: string; description?: string; instructions: string },
): { skillsDir: string; dirPath: string; name: string } {
  const name = validateSkillName(input.name);
  const instructions = input.instructions.trim();
  if (!instructions) {
    throw new Error("Skill instructions cannot be empty.");
  }

  const skillsDir = resolveSkillsDir(configuredDir);
  const existing = loadSkillsCatalog(configuredDir);
  if (existing.skills.some((s) => s.name === name)) {
    throw new Error(`Skill "${name}" already exists.`);
  }

  const destDir = path.resolve(skillsDir, name);
  if (!isStrictlyInsideDir(destDir, skillsDir)) {
    throw new Error("Invalid skill destination path.");
  }
  if (existsSync(destDir)) {
    throw new Error(`A folder named "${name}" already exists in ${skillsDir}.`);
  }

  mkdirSync(skillsDir, { recursive: true, mode: 0o755 });
  const content = buildSkillMarkdown(name, input.description, instructions);
  const tmpDir = path.join(skillsDir, `.skillsly-create-${name}-${process.pid}`);
  try {
    rmSync(tmpDir, { recursive: true, force: true });
    mkdirSync(tmpDir, { recursive: true, mode: 0o755 });
    writeFileSync(path.join(tmpDir, "SKILL.md"), content, { encoding: "utf8", mode: 0o644 });
    renameSync(tmpDir, destDir);
    return { skillsDir, dirPath: destDir, name };
  } catch (err) {
    rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }
}

/**
 * Reads an existing skill's editable metadata and markdown body from the canonical vault.
 */
export function readSkillDetailFromVault(
  configuredDir: string | undefined,
  skillName: string,
): {
  name: string;
  description: string;
  instructions: string;
  relPath: string;
  pack?: string;
  dirPath: string;
  skillFile: string;
} {
  const trimmed = skillName.trim();
  const catalog = loadSkillsCatalog(configuredDir);
  const matched = catalog.skills.find((s) => s.name === trimmed);
  if (!matched || !existsSync(matched.skillFile)) {
    throw new Error(`Skill "${trimmed}" was not found.`);
  }
  const raw = readFileSync(matched.skillFile, "utf8");
  const frontmatterMatch = raw.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  const meta = parseSkillFrontmatter(raw);
  const body = frontmatterMatch ? raw.slice(frontmatterMatch[0].length).trim() : raw.trim();
  return {
    name: matched.name,
    description: meta.description ?? matched.description ?? "",
    instructions: body,
    relPath: matched.relPath,
    ...(matched.pack ? { pack: matched.pack } : {}),
    dirPath: matched.dirPath,
    skillFile: matched.skillFile,
  };
}

/**
 * Updates an existing skill's SKILL.md (and safely renames its folder if the name changed)
 * inside the canonical vault, preserving any sibling scripts or assets inside the folder.
 */
export function updateSkillInVault(
  configuredDir: string | undefined,
  input: { originalName: string; name: string; description?: string; instructions: string },
): {
  skillsDir: string;
  dirPath: string;
  previousDirPath: string;
  name: string;
  renamed: boolean;
} {
  const originalName = input.originalName.trim();
  const nextName = validateSkillName(input.name);
  const instructions = input.instructions.trim();
  if (!instructions) {
    throw new Error("Skill instructions cannot be empty.");
  }

  const skillsDir = resolveSkillsDir(configuredDir);
  const catalog = loadSkillsCatalog(configuredDir);
  const matched = catalog.skills.find((s) => s.name === originalName);
  if (!matched || !existsSync(matched.skillFile)) {
    throw new Error(`Skill "${originalName}" was not found.`);
  }
  if (!isStrictlyInsideDir(matched.dirPath, skillsDir)) {
    throw new Error(`Refusing to edit skill outside ${skillsDir}.`);
  }

  const renamed = nextName !== originalName;
  if (renamed && catalog.skills.some((s) => s.name === nextName)) {
    throw new Error(`Skill "${nextName}" already exists.`);
  }

  let targetDir = matched.dirPath;
  if (renamed) {
    const parentDir = path.dirname(matched.dirPath);
    const candidateDir = path.resolve(parentDir, nextName);
    if (!isStrictlyInsideDir(candidateDir, skillsDir)) {
      throw new Error("Invalid destination path for renamed skill.");
    }
    if (existsSync(candidateDir) && path.resolve(candidateDir) !== path.resolve(matched.dirPath)) {
      throw new Error(`A folder named "${nextName}" already exists in ${parentDir}.`);
    }
    renameSync(matched.dirPath, candidateDir);
    targetDir = candidateDir;
  }

  const content = buildSkillMarkdown(nextName, input.description, instructions);
  const targetSkillFile = path.join(targetDir, "SKILL.md");
  const tmpFile = `${targetSkillFile}.skillsly.${process.pid}.tmp`;
  writeFileSync(tmpFile, content, { encoding: "utf8", mode: 0o644 });
  renameSync(tmpFile, targetSkillFile);

  return {
    skillsDir,
    dirPath: targetDir,
    previousDirPath: matched.dirPath,
    name: nextName,
    renamed,
  };
}

/**
 * Permanently removes a skill directory from the canonical vault, verifying strict containment.
 */
export function deleteSkillFromVault(
  configuredDir: string | undefined,
  skillName: string,
): { skillsDir: string; removedDir: string | null; removedSkillFile: string | null } {
  const trimmed = skillName.trim();
  if (!trimmed || trimmed === "." || trimmed === "..") {
    throw new Error("Invalid skill name.");
  }

  const skillsDir = resolveSkillsDir(configuredDir);
  if (!existsSync(skillsDir)) {
    return { skillsDir, removedDir: null, removedSkillFile: null };
  }

  const catalog = loadSkillsCatalog(configuredDir);
  const matched = catalog.skills.find((s) => s.name === trimmed);
  let targetDir: string | null = matched?.dirPath ?? null;
  const removedSkillFile = matched?.skillFile ?? null;

  if (!targetDir && !trimmed.includes("/") && !trimmed.includes("\\")) {
    const candidate = path.resolve(skillsDir, trimmed);
    if (isStrictlyInsideDir(candidate, skillsDir) && existsSync(candidate)) {
      targetDir = candidate;
    }
  }

  if (!targetDir) {
    return { skillsDir, removedDir: null, removedSkillFile: null };
  }

  // Enforce strict containment against both configured and resolved realpath roots.
  if (!isStrictlyInsideDir(targetDir, skillsDir)) {
    throw new Error(`Refusing to delete path outside ${skillsDir}.`);
  }
  rmSync(targetDir, { recursive: true, force: true });
  return { skillsDir, removedDir: targetDir, removedSkillFile };
}

const SKILL_COPY_MARKER = ".skillsly-copy.json";

/** Content fingerprint (paths, sizes, mtimes) of a skill dir, following symlinks. */
export function skillDirFingerprint(dir: string): string {
  const hash = createHash("sha1");
  const walk = (abs: string, rel: string, depth: number): void => {
    if (depth > 12) return;
    let entries: string[];
    try {
      entries = readdirSync(abs).sort();
    } catch {
      return;
    }
    for (const name of entries) {
      if (name === SKILL_COPY_MARKER) continue;
      const full = path.join(abs, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      const relPath = rel ? `${rel}/${name}` : name;
      if (st.isDirectory()) {
        hash.update(`d:${relPath}\n`);
        walk(full, relPath, depth + 1);
      } else {
        hash.update(`f:${relPath}:${st.size}:${Math.floor(st.mtimeMs)}\n`);
      }
    }
  };
  walk(dir, "", 0);
  return hash.digest("hex");
}

/** True when destPath is a real-directory copy that SKILLsly materialized. */
export function isSkillslyCopy(destPath: string): boolean {
  try {
    return !lstatSync(destPath).isSymbolicLink() && existsSync(path.join(destPath, SKILL_COPY_MARKER));
  } catch {
    return false;
  }
}

/**
 * Places a real, self-contained copy of a skill at destPath (replacing any symlink or stale copy).
 * Harnesses resolve symlinks before permission checks, so links into protected dirs like ~/.agents get denied.
 * Returns true when the destination was (re)written.
 */
export function materializeSkillCopy(
  sourceDir: string,
  destPath: string,
  beforeWrite?: () => void,
): boolean {
  const source = path.resolve(sourceDir);
  const fingerprint = skillDirFingerprint(source);
  try {
    const st = lstatSync(destPath);
    if (!st.isSymbolicLink() && st.isDirectory()) {
      const marker = JSON.parse(readFileSync(path.join(destPath, SKILL_COPY_MARKER), "utf8")) as {
        source?: string;
        fingerprint?: string;
      };
      if (marker.source === source && marker.fingerprint === fingerprint) return false;
    }
  } catch {
    // Missing, unmarked, or unreadable destination; (re)copy below.
  }

  const parent = path.dirname(destPath);
  beforeWrite?.();
  mkdirSync(parent, { recursive: true, mode: 0o755 });
  const tmpDir = path.join(parent, `.skillsly-copy-${path.basename(destPath)}-${process.pid}`);
  try {
    rmSync(tmpDir, { recursive: true, force: true });
    cpSync(source, tmpDir, { recursive: true, dereference: true });
    writeFileSync(
      path.join(tmpDir, SKILL_COPY_MARKER),
      `${JSON.stringify({ source, fingerprint })}\n`,
      { encoding: "utf8", mode: 0o644 },
    );
    rmSync(destPath, { recursive: true, force: true });
    renameSync(tmpDir, destPath);
    return true;
  } catch (err) {
    rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }
}

/**
 * Copies a newly discovered external skill directory atomically into the canonical vault.
 * Dereferences internal symlinks so the canonical copy remains completely self-contained.
 */
export function importSkillDirIntoVault(
  canonicalVaultDir: string,
  skillName: string,
  sourceSkillDir: string,
): string | null {
  const safeName = sanitizeSkillName(skillName, path.basename(sourceSkillDir));
  const destDir = path.join(canonicalVaultDir, safeName);
  if (existsSync(destDir)) return null;
  if (!existsSync(path.join(sourceSkillDir, "SKILL.md"))) return null;

  mkdirSync(canonicalVaultDir, { recursive: true, mode: 0o755 });
  const tmpDir = path.join(canonicalVaultDir, `.skillsly-import-${safeName}-${process.pid}`);
  try {
    rmSync(tmpDir, { recursive: true, force: true });
    cpSync(sourceSkillDir, tmpDir, { recursive: true, dereference: true });
    renameSync(tmpDir, destDir);
    return destDir;
  } catch (err) {
    rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }
}
