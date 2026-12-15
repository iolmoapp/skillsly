import {
  type PluginSurfaceProps,
  useRpc,
  useSettings,
  useSubscription,
} from "@getpaseo/plugin/client";
import {
  Icon,
  Markdown,
  SettingsCard,
  SettingsInput,
  SettingsSection,
  SettingsSwitch,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Image, Pressable, Text, View } from "react-native";
import {
  DEFAULT_SKILLS_DIR,
  getListingAssetsRpc,
  getSessionStateRpc,
  getSyncStatusRpc,
  runSyncRpc,
  setSkillsRpc,
  skillslySettings,
  stateChangesSub,
  type SyncPlatformId,
} from "../shared/contracts";
import { setSkillslyIconUri } from "./draft-pill";
import { setCachedTheme } from "./theme-store";

const PROVIDER_BADGES = [
  { label: "Antigravity", detail: "Paseo --gemini-dir + agy CLI sync" },
  { label: "Pi", detail: "Paseo PI_CODING_AGENT_DIR + pi CLI" },
  { label: "OpenCode", detail: "Paseo OPENCODE_CONFIG_DIR + CLI sync" },
  { label: "Codex", detail: "Paseo CODEX_HOME + skills.config sync" },
  { label: "Claude Code", detail: "Paseo CLAUDE_CONFIG_DIR + CLI sync" },
  { label: "Paseo Bots", detail: "Bidirectional Bot workspace sync" },
] as const;

