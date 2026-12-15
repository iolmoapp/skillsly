import type { PluginScreenProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { ScrollView, SidebarRow } from "@getpaseo/plugin/client/ui";
import { SkillslySettingsScreen } from "./settings-screen";

export const SKILLSLY_SCREEN_ID = "skillsly";

export function SkillslySidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="Sparkles"
      active={currentScreen?.screenId === SKILLSLY_SCREEN_ID}
      onPress={() => openScreen({ screenId: SKILLSLY_SCREEN_ID })}
    />
  );
}

export function SkillslyFullScreen(props: PluginScreenProps) {
  const compact = props.layout.compact;
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: props.theme.colors.surface0 }}
      contentContainerStyle={{
        padding: compact ? 16 : 24,
        paddingBottom: compact ? 32 : 36,
        maxWidth: 780,
        width: "100%",
        alignSelf: "center",
      }}
      keyboardShouldPersistTaps="handled"
    >
      <SkillslySettingsScreen {...props} />
    </ScrollView>
  );
}
