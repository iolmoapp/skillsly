import type { PluginClientContext } from "@getpaseo/plugin/client";
import { installDraftComposerPill, setSkillslyIconUri } from "./client/draft-pill";
import { SkillslySettingsScreen } from "./client/settings-screen";
import {
  SKILLSLY_SCREEN_ID,
  SkillslyFullScreen,
  SkillslySidebarItem,
} from "./client/sidebar-item";
import { SkillslyPill } from "./client/skillsly-pill";
import {
  getListingAssetsRpc,
  getSessionStateRpc,
  reloadSessionRpc,
  setSkillsRpc,
} from "./shared/contracts";

export default function contribute(client: PluginClientContext) {
  const cleanups: Array<() => void> = [];
  let ownServerId: string | null = null;

  void client.paseo.hosts
    .list()
    .then((directory) => {
      ownServerId = directory.self.serverId;
    })
    .catch(() => undefined);

  // Preload SKILLsly's icon so Settings -> Plugins replaces the placeholder "S" tile immediately.
  void client
    .rpc(getListingAssetsRpc, {})
    .then((assets) => {
      if (assets.iconUri) setSkillslyIconUri(assets.iconUri);
    })
    .catch(() => undefined);

  const stopDraftPill = installDraftComposerPill({
    getOwnServerId: () => ownServerId,
    client,
  });
  if (stopDraftPill) {
    cleanups.push(stopDraftPill);
  }

  cleanups.push(
    client.addComposerPillItem({
      id: "skillsly-pill",
      title: "SKILLsly",
      Component: SkillslyPill,
    }),
  );

  cleanups.push(
    client.addScreen({
      id: SKILLSLY_SCREEN_ID,
      title: "SKILLsly",
      Component: SkillslyFullScreen,
    }),
  );

  cleanups.push(
    client.addSidebarHeaderItem({
      id: SKILLSLY_SCREEN_ID,
      title: "SKILLsly",
      Component: SkillslySidebarItem,
    }),
  );

  cleanups.push(
    client.addSettingsScreen({
      id: SKILLSLY_SCREEN_ID,
      title: "SKILLsly",
      icon: "Sparkles",
      Component: SkillslySettingsScreen,
    }),
  );

  cleanups.push(
    client.addCommandCenterItem({
      id: "skillsly-settings",
      title: "SKILLsly: Manage shared skills",
      icon: "Sparkles",
      keywords: ["skill", "skills", "skillsly", "prompts", "toggle"],
      context: "global",
      onSelect({ openScreen }) {
        openScreen({ screenId: SKILLSLY_SCREEN_ID });
      },
    }),
  );

  cleanups.push(
    client.addSlashCommand({
      name: "skillsly",
      description: "Enable, disable, or reload skills for this session",
      argumentHint: "[on|off|toggle <name> | all on|off | reload]",
      context: "agent",
      async onSubmit({ args, agent, rpc, openScreen }) {
        const trimmed = args.trim();
        if (!trimmed) {
          openScreen({ screenId: SKILLSLY_SCREEN_ID });
          return;
        }

        const parts = trimmed.split(/\s+/);
        const cmd = parts[0]?.toLowerCase();
        const target = parts[1];

        if (cmd === "reload") {
          await rpc(reloadSessionRpc, { agentId: agent.id, force: false });
          return;
        }

        if (cmd === "all" && (target === "on" || target === "off")) {
          const current = await rpc(getSessionStateRpc, { agentId: agent.id });
          const next = target === "on";
          const updates: Record<string, boolean> = {};
          for (const skill of current.skills) {
            updates[skill.name] = next;
          }
          await rpc(setSkillsRpc, { agentId: agent.id, updates });
          return;
        }

        if ((cmd === "on" || cmd === "off" || cmd === "toggle") && target) {
          const current = await rpc(getSessionStateRpc, { agentId: agent.id });
          const found = current.skills.find((s) => s.name === target);
          if (!found) {
            throw new Error(`Unknown skill "${target}".`);
          }
          const next = cmd === "on" ? true : cmd === "off" ? false : !found.enabled;
          await rpc(setSkillsRpc, { agentId: agent.id, updates: { [found.name]: next } });
          return;
        }

        throw new Error("Usage: /skillsly [on|off|toggle <name> | all on|off | reload]");
      },
    }),
  );

  return () => {
    for (const remove of cleanups) {
      remove();
    }
  };
}
