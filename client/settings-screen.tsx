import {
  type PluginSurfaceProps,
  useRpc,
  useSettings,
  useSubscription,
} from "@getpaseo/plugin/client";
import {
  Icon,
  Markdown,
  Modal,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Image, Pressable, Text, View } from "react-native";
import {
  createSkillRpc,
  DEFAULT_SKILLS_DIR,
  deleteSkillRpc,
  getListingAssetsRpc,
  getSessionStateRpc,
  getSkillDetailRpc,
  getSyncStatusRpc,
  runSyncRpc,
  setSkillsRpc,
  skillslySettings,
  stateChangesSub,
  type SyncPlatformId,
  updateSkillRpc,
} from "../shared/contracts";
import { setSkillslyIconUri } from "./draft-pill";
import { setCachedTheme } from "./theme-store";
import { ToggleSwitch } from "./toggle-switch";

const PROVIDER_BADGES = [
  { label: "Antigravity", detail: "Paseo --gemini-dir + agy CLI sync" },
  { label: "Gem CLI", detail: "~/.gem/skills symlink sync" },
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
  const createSkill = useRpc(createSkillRpc);
  const fetchSkillDetail = useRpc(getSkillDetailRpc);
  const updateSkill = useRpc(updateSkillRpc);
  const deleteSkill = useRpc(deleteSkillRpc);
  const toast = useToast();

  const [selectedIdx, setSelectedIdx] = useState(0);
  const [draftDir, setDraftDir] = useState(DEFAULT_SKILLS_DIR);
  const [skillFilter, setSkillFilter] = useState("");
  const [editorModalOpen, setEditorModalOpen] = useState(false);
  const [editingOriginalName, setEditingOriginalName] = useState<string | null>(null);
  const [loadingSkillDetail, setLoadingSkillDetail] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newInstructions, setNewInstructions] = useState("");
  const [newEnabledByDefault, setNewEnabledByDefault] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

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

  const resetForm = useCallback(() => {
    setEditingOriginalName(null);
    setLoadingSkillDetail(false);
    setNewName("");
    setNewDescription("");
    setNewInstructions("");
    setNewEnabledByDefault(true);
    setFormError(null);
  }, []);

  const openAddModal = useCallback(() => {
    resetForm();
    setEditorModalOpen(true);
  }, [resetForm]);

  const openEditModal = useCallback(
    async (skillName: string) => {
      setEditingOriginalName(skillName);
      setNewName(skillName);
      setNewDescription("");
      setNewInstructions("");
      setFormError(null);
      setLoadingSkillDetail(true);
      setEditorModalOpen(true);
      try {
        const detail = await fetchSkillDetail({ name: skillName });
        setNewName(detail.name);
        setNewDescription(detail.description);
        setNewInstructions(detail.instructions);
        setNewEnabledByDefault(detail.defaultEnabled);
      } catch (err) {
        setFormError(err instanceof Error ? err.message : "Failed to load skill");
      } finally {
        setLoadingSkillDetail(false);
      }
    },
    [fetchSkillDetail],
  );

  const saveSkillMutation = useMutation({
    mutationFn: async () => {
      if (editingOriginalName) {
        return updateSkill({
          originalName: editingOriginalName,
          name: newName.trim(),
          description: newDescription.trim(),
          instructions: newInstructions,
          enabledByDefault: newEnabledByDefault,
        });
      }
      return createSkill({
        name: newName.trim(),
        ...(newDescription.trim() ? { description: newDescription.trim() } : {}),
        instructions: newInstructions,
        enabledByDefault: newEnabledByDefault,
      });
    },
    onSuccess: (nextData) => {
      const savedName = newName.trim();
      const wasEdit = Boolean(editingOriginalName);
      queryClient.setQueryData(["skillsly", "global"], nextData);
      void queryClient.invalidateQueries({ queryKey: ["skillsly", "sync"] });
      setEditorModalOpen(false);
      resetForm();
      toast.show(
        wasEdit
          ? `Updated "${savedName}" and synced across platforms`
          : `Created "${savedName}" and synced across platforms`,
        { variant: "success" },
      );
    },
    onError: (err) => {
      setFormError(
        err instanceof Error
          ? err.message
          : editingOriginalName
            ? "Failed to update skill"
            : "Failed to create skill",
      );
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (name: string) => deleteSkill({ name }),
    onSuccess: (nextData, deletedName) => {
      queryClient.setQueryData(["skillsly", "global"], nextData);
      void queryClient.invalidateQueries({ queryKey: ["skillsly", "sync"] });
      setPendingDelete(null);
      setDeleteError(null);
      toast.show(`Deleted "${deletedName}" from everywhere`, { variant: "success" });
    },
    onError: (err) => {
      setDeleteError(err instanceof Error ? err.message : "Failed to delete skill");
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
        flexWrap: "wrap" as const,
        gap: 8,
      },
      cardToolbar: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
        flexWrap: "wrap" as const,
        gap: 8,
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderBottomWidth: 1,
        borderBottomColor: colors.border,
      },
      cardToolbarHint: {
        flex: 1,
        minWidth: 120,
        fontSize: 12.5,
        color: colors.foregroundMuted,
      },
      actionBtn: {
        minHeight: 32,
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface2,
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "center" as const,
        gap: 5,
        flexShrink: 0,
      },
      actionBtnPrimary: {
        borderColor: colors.accent,
        backgroundColor: colors.accent,
      },
      actionBtnText: {
        color: colors.foreground,
        fontSize: 12.5,
        lineHeight: 16,
        fontWeight: "500" as const,
        includeFontPadding: false,
      },
      actionBtnPrimaryText: {
        color: colors.accentForeground,
        fontSize: 12.5,
        lineHeight: 16,
        fontWeight: "500" as const,
        includeFontPadding: false,
      },
      actionBtnDanger: {
        borderColor: colors.statusDanger,
        backgroundColor: colors.statusDanger,
      },
      actionBtnDangerText: {
        color: "#ffffff",
        fontSize: 12.5,
        lineHeight: 16,
        fontWeight: "500" as const,
        includeFontPadding: false,
      },
      actionBtnRow: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "center" as const,
        gap: 5,
      },
      rowControls: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 6,
      },
      iconBtn: {
        width: 28,
        height: 28,
        borderRadius: 7,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface2,
        alignItems: "center" as const,
        justifyContent: "center" as const,
      },
      fieldGroup: {
        gap: 6,
      },
      fieldLabel: {
        fontSize: 12.5,
        fontWeight: "600" as const,
        color: colors.foreground,
      },
      fieldHint: {
        fontSize: 11.5,
        color: colors.foregroundMuted,
      },
      modalInput: {
        borderRadius: 8,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface1,
        color: colors.foreground,
        fontSize: 13,
        paddingHorizontal: 10,
        paddingVertical: 8,
      },
      modalTextarea: {
        minHeight: 150,
        textAlignVertical: "top" as const,
      },
      modalToggleRow: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
        gap: 12,
        paddingVertical: 4,
      },
      modalError: {
        fontSize: 12,
        color: colors.statusDanger,
      },
      modalBodyText: {
        fontSize: 13,
        lineHeight: 19,
        color: colors.foreground,
      },
      modalMutedText: {
        fontSize: 12.5,
        lineHeight: 18,
        color: colors.foregroundMuted,
      },
      modalActions: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "flex-end" as const,
        gap: 8,
        paddingTop: 4,
      },
      modalBtn: {
        minHeight: 34,
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface2,
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "center" as const,
        flexShrink: 0,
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

      <SettingsSection title="Cross-platform CLI & Bot sync">
        <SettingsCard>
          <View style={styles.cardToolbar}>
            <Text style={styles.cardToolbarHint} numberOfLines={2}>
              {syncQuery.data
                ? `${syncQuery.data.platforms.filter((p) => p.installed && p.enabled).length} active platform${syncQuery.data.platforms.filter((p) => p.installed && p.enabled).length === 1 ? "" : "s"}`
                : "Sync skills across CLIs and Bots"}
            </Text>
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
              <Icon name="RefreshCw" size={13} color={colors.foreground} />
              <Text numberOfLines={1} style={styles.actionBtnText}>
                {syncNowMutation.isPending ? "Syncing..." : "Sync now"}
              </Text>
            </Pressable>
          </View>
          <SettingsSwitch
            label="Bidirectional sync across terminal CLIs & Bots"
            hint="Keeps Pi, OpenCode, Antigravity, Gem, Codex, Claude Code CLIs, and Paseo Bots in sync with General Settings defaults, and imports any skill added on any platform while isolating per-session Paseo switches."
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
      >
        <SettingsCard>
          <View style={styles.cardToolbar}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Add a new shared skill"
              onPress={openAddModal}
              style={({ pressed }) => [
                styles.actionBtn,
                styles.actionBtnPrimary,
                { opacity: pressed ? 0.8 : 1 },
              ]}
            >
              <Icon name="Plus" size={13} color={colors.accentForeground} />
              <Text numberOfLines={1} style={styles.actionBtnPrimaryText}>
                Add skill
              </Text>
            </Pressable>
            {skills.length > 0 ? (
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
                  <Text numberOfLines={1} style={styles.actionBtnText}>
                    All on
                  </Text>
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
                  <Text numberOfLines={1} style={styles.actionBtnText}>
                    All off
                  </Text>
                </Pressable>
              </View>
            ) : null}
          </View>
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
                  : `Tap "Add skill" above or place folders with SKILL.md inside ${stateQuery.data?.skillsDir ?? DEFAULT_SKILLS_DIR}.`}
              </Text>
            </View>
          ) : (
            filteredSkills.map((skill) => {
              const prefix = skill.pack ? `${skill.pack} · ` : "";
              const hint = `${prefix}${skill.description || skill.relPath}`;
              return (
                <SettingsRow key={skill.name} label={skill.name} hint={hint}>
                  <View style={styles.rowControls}>
                    <ToggleSwitch
                      value={skill.defaultEnabled}
                      onValueChange={(next) => toggleMutation.mutate({ [skill.name]: next })}
                      accessibilityLabel={`Toggle default for ${skill.name}`}
                      theme={theme}
                    />
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Edit ${skill.name}`}
                      onPress={() => void openEditModal(skill.name)}
                      hitSlop={6}
                      style={({ pressed }) => [
                        styles.iconBtn,
                        { opacity: pressed ? 0.7 : 1 },
                      ]}
                    >
                      <Icon name="Pencil" size={14} color={colors.foregroundMuted} />
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Delete ${skill.name} from everywhere`}
                      onPress={() => {
                        setDeleteError(null);
                        setPendingDelete(skill.name);
                      }}
                      hitSlop={6}
                      style={({ pressed }) => [
                        styles.iconBtn,
                        { opacity: pressed ? 0.7 : 1 },
                      ]}
                    >
                      <Icon name="Trash2" size={14} color={colors.foregroundMuted} />
                    </Pressable>
                  </View>
                </SettingsRow>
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

      <Modal
        open={editorModalOpen}
        onOpenChange={(open) => {
          if (!saveSkillMutation.isPending) {
            setEditorModalOpen(open);
            if (!open) resetForm();
          }
        }}
        title={editingOriginalName ? `Edit skill: ${editingOriginalName}` : "Add new shared skill"}
        icon={
          <Icon
            name={editingOriginalName ? "Pencil" : "Sparkles"}
            size={16}
            color={colors.accent}
          />
        }
      >
        <Modal.Content>
          {loadingSkillDetail ? (
            <View style={{ padding: 28, alignItems: "center", gap: 10 }}>
              <ActivityIndicator color={colors.accent} />
              <Text style={styles.fieldHint}>Loading SKILL.md…</Text>
            </View>
          ) : (
            <>
              <View style={styles.fieldGroup}>
                <Text style={styles.fieldLabel}>Skill name</Text>
                <TextInput
                  value={newName}
                  onChangeText={(text) => {
                    setNewName(text);
                    if (formError) setFormError(null);
                  }}
                  placeholder="e.g. code-review"
                  placeholderTextColor={colors.foregroundMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={styles.modalInput}
                />
                <Text style={styles.fieldHint}>
                  Letters, digits, ".", "_", or "-". Saved to{" "}
                  {stateQuery.data?.skillsDir ?? DEFAULT_SKILLS_DIR}/{"<name>"}/SKILL.md and synced
                  everywhere.
                </Text>
              </View>

              <View style={styles.fieldGroup}>
                <Text style={styles.fieldLabel}>Description (optional)</Text>
                <TextInput
                  value={newDescription}
                  onChangeText={setNewDescription}
                  placeholder="When should agents use this skill?"
                  placeholderTextColor={colors.foregroundMuted}
                  style={styles.modalInput}
                />
              </View>

              <View style={styles.fieldGroup}>
                <Text style={styles.fieldLabel}>Instructions (SKILL.md)</Text>
                <TextInput
                  value={newInstructions}
                  onChangeText={(text) => {
                    setNewInstructions(text);
                    if (formError) setFormError(null);
                  }}
                  placeholder="Write instructions in Markdown, or paste a complete SKILL.md…"
                  placeholderTextColor={colors.foregroundMuted}
                  multiline
                  numberOfLines={7}
                  style={[styles.modalInput, styles.modalTextarea]}
                />
              </View>

              <View style={styles.modalToggleRow}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={styles.fieldLabel}>Enable by default</Text>
                  <Text style={styles.fieldHint}>
                    Immediately sync across all enabled CLIs, Bots, and new Paseo sessions.
                  </Text>
                </View>
                <ToggleSwitch
                  value={newEnabledByDefault}
                  onValueChange={setNewEnabledByDefault}
                  accessibilityLabel="Enable skill by default"
                  theme={theme}
                />
              </View>

              {formError ? <Text style={styles.modalError}>{formError}</Text> : null}

              <View style={styles.modalActions}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Cancel editing skill"
                  disabled={saveSkillMutation.isPending}
                  onPress={() => {
                    setEditorModalOpen(false);
                    resetForm();
                  }}
                  style={({ pressed }) => [styles.modalBtn, { opacity: pressed ? 0.75 : 1 }]}
                >
                  <Text style={styles.actionBtnText}>Cancel</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={editingOriginalName ? "Save and sync skill" : "Create and sync skill"}
                  disabled={
                    saveSkillMutation.isPending || !newName.trim() || !newInstructions.trim()
                  }
                  onPress={() => {
                    setFormError(null);
                    saveSkillMutation.mutate();
                  }}
                  style={({ pressed }) => [
                    styles.modalBtn,
                    styles.actionBtnPrimary,
                    {
                      opacity:
                        saveSkillMutation.isPending || !newName.trim() || !newInstructions.trim()
                          ? 0.45
                          : pressed
                            ? 0.8
                            : 1,
                    },
                  ]}
                >
                  <Text style={styles.actionBtnPrimaryText}>
                    {saveSkillMutation.isPending
                      ? editingOriginalName
                        ? "Saving…"
                        : "Creating…"
                      : editingOriginalName
                        ? "Save & sync"
                        : "Create & sync"}
                  </Text>
                </Pressable>
              </View>
            </>
          )}
        </Modal.Content>
      </Modal>

      <Modal
        open={Boolean(pendingDelete)}
        onOpenChange={(open) => {
          if (!deleteMutation.isPending && !open) {
            setPendingDelete(null);
            setDeleteError(null);
          }
        }}
        title="Delete skill everywhere"
        icon={<Icon name="Trash2" size={16} color={colors.statusDanger} />}
      >
        <Modal.Content>
          <Text style={styles.modalBodyText}>
            Permanently delete "{pendingDelete}" from everywhere?
          </Text>
          <Text style={styles.modalMutedText}>
            This deletes the skill folder from {stateQuery.data?.skillsDir ?? DEFAULT_SKILLS_DIR} and
            removes it from Pi, Antigravity, Gem, Codex, OpenCode, Claude Code, and Paseo Bots. This
            cannot be undone.
          </Text>

          {deleteError ? <Text style={styles.modalError}>{deleteError}</Text> : null}

          <View style={styles.modalActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Cancel deleting skill"
              disabled={deleteMutation.isPending}
              onPress={() => {
                setPendingDelete(null);
                setDeleteError(null);
              }}
              style={({ pressed }) => [styles.modalBtn, { opacity: pressed ? 0.75 : 1 }]}
            >
              <Text style={styles.actionBtnText}>Cancel</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Confirm deleting ${pendingDelete ?? "skill"} from everywhere`}
              disabled={deleteMutation.isPending || !pendingDelete}
              onPress={() => {
                if (!pendingDelete) return;
                setDeleteError(null);
                deleteMutation.mutate(pendingDelete);
              }}
              style={({ pressed }) => [
                styles.modalBtn,
                styles.actionBtnDanger,
                { opacity: deleteMutation.isPending ? 0.55 : pressed ? 0.8 : 1 },
              ]}
            >
              <Text style={styles.actionBtnDangerText}>
                {deleteMutation.isPending ? "Deleting…" : "Delete everywhere"}
              </Text>
            </Pressable>
          </View>
        </Modal.Content>
      </Modal>
    </View>
  );
}
