import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { SessionSyncStatus } from "../shared/contracts";
import { skillslyDataDir } from "./runtime-bin";
import type { ParsedSkill } from "./skills";

export const NEW_WORKSPACE_DRAFT_KEY = "__new_workspace__";

export interface SyncLedger {
  knownSkills: string[];
  exportedByPlatform: Record<string, string[]>;
  disabledAppliedByPlatform: Record<string, string[]>;
  lastSyncAt: string | null;
}

interface PersistedState {
  version: 1;
  defaults: Record<string, boolean>;
  sessions: Record<string, Record<string, boolean>>;
  sync?: SyncLedger;
}

function stateFilePath(): string {
  return path.join(skillslyDataDir(), "state.json");
}

function mapsEqual(a: Record<string, boolean>, b: Record<string, boolean>): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

export class SkillslyStateStore {
  private data: PersistedState = { version: 1, defaults: {}, sessions: {} };
  private revision = 1;
  private draftOverrides = new Map<string, Record<string, boolean>>();
  private appliedMaps = new Map<string, Record<string, boolean>>();
  private syncErrors = new Map<string, string>();
  private reloadingAgents = new Set<string>();
  private pendingReloadAfterTurn = new Set<string>();
  private pendingDebounce = new Set<string>();
  private listeners = new Set<(event: { revision: number; agentId: string | null }) => void>();

  constructor() {
    this.load();
  }

