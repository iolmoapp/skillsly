#!/usr/bin/env node
// SKILLsly process launcher wrapper: isolates Paseo sessions for per-session skills (cooperates via PASEO_AGY_GEMINI_DIR).
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const mode = process.argv[2];
let cmdIndex = 3;
let geminiDir = null;

if (mode === "--gemini-dir") {
  geminiDir = process.argv[3] || null;
  cmdIndex = 4;
} else if (mode === "--passthrough") {
  cmdIndex = 3;
} else {
  process.stderr.write("Usage: wrap-launcher.mjs (--passthrough | --gemini-dir <dir>) <cmd> [...args]\n");
  process.exit(2);
}

const rawCommand = process.argv[cmdIndex];
if (!rawCommand) {
  process.stderr.write("wrap-launcher.mjs: missing command\n");
  process.exit(2);
}

function isExecutable(filePath) {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return false;
    if (process.platform === "win32") return true;
    return (st.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

function resolveCommand(cmd) {
  if (cmd.includes("/") || cmd.includes("\\")) return cmd;
  const exeName = process.platform === "win32" && !cmd.endsWith(".exe") ? `${cmd}.exe` : cmd;
  const home = os.homedir();
  const pathDirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  const extraDirs =
    process.platform === "win32"
      ? []
      : [
          path.join(home, ".opencode", "bin"),
          path.join(home, ".local", "bin"),
          "/opt/homebrew/bin",
          "/usr/local/bin",
          "/usr/bin",
        ];
  for (const dir of [...pathDirs, ...extraDirs]) {
    const candidate = path.join(dir, exeName);
    if (isExecutable(candidate)) return candidate;
  }
  return cmd;
}

const command = resolveCommand(rawCommand);
const args = process.argv.slice(cmdIndex + 1);
const baseName = path.basename(command).replace(/\.exe$/i, "");
const effectiveGeminiDir = process.env.PASEO_AGY_GEMINI_DIR?.trim() || geminiDir;

if (effectiveGeminiDir && baseName === "agy" && args[0] === "acp") {
  const hasGeminiFlag = args.some(
    (arg) =>
      arg === "--gemini-dir" ||
      arg.startsWith("--gemini-dir=") ||
      arg === "--gemini_dir" ||
      arg.startsWith("--gemini_dir="),
  );
  if (!hasGeminiFlag) {
    args.splice(1, 0, "--gemini-dir", effectiveGeminiDir);
  }
}

const child = spawn(command, args, { stdio: "inherit" });

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    try {
      child.kill(signal);
    } catch {
      // Child already exited.
    }
  });
}

child.on("error", (err) => {
  process.stderr.write(`wrap-launcher.mjs: failed to launch ${command}: ${err.message}\n`);
  process.exit(127);
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
  } else {
    process.exit(code ?? 0);
  }
});
