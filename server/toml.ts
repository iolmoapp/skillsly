const START_MARKER = "# skillsly:start";
const END_MARKER = "# skillsly:end";

/**
 * Strips any existing `# skillsly:start ... # skillsly:end` block from Codex `config.toml`
 * while preserving `# freellmapi:start..end`, `# mcpsly:start..end`, and every user section verbatim.
 */
export function stripSkillslyCodexBlock(tomlText: string): string {
  const lines = tomlText.split(/\r?\n/);
  const out: string[] = [];
  let inManaged = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === START_MARKER) {
      inManaged = true;
      continue;
    }
    if (trimmed === END_MARKER) {
      inManaged = false;
      continue;
    }
    if (inManaged) continue;
    out.push(line);
  }

  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd()
    .concat(out.some((l) => l.trim().length > 0) ? "\n" : "");
}

/**
 * Renders `[[skills.config]]` disabled entries for Codex `config.toml` so skills disabled in
 * SKILLsly are hidden even if Codex scans `~/.agents/skills/` directly.
 */
export function replaceSkillslyCodexBlock(
  tomlText: string,
  disabledSkillNames: readonly string[],
): string {
  const base = stripSkillslyCodexBlock(tomlText);
  if (disabledSkillNames.length === 0) return base;

  const lines: string[] = [START_MARKER];
  for (const name of [...disabledSkillNames].sort()) {
    lines.push("[[skills.config]]");
    lines.push(`name = ${JSON.stringify(name)}`);
    lines.push("enabled = false");
    lines.push("");
  }
  lines.push(END_MARKER);
  const block = `${lines.join("\n")}\n`;
  if (!base.trim()) return block;
  return `${base.trimEnd()}\n\n${block}`;
}
