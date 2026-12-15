import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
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