export function SkillslySettingsScreen({ theme, layout }: PluginSurfaceProps) {
  useEffect(() => {
    setCachedTheme(theme);
  }, [theme]);
  const settings = useSettings(skillslySettings);
  const queryClient = useQueryClient();
  const fetchState = useRpc(getSessionStateRpc);
  const updateSkills = useRpc(setSkillsRpc);
  const fetchAssets = useRpc(getListingAssetsRpc);
  const fetchSyncStatus = useRpc(getSyncStatusRpc);
  const triggerSync = useRpc(runSyncRpc);
  const toast = useToast();

  const [selectedIdx, setSelectedIdx] = useState(0);
  const [draftDir, setDraftDir] = useState(DEFAULT_SKILLS_DIR);
  const [skillFilter, setSkillFilter] = useState("");

  const settingsValues = settings.status === "ready" ? settings.values : undefined;
  const settingsRevision = settings.status === "ready" ? settings.revision : undefined;

  useEffect(() => {
    if (settingsValues?.skillsDir) {
      setDraftDir(settingsValues.skillsDir);
    }
  }, [settingsValues?.skillsDir]);

  const stateQuery = useQuery({
    queryKey: ["skillsly", "global"],
    queryFn: () => fetchState({}),
    staleTime: 0,
  });

  const syncQuery = useQuery({
    queryKey: ["skillsly", "sync"],
    queryFn: () => fetchSyncStatus({}),
    staleTime: 0,
  });

  const assetsQuery = useQuery({
    queryKey: ["skillsly", "listing-assets"],
    queryFn: () => fetchAssets({}),
    staleTime: 60_000,
  });

  useEffect(() => {
    if (assetsQuery.data?.iconUri) {
      setSkillslyIconUri(assetsQuery.data.iconUri);
    }
  }, [assetsQuery.data?.iconUri]);

  const subInput = useMemo(() => ({}), []);
  const handleSubEvent = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["skillsly", "global"] });
    void queryClient.invalidateQueries({ queryKey: ["skillsly", "sync"] });
  }, [queryClient]);

  useSubscription(stateChangesSub, subInput, handleSubEvent);

  const toggleMutation = useMutation({
    mutationFn: (updates: Record<string, boolean>) => updateSkills({ updates }),
    onSuccess: (nextData) => {
      queryClient.setQueryData(["skillsly", "global"], nextData);
      void queryClient.invalidateQueries({ queryKey: ["skillsly", "sync"] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to update default");
    },
  });

  const syncNowMutation = useMutation({
    mutationFn: () => triggerSync({}),
    onSuccess: (summary) => {
      queryClient.setQueryData(["skillsly", "sync"], summary);
      void queryClient.invalidateQueries({ queryKey: ["skillsly", "global"] });
      const activeCount = summary.platforms.filter((p) => p.installed && p.enabled).length;
      const importedNote =
        summary.importedCount > 0 ? ` · imported ${summary.importedCount} new` : "";
      toast.show(`Synced ${activeCount} platform${activeCount === 1 ? "" : "s"}${importedNote}`, {
        variant: "success",
      });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to sync platforms");
    },
  });

  const saveSkillsDir = async () => {
    if (!settingsValues || !settingsRevision) return;
    const trimmed = draftDir.trim() || DEFAULT_SKILLS_DIR;
    const ok = await settings.save({ ...settingsValues, skillsDir: trimmed }, settingsRevision);
    if (ok) {
      toast.show("Saved shared skills directory", { variant: "success" });
      void queryClient.invalidateQueries({ queryKey: ["skillsly", "global"] });
      void queryClient.invalidateQueries({ queryKey: ["skillsly", "sync"] });
    }
  };

  const toggleAutoReload = async (next: boolean) => {
    if (!settingsValues || !settingsRevision) return;
    await settings.save({ ...settingsValues, autoReload: next }, settingsRevision);
  };

  const toggleSyncCliConfigs = async (next: boolean) => {
    if (!settingsValues || !settingsRevision) return;
    const ok = await settings.save({ ...settingsValues, syncCliConfigs: next }, settingsRevision);
    if (ok) {
      void queryClient.invalidateQueries({ queryKey: ["skillsly", "sync"] });
    }
  };

  const togglePlatformSync = async (platformId: SyncPlatformId, next: boolean) => {
    if (!settingsValues || !settingsRevision) return;
    const current = new Set(settingsValues.disabledSyncPlatforms ?? []);
    if (next) current.delete(platformId);
    else current.add(platformId);
    const ok = await settings.save(
      { ...settingsValues, disabledSyncPlatforms: [...current] },
      settingsRevision,
    );
    if (ok) {
      void queryClient.invalidateQueries({ queryKey: ["skillsly", "sync"] });
    }
  };

  const skills = stateQuery.data?.skills ?? [];
  const enabledCount = skills.filter((s) => s.defaultEnabled).length;
  const allEnabled = skills.length > 0 && enabledCount === skills.length;
  const noneEnabled = skills.length > 0 && enabledCount === 0;

  const filteredSkills = useMemo(() => {
    const q = skillFilter.trim().toLowerCase();
    if (!q) return skills;
    return skills.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.pack?.toLowerCase().includes(q) ?? false) ||
        (s.description?.toLowerCase().includes(q) ?? false),
    );
  }, [skills, skillFilter]);

  const setAllDefaults = (next: boolean) => {
    const updates: Record<string, boolean> = {};
    for (const s of skills) updates[s.name] = next;
    toggleMutation.mutate(updates);
  };

  const colors = theme.colors;
  const styles = useMemo(
    () => ({
      container: {
        gap: 18,
      },
      inlineActions: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 6,
      },
      actionBtn: {
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 7,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface2,
      },
      actionBtnPrimary: {
        borderColor: colors.accent,
        backgroundColor: colors.accent,
      },
      actionBtnText: {
        color: colors.foreground,
        fontSize: 12,
        fontWeight: "600" as const,
      },
      actionBtnPrimaryText: {
        color: colors.accentForeground,
        fontSize: 12,
        fontWeight: "600" as const,
      },
      searchRow: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 8,
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderBottomWidth: 1,
        borderBottomColor: colors.border,
      },
      searchInput: {
        flex: 1,
        color: colors.foreground,
        fontSize: 13,
        paddingVertical: 0,
      },
      mediaCard: {
        borderRadius: 14,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface1,
        overflow: "hidden" as const,
      },
      imageWrap: {
        width: "100%" as const,
        aspectRatio: 16 / 9,
        backgroundColor: colors.surface0,
      },
      image: {
        width: "100%" as const,
        height: "100%" as const,
      },
      mediaFooter: {
        padding: layout.compact ? 12 : 14,
        gap: 10,
        borderTopWidth: 1,
        borderTopColor: colors.border,
      },
      tabsRow: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
        gap: 8,
        flexWrap: "wrap" as const,
      },
      pills: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 6,
        flexWrap: "wrap" as const,
      },
      pill: {
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface2,
      },
      pillActive: {
        borderColor: colors.accent,
        backgroundColor: colors.accent,
      },
      pillText: {
        fontSize: 12,
        fontWeight: "600" as const,
        color: colors.foregroundMuted,
      },
      pillTextActive: {
        color: colors.accentForeground,
      },
      navBtns: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 6,
      },
      navBtn: {
        width: 28,
        height: 28,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface2,
        alignItems: "center" as const,
        justifyContent: "center" as const,
      },
      caption: {
        fontSize: 12.5,
        lineHeight: 18,
        color: colors.foregroundMuted,
      },
      badgesGrid: {
        flexDirection: "row" as const,
        flexWrap: "wrap" as const,
        gap: 8,
      },
      providerChip: {
        flexGrow: 1,
        minWidth: layout.compact ? 140 : 170,
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface1,
        gap: 2,
      },
      providerName: {
        fontSize: 13,
        fontWeight: "600" as const,
        color: colors.foreground,
      },
      providerDetail: {
        fontSize: 11.5,
        color: colors.foregroundMuted,
      },
      overviewPad: {
        padding: layout.compact ? 14 : 18,
      },
      emptyPad: {
        padding: 16,
      },
      emptyText: {
        color: colors.foregroundMuted,
        fontSize: 12.5,
      },
    }),
    [colors, layout.compact],
  );

  const media = assetsQuery.data?.media ?? [];
  const safeIndex = media.length > 0 ? selectedIdx % media.length : 0;
  const activeSlide = media[safeIndex];
  const stepSlide = (delta: number) => {
    if (media.length === 0) return;
    setSelectedIdx((prev) => (prev + delta + media.length) % media.length);
  };

  const dirDirty = Boolean(
    settingsValues && draftDir.trim() !== (settingsValues.skillsDir || DEFAULT_SKILLS_DIR),
  );

  return (
    <View style={styles.container}>
      <SettingsSection title="Configuration">
        <SettingsCard>
          <SettingsInput
            label="Shared skills folder"
            hint={
              stateQuery.data
                ? stateQuery.data.dirExists
                  ? `Discovered ${stateQuery.data.totalCount} skill${stateQuery.data.totalCount === 1 ? "" : "s"} in ${stateQuery.data.skillsDir}`
                  : `Not found at ${stateQuery.data.skillsDir}`
                : "Folder containing skill subdirectories with SKILL.md"
            }
            initialValue={settingsValues?.skillsDir ?? DEFAULT_SKILLS_DIR}
            onChangeText={setDraftDir}
            placeholder={DEFAULT_SKILLS_DIR}
            disabled={settings.status !== "ready" || settings.saving}
          >
            {dirDirty ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Save shared skills folder"
                onPress={() => void saveSkillsDir()}
                style={({ pressed }) => [
                  styles.actionBtn,
                  styles.actionBtnPrimary,
                  { opacity: pressed ? 0.8 : 1 },
                ]}
              >
                <Text style={styles.actionBtnPrimaryText}>Save</Text>
              </Pressable>
            ) : null}
          </SettingsInput>

          <SettingsSwitch
            label="Auto-reload idle sessions"
            hint="Automatically reload the active session when you toggle skills in the SKILLsly pill. Busy turns apply when they finish."
            value={settingsValues?.autoReload ?? true}
            onValueChange={(next) => void toggleAutoReload(next)}
            disabled={settings.status !== "ready" || settings.saving}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title="Cross-platform CLI & Bot sync"
        trailing={
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Sync skills across all platforms now"
            disabled={syncNowMutation.isPending || !(settingsValues?.syncCliConfigs ?? true)}
            onPress={() => syncNowMutation.mutate()}
            style={({ pressed }) => [
              styles.actionBtn,
              {
                opacity:
                  syncNowMutation.isPending || !(settingsValues?.syncCliConfigs ?? true)
                    ? 0.45
                    : pressed
                      ? 0.75
                      : 1,
              },
            ]}
          >
            <Text style={styles.actionBtnText}>
              {syncNowMutation.isPending ? "Syncing..." : "Sync now"}
            </Text>
          </Pressable>
        }
      >
        <SettingsCard>
          <SettingsSwitch
            label="Bidirectional sync across terminal CLIs & Bots"
            hint="Keeps Pi, OpenCode, Antigravity, Codex, Claude Code CLIs, and Paseo Bots in sync with General Settings defaults, and imports any skill added on any platform while isolating per-session Paseo switches."
            value={settingsValues?.syncCliConfigs ?? true}
            onValueChange={(next) => void toggleSyncCliConfigs(next)}
            disabled={settings.status !== "ready" || settings.saving}
          />
          {(syncQuery.data?.platforms ?? []).map((platform) => {
            const statusText = platform.lastError
              ? `Error: ${platform.lastError}`
              : !platform.installed
                ? `Not detected · ${platform.skillsPath}`
                : !platform.enabled
                  ? `Paused · ${platform.skillsPath}`
                  : `${platform.syncedCount} synced · ${platform.skillsPath}`;
            return (
              <SettingsSwitch
                key={platform.id}
                label={platform.label}
                hint={statusText}
                value={platform.enabled}
                onValueChange={(next) => void togglePlatformSync(platform.id, next)}
                disabled={
                  settings.status !== "ready" ||
                  settings.saving ||
                  !(settingsValues?.syncCliConfigs ?? true)
                }
              />
            );
          })}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title={`Default skills for new sessions & CLIs (${enabledCount}/${skills.length})`}
        trailing={
          skills.length > 0 ? (
            <View style={styles.inlineActions}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Enable all default skills"
                disabled={allEnabled}
                onPress={() => setAllDefaults(true)}
                style={({ pressed }) => [
                  styles.actionBtn,
                  { opacity: allEnabled ? 0.45 : pressed ? 0.75 : 1 },
                ]}
              >
                <Text style={styles.actionBtnText}>All on</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Disable all default skills"
                disabled={noneEnabled}
                onPress={() => setAllDefaults(false)}
                style={({ pressed }) => [
                  styles.actionBtn,
                  { opacity: noneEnabled ? 0.45 : pressed ? 0.75 : 1 },
                ]}
              >
                <Text style={styles.actionBtnText}>All off</Text>
              </Pressable>
            </View>
          ) : undefined
        }
      >
        <SettingsCard>
          {skills.length > 8 ? (
            <View style={styles.searchRow}>
              <Icon name="Search" size={14} color={colors.foregroundMuted} />
              <TextInput
                value={skillFilter}
                onChangeText={setSkillFilter}
                placeholder="Filter default skills…"
                placeholderTextColor={colors.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                style={styles.searchInput}
              />
              {skillFilter.length > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Clear skill filter"
                  onPress={() => setSkillFilter("")}
                  hitSlop={6}
                >
                  <Icon name="X" size={14} color={colors.foregroundMuted} />
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {stateQuery.isLoading ? (
            <View style={{ padding: 20, alignItems: "center" }}>
              <ActivityIndicator color={colors.accent} />
            </View>
          ) : filteredSkills.length === 0 ? (
            <View style={styles.emptyPad}>
              <Text style={styles.emptyText}>
                {skillFilter.trim()
                  ? `No skills matching "${skillFilter.trim()}".`
                  : `Add folders with SKILL.md inside ${stateQuery.data?.skillsDir ?? DEFAULT_SKILLS_DIR}.`}
              </Text>
            </View>
          ) : (
            filteredSkills.map((skill) => {
              const prefix = skill.pack ? `${skill.pack} · ` : "";
              const hint = `${prefix}${skill.description || skill.relPath}`;
              return (
                <SettingsSwitch
                  key={skill.name}
                  label={skill.name}
                  hint={hint}
                  value={skill.defaultEnabled}
                  onValueChange={(next) => toggleMutation.mutate({ [skill.name]: next })}
                />
              );
            })
          )}
        </SettingsCard>
      </SettingsSection>

      {activeSlide ? (
        <SettingsSection title="Preview">
          <View style={styles.mediaCard}>
            <View style={styles.imageWrap}>
              <Image
                source={{ uri: activeSlide.uri }}
                resizeMode="contain"
                style={styles.image}
                accessibilityLabel={activeSlide.title}
              />
            </View>
            <View style={styles.mediaFooter}>
              <View style={styles.tabsRow}>
                <View style={styles.pills}>
                  {media.map((slide, idx) => {
                    const active = idx === safeIndex;
                    return (
                      <Pressable
                        key={slide.id}
                        accessibilityRole="button"
                        accessibilityLabel={`Show ${slide.title}`}
                        onPress={() => setSelectedIdx(idx)}
                        style={({ pressed }) => [
                          styles.pill,
                          active ? styles.pillActive : null,
                          { opacity: pressed ? 0.8 : 1 },
                        ]}
                      >
                        <Text
                          style={[
                            styles.pillText,
                            active ? styles.pillTextActive : null,
                          ]}
                        >
                          {slide.title}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                {media.length > 1 ? (
                  <View style={styles.navBtns}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Previous preview image"
                      onPress={() => stepSlide(-1)}
                      style={({ pressed }) => [styles.navBtn, { opacity: pressed ? 0.7 : 1 }]}
                    >
                      <Icon name="ChevronLeft" size={14} color={colors.foreground} />
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Next preview image"
                      onPress={() => stepSlide(1)}
                      style={({ pressed }) => [styles.navBtn, { opacity: pressed ? 0.7 : 1 }]}
                    >
                      <Icon name="ChevronRight" size={14} color={colors.foreground} />
                    </Pressable>
                  </View>
                ) : null}
              </View>
              <Text style={styles.caption}>{activeSlide.caption}</Text>
            </View>
          </View>
        </SettingsSection>
      ) : null}

      <SettingsSection title="Works everywhere">
        <View style={styles.badgesGrid}>
          {PROVIDER_BADGES.map((item) => (
            <View key={item.label} style={styles.providerChip}>
              <Text style={styles.providerName}>{item.label}</Text>
              <Text style={styles.providerDetail}>{item.detail}</Text>
            </View>
          ))}
        </View>
      </SettingsSection>

      {assetsQuery.data?.overview ? (
        <SettingsSection title="Overview">
          <SettingsCard>
            <View style={styles.overviewPad}>
              <Markdown>{assetsQuery.data.overview}</Markdown>
            </View>
          </SettingsCard>
        </SettingsSection>
      ) : null}
    </View>
  );
}
