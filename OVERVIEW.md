SKILLsly gives every Paseo agent, subagent, Bot, and standalone terminal CLI one shared agent skills catalog — letting you create brand-new shared skills, toggle them per session, sync bidirectionally across platforms, and permanently delete skills everywhere with confirmation right from Paseo's top-left sidebar or Settings.

Maintain your skills once in `~/.agents/skills` (or add a skill on any CLI or Paseo Bot) and keep Antigravity, Gemini (`antigravitly`), Pi, OpenCode, Codex, Claude Code, and Paseo Bots synchronized automatically.

## Per-session switches and general defaults

Click or tap the **SKILLsly** pill above the composer on Desktop, Web, iOS, or Android to enable or disable any skill for the current Paseo session only — both in brand-new draft conversations (before sending the first message, right beside **Import session** and **MCPsly**, and on the New Workspace screen) and in active sessions.

- Changes in the **SKILLsly** pill apply only to the current session (never overwriting your general defaults or standalone CLI skills).
- In a new draft conversation, your switches apply once when your first message creates that session.
- In an active session, changes apply immediately when idle (batch-debounced so flipping several switches triggers one clean reload). If a turn is running, SKILLsly waits and applies automatically as soon as the turn finishes, or immediately if you tap **Apply now**.
- Future sessions, Paseo Bots, and standalone terminal CLIs inherit the general defaults configured from the top-left **SKILLsly** sidebar item (available across Desktop, Web, iOS, and Android; toggleable under **Settings → Sidebar**), **Settings → Plugins → SKILLsly**, or the **Settings** button inside the **SKILLsly** pill.
- On Desktop and Web the pill opens an anchored popover; on iOS and Android it opens a native bottom sheet. Live changes sync across connected devices automatically.
- Use `/skillsly [on|off|toggle <name> | all on|off | reload]` or the **SKILLsly: Manage shared skills** Command Center action for keyboard control.

## Bidirectional CLI & Bot sync (with OpenCode support)

When **Bidirectional sync across terminal CLIs & Bots** is enabled in **Settings → Plugins → SKILLsly** (on by default, with per-platform switches and a **Sync now** button):

- **Recursive skill discovery:** Scans `~/.agents/skills` (including nested multi-skill packs up to depth 3), parses each `SKILL.md` frontmatter (`name` and `description`), and exposes every skill cleanly by name.
- **Standalone CLI & Bot parity:** Mirrors your General Settings enabled skills using realpath-deduplicated symlinks for CLIs that also scan `~/.agents/skills` (preventing duplicate skill collisions while preserving built-in folders such as Codex `.system`), self-contained auto-refreshed copies for Antigravity and Paseo Bots (staying clear of Antigravity's `~/.agents` path boundary), and platform-native disable entries when a skill is turned off:
  - **Pi CLI** (`~/.pi/agent/skills` + `~/.pi/agent/settings.json` skill exclusions)
  - **OpenCode** (`~/.config/opencode/skills` + `~/.config/opencode/opencode.json` `permission.skill`)
  - **Antigravity CLI** (`~/.gemini/config/skills`)
  - **Gemini (Antigravitly)** (`$PASEO_HOME/plugin-data/antigravitly/skills` + per-session `SKILLSLY_SKILLS_DIR` isolation)
  - **Codex CLI** (`~/.codex/skills` + `# skillsly:start ... # skillsly:end` `[[skills.config]]` block in `~/.codex/config.toml`)
  - **Claude Code CLI** (`~/.claude/skills` + `skillOverrides` in `~/.claude/settings.json`)
  - **Paseo Bots** (`$PASEO_HOME/plugin-data/personal-assistants/bots/*/workspace/.agents/skills`)
- **Add once, sync everywhere:** Use **+ Add skill** in SKILLsly Settings to create a brand-new shared skill (`SKILL.md`) right inside Paseo and propagate it to every enabled platform immediately. Directory watchers also detect any new skill added to Pi, OpenCode, Antigravity, Codex, Claude Code, or a Paseo Bot, copy it atomically into `~/.agents/skills`, and propagate it everywhere automatically.
- **Remove from everywhere:** Click or tap the trash icon beside any skill's switch in SKILLsly Settings to confirm permanent removal from `~/.agents/skills`, every synced CLI & Bot directory, and platform disable overrides without watcher re-import.
- **Per-session Paseo isolation (cooperates with MCPsly):** Paseo sessions run with per-session shadow directories under `$PASEO_HOME/plugin-data/skillsly/sessions/<agentId>/` (`PI_CODING_AGENT_DIR`, `CODEX_HOME`, `OPENCODE_CONFIG_DIR`, `CLAUDE_CONFIG_DIR` via symlinks, and `PASEO_AGY_GEMINI_DIR` / `--gemini-dir` via real copies for Antigravity), automatically cleaned up when sessions archive. Turning a skill off in one Paseo session hides it from that session even on providers that scan `~/.agents/skills` natively, while leaving standalone CLIs and other sessions untouched.

## Setup

Requires Paseo 0.20.3 or later on both daemon and app, and works on macOS, Linux, Windows, Web, iOS, and Android.

1. Place skill directories containing `SKILL.md` in `~/.agents/skills` (or let SKILLsly import existing skills automatically from your installed CLIs or Paseo Bots), or set a custom folder path from the **SKILLsly** sidebar screen or **Settings → Plugins → SKILLsly** (or via `SKILLSLY_DIR`).
2. Configure default skills and per-platform sync toggles from the **SKILLsly** sidebar screen or **Settings → Plugins → SKILLsly**.
3. Override any skill per Paseo session from the **SKILLsly** composer pill — standalone terminal CLIs continue using your General Settings defaults.

## Data, permissions, and limits

SKILLsly runs locally on the daemon host with zero external runtime dependencies and makes no outbound network requests. It reads and writes your configured skills directory (`~/.agents/skills`), watches and manages skill links/copies and disabled-skill entries across enabled platforms (`~/.pi/agent/{skills,settings.json}`, `~/.gemini/config/skills`, `~/.codex/{skills,config.toml}`, `~/.config/opencode/{skills,opencode.json}`, `~/.claude/{skills,settings.json}`, and `$PASEO_HOME/plugin-data/personal-assistants/bots/*/workspace/.agents/skills`), and stores state, launcher helper, and per-session shadow directories under `$PASEO_HOME/plugin-data/skillsly/`.

If another plugin already supplies a launch `wrap` (such as MCPsly), SKILLsly leaves that `wrap` intact and passes `PASEO_AGY_GEMINI_DIR` so both plugins compose cleanly without conflict.

On draft conversations (before the first message is sent), the New Workspace screen, and local plugin tiles in **Settings → Plugins**, SKILLsly wraps the shared `react/jsx-runtime` defensively to display the matching **SKILLsly** pill and logo. If a future Paseo release changes those internals, the pill continues working on all active sessions alongside `/skillsly` and Settings.
