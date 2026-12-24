import type { PluginHookContext, PluginServerContext } from "@getpaseo/plugin/server";
import { getListingAssets } from "./server/assets";
import {
  cleanupSessionShadowDir,
  prepareSessionSkillIsolation,
} from "./server/isolation";
import { loadSkillsCatalog, readSkillDetailFromVault } from "./server/skills";
import { SkillslyStateStore } from "./server/state";
import { SkillslySyncManager, type SyncRuntimeConfig } from "./server/sync";
import {
  createSkillRpc,
  DEFAULT_SKILLS_DIR,
  deleteSkillRpc,
  getListingAssetsRpc,
  getSessionStateRpc,
  getSkillDetailRpc,
  getSyncStatusRpc,
  reloadSessionRpc,
  runSyncRpc,
  type SessionStatePayload,
  setSkillsRpc,
  skillslySettings,
  stateChangesSub,
  updateSkillRpc,
} from "./shared/contracts";

type PaseoApi = PluginHookContext["paseo"];

const RELOAD_DEBOUNCE_MS = 650;
const SKIPPED_PROVIDERS = new Set(["mock-slow", "mock-load-test"]);

interface RuntimeSettings extends SyncRuntimeConfig {
  autoReload: boolean;
}

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(skillslySettings);
  const store = new SkillslyStateStore();
  const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();

  async function readRuntimeSettings(): Promise<RuntimeSettings> {
    const state = await settings.read().catch(() => undefined);
    if (state?.status === "ready") {
      return {
        skillsDir: state.values.skillsDir || DEFAULT_SKILLS_DIR,
        autoReload: state.values.autoReload,
        syncCliConfigs: state.values.syncCliConfigs ?? true,
        disabledSyncPlatforms: Array.isArray(state.values.disabledSyncPlatforms)
          ? state.values.disabledSyncPlatforms
          : [],
      };
    }
    return {
      skillsDir: DEFAULT_SKILLS_DIR,
      autoReload: true,
      syncCliConfigs: true,
      disabledSyncPlatforms: [],
    };
  }

  const syncManager = new SkillslySyncManager(store, readRuntimeSettings, () => {
    store.emit(null);
  });

  // Initial sync & watcher setup on startup (non-blocking).
  void syncManager
    .syncNow()
    .then(() => syncManager.startWatchers())
    .catch((err) => {
      console.warn("[skillsly] Initial skill sync failed:", err);
    });

  const removeSettingsSub = settings.subscribe(() => {
    store.emit(null);
    void syncManager
      .syncNow()
      .then(() => syncManager.startWatchers())
      .catch((err) => {
        console.warn("[skillsly] Settings-triggered skill sync failed:", err);
      });
  });

  async function buildStatePayload(options: {
    agentId?: string;
    draftKey?: string;
  } = {}): Promise<SessionStatePayload> {
    const { agentId, draftKey } = options;
    const runtime = await readRuntimeSettings();
    const loaded = loadSkillsCatalog(runtime.skillsDir);
    const desiredMap = store.resolveMap({ agentId, draftKey }, loaded.skills);
    const appliedMap = store.getAppliedMap(agentId);

    const skills = loaded.skills.map((entry) => {
      const enabled = desiredMap[entry.name] ?? entry.defaultEnabled;
      const defaultEnabled = store.resolveDefault(entry);
      return {
        name: entry.name,
        ...(entry.description ? { description: entry.description } : {}),
        ...(entry.pack ? { pack: entry.pack } : {}),
        relPath: entry.relPath,
        enabled,
        defaultEnabled,
        applied: appliedMap ? (appliedMap[entry.name] ?? false) : null,
      };
    });

    const enabledCount = skills.filter((s) => s.enabled).length;

    return {
      skillsDir: loaded.skillsDir,
      dirExists: loaded.dirExists,
      autoReload: runtime.autoReload,
      revision: store.getRevision(),
      syncStatus: store.getSyncStatus(agentId, desiredMap),
      syncError: store.getSyncError(agentId),
      enabledCount,
      totalCount: skills.length,
      skills,
    };
  }

  async function applySessionReload(paseo: PaseoApi, agentId: string, force = false): Promise<void> {
    const timer = debounceTimers.get(agentId);
    if (timer) {
      clearTimeout(timer);
      debounceTimers.delete(agentId);
    }

    const handle = paseo.agents.ref(agentId);
    const snapshot = (await handle.refresh().catch(() => null))?.agent;
    if (!snapshot || snapshot.archivedAt) {
      store.setPendingDebounce(agentId, false);
      return;
    }

    if (snapshot.status === "closed") {
      store.setPendingDebounce(agentId, false);
      store.setPendingAfterTurn(agentId, false);
      return;
    }

    const isBusy =
      Boolean(snapshot.activeTurn) ||
      snapshot.status === "running" ||
      snapshot.status === "initializing";
    if (isBusy && !force) {
      store.setPendingDebounce(agentId, false);
      store.setPendingAfterTurn(agentId, true);
      return;
    }

    if (snapshot.provider === "pi" && !force) {
      const page = await handle.timeline.refetch({ direction: "tail", limit: 1 }).catch(() => null);
      if (page && page.entries.length === 0) {
        store.setPendingDebounce(agentId, false);
        store.setPendingAfterTurn(agentId, true);
        return;
      }
    }

    store.setReloading(agentId, true);
    try {
      await handle.reload();
      store.setSyncError(agentId, null);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to reload session";
      if (/ENOENT/i.test(message) && /sessions\//i.test(message)) {
        store.setPendingAfterTurn(agentId, true);
      } else {
        store.setSyncError(agentId, message);
      }
    } finally {
      store.setReloading(agentId, false);
    }
  }

  function scheduleSessionReload(paseo: PaseoApi, agentId: string): void {
    const existing = debounceTimers.get(agentId);
    if (existing) clearTimeout(existing);
    store.setPendingDebounce(agentId, true);
    const timer = setTimeout(() => {
      debounceTimers.delete(agentId);
      void applySessionReload(paseo, agentId, false);
    }, RELOAD_DEBOUNCE_MS);
    debounceTimers.set(agentId, timer);
  }

  const removeOpenHook = server.addHook("agent.open.before", async ({ request }) => {
    if (request.purpose !== "interactive") return;
    if (SKIPPED_PROVIDERS.has(request.provider)) return;

    const runtime = await readRuntimeSettings();
    const loaded = loadSkillsCatalog(runtime.skillsDir);
    if (!loaded.dirExists || loaded.skills.length === 0) return;

    const sessionMap = store.ensureSessionSnapshot(
      request.agentId,
      loaded.skills,
      request.reason === "create"
        ? { workspaceId: request.workspaceId, background: Boolean(request.background) }
        : undefined,
    );

    const enabledPlatforms = syncManager.getEnabledPlatforms(runtime);
    const isolation = prepareSessionSkillIsolation(
      request,
      loaded.skills,
      sessionMap,
      enabledPlatforms,
    );

    store.markApplied(request.agentId, sessionMap);

    const hasIsolationEnv = Boolean(isolation.env && Object.keys(isolation.env).length > 0);
    const hasIsolationWrap = Boolean(isolation.wrap && !request.wrap);
    if (!hasIsolationEnv && !hasIsolationWrap) return;

    return {
      ...request,
      ...(hasIsolationEnv ? { env: { ...request.env, ...isolation.env } } : {}),
      ...(hasIsolationWrap ? { wrap: isolation.wrap } : {}),
    };
  });

  const removeTurnAfterHook = server.addHook("agent.turn.after", async ({ agent }, { paseo }) => {
    if (!store.consumePendingAfterTurn(agent.id)) return;
    void applySessionReload(paseo, agent.id, false);
  });

  const removeArchiveHook = server.addHook("agent.archive.after", async ({ agent }) => {
    const timer = debounceTimers.get(agent.id);
    if (timer) {
      clearTimeout(timer);
      debounceTimers.delete(agent.id);
    }
    store.removeSession(agent.id);
    cleanupSessionShadowDir(agent.id);
  });

  server.handle(getSessionStateRpc, async ({ agentId, draftKey }) => {
    return buildStatePayload({ agentId, draftKey });
  });

  server.handle(
    setSkillsRpc,
    async ({ agentId, draftKey, updates, applyImmediately }, { paseo }) => {
      const runtime = await readRuntimeSettings();
      const loaded = loadSkillsCatalog(runtime.skillsDir);

      if (agentId) {
        const { changedForSession } = store.applySessionUpdates(agentId, updates, loaded.skills);
        if (changedForSession) {
          if (applyImmediately) {
            await applySessionReload(paseo, agentId, false);
          } else if (runtime.autoReload) {
            scheduleSessionReload(paseo, agentId);
          }
        }
        return buildStatePayload({ agentId });
      }

      if (draftKey) {
        store.applyDraftUpdates(draftKey, updates, loaded.skills);
        return buildStatePayload({ draftKey });
      }

      store.applyDefaultUpdates(updates, loaded.skills);
      await syncManager.syncNow().catch((err) => {
        console.warn("[skillsly] Sync after default toggle failed:", err);
      });
      return buildStatePayload({});
    },
  );

  server.handle(reloadSessionRpc, async ({ agentId, force }, { paseo }) => {
    await applySessionReload(paseo, agentId, Boolean(force));
    return buildStatePayload({ agentId });
  });

  server.handle(createSkillRpc, async (input) => {
    await syncManager.createSkill(input);
    return buildStatePayload({});
  });

  server.handle(getSkillDetailRpc, async ({ name }) => {
    const runtime = await readRuntimeSettings();
    const detail = readSkillDetailFromVault(runtime.skillsDir, name);
    const catalog = loadSkillsCatalog(runtime.skillsDir);
    const entry = catalog.skills.find((s) => s.name === detail.name);
    return {
      name: detail.name,
      description: detail.description,
      instructions: detail.instructions,
      relPath: detail.relPath,
      ...(detail.pack ? { pack: detail.pack } : {}),
      defaultEnabled: entry ? store.resolveDefault(entry) : true,
    };
  });

  server.handle(updateSkillRpc, async (input) => {
    await syncManager.updateSkill(input);
    return buildStatePayload({});
  });

  server.handle(deleteSkillRpc, async ({ name }) => {
    await syncManager.deleteSkillEverywhere(name);
    return buildStatePayload({});
  });

  server.handle(getSyncStatusRpc, async () => {
    return syncManager.getStatus();
  });

  server.handle(runSyncRpc, async () => {
    const result = await syncManager.syncNow();
    await syncManager.startWatchers();
    store.emit(null);
    return result;
  });

  server.handle(getListingAssetsRpc, async () => {
    return getListingAssets();
  });

  server.handle(stateChangesSub, (input, { push, signal }) => {
    const unsubscribe = store.subscribe((event) => {
      if (signal.aborted) return;
      if (input.agentId && event.agentId && event.agentId !== input.agentId) return;
      void push(event).catch(() => undefined);
    });
    signal.addEventListener("abort", unsubscribe, { once: true });
  });

  return () => {
    for (const timer of debounceTimers.values()) {
      clearTimeout(timer);
    }
    debounceTimers.clear();
    syncManager.stopWatchers();
    removeSettingsSub();
    removeOpenHook();
    removeTurnAfterHook();
    removeArchiveHook();
  };
}
