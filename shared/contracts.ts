import { defineRpc, defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const DEFAULT_SKILLS_DIR = "~/.agents/skills";

export const skillslySettings = defineSettings({
  id: "skillsly",
  scope: "host",
  version: 1,
  schema: z.object({
    skillsDir: z.string().default(DEFAULT_SKILLS_DIR),
    autoReload: z.boolean().default(true),
    syncCliConfigs: z.boolean().default(true),
    disabledSyncPlatforms: z.array(z.string()).default([]),
  }),
});

export const SYNC_PLATFORM_IDS = [
  "pi",
  "antigravity",
  "antigravitly",
  "gem",
  "codex",
  "opencode",
  "claude",
  "paseo-bots",
] as const;

export const SyncPlatformIdSchema = z.enum(SYNC_PLATFORM_IDS);
export type SyncPlatformId = z.infer<typeof SyncPlatformIdSchema>;

export const PlatformSyncInfoSchema = z.object({
  id: SyncPlatformIdSchema,
  label: z.string(),
  skillsPath: z.string(),
  installed: z.boolean(),
  enabled: z.boolean(),
  syncedCount: z.number(),
  lastError: z.string().nullable(),
});

export const SyncSummarySchema = z.object({
  enabled: z.boolean(),
  lastSyncAt: z.string().nullable(),
  importedCount: z.number(),
  platforms: z.array(PlatformSyncInfoSchema),
});

export type PlatformSyncInfo = z.infer<typeof PlatformSyncInfoSchema>;
export type SyncSummary = z.infer<typeof SyncSummarySchema>;

export const SessionSyncStatusSchema = z.enum([
  "synced",
  "reloading",
  "pending_turn",
  "pending_apply",
  "closed",
  "error",
  "idle",
]);

export const SkillSummarySchema = z.object({
  name: z.string(),
  description: z.string().optional(),
  pack: z.string().optional(),
  relPath: z.string(),
  enabled: z.boolean(),
  defaultEnabled: z.boolean(),
  applied: z.boolean().nullable(),
});

export type SkillSummary = z.infer<typeof SkillSummarySchema>;
export type SessionSyncStatus = z.infer<typeof SessionSyncStatusSchema>;

export const SessionStatePayloadSchema = z.object({
  skillsDir: z.string(),
  dirExists: z.boolean(),
  autoReload: z.boolean(),
  revision: z.number(),
  syncStatus: SessionSyncStatusSchema,
  syncError: z.string().nullable(),
  enabledCount: z.number(),
  totalCount: z.number(),
  skills: z.array(SkillSummarySchema),
});

export type SessionStatePayload = z.infer<typeof SessionStatePayloadSchema>;

export const getSessionStateRpc = defineRpc({
  name: "skillsly.session.get",
  input: z.object({
    agentId: z.string().optional(),
    draftKey: z.string().optional(),
  }),
  output: SessionStatePayloadSchema,
});

export const setSkillsRpc = defineRpc({
  name: "skillsly.session.set",
  input: z.object({
    agentId: z.string().optional(),
    draftKey: z.string().optional(),
    updates: z.record(z.string(), z.boolean()),
    applyImmediately: z.boolean().optional(),
  }),
  output: SessionStatePayloadSchema,
});

export const reloadSessionRpc = defineRpc({
  name: "skillsly.session.reload",
  input: z.object({
    agentId: z.string(),
    force: z.boolean().optional(),
  }),
  output: SessionStatePayloadSchema,
});

export const createSkillRpc = defineRpc({
  name: "skillsly.skill.create",
  input: z.object({
    name: z.string().min(1).max(64),
    description: z.string().max(400).optional(),
    instructions: z.string().min(1).max(50_000),
    enabledByDefault: z.boolean().optional(),
  }),
  output: SessionStatePayloadSchema,
});

export const getSkillDetailRpc = defineRpc({
  name: "skillsly.skill.get",
  input: z.object({
    name: z.string().min(1).max(128),
  }),
  output: z.object({
    name: z.string(),
    description: z.string(),
    instructions: z.string(),
    relPath: z.string(),
    pack: z.string().optional(),
    defaultEnabled: z.boolean(),
  }),
});

export const updateSkillRpc = defineRpc({
  name: "skillsly.skill.update",
  input: z.object({
    originalName: z.string().min(1).max(128),
    name: z.string().min(1).max(64),
    description: z.string().max(400).optional(),
    instructions: z.string().min(1).max(50_000),
    enabledByDefault: z.boolean().optional(),
  }),
  output: SessionStatePayloadSchema,
});

export const deleteSkillRpc = defineRpc({
  name: "skillsly.skill.delete",
  input: z.object({
    name: z.string().min(1).max(128),
  }),
  output: SessionStatePayloadSchema,
});

export const getSyncStatusRpc = defineRpc({
  name: "skillsly.sync.status",
  input: z.object({}),
  output: SyncSummarySchema,
});

export const runSyncRpc = defineRpc({
  name: "skillsly.sync.run",
  input: z.object({}),
  output: SyncSummarySchema,
});

export const getListingAssetsRpc = defineRpc({
  name: "skillsly.assets.get",
  input: z.object({}),
  output: z.object({
    iconUri: z.string().nullable(),
    media: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        caption: z.string(),
        uri: z.string(),
      }),
    ),
    overview: z.string(),
    version: z.string(),
    description: z.string(),
  }),
});

export const stateChangesSub = defineSubscription({
  name: "skillsly.state.changes",
  input: z.object({
    agentId: z.string().optional(),
    draftKey: z.string().optional(),
  }),
  event: z.object({
    revision: z.number(),
    agentId: z.string().nullable(),
  }),
});
