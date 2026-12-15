import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface MaterializedBinaries {
  nodeBin: string;
  wrapScript: string;
  binDir: string;
}

export function paseoHomeDir(): string {
  return process.env.PASEO_HOME?.trim() || path.join(homedir(), ".paseo");
}

export function skillslyDataDir(): string {
  return path.join(paseoHomeDir(), "plugin-data", "skillsly");
}

function isExecutableFile(filePath: string): boolean {
  try {
    const st = statSync(filePath);
    if (!st.isFile()) return false;
    if (process.platform === "win32") return true;
    return (st.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

function isUsableNodeBinary(candidate: string): boolean {
  if (!candidate || !isExecutableFile(candidate)) return false;
  const lower = candidate.toLowerCase();
  if (
    lower.includes("paseo helper") ||
    lower.includes("electron") ||
    lower.includes(".app/contents/frameworks")
  ) {
    return false;
  }
  const base = path.basename(lower);
  return base === "node" || base === "node.exe";
}

export function resolveSystemNodeBin(): string {
  const fromEnv = process.env.SKILLSLY_NODE_BIN?.trim();
  if (fromEnv && isUsableNodeBinary(fromEnv)) return fromEnv;

  if (isUsableNodeBinary(process.execPath)) {
    return process.execPath;
  }

  const exeName = process.platform === "win32" ? "node.exe" : "node";
  const pathEnv = process.env.PATH || "";
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, exeName);
    if (isUsableNodeBinary(candidate)) return candidate;
  }

  const home = homedir();
  const fallbacks =
    process.platform === "win32"
      ? [
          "C:\\Program Files\\nodejs\\node.exe",
          path.join(home, "AppData", "Roaming", "nvm", "current", "node.exe"),
        ]
      : [
          path.join(home, ".local", "bin", "node"),
          path.join(home, ".local", "node-current", "bin", "node"),
          path.join(home, ".local", "share", "pi-node", "current", "bin", "node"),
          "/opt/homebrew/bin/node",
          "/usr/local/bin/node",
          "/usr/bin/node",
          path.join(home, ".volta", "bin", "node"),
          path.join(home, ".fnm", "current", "bin", "node"),
          path.join(home, ".nvm", "current", "bin", "node"),
        ];

  for (const candidate of fallbacks) {
    if (isUsableNodeBinary(candidate)) return candidate;
  }
  return "node";
}

export function resolveExecutableOnHost(
  name: string,
  extraCandidates: readonly string[] = [],
): string | null {
  const exeName = process.platform === "win32" && !name.endsWith(".exe") ? `${name}.exe` : name;
  for (const candidate of extraCandidates) {
    if (candidate && isExecutableFile(candidate)) return candidate;
  }
  const pathEnv = process.env.PATH || "";
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, exeName);
    if (isExecutableFile(candidate)) return candidate;
  }
  const home = homedir();
  const commonDirs =
    process.platform === "win32"
      ? []
      : [
          path.join(home, ".local", "bin"),
          path.join(home, ".opencode", "bin"),
          "/opt/homebrew/bin",
          "/usr/local/bin",
          "/usr/bin",
        ];
  for (const dir of commonDirs) {
    const candidate = path.join(dir, exeName);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

export function findPluginRootSync(): string | null {
  const candidates: string[] = [];
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    candidates.push(here, path.resolve(here, ".."), path.resolve(here, "../.."));
  } catch {
    // Ignore when bundled without file URL.
  }
  candidates.push(process.cwd());

  const home = paseoHomeDir();
  try {
    const cfgPath = path.join(home, "config.json");
    if (existsSync(cfgPath)) {
      const cfg = JSON.parse(readFileSync(cfgPath, "utf8")) as {
        plugins?: Record<string, { path?: string; directory?: string; source?: string }>;
      };
      const entry = cfg.plugins?.skillsly;
      if (entry?.path) candidates.push(entry.path);
      if (entry?.directory) candidates.push(entry.directory);
      if (entry?.source && path.isAbsolute(entry.source)) candidates.push(entry.source);
    }
  } catch {
    // Ignore config read failures.
  }

  const managedDir = path.join(home, "plugins", "skillsly");
  if (existsSync(managedDir)) {
    try {
      for (const sub of readdirSync(managedDir, { withFileTypes: true })) {
        if (!sub.isDirectory()) continue;
        candidates.push(
          path.join(managedDir, sub.name, "checkout"),
          path.join(managedDir, sub.name, "node_modules", "skillsly"),
          path.join(managedDir, sub.name),
        );
      }
    } catch {
      // Ignore unreadable managed dir.
    }
  }

  for (const dir of candidates) {
    if (
      existsSync(path.join(dir, "paseo-plugin.json")) &&
      existsSync(path.join(dir, "server", "wrap-launcher.mjs"))
    ) {
      return dir;
    }
  }
  return null;
}

function copyScriptIfChanged(sourcePath: string, destPath: string): void {
  const sourceContent = readFileSync(sourcePath, "utf8");
  if (existsSync(destPath)) {
    try {
      if (readFileSync(destPath, "utf8") === sourceContent) return;
    } catch {
      // Rewrite below.
    }
  }
  mkdirSync(path.dirname(destPath), { recursive: true, mode: 0o700 });
  const tmp = `${destPath}.${process.pid}.tmp`;
  writeFileSync(tmp, sourceContent, { encoding: "utf8", mode: 0o755 });
  renameSync(tmp, destPath);
  if (process.platform !== "win32") {
    try {
      chmodSync(destPath, 0o755);
    } catch {
      // Best-effort executable bit.
    }
  }
}

let cachedBins: MaterializedBinaries | null = null;

export function ensureRuntimeBinaries(): MaterializedBinaries | null {
  if (cachedBins && existsSync(cachedBins.wrapScript)) {
    return cachedBins;
  }
  const root = findPluginRootSync();
  if (!root) return null;

  const binDir = path.join(skillslyDataDir(), "bin");
  const wrapSrc = path.join(root, "server", "wrap-launcher.mjs");
  if (!existsSync(wrapSrc)) return null;

  const wrapScript = path.join(binDir, "wrap-launcher.mjs");
  copyScriptIfChanged(wrapSrc, wrapScript);

  cachedBins = {
    nodeBin: resolveSystemNodeBin(),
    wrapScript,
    binDir,
  };
  return cachedBins;
}
