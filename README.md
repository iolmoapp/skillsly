# SKILLsly

One shared agent skills catalog to create, toggle, sync, and delete skills everywhere — with bidirectional CLI/Bot sync, a top-left sidebar screen, and a per-session switch pill for every [Paseo](https://paseo.sh) agent, subagent, Bot, and standalone terminal CLI across Desktop, Web, iOS, and Android.

![SKILLsly Hero](assets/hero.png)

## Features

- **Single source of truth for every skill:** Scans `~/.agents/skills` recursively (including nested skill packs) and syncs enabled skills across Antigravity, Gemini (`antigravitly`), Pi, OpenCode, Codex, Claude Code, and Paseo Bots.
- **Bidirectional CLI & Bot synchronization:** Keeps `~/.pi/agent/skills`, `~/.config/opencode/skills`, `~/.codex/skills` (preserving `.system`), and `~/.claude/skills` in sync via realpath-deduplicated symlinks (zero duplicate-skill collisions with `~/.agents/skills`), while fanning out auto-refreshed real copies for `~/.gemini/config/skills` (Antigravity) and Paseo Bot workspaces (avoiding Antigravity's `~/.agents` path boundary) alongside native disable rules. Adding a skill on any platform imports it into `~/.agents/skills` and syncs it everywhere automatically.
- **Per-session Paseo isolation (cooperates with MCPsly):** Per-session shadow config directories (`PI_CODING_AGENT_DIR`, `CODEX_HOME`, `OPENCODE_CONFIG_DIR`, `CLAUDE_CONFIG_DIR`, `PASEO_AGY_GEMINI_DIR` / `--gemini-dir`) let you disable any skill for one Paseo session without affecting other sessions or standalone terminal CLIs.
- **In-session & pre-send `SKILLsly` composer pill (session-only):** Toggle any skill right above the composer for **this session only** — before sending the first message in a new conversation (beside **Import session** and **MCPsly**, and on the New Workspace screen) as well as in any active session.
- **Desktop, Web, iOS & Android:** 100% React Native & Paseo UI components — anchored popover on Desktop/Web, native bottom sheet on iOS/Android, with search filtering, batch `All on` / `All off`, per-platform sync controls, and real-time cross-device sync.
- **Create & delete everywhere from Settings:** Add a brand-new shared `SKILL.md` directly from the SKILLsly screen (`+ Add skill`) to fan it out across every synced CLI and Bot automatically, or click the trash button beside any skill's toggle to permanently remove it from `~/.agents/skills` and every synced platform with confirmation.
- **Top-left sidebar shortcut & full screen:** Opens SKILLsly straight from the top-left sidebar header on Desktop, Web, iOS, and Android (toggleable under **Settings → Sidebar**), while also staying available in **Settings → Plugins → SKILLsly**.
- **Slash command & Command Center:** Run `/skillsly [on|off|toggle <name> | all on|off | reload]` or open **SKILLsly: Manage shared skills** from `Cmd+K` / `Ctrl+K`.

![Create and Delete Shared Skills Everywhere](assets/manage.png)

![Terminal CLI Parity and Bidirectional Skill Sync](assets/cli-sync.png)

![Desktop Popover and Mobile Bottom Sheet](assets/popover.png)

![One Shared Skill Vault for Every Agent, CLI, and Bot](assets/providers.png)

## Supported Platforms

| Platform | Standalone CLI Sync | Disable Override | Per-Session Isolation |
| --- | --- | --- | --- |
| **Antigravity (`agy`)** | `~/.gemini/config/skills` (real copies) | Copy sync | `--gemini-dir` / `PASEO_AGY_GEMINI_DIR` |
| **Gemini (`antigravitly`)** | `$PASEO_HOME/plugin-data/antigravitly/skills` (symlinks) | Per-session directory | `SKILLSLY_SKILLS_DIR` shadow |
| **Pi (`pi`)** | `~/.pi/agent/skills` (symlinks) | `settings.json` `skills` | `PI_CODING_AGENT_DIR` shadow |
| **OpenCode (`opencode`)** | `~/.config/opencode/skills` (symlinks) | `opencode.json` `permission.skill` | `OPENCODE_CONFIG_DIR` + wrap |
| **Codex (`codex`)** | `~/.codex/skills` (symlinks, keeps `.system`) | `config.toml` `[[skills.config]]` | `CODEX_HOME` shadow |
| **Claude Code (`claude`)** | `~/.claude/skills` (symlinks) | `settings.json` `skillOverrides` | `CLAUDE_CONFIG_DIR` shadow |
| **Paseo Bots** | `bots/*/workspace/.agents/skills` (real copies) | Copy sync + hook | Per-session switches |

## Requirements

- Paseo `>=0.20.3` (daemon & app)
- Zero external runtime dependencies

## Installation

Install directly from GitHub:

```bash
paseo plugin add git:iolmoapp/skillsly
```

Or once approved in the Paseo plugin marketplace:

```bash
paseo plugin add iolmoapp/skillsly
```

## License

MIT