  private load(): void {
    const filePath = stateFilePath();
    if (!existsSync(filePath)) return;
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Partial<PersistedState>;
      const defaults: Record<string, boolean> = {};
      if (parsed.defaults && typeof parsed.defaults === "object") {
        for (const [k, v] of Object.entries(parsed.defaults)) {
          if (typeof v === "boolean") defaults[k] = v;
        }
      }
      const sessions: Record<string, Record<string, boolean>> = {};
      if (parsed.sessions && typeof parsed.sessions === "object") {
        for (const [agentId, map] of Object.entries(parsed.sessions)) {
          if (!map || typeof map !== "object") continue;
          const clean: Record<string, boolean> = {};
          for (const [k, v] of Object.entries(map)) {
            if (typeof v === "boolean") clean[k] = v;
          }
          sessions[agentId] = clean;
        }
      }
      let sync: SyncLedger | undefined;
      if (parsed.sync && typeof parsed.sync === "object") {
        const knownSkills = Array.isArray(parsed.sync.knownSkills)
          ? parsed.sync.knownSkills.filter((s): s is string => typeof s === "string")
          : [];
        const exportedByPlatform: Record<string, string[]> = {};
        if (parsed.sync.exportedByPlatform && typeof parsed.sync.exportedByPlatform === "object") {
          for (const [k, v] of Object.entries(parsed.sync.exportedByPlatform)) {
            if (Array.isArray(v)) {
              exportedByPlatform[k] = v.filter((s): s is string => typeof s === "string");
            }
          }
        }
        const disabledAppliedByPlatform: Record<string, string[]> = {};
        if (
          parsed.sync.disabledAppliedByPlatform &&
          typeof parsed.sync.disabledAppliedByPlatform === "object"
        ) {
          for (const [k, v] of Object.entries(parsed.sync.disabledAppliedByPlatform)) {
            if (Array.isArray(v)) {
              disabledAppliedByPlatform[k] = v.filter((s): s is string => typeof s === "string");
            }
          }
        }
        const lastSyncAt =
          typeof parsed.sync.lastSyncAt === "string" ? parsed.sync.lastSyncAt : null;
        sync = { knownSkills, exportedByPlatform, disabledAppliedByPlatform, lastSyncAt };
      }
      this.data = { version: 1, defaults, sessions, ...(sync ? { sync } : {}) };
    } catch {
      this.data = { version: 1, defaults: {}, sessions: {} };
    }
  }

  private save(): void {
    const filePath = stateFilePath();
    mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(this.data, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, filePath);
  }

  subscribe(listener: (event: { revision: number; agentId: string | null }) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(agentId: string | null = null): number {
    this.revision += 1;
    const payload = { revision: this.revision, agentId };
    for (const listener of this.listeners) {
      listener(payload);
    }
    return this.revision;
  }

  getRevision(): number {
    return this.revision;
  }

  resolveDefault(skill: ParsedSkill): boolean {
    const stored = this.data.defaults[skill.name];
    return typeof stored === "boolean" ? stored : skill.defaultEnabled;
  }

  resolveMap(
    options: { agentId?: string; draftKey?: string },
    skills: readonly ParsedSkill[],
  ): Record<string, boolean> {
    const sessionMap = options.agentId
      ? this.data.sessions[options.agentId]
      : options.draftKey
        ? this.draftOverrides.get(options.draftKey)
        : undefined;
    const out: Record<string, boolean> = {};
    for (const skill of skills) {
      if (sessionMap && typeof sessionMap[skill.name] === "boolean") {
        out[skill.name] = sessionMap[skill.name]!;
      } else {
        out[skill.name] = this.resolveDefault(skill);
      }
    }
    return out;
  }

  private consumeDraftOverride(workspaceId: string | null): Record<string, boolean> | undefined {
    if (workspaceId && this.draftOverrides.has(workspaceId)) {
      const found = this.draftOverrides.get(workspaceId);
      this.draftOverrides.delete(workspaceId);
      return found;
    }
    if (this.draftOverrides.has(NEW_WORKSPACE_DRAFT_KEY)) {
      const found = this.draftOverrides.get(NEW_WORKSPACE_DRAFT_KEY);
      this.draftOverrides.delete(NEW_WORKSPACE_DRAFT_KEY);
      return found;
    }
    return undefined;
  }

  ensureSessionSnapshot(
    agentId: string,
    skills: readonly ParsedSkill[],
    draftConsumeContext?: { workspaceId: string | null; background: boolean },
  ): Record<string, boolean> {
    let existing = this.data.sessions[agentId];
    let dirty = false;
    if (!existing) {
      const pendingDraft =
        draftConsumeContext && !draftConsumeContext.background
          ? this.consumeDraftOverride(draftConsumeContext.workspaceId)
          : undefined;
      existing = pendingDraft ? { ...pendingDraft } : {};
      this.data.sessions[agentId] = existing;
      dirty = true;
    }
    const out: Record<string, boolean> = {};
    for (const skill of skills) {
      if (typeof existing[skill.name] !== "boolean") {
        existing[skill.name] = this.resolveDefault(skill);
        dirty = true;
      }
      out[skill.name] = existing[skill.name]!;
    }
    if (dirty) {
      this.save();
    }
    return out;
  }

  applySessionUpdates(
    agentId: string,
    updates: Record<string, boolean>,
    skills: readonly ParsedSkill[],
  ): { changedForSession: boolean; desiredMap: Record<string, boolean> } {
    const sessionMap = { ...this.resolveMap({ agentId }, skills) };
    this.data.sessions[agentId] = sessionMap;

    let changedForSession = false;
    for (const [name, value] of Object.entries(updates)) {
      if (sessionMap[name] !== value) {
        changedForSession = true;
      }
      sessionMap[name] = value;
    }

    this.save();
    this.syncErrors.delete(agentId);
    this.emit(agentId);
    return { changedForSession, desiredMap: sessionMap };
  }

  applyDraftUpdates(
    draftKey: string,
    updates: Record<string, boolean>,
    skills: readonly ParsedSkill[],
  ): Record<string, boolean> {
    const draftMap = { ...this.resolveMap({ draftKey }, skills) };
    for (const [name, value] of Object.entries(updates)) {
      draftMap[name] = value;
    }
    this.draftOverrides.set(draftKey, draftMap);
    this.emit(null);
    return draftMap;
  }

  applyDefaultUpdates(
    updates: Record<string, boolean>,
    skills: readonly ParsedSkill[],
  ): Record<string, boolean> {
    for (const [name, value] of Object.entries(updates)) {
      this.data.defaults[name] = value;
    }
    this.save();
    this.emit(null);
    return this.resolveMap({}, skills);
  }

  markApplied(agentId: string, enabledMap: Record<string, boolean>): void {
    this.appliedMaps.set(agentId, { ...enabledMap });
    this.syncErrors.delete(agentId);
    this.pendingReloadAfterTurn.delete(agentId);
    this.pendingDebounce.delete(agentId);
    this.emit(agentId);
  }

  getAppliedMap(agentId: string | undefined): Record<string, boolean> | undefined {
    return agentId ? this.appliedMaps.get(agentId) : undefined;
  }

  setReloading(agentId: string, active: boolean): void {
    if (active) {
      this.reloadingAgents.add(agentId);
      this.pendingDebounce.delete(agentId);
      this.syncErrors.delete(agentId);
    } else {
      this.reloadingAgents.delete(agentId);
    }
    this.emit(agentId);
  }

  setPendingDebounce(agentId: string, active: boolean): void {
    if (active) {
      this.pendingDebounce.add(agentId);
    } else {
      this.pendingDebounce.delete(agentId);
    }
    this.emit(agentId);
  }

  setPendingAfterTurn(agentId: string, active: boolean): void {
    if (active) {
      this.pendingReloadAfterTurn.add(agentId);
    } else {
      this.pendingReloadAfterTurn.delete(agentId);
    }
    this.emit(agentId);
  }

  consumePendingAfterTurn(agentId: string): boolean {
    if (!this.pendingReloadAfterTurn.has(agentId)) return false;
    this.pendingReloadAfterTurn.delete(agentId);
    return true;
  }

  setSyncError(agentId: string, message: string | null): void {
    if (message) {
      this.syncErrors.set(agentId, message);
    } else {
      this.syncErrors.delete(agentId);
    }
    this.emit(agentId);
  }

  getSyncError(agentId: string | undefined): string | null {
    return agentId ? (this.syncErrors.get(agentId) ?? null) : null;
  }

  getSyncStatus(
    agentId: string | undefined,
    desiredMap: Record<string, boolean>,
  ): SessionSyncStatus {
    if (!agentId) return "idle";
    if (this.reloadingAgents.has(agentId)) return "reloading";
    if (this.syncErrors.has(agentId)) return "error";
    if (this.pendingReloadAfterTurn.has(agentId)) return "pending_turn";
    if (this.pendingDebounce.has(agentId)) return "reloading";
    const applied = this.appliedMaps.get(agentId);
    if (!applied) return "idle";
    if (mapsEqual(applied, desiredMap)) return "synced";
    return "pending_apply";
  }

  getSyncLedger(): SyncLedger {
    return {
      knownSkills: [...(this.data.sync?.knownSkills ?? [])],
      exportedByPlatform: Object.fromEntries(
        Object.entries(this.data.sync?.exportedByPlatform ?? {}).map(([k, v]) => [k, [...v]]),
      ),
      disabledAppliedByPlatform: Object.fromEntries(
        Object.entries(this.data.sync?.disabledAppliedByPlatform ?? {}).map(([k, v]) => [
          k,
          [...v],
        ]),
      ),
      lastSyncAt: this.data.sync?.lastSyncAt ?? null,
    };
  }

  updateSyncLedger(next: SyncLedger): void {
    const prev = this.data.sync;
    const same =
      prev &&
      prev.lastSyncAt === next.lastSyncAt &&
      JSON.stringify(prev.knownSkills) === JSON.stringify(next.knownSkills) &&
      JSON.stringify(prev.exportedByPlatform) === JSON.stringify(next.exportedByPlatform) &&
      JSON.stringify(prev.disabledAppliedByPlatform) ===
        JSON.stringify(next.disabledAppliedByPlatform);
    if (same) return;
    this.data.sync = {
      knownSkills: [...next.knownSkills],
      exportedByPlatform: Object.fromEntries(
        Object.entries(next.exportedByPlatform).map(([k, v]) => [k, [...v]]),
      ),
      disabledAppliedByPlatform: Object.fromEntries(
        Object.entries(next.disabledAppliedByPlatform).map(([k, v]) => [k, [...v]]),
      ),
      lastSyncAt: next.lastSyncAt,
    };
    this.save();
  }

  renameSkill(oldName: string, newName: string): void {
    if (!oldName || !newName || oldName === newName) return;
    let changed = false;
    if (oldName in this.data.defaults) {
      this.data.defaults[newName] = this.data.defaults[oldName]!;
      delete this.data.defaults[oldName];
      changed = true;
    }
    for (const map of Object.values(this.data.sessions)) {
      if (oldName in map) {
        map[newName] = map[oldName]!;
        delete map[oldName];
        changed = true;
      }
    }
    for (const map of this.draftOverrides.values()) {
      if (oldName in map) {
        map[newName] = map[oldName]!;
        delete map[oldName];
      }
    }
    for (const map of this.appliedMaps.values()) {
      if (oldName in map) {
        map[newName] = map[oldName]!;
        delete map[oldName];
      }
    }
    if (changed) {
      this.save();
    }
  }

  purgeSkill(name: string): void {
    let changed = false;
    if (name in this.data.defaults) {
      delete this.data.defaults[name];
      changed = true;
    }
    for (const map of Object.values(this.data.sessions)) {
      if (name in map) {
        delete map[name];
        changed = true;
      }
    }
    for (const map of this.draftOverrides.values()) {
      delete map[name];
    }
    for (const map of this.appliedMaps.values()) {
      delete map[name];
    }
    if (this.data.sync) {
      const nextKnown = this.data.sync.knownSkills.filter((item) => item !== name);
      if (nextKnown.length !== this.data.sync.knownSkills.length) {
        this.data.sync.knownSkills = nextKnown;
        changed = true;
      }
      for (const [platformId, list] of Object.entries(this.data.sync.exportedByPlatform)) {
        const filtered = list.filter((item) => item !== name);
        if (filtered.length !== list.length) {
          this.data.sync.exportedByPlatform[platformId] = filtered;
          changed = true;
        }
      }
      for (const [platformId, list] of Object.entries(this.data.sync.disabledAppliedByPlatform)) {
        const filtered = list.filter((item) => item !== name);
        if (filtered.length !== list.length) {
          this.data.sync.disabledAppliedByPlatform[platformId] = filtered;
          changed = true;
        }
      }
    }
    if (changed) {
      this.save();
    }
  }

  removeSession(agentId: string): void {
    let changed = false;
    if (this.data.sessions[agentId]) {
      delete this.data.sessions[agentId];
      changed = true;
    }
    this.appliedMaps.delete(agentId);
    this.syncErrors.delete(agentId);
    this.reloadingAgents.delete(agentId);
    this.pendingReloadAfterTurn.delete(agentId);
    this.pendingDebounce.delete(agentId);
    if (changed) {
      this.save();
    }
  }
}
