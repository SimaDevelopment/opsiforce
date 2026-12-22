import { sql } from "drizzle-orm"

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue }
import {
  pgTable,
  text,
  timestamp,
  date,
  pgEnum,
  bigint,
  boolean,
  doublePrecision,
  jsonb,
  integer,
  index,
  uniqueIndex,
  unique,
  primaryKey,
  check,
  customType,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core"

const bytea = customType<{ data: Buffer; default: false }>({
  dataType: () => "bytea",
})

export type ProjectKindValue = "skill_builder_chat" | "agent_builder_chat" | "external_service_builder_chat" | "test"

export type LimitKeyValue = "projects" | "warm_pool" | "custom_domains"

export type CustomDomainStatusValue = "waiting" | "issuing" | "connected" | "failed"

export const projectStatusEnum = pgEnum("project_status", [
  "starting",
  "active",
  "suspended",
  "disabled",
  "failed",
  "pending",
  "claiming",
  "publishing",
])

export const keyTypeEnum = pgEnum("key_type", ["chat", "backend"])

export const projectAuthModeEnum = pgEnum("project_auth_mode", ["public", "manual", "provider", "app_users"])

export const requestLogModeEnum = pgEnum("request_log_mode", ["off", "metadata", "full"])

export const projectDuplicateStatusEnum = pgEnum("project_duplicate_status", [
  "queued",
  "committing",
  "cloning",
  "copying",
  "starting",
  "completed",
  "failed",
])

export const projectPublishStatusEnum = pgEnum("project_publish_status", [
  "queued",
  "committing",
  "building",
  "migrating",
  "swapping",
  "done",
  "failed",
])

export const projectTransferKindEnum = pgEnum("project_transfer_kind", ["export", "import"])

export const projectTransferStatusEnum = pgEnum("project_transfer_status", [
  "queued",
  "committing",
  "staging",
  "archiving",
  "unpacking",
  "starting",
  "completed",
  "failed",
])

export const agentUpdateStatusEnum = pgEnum("agent_update_status", [
  "pending",
  "running",
  "reload_pending",
  "applied",
  "conflict",
  "failed",
])

export const workspaceTypeEnum = pgEnum("workspace_type", ["private", "shared"])

export const podClassEnum = pgEnum("pod_class", ["small", "medium", "large", "custom"])

export const tenants = pgTable("tenants", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  displayName: text("display_name").notNull(),
  bifrostTenantId: text("bifrost_tenant_id"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
})

export const tenantSettings = pgTable("tenant_settings", {
  tenantId: text("tenant_id")
    .primaryKey()
    .references(() => tenants.id, { onDelete: "cascade" }),
  privateWorkspaceEnabled: boolean("private_workspace_enabled").notNull().default(true),
  defaultResourcePresetId: text("default_resource_preset_id").references((): AnyPgColumn => resourcePresets.id, {
    onDelete: "set null",
  }),
})

export const agents = pgTable(
  "agents",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").references(() => tenants.id),
    name: text("name").notNull(),
    displayName: text("display_name"),
    description: text("description"),
    origin: text("origin").notNull().default("built_in"),
    visibility: text("visibility").notNull().default("public"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "restrict" }),
    version: text("version"),
    model: text("model"),
    variant: text("variant"),
    // TODO: remove in the release after agent_settings.pool_size ships: unread; kept so backends of the previous release keep working during the rollout
    poolSize: integer("pool_size").notNull().default(0),
    builderChatId: text("builder_chat_id").references((): AnyPgColumn => projects.id, {
      onDelete: "set null",
    }),
    createdByProjectId: text("created_by_project_id").references((): AnyPgColumn => projects.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("agents_tenant_id_name_unique")
      .on(table.tenantId, table.name)
      .where(sql`${table.tenantId} is not null`),
    uniqueIndex("agents_global_name_unique")
      .on(table.name)
      .where(sql`${table.tenantId} is null`),
    uniqueIndex("agents_builder_chat_id_unique").on(table.builderChatId),
    check("agents_origin_check", sql`${table.origin} in ('built_in', 'custom')`),
    check("agents_visibility_check", sql`${table.visibility} in ('private', 'public')`),
    check(
      "agents_custom_ownership_check",
      sql`${table.origin} = 'built_in' or (${table.tenantId} is not null and ${table.createdBy} is not null)`,
    ),
  ],
)

const tenantIdField = text("tenant_id")
  .references(() => tenants.id)
  .notNull()

export const userWorkspacePreferences = pgTable("user_workspace_preferences", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  workspaceOrder: jsonb("workspace_order").$type<string[]>().notNull().default([]),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
})

export const workspaces = pgTable(
  "workspaces",
  {
    id: text("id").primaryKey(),
    tenantId: tenantIdField,
    type: workspaceTypeEnum("type").notNull().default("shared"),
    ownerId: text("owner_id").references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("workspaces_one_private_per_user_per_tenant")
      .on(t.tenantId, t.ownerId)
      .where(sql`${t.ownerId} is not null`),
  ],
)

export const workspaceMembers = pgTable(
  "workspace_members",
  {
    workspaceId: text("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    userId: text("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    addedAt: timestamp("added_at").defaultNow().notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.workspaceId, t.userId] }),
  }),
)

export const FOLDERS_WORKSPACE_NAME_CI_UNIQUE = "folders_workspace_name_ci_unique"

export const folders = pgTable(
  "folders",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" })
      .notNull(),
    name: text("name").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex(FOLDERS_WORKSPACE_NAME_CI_UNIQUE).on(
      t.workspaceId,
      sql`lower(${t.name})`,
    ),
  ],
)

export const projects = pgTable(
  "projects",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").references(() => tenants.id),
    workspaceId: text("workspace_id").references(() => workspaces.id, {
      onDelete: "set null",
    }),
    folderId: text("folder_id").references(() => folders.id, {
      onDelete: "set null",
    }),
    agentId: text("agent_id")
      .references((): AnyPgColumn => agents.id)
      .notNull(),
    title: text("title"),
    description: text("description"),
    disabled: boolean("disabled").notNull().default(false),
    deleting: boolean("deleting").notNull().default(false),
    bifrostProjectId: text("bifrost_project_id"),
    lastPromptAt: timestamp("last_prompt_at"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "restrict" }),
    createdByProjectId: text("created_by_project_id").references((): AnyPgColumn => projects.id, {
      onDelete: "set null",
    }),
    ownerOnlyUserId: text("owner_only_user_id").references(() => users.id, { onDelete: "restrict" }),
    kind: text("kind").$type<ProjectKindValue>(),
    importedAgent: text("imported_agent"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("idx_projects_created_by_project").on(table.createdByProjectId),
    index("idx_projects_tenant_kind").on(table.tenantId, table.kind),
    check(
      "projects_kind_check",
      sql`${table.kind} in ('skill_builder_chat', 'agent_builder_chat', 'external_service_builder_chat', 'test')`,
    ),
  ],
)

export const environments = pgTable(
  "environments",
  {
    id: text("id").primaryKey(),
    tenantId: tenantIdField,
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    shortName: text("short_name"),
    description: text("description"),
    color: text("color").default("#3B82F6").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    isProtected: boolean("is_protected").notNull().default(false),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    unique("environments_tenant_id_name_unique").on(table.tenantId, table.name),
    unique("environments_tenant_id_slug_unique").on(table.tenantId, table.slug),
    uniqueIndex("environments_one_default_per_tenant")
      .on(table.tenantId)
      .where(sql`${table.isDefault}`),
  ],
)

export const signInProviders = pgTable(
  "sign_in_providers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    name: text("name").notNull(),
    discoveryUrl: text("discovery_url").notNull(),
    clientId: text("client_id").notNull(),
    clientSecret: text("client_secret").notNull(),
    scope: text("scope").notNull().default("openid profile email"),
    requiredClaimName: text("required_claim_name"),
    requiredClaimValues: jsonb("required_claim_values").$type<string[]>().notNull().default([]),
    groupsClaim: text("groups_claim"),
    authorizationParams: jsonb("authorization_params").$type<Record<string, string>>().notNull().default({}),
    sessionLifetimeDays: integer("session_lifetime_days").notNull().default(7),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [unique("sign_in_providers_tenant_id_name_unique").on(table.tenantId, table.name)],
)

const assignedByInsertTrigger = () => sql`default`

export const projectEnvironments = pgTable(
  "project_environments",
  {
    id: text("id").primaryKey(),
    shortId: text("short_id").notNull().unique().$defaultFn(assignedByInsertTrigger),
    projectId: text("project_id")
      .references(() => projects.id, { onDelete: "cascade" })
      .notNull(),
    environmentId: text("environment_id").references(() => environments.id),
    isDefault: boolean("is_default").notNull().default(false),
    directory: text("directory").notNull(),
    status: projectStatusEnum("status").notNull().default("starting"),
    sessionId: text("session_id"),
    platformVersion: text("platform_version").notNull(),
    authMode: projectAuthModeEnum("auth_mode").notNull().default("public"),
    signInProviderId: uuid("sign_in_provider_id").references(() => signInProviders.id),
    deployedCommitSha: text("deployed_commit_sha"),
    lastActiveAt: timestamp("last_active_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    unique("project_environments_project_id_environment_id_unique").on(
      table.projectId,
      table.environmentId,
    ),
    index("idx_project_environments_project").on(table.projectId),
    index("idx_project_environments_status").on(table.status),
    index("idx_project_environments_environment").on(table.environmentId),
    index("idx_project_environments_sign_in_provider").on(table.signInProviderId),
    check(
      "project_environments_sign_in_provider_check",
      sql`(${table.authMode}::text = 'provider') = (${table.signInProviderId} is not null)`,
    ),
  ],
)

export const projectSettings = pgTable("project_settings", {
  projectId: text("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  timeoutIdle: bigint("timeout_idle", { mode: "number" }).notNull(),
  appTimeoutIdle: bigint("app_timeout_idle", { mode: "number" }).notNull(),
  disableAfter: bigint("disable_after", { mode: "number" }),
  deleteAfter: bigint("delete_after", { mode: "number" }),
  timezone: text("timezone").notNull().default("UTC"),
  requestLogMode: requestLogModeEnum("request_log_mode").notNull().default("full"),
  requestLogBodyLimit: integer("request_log_body_limit").notNull().default(256 * 1024),
  warningEmail: boolean("warning_email"),
  warningThresholdPercent: integer("warning_threshold_percent"),
  outOfBudgetEmail: boolean("out_of_budget_email"),
  chatNewProvidersOn: boolean("chat_new_providers_on").notNull().default(true),
  backendNewProvidersOn: boolean("backend_new_providers_on").notNull().default(true),
}, (table) => [
  check("project_settings_warning_threshold_check", sql`${table.warningThresholdPercent} between 1 and 99`),
])

export const projectPodSettings = pgTable("project_pod_settings", {
  projectId: text("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  // TODO: remove in the release after resource presets ship: unread; kept so backends of the previous release keep working during the rollout
  podClass: podClassEnum("pod_class").notNull().default("small"),
  presetId: text("preset_id").references((): AnyPgColumn => resourcePresets.id, { onDelete: "set null" }),
  cpuMillicores: integer("cpu_millicores").notNull(),
  memoryRequestMib: integer("memory_request_mib").notNull(),
  memoryLimitMib: integer("memory_limit_mib").notNull(),
})

export const projectApps = pgTable(
  "project_app",
  {
    projectEnvironmentId: text("project_environment_id")
      .primaryKey()
      .references(() => projectEnvironments.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .references(() => projects.id, { onDelete: "cascade" })
      .notNull(),
    name: text("name"),
    description: text("description"),
    slug: text("slug"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [index("idx_project_app_project").on(table.projectId)],
)

export const appUsers = pgTable(
  "app_users",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .references(() => projects.id, { onDelete: "cascade" })
      .notNull(),
    email: text("email").notNull(),
    name: text("name"),
    passwordHash: text("password_hash"),
    disabledAt: timestamp("disabled_at"),
    tokensValidAfter: timestamp("tokens_valid_after").defaultNow().notNull(),
    failedSignIns: integer("failed_sign_ins").notNull().default(0),
    lockedUntil: timestamp("locked_until"),
    lastSignInAt: timestamp("last_sign_in_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("app_users_project_id_email_unique").on(table.projectId, table.email)],
)

export const appUserRoles = pgTable(
  "app_user_roles",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .references(() => projects.id, { onDelete: "cascade" })
      .notNull(),
    name: text("name").notNull(),
    description: text("description"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("app_user_roles_project_id_name_unique").on(table.projectId, table.name)],
)

export const appUserRoleMembers = pgTable(
  "app_user_role_members",
  {
    appUserId: text("app_user_id")
      .references(() => appUsers.id, { onDelete: "cascade" })
      .notNull(),
    roleId: text("role_id")
      .references(() => appUserRoles.id, { onDelete: "cascade" })
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.appUserId, table.roleId] }),
    index("idx_app_user_role_members_role").on(table.roleId),
  ],
)

export type AppUserLinkPurpose = "invite" | "reset"

export const appUserLinks = pgTable(
  "app_user_links",
  {
    tokenHash: text("token_hash").primaryKey(),
    appUserId: text("app_user_id")
      .references(() => appUsers.id, { onDelete: "cascade" })
      .notNull(),
    purpose: text("purpose").$type<AppUserLinkPurpose>().notNull(),
    projectEnvironmentId: text("project_environment_id").references(() => projectEnvironments.id, {
      onDelete: "set null",
    }),
    returnUrl: text("return_url"),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("app_user_links_app_user_id_purpose_unique").on(table.appUserId, table.purpose),
    index("idx_app_user_links_expires").on(table.expiresAt),
    check("app_user_links_purpose_check", sql`${table.purpose} in ('invite', 'reset')`),
  ],
)

export const appUserAuthorizationCodes = pgTable(
  "app_user_authorization_codes",
  {
    codeHash: text("code_hash").primaryKey(),
    projectEnvironmentId: text("project_environment_id")
      .references(() => projectEnvironments.id, { onDelete: "cascade" })
      .notNull(),
    appUserId: text("app_user_id")
      .references(() => appUsers.id, { onDelete: "cascade" })
      .notNull(),
    redirectUri: text("redirect_uri").notNull(),
    codeChallenge: text("code_challenge").notNull(),
    scope: text("scope").notNull(),
    credentialsValidAfter: timestamp("credentials_valid_after").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
  },
  (table) => [index("idx_app_user_authorization_codes_expires").on(table.expiresAt)],
)

export const appUserSigningKeys = pgTable("app_user_signing_keys", {
  kid: text("kid").primaryKey(),
  publicJwk: jsonb("public_jwk").$type<JsonValue>().notNull(),
  sealedPrivateKey: jsonb("sealed_private_key").$type<JsonValue>().notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
})

export const customDomains = pgTable(
  "custom_domains",
  {
    id: text("id").primaryKey(),
    tenantId: tenantIdField,
    projectEnvironmentId: text("project_environment_id")
      .references(() => projectEnvironments.id, { onDelete: "cascade" })
      .notNull(),
    hostname: text("hostname").notNull(),
    bare: boolean("bare").notNull(),
    zoneStart: text("zone_start").notNull(),
    status: text("status").$type<CustomDomainStatusValue>().notNull().default("waiting"),
    isMain: boolean("is_main").notNull().default(false),
    redirectsToMain: boolean("redirects_to_main").notNull().default(false),
    dnsAnswer: text("dns_answer"),
    failureReason: text("failure_reason"),
    checkedAt: timestamp("checked_at"),
    connectedAt: timestamp("connected_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    unique("custom_domains_project_environment_id_hostname_unique").on(table.projectEnvironmentId, table.hostname),
    uniqueIndex("custom_domains_one_holder_per_hostname")
      .on(table.hostname)
      .where(sql`${table.status} in ('issuing', 'connected', 'failed')`),
    uniqueIndex("custom_domains_one_main_per_environment")
      .on(table.projectEnvironmentId)
      .where(sql`${table.isMain}`),
    index("idx_custom_domains_tenant").on(table.tenantId),
    check(
      "custom_domains_status_check",
      sql`${table.status} in ('waiting', 'issuing', 'connected', 'failed')`,
    ),
  ],
)

export const projectAgentUpdates = pgTable(
  "project_agent_updates",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .references(() => projects.id, { onDelete: "cascade" })
      .notNull(),
    projectEnvironmentId: text("project_environment_id").references(() => projectEnvironments.id, {
      onDelete: "cascade",
    }),
    agentId: text("agent_id")
      .references(() => agents.id)
      .notNull(),
    fromVersion: text("from_version"),
    targetVersion: text("target_version").notNull(),
    status: agentUpdateStatusEnum("status").notNull().default("running"),
    requiresPodRecreate: boolean("requires_pod_recreate").notNull().default(false),
    reloadStatus: text("reload_status"),
    reloadAttempt: integer("reload_attempt").notNull().default(0),
    appliedMigrations: jsonb("applied_migrations").$type<string[]>().notNull().default([]),
    skippedMigrations: jsonb("skipped_migrations").$type<string[]>().notNull().default([]),
    conflicts: jsonb("conflicts")
      .$type<{ migrationId: string; path: string; reason: string }[]>()
      .notNull()
      .default([]),
    failedMigrations: jsonb("failed_migrations")
      .$type<{ migrationId: string; error: string }[]>()
      .notNull()
      .default([]),
    error: text("error"),
    startedAt: timestamp("started_at"),
    finishedAt: timestamp("finished_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("idx_project_agent_updates_project").on(table.projectId),
    index("idx_project_agent_updates_status").on(table.status),
    index("idx_project_agent_updates_project_agent").on(table.projectId, table.agentId),
  ],
)

export const projectVirtualKeys = pgTable("project_virtual_keys", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .references(() => projects.id, { onDelete: "cascade" })
    .notNull(),
  projectEnvironmentId: text("project_environment_id").references(() => projectEnvironments.id, {
    onDelete: "cascade",
  }),
  tenantId: text("tenant_id").references(() => tenants.id),
  keyType: keyTypeEnum("key_type").notNull().default("chat"),
  bifrostKeyId: text("bifrost_key_id").notNull(),
  bifrostKeyToken: text("bifrost_key_token").notNull(),
  status: text("status").notNull().default("active"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [index("idx_project_virtual_keys_environment").on(table.projectEnvironmentId)])

export const deletedProjectEnvironments = pgTable("deleted_project_environments", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  tenantId: text("tenant_id"),
  directory: text("directory").notNull(),
  deletedAt: timestamp("deleted_at").defaultNow().notNull(),
})

export const projectDuplicateJobs = pgTable(
  "project_duplicate_jobs",
  {
    id: text("id").primaryKey(),
    sourceProjectId: text("source_project_id").notNull(),
    targetProjectId: text("target_project_id")
      .references(() => projects.id, { onDelete: "cascade" })
      .notNull(),
    tenantId: text("tenant_id").notNull(),
    status: projectDuplicateStatusEnum("status").notNull().default("queued"),
    bytesTotal: bigint("bytes_total", { mode: "number" }).notNull().default(0),
    bytesCopied: bigint("bytes_copied", { mode: "number" }).notNull().default(0),
    error: text("error"),
    startedAt: timestamp("started_at"),
    completedAt: timestamp("completed_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    unique("project_duplicate_jobs_target_unique").on(table.targetProjectId),
    index("idx_project_duplicate_jobs_source").on(table.sourceProjectId),
    index("idx_project_duplicate_jobs_status").on(table.status),
  ],
)

export const projectPublishJobs = pgTable(
  "project_publish_jobs",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .references(() => projects.id, { onDelete: "cascade" })
      .notNull(),
    projectEnvironmentId: text("project_environment_id")
      .references(() => projectEnvironments.id, { onDelete: "cascade" })
      .notNull(),
    environmentId: text("environment_id")
      .references(() => environments.id)
      .notNull(),
    tenantId: text("tenant_id").notNull(),
    kind: text("kind").$type<"publish" | "restore">().notNull().default("publish"),
    status: projectPublishStatusEnum("status").notNull().default("queued"),
    takesBackup: boolean("takes_backup").notNull().default(false),
    backedUpAt: timestamp("backed_up_at"),
    commitSha: text("commit_sha"),
    previousCommitSha: text("previous_commit_sha"),
    error: text("error"),
    report: jsonb("report").$type<JsonValue[]>().notNull().default([]),
    startedAt: timestamp("started_at"),
    completedAt: timestamp("completed_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("idx_project_publish_jobs_project").on(table.projectId),
    index("idx_project_publish_jobs_environment").on(table.projectEnvironmentId),
    index("idx_project_publish_jobs_status").on(table.status),
    uniqueIndex("uq_project_publish_jobs_one_active")
      .on(table.projectId, table.environmentId)
      .where(sql`${table.status} in ('queued', 'committing', 'swapping', 'building', 'migrating')`),
  ],
)

export const projectEnvironmentBackups = pgTable(
  "project_environment_backups",
  {
    id: text("id").primaryKey(),
    projectEnvironmentId: text("project_environment_id")
      .references(() => projectEnvironments.id, { onDelete: "cascade" })
      .notNull(),
    publishJobId: text("publish_job_id").notNull(),
    commitSha: text("commit_sha").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    state: jsonb("state").$type<JsonValue>().notNull(),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("uq_project_environment_backups_environment").on(table.projectEnvironmentId),
  ],
)

export const projectTransferJobs = pgTable(
  "project_transfer_jobs",
  {
    id: text("id").primaryKey(),
    kind: projectTransferKindEnum("kind").notNull(),
    projectId: text("project_id")
      .references(() => projects.id, { onDelete: "cascade" })
      .notNull(),
    tenantId: text("tenant_id").notNull(),
    status: projectTransferStatusEnum("status").notNull().default("queued"),
    bytesTotal: bigint("bytes_total", { mode: "number" }).notNull().default(0),
    bytesProcessed: bigint("bytes_processed", { mode: "number" }).notNull().default(0),
    fileName: text("file_name"),
    fileSize: bigint("file_size", { mode: "number" }),
    agentFallbackFrom: text("agent_fallback_from"),
    error: text("error"),
    startedAt: timestamp("started_at"),
    completedAt: timestamp("completed_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("idx_project_transfer_jobs_project").on(table.projectId),
    index("idx_project_transfer_jobs_status").on(table.status),
    index("idx_project_transfer_jobs_kind").on(table.kind),
    uniqueIndex("uq_project_transfer_jobs_one_active")
      .on(table.kind, table.projectId)
      .where(sql`${table.status} not in ('completed', 'failed')`),
  ],
)

export const projectGatewayKeys = pgTable("project_gateway_keys", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .references(() => projects.id, { onDelete: "cascade" })
    .notNull(),
  projectEnvironmentId: text("project_environment_id").references(() => projectEnvironments.id, {
    onDelete: "cascade",
  }),
  tenantId: text("tenant_id").references(() => tenants.id),
  token: text("token").notNull().unique(),
  status: text("status").notNull().default("active"),
  // TODO: remove in the release after External Services v2 ships: unread; kept so backends of the previous release keep working during the rollout
  purpose: text("purpose").notNull().default("service"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  index("idx_project_gateway_keys_environment").on(table.projectEnvironmentId),
  check("project_gateway_keys_purpose_check", sql`${table.purpose} in ('service', 'platform-api')`),
])

// TODO: drop in a later release: written only by the removed POST /api/gateway dispatcher, so backends of the previous release can still insert during rollout
export const gatewayAuditLogs = pgTable("gateway_audit_logs", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .references(() => projects.id, { onDelete: "cascade" })
    .notNull(),
  projectEnvironmentId: text("project_environment_id").references(() => projectEnvironments.id, {
    onDelete: "cascade",
  }),
  tenantId: text("tenant_id")
    .references(() => tenants.id)
    .notNull(),
  service: text("service").notNull(),
  status: text("status").notNull(),
  durationMs: bigint("duration_ms", { mode: "number" }),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
})

// TODO: remove in the release after External Services v2 ships: v1 table, read only by the one-time importers
export const externalServiceResource = pgTable(
  "external_service_resource",
  {
    service: text("service").notNull(),
    resourceKey: text("resource_key").notNull(),
    value: jsonb("value").$type<JsonValue>().notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.service, table.resourceKey] })],
)

// TODO: remove in the release after External Services v2 ships: v1 table, read only by the one-time importers and the legacy messages decision
export const externalServiceConfig = pgTable(
  "external_service_config",
  {
    service: text("service").notNull(),
    projectEnvironmentId: text("project_environment_id")
      .references(() => projectEnvironments.id, { onDelete: "cascade" })
      .notNull(),
    value: jsonb("value").$type<JsonValue>().notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.service, table.projectEnvironmentId] }),
  ],
)

export const externalServiceUsage = pgTable(
  "external_service_usage",
  {
    id: text("id").primaryKey(),
    tenantId: tenantIdField,
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    projectEnvironmentId: text("project_environment_id").references(
      () => projectEnvironments.id,
      { onDelete: "set null" },
    ),
    service: text("service").notNull(),
    month: date("month").notNull(),
    name: text("name").notNull(),
    label: text("label").notNull(),
    value: bigint("value", { mode: "number" }).notNull().default(0),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    unique("external_service_usage_count_unique").on(
      table.tenantId,
      table.service,
      table.month,
      table.projectId,
      table.projectEnvironmentId,
      table.name,
    ),
    index("idx_external_service_usage_month").on(table.month),
    index("idx_external_service_usage_tenant_month").on(
      table.tenantId,
      table.month,
    ),
  ],
)

export type ExternalServiceOriginValue = "built_in" | "custom"

export type ExternalServiceModeValue = "shared" | "personal"

export type AgentServiceSettings = { [key: string]: JsonValue }

export interface ExternalServicePendingHook {
  previous: { [key: string]: JsonValue } | null
  callId: string
  code: string
  detail: string | null
  failedAt: string
}

export const externalServices = pgTable(
  "external_services",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }),
    origin: text("origin").$type<ExternalServiceOriginValue>().notNull(),
    slug: text("slug").notNull(),
    mode: text("mode").$type<ExternalServiceModeValue>().notNull().default("shared"),
    builderChatId: text("builder_chat_id").references((): AnyPgColumn => projects.id, { onDelete: "cascade" }),
    defaultEnvironmentId: text("default_environment_id").references(() => environments.id, {
      onDelete: "set null",
    }),
    recordsPaused: boolean("records_paused").notNull().default(false),
    developmentTesterId: text("development_tester_id").references(() => users.id, { onDelete: "set null" }),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("external_services_builder_chat_id_unique").on(table.builderChatId),
    check(
      "external_services_builder_chat_check",
      sql`(${table.origin} = 'custom') = (${table.builderChatId} is not null)`,
    ),
    uniqueIndex("external_services_built_in_slug_unique")
      .on(table.slug)
      .where(sql`${table.tenantId} is null`),
    uniqueIndex("external_services_tenant_id_slug_unique")
      .on(table.tenantId, table.slug)
      .where(sql`${table.tenantId} is not null`),
    check("external_services_mode_check", sql`${table.mode} in ('shared', 'personal')`),
    check(
      "external_services_origin_check",
      sql`(${table.origin} = 'built_in' and ${table.tenantId} is null) or (${table.origin} = 'custom' and ${table.tenantId} is not null)`,
    ),
  ],
)

export const externalServiceConfigs = pgTable(
  "external_service_configs",
  {
    id: text("id").primaryKey(),
    externalServiceId: text("external_service_id")
      .references(() => externalServices.id, { onDelete: "cascade" })
      .notNull(),
    tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }),
    environment: text("environment"),
    values: jsonb("values").$type<{ [key: string]: JsonValue }>().notNull(),
    pendingHook: jsonb("pending_hook").$type<ExternalServicePendingHook>(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    unique("external_service_configs_owner_unique")
      .on(table.externalServiceId, table.tenantId, table.environment)
      .nullsNotDistinct(),
    check(
      "external_service_configs_environment_check",
      sql`${table.environment} is null or ${table.environment} = 'development'`,
    ),
  ],
)

export const externalServiceProjectConfigs = pgTable(
  "external_service_project_configs",
  {
    id: text("id").primaryKey(),
    externalServiceId: text("external_service_id")
      .references(() => externalServices.id, { onDelete: "cascade" })
      .notNull(),
    projectEnvironmentId: text("project_environment_id")
      .references(() => projectEnvironments.id, { onDelete: "cascade" })
      .notNull(),
    values: jsonb("values").$type<{ [key: string]: JsonValue }>().notNull(),
    notice: jsonb("notice").$type<JsonValue>(),
    pendingHook: jsonb("pending_hook").$type<ExternalServicePendingHook>(),
    unwiredSince: timestamp("unwired_since"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    unique("external_service_project_configs_owner_unique").on(
      table.externalServiceId,
      table.projectEnvironmentId,
    ),
    index("idx_external_service_project_configs_environment").on(table.projectEnvironmentId),
    index("idx_external_service_project_configs_values").using(
      "gin",
      table.values.op("jsonb_path_ops"),
    ),
  ],
)

export const externalServiceUserConfigs = pgTable(
  "external_service_user_configs",
  {
    id: text("id").primaryKey(),
    externalServiceId: text("external_service_id")
      .references(() => externalServices.id, { onDelete: "cascade" })
      .notNull(),
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    userId: text("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    environment: text("environment"),
    values: jsonb("values").$type<{ [key: string]: JsonValue }>().notNull(),
    pendingHook: jsonb("pending_hook").$type<ExternalServicePendingHook>(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    unique("external_service_user_configs_owner_unique")
      .on(table.externalServiceId, table.tenantId, table.userId, table.environment)
      .nullsNotDistinct(),
    check(
      "external_service_user_configs_environment_check",
      sql`${table.environment} is null or ${table.environment} = 'development'`,
    ),
    index("idx_external_service_user_configs_user").on(table.userId, table.tenantId),
  ],
)

export const externalServiceOAuthStates = pgTable(
  "external_service_oauth_states",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    externalServiceId: text("external_service_id")
      .references(() => externalServices.id, { onDelete: "cascade" })
      .notNull(),
    environment: text("environment"),
    level: text("level").notNull(),
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    startedBy: text("started_by")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    fieldKey: text("field_key").notNull(),
    codeVerifier: jsonb("code_verifier").$type<{ [key: string]: JsonValue }>().notNull(),
    returnTo: text("return_to").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    check(
      "external_service_oauth_states_environment_check",
      sql`${table.environment} is null or ${table.environment} = 'development'`,
    ),
    check(
      "external_service_oauth_states_level_check",
      sql`(${table.level} = 'service' and ${table.userId} is null) or (${table.level} = 'user' and ${table.userId} is not null)`,
    ),
    index("idx_external_service_oauth_states_expires_at").on(table.expiresAt),
  ],
)

export type ExternalServiceAllowedUsersSelection = { mode: "all" } | { mode: "selected"; userIds: string[] }

export const externalServiceAllowedUsers = pgTable(
  "external_service_allowed_users",
  {
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    externalServiceId: text("external_service_id")
      .references(() => externalServices.id, { onDelete: "cascade" })
      .notNull(),
    selection: jsonb("selection").$type<ExternalServiceAllowedUsersSelection>().notNull(),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.externalServiceId] })],
)

export type ExternalServiceCallOutcomeValue ="handled" | "not supported" | "not allowed" | "failed"

export type ExternalServiceCallerKindValue = "call" | "platform"

export const externalServiceCalls = pgTable(
  "external_service_calls",
  {
    id: text("id").primaryKey(),
    externalServiceId: text("external_service_id").references(() => externalServices.id, {
      onDelete: "set null",
    }),
    slug: text("slug").notNull(),
    manifestHash: text("manifest_hash"),
    tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "set null" }),
    projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
    projectEnvironmentId: text("project_environment_id").references(() => projectEnvironments.id, {
      onDelete: "set null",
    }),
    status: integer("status").notNull(),
    inputBytes: integer("input_bytes"),
    outputBytes: integer("output_bytes"),
    durationMs: integer("duration_ms").notNull(),
    requestId: text("request_id").notNull(),
    callerKind: text("caller_kind").$type<ExternalServiceCallerKindValue>().notNull(),
    environment: text("environment"),
    method: text("method").notNull(),
    path: text("path").notNull(),
    route: text("route"),
    outcome: text("outcome").$type<ExternalServiceCallOutcomeValue>().notNull(),
    reason: text("reason"),
    notes: jsonb("notes").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("idx_external_service_calls_environment_service_created").on(
      table.projectEnvironmentId,
      table.externalServiceId,
      table.createdAt,
    ),
    index("idx_external_service_calls_tenant_created").on(table.tenantId, table.createdAt),
    index("idx_external_service_calls_service_created").on(table.externalServiceId, table.createdAt),
    index("idx_external_service_calls_created").on(table.createdAt),
    check(
      "external_service_calls_outcome_check",
      sql`${table.outcome} in ('handled', 'not supported', 'not allowed', 'failed')`,
    ),
    check(
      "external_service_calls_caller_kind_check",
      sql`${table.callerKind} in ('call', 'platform')`,
    ),
  ],
)

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  keycloakId: text("keycloak_id").notNull().unique(),
  email: text("email"),
  displayName: text("display_name"),
  groups: text("groups"),
  lastAccessTime: timestamp("last_access_time"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
})

export const userTenants = pgTable(
  "user_tenants",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.tenantId] }),
    index("idx_user_tenants_tenant").on(table.tenantId),
  ],
)

export const projectSchedules = pgTable(
  "project_schedules",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .references(() => projects.id, { onDelete: "cascade" })
      .notNull(),
    projectEnvironmentId: text("project_environment_id")
      .references(() => projectEnvironments.id, {
        onDelete: "cascade",
      })
      .notNull(),
    tenantId: text("tenant_id")
      .references(() => tenants.id)
      .notNull(),
    name: text("name").notNull(),
    kind: text("kind").$type<"app" | "agent">().notNull().default("app"),
    cronPattern: text("cron_pattern"),
    runAt: timestamp("run_at"),
    doneAt: timestamp("done_at"),
    timeZone: text("time_zone").notNull().default("UTC"),
    targetPath: text("target_path"),
    method: text("method").default("POST"),
    body: jsonb("body"),
    headers: jsonb("headers"),
    prompt: text("prompt"),
    session: text("session").$type<"same" | "new">(),
    sessionId: text("session_id"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    unique("project_schedules_environment_id_name_unique").on(
      table.projectEnvironmentId,
      table.name,
    ),
    index("project_schedules_tenant_id_created_at_idx").on(table.tenantId, table.createdAt),
    check(
      "project_schedules_one_time_form_check",
      sql`(${table.cronPattern} is null) <> (${table.runAt} is null)`,
    ),
  ],
)

export const scheduleExecutions = pgTable(
  "schedule_executions",
  {
    id: text("id").primaryKey(),
    scheduleId: text("schedule_id")
      .references(() => projectSchedules.id, { onDelete: "cascade" })
      .notNull(),
    trigger: text("trigger").notNull().default("cron"),
    firedAt: timestamp("fired_at").defaultNow().notNull(),
    outcome: text("outcome").$type<"delivered" | "skipped" | "failed">(),
    late: boolean("late").notNull().default(false),
    statusCode: integer("status_code"),
    latencyMs: bigint("latency_ms", { mode: "number" }),
    sessionId: text("session_id"),
    messageId: text("message_id"),
    reason: text("reason"),
    note: text("note"),
    error: text("error"),
  },
  (table) => [index("schedule_executions_schedule_id_fired_at_idx").on(table.scheduleId, table.firedAt)],
)

export const globalTimeoutDefaults = pgTable("global_timeout_defaults", {
  id: text("id").primaryKey(),
  defaultTimeoutIdle: bigint("default_timeout_idle", {
    mode: "number",
  }).notNull(),
  defaultAppTimeoutIdle: bigint("default_app_timeout_idle", {
    mode: "number",
  }).notNull(),
  defaultDisableAfter: bigint("default_disable_after", { mode: "number" }),
  defaultDeleteAfter: bigint("default_delete_after", { mode: "number" }),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
})

export const globalBudgetDefaults = pgTable("global_budget_defaults", {
  id: text("id").primaryKey(),
  defaultTenantBudget: bigint("default_tenant_budget", {
    mode: "number",
  }).notNull(),
  defaultTenantBudgetDuration: text("default_tenant_budget_duration").notNull(),
  defaultProjectBudget: bigint("default_project_budget", {
    mode: "number",
  }).notNull(),
  defaultProjectBudgetDuration: text("default_project_budget_duration").notNull(),
  defaultChatBudget: bigint("default_chat_budget", {
    mode: "number",
  }).notNull(),
  defaultChatBudgetDuration: text("default_chat_budget_duration").notNull(),
  defaultBackendBudget: bigint("default_backend_budget", {
    mode: "number",
  }).notNull(),
  defaultBackendBudgetDuration: text("default_backend_budget_duration").notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
})

export const tenantTimeoutDefaults = pgTable("tenant_timeout_defaults", {
  tenantId: text("tenant_id")
    .primaryKey()
    .references(() => tenants.id, { onDelete: "cascade" }),
  defaultTimeoutIdle: bigint("default_timeout_idle", {
    mode: "number",
  }).notNull(),
  defaultAppTimeoutIdle: bigint("default_app_timeout_idle", {
    mode: "number",
  }).notNull(),
  defaultDisableAfter: bigint("default_disable_after", { mode: "number" }),
  defaultDeleteAfter: bigint("default_delete_after", { mode: "number" }),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
})

export const tenantBudgetDefaults = pgTable("tenant_budget_defaults", {
  tenantId: text("tenant_id")
    .primaryKey()
    .references(() => tenants.id, { onDelete: "cascade" }),
  defaultTenantBudget: bigint("default_tenant_budget", {
    mode: "number",
  }).notNull(),
  defaultTenantBudgetDuration: text("default_tenant_budget_duration").notNull(),
  defaultProjectBudget: bigint("default_project_budget", {
    mode: "number",
  }).notNull(),
  defaultProjectBudgetDuration: text("default_project_budget_duration").notNull(),
  defaultChatBudget: bigint("default_chat_budget", {
    mode: "number",
  }).notNull(),
  defaultChatBudgetDuration: text("default_chat_budget_duration").notNull(),
  defaultBackendBudget: bigint("default_backend_budget", {
    mode: "number",
  }).notNull(),
  defaultBackendBudgetDuration: text("default_backend_budget_duration").notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
})

export const globalBudgetNotificationDefaults = pgTable(
  "global_budget_notification_defaults",
  {
    id: text("id").primaryKey(),
    warningEmail: boolean("warning_email").notNull(),
    warningThresholdPercent: integer("warning_threshold_percent").notNull(),
    outOfBudgetEmail: boolean("out_of_budget_email").notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check(
      "global_budget_notification_defaults_threshold_check",
      sql`${table.warningThresholdPercent} between 1 and 99`,
    ),
  ],
)

export const budgetStates = pgTable(
  "budget_states",
  {
    id: text("id").primaryKey(),
    scope: text("scope").$type<"tenant" | "project" | "chat" | "app">().notNull(),
    tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }),
    projectId: text("project_id").references(() => projects.id, { onDelete: "cascade" }),
    spent: doublePrecision("spent").notNull(),
    cap: doublePrecision("cap"),
    periodStart: timestamp("period_start"),
    resetsAt: timestamp("resets_at"),
    checkedAt: timestamp("checked_at").notNull(),
    warningCrossedAt: timestamp("warning_crossed_at"),
    outCrossedAt: timestamp("out_crossed_at"),
  },
  (table) => [
    uniqueIndex("budget_states_tenant_unique")
      .on(table.tenantId, table.scope)
      .where(sql`${table.scope} = 'tenant'`),
    uniqueIndex("budget_states_project_unique")
      .on(table.projectId, table.scope)
      .where(sql`${table.scope} <> 'tenant'`),
    check("budget_states_scope_check", sql`${table.scope} in ('tenant', 'project', 'chat', 'app')`),
    check(
      "budget_states_owner_check",
      sql`case when ${table.scope} = 'tenant' then ${table.tenantId} is not null and ${table.projectId} is null else ${table.projectId} is not null and ${table.tenantId} is null end`,
    ),
  ],
)

export const globalLimits = pgTable(
  "global_limits",
  {
    limitKey: text("limit_key").$type<LimitKeyValue>().primaryKey(),
    value: integer("value"),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check("global_limits_limit_key_check", sql`${table.limitKey} in ('projects', 'warm_pool', 'custom_domains')`),
    check("global_limits_value_check", sql`${table.value} >= 0`),
  ],
)

export const tenantLimits = pgTable(
  "tenant_limits",
  {
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    limitKey: text("limit_key").$type<LimitKeyValue>().notNull(),
    value: integer("value"),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.limitKey] }),
    check("tenant_limits_limit_key_check", sql`${table.limitKey} in ('projects', 'warm_pool', 'custom_domains')`),
    check("tenant_limits_value_check", sql`${table.value} >= 0`),
  ],
)

export type MeterValue = "websearch"

export type MeterScopeValue = "tenant" | "project"

export type MeterEventOutcomeValue = "ok" | "refused_allowance" | "refused_rate" | "failed" | "vendor_limited"

export const meterUsage = pgTable(
  "meter_usage",
  {
    scope: text("scope").$type<MeterScopeValue>().notNull(),
    scopeId: text("scope_id").notNull(),
    meter: text("meter").$type<MeterValue>().notNull(),
    period: text("period").notNull(),
    used: integer("used").notNull().default(0),
    answered: integer("answered").notNull().default(0),
    costMicrousd: bigint("cost_microusd", { mode: "number" }).notNull().default(0),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.scope, table.scopeId, table.meter, table.period] }),
    check("meter_usage_scope_check", sql`${table.scope} in ('tenant', 'project')`),
    check("meter_usage_meter_check", sql`${table.meter} in ('websearch')`),
    check("meter_usage_period_check", sql`${table.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check("meter_usage_used_check", sql`${table.used} >= 0`),
  ],
)

export type MeterThresholdKindValue = "nearly_out" | "out"

export const meterThresholds = pgTable(
  "meter_thresholds",
  {
    scope: text("scope").$type<MeterScopeValue>().notNull(),
    scopeId: text("scope_id").notNull(),
    meter: text("meter").$type<MeterValue>().notNull(),
    period: text("period").notNull(),
    kind: text("kind").$type<MeterThresholdKindValue>().notNull(),
    used: integer("used").notNull(),
    allowance: integer("allowance").notNull(),
    emailsPending: boolean("emails_pending").notNull().default(false),
    crossedAt: timestamp("crossed_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.scope, table.scopeId, table.meter, table.period, table.kind] }),
    check("meter_thresholds_scope_check", sql`${table.scope} in ('tenant', 'project')`),
    check("meter_thresholds_meter_check", sql`${table.meter} in ('websearch')`),
    check("meter_thresholds_period_check", sql`${table.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check("meter_thresholds_kind_check", sql`${table.kind} in ('nearly_out', 'out')`),
  ],
)

export const meterEvents = pgTable(
  "meter_events",
  {
    id: text("id").primaryKey(),
    occurredAt: timestamp("occurred_at").notNull(),
    meter: text("meter").$type<MeterValue>().notNull(),
    tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "set null" }),
    projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
    projectEnvironmentId: text("project_environment_id").references(() => projectEnvironments.id, {
      onDelete: "set null",
    }),
    outcome: text("outcome").$type<MeterEventOutcomeValue>().notNull(),
    counted: boolean("counted").notNull(),
    keyed: boolean("keyed").notNull(),
    vendor: text("vendor").notNull(),
    searchType: text("search_type"),
    resultCount: integer("result_count"),
    latencyMs: integer("latency_ms"),
    costMicrousd: integer("cost_microusd").notNull(),
    errorCode: text("error_code"),
  },
  (table) => [
    index("idx_meter_events_occurred").on(table.occurredAt),
    index("idx_meter_events_tenant_meter_occurred").on(table.tenantId, table.meter, table.occurredAt),
    index("idx_meter_events_project_meter_occurred").on(table.projectId, table.meter, table.occurredAt),
    check("meter_events_meter_check", sql`${table.meter} in ('websearch')`),
    check(
      "meter_events_outcome_check",
      sql`${table.outcome} in ('ok', 'refused_allowance', 'refused_rate', 'failed', 'vendor_limited')`,
    ),
    check("meter_events_cost_check", sql`${table.costMicrousd} >= 0`),
  ],
)

export type MeterSettingValue =
  | "tenant_allowance"
  | "project_allowance"
  | "project_burst"
  | "project_refill_per_second"
  | "platform_rate_per_second"

export type MeterSettingScopeValue = "platform" | "tenant" | "project"

export const globalMeterSettings = pgTable(
  "global_meter_settings",
  {
    meter: text("meter").$type<MeterValue>().notNull(),
    setting: text("setting").$type<MeterSettingValue>().notNull(),
    value: doublePrecision("value"),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.meter, table.setting] }),
    check("global_meter_settings_meter_check", sql`${table.meter} in ('websearch')`),
    check(
      "global_meter_settings_setting_check",
      sql`${table.setting} in ('tenant_allowance', 'project_allowance', 'project_burst', 'project_refill_per_second', 'platform_rate_per_second')`,
    ),
    check("global_meter_settings_value_check", sql`${table.value} >= 0`),
  ],
)

export const tenantMeterSettings = pgTable(
  "tenant_meter_settings",
  {
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    meter: text("meter").$type<MeterValue>().notNull(),
    setting: text("setting").$type<MeterSettingValue>().notNull(),
    value: doublePrecision("value"),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.meter, table.setting] }),
    check("tenant_meter_settings_meter_check", sql`${table.meter} in ('websearch')`),
    check(
      "tenant_meter_settings_setting_check",
      sql`${table.setting} in ('tenant_allowance', 'project_allowance', 'project_burst', 'project_refill_per_second')`,
    ),
    check("tenant_meter_settings_value_check", sql`${table.value} >= 0`),
  ],
)

export const projectMeterAllowances = pgTable(
  "project_meter_allowances",
  {
    projectId: text("project_id")
      .references(() => projects.id, { onDelete: "cascade" })
      .notNull(),
    meter: text("meter").$type<MeterValue>().notNull(),
    allowance: integer("allowance").notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.meter] }),
    check("project_meter_allowances_meter_check", sql`${table.meter} in ('websearch')`),
    check("project_meter_allowances_allowance_check", sql`${table.allowance} >= 0`),
  ],
)

export const meterSettingChanges = pgTable(
  "meter_setting_changes",
  {
    id: text("id").primaryKey(),
    changedAt: timestamp("changed_at").defaultNow().notNull(),
    changedBy: text("changed_by").notNull(),
    changedByName: text("changed_by_name"),
    scope: text("scope").$type<MeterSettingScopeValue>().notNull(),
    scopeId: text("scope_id"),
    meter: text("meter").$type<MeterValue>().notNull(),
    setting: text("setting").$type<MeterSettingValue>().notNull(),
    fromValue: doublePrecision("from_value"),
    fromInherited: boolean("from_inherited").notNull(),
    toValue: doublePrecision("to_value"),
    toInherited: boolean("to_inherited").notNull(),
  },
  (table) => [
    index("idx_meter_setting_changes_scope_changed").on(table.scope, table.scopeId, table.changedAt),
    check("meter_setting_changes_scope_check", sql`${table.scope} in ('platform', 'tenant', 'project')`),
    check(
      "meter_setting_changes_scope_id_check",
      sql`(${table.scope} = 'platform') = (${table.scopeId} is null)`,
    ),
  ],
)

export const agentSettings = pgTable("agent_settings", {
  agentId: text("agent_id")
    .primaryKey()
    .references(() => agents.id, { onDelete: "cascade" }),
  defaultEnvironmentId: text("default_environment_id").references(() => environments.id, {
    onDelete: "restrict",
  }),
  // TODO: remove in the release after External Services v2 ships: unread; kept so backends of the previous release keep working during the rollout
  platformApi: boolean("platform_api").notNull().default(false),
  warmPoolSize: integer("warm_pool_size").notNull().default(0),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
})

export const agentPodSettings = pgTable("agent_pod_settings", {
  agentId: text("agent_id")
    .primaryKey()
    .references(() => agents.id, { onDelete: "cascade" }),
  // TODO: remove in the release after resource presets ship: unread; kept so backends of the previous release keep working during the rollout
  podClass: podClassEnum("pod_class").notNull().default("small"),
  presetId: text("preset_id").references((): AnyPgColumn => resourcePresets.id, { onDelete: "set null" }),
  cpuMillicores: integer("cpu_millicores").notNull(),
  memoryRequestMib: integer("memory_request_mib").notNull(),
  memoryLimitMib: integer("memory_limit_mib").notNull(),
})

export const resourcePresets = pgTable(
  "resource_presets",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    cpuMillicores: integer("cpu_millicores").notNull(),
    memoryRequestMib: integer("memory_request_mib").notNull(),
    memoryLimitMib: integer("memory_limit_mib").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("resource_presets_tenant_name_unique")
      .on(table.tenantId, sql`lower(${table.name})`)
      .where(sql`${table.tenantId} is not null`),
    uniqueIndex("resource_presets_platform_name_unique")
      .on(sql`lower(${table.name})`)
      .where(sql`${table.tenantId} is null`),
    uniqueIndex("resource_presets_one_platform_default").on(table.isDefault).where(sql`${table.isDefault}`),
    check("resource_presets_default_is_platform", sql`not ${table.isDefault} or ${table.tenantId} is null`),
  ],
)

export const tenantResourcePresetOverrides = pgTable(
  "tenant_resource_preset_overrides",
  {
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    presetId: text("preset_id")
      .references(() => resourcePresets.id, { onDelete: "cascade" })
      .notNull(),
    cpuMillicores: integer("cpu_millicores").notNull(),
    memoryRequestMib: integer("memory_request_mib").notNull(),
    memoryLimitMib: integer("memory_limit_mib").notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.presetId] })],
)

export const tenantAgentPodSettings = pgTable(
  "tenant_agent_pod_settings",
  {
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    agentId: text("agent_id")
      .references(() => agents.id, { onDelete: "cascade" })
      .notNull(),
    presetId: text("preset_id").references(() => resourcePresets.id, { onDelete: "set null" }),
    cpuMillicores: integer("cpu_millicores").notNull(),
    memoryRequestMib: integer("memory_request_mib").notNull(),
    memoryLimitMib: integer("memory_limit_mib").notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.agentId] })],
)

export const agentInactivityCleanup = pgTable("agent_inactivity_cleanup", {
  agentId: text("agent_id")
    .primaryKey()
    .references(() => agents.id, { onDelete: "cascade" }),
  disableAfter: bigint("disable_after", { mode: "number" }),
  deleteAfter: bigint("delete_after", { mode: "number" }),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
})

export const tenantAgentInactivityCleanup = pgTable(
  "tenant_agent_inactivity_cleanup",
  {
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    agentId: text("agent_id")
      .references(() => agents.id, { onDelete: "cascade" })
      .notNull(),
    disableAfter: bigint("disable_after", { mode: "number" }),
    deleteAfter: bigint("delete_after", { mode: "number" }),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.agentId] })],
)

export const agentProfiles = pgTable(
  "agent_profiles",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .references(() => agents.id, { onDelete: "cascade" })
      .notNull(),
    environmentId: text("environment_id")
      .references(() => environments.id, { onDelete: "restrict" })
      .notNull(),
    promptBody: text("prompt_body"),
    model: text("model"),
    variant: text("variant"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    unique("agent_profiles_agent_id_environment_id_unique").on(table.agentId, table.environmentId),
    index("idx_agent_profiles_environment").on(table.environmentId),
  ],
)

export const skills = pgTable(
  "skills",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").references(() => tenants.id),
    origin: text("origin").notNull().default("built_in"),
    name: text("name").notNull(),
    displayName: text("display_name"),
    description: text("description"),
    visibility: text("visibility").notNull().default("public"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "restrict" }),
    latestVersionId: text("latest_version_id").references((): AnyPgColumn => skillVersions.id, {
      onDelete: "set null",
    }),
    builderChatId: text("builder_chat_id").references((): AnyPgColumn => projects.id, {
      onDelete: "set null",
    }),
    createdByProjectId: text("created_by_project_id").references((): AnyPgColumn => projects.id, {
      onDelete: "set null",
    }),
    externalServiceId: text("external_service_id").references((): AnyPgColumn => externalServices.id, {
      onDelete: "cascade",
    }),
    retiredAt: timestamp("retired_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("skills_external_service_id_unique").on(table.externalServiceId),
    uniqueIndex("skills_tenant_id_name_unique")
      .on(table.tenantId, table.name)
      .where(sql`${table.tenantId} is not null`),
    uniqueIndex("skills_global_name_unique")
      .on(table.name)
      .where(sql`${table.tenantId} is null`),
    uniqueIndex("skills_builder_chat_id_unique").on(table.builderChatId),
    check("skills_origin_check", sql`${table.origin} in ('built_in', 'custom')`),
    check("skills_visibility_check", sql`${table.visibility} in ('private', 'public')`),
    check(
      "skills_custom_ownership_check",
      sql`${table.origin} = 'built_in' or (${table.tenantId} is not null and (${table.createdBy} is not null or ${table.externalServiceId} is not null))`,
    ),
  ],
)

export const tenantDisabledAgents = pgTable(
  "tenant_disabled_agents",
  {
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    agentId: text("agent_id")
      .references(() => agents.id, { onDelete: "cascade" })
      .notNull(),
    disabledAt: timestamp("disabled_at").defaultNow().notNull(),
    disabledBy: text("disabled_by").references(() => users.id, { onDelete: "set null" }),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.agentId] })],
)

export const tenantDisabledSkills = pgTable(
  "tenant_disabled_skills",
  {
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    skillId: text("skill_id")
      .references(() => skills.id, { onDelete: "cascade" })
      .notNull(),
    disabledAt: timestamp("disabled_at").defaultNow().notNull(),
    disabledBy: text("disabled_by").references(() => users.id, { onDelete: "set null" }),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.skillId] })],
)

export interface SkillFlags {
  has_executables: boolean
}

export const skillVersions = pgTable(
  "skill_versions",
  {
    id: text("id").primaryKey(),
    skillId: text("skill_id")
      .references(() => skills.id, { onDelete: "cascade" })
      .notNull(),
    version: integer("version").notNull(),
    description: text("description"),
    contentHash: text("content_hash").notNull(),
    flags: jsonb("flags").$type<SkillFlags>().notNull().default({ has_executables: false }),
    lints: jsonb("lints").$type<string[]>().notNull().default([]),
    createdVia: text("created_via").notNull(),
    sourceRef: text("source_ref"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    unique("skill_versions_skill_id_version_unique").on(table.skillId, table.version),
    index("idx_skill_versions_skill").on(table.skillId),
    check(
      "skill_versions_created_via_check",
      sql`${table.createdVia} in ('form', 'builder', 'import', 'duplicate', 'reconciler', 'service')`,
    ),
  ],
)

export const skillVersionFiles = pgTable(
  "skill_version_files",
  {
    id: text("id").primaryKey(),
    versionId: text("version_id")
      .references(() => skillVersions.id, { onDelete: "cascade" })
      .notNull(),
    path: text("path").notNull(),
    content: bytea("content").notNull(),
    size: integer("size").notNull(),
    isBinary: boolean("is_binary").notNull(),
    isExecutable: boolean("is_executable").notNull().default(false),
  },
  (table) => [unique("skill_version_files_version_id_path_unique").on(table.versionId, table.path)],
)

export const agentProfileSkills = pgTable(
  "agent_profile_skills",
  {
    profileId: text("profile_id")
      .references(() => agentProfiles.id, { onDelete: "cascade" })
      .notNull(),
    skillId: text("skill_id")
      .references(() => skills.id, { onDelete: "restrict" })
      .notNull(),
    skillVersionId: text("skill_version_id")
      .references(() => skillVersions.id, { onDelete: "restrict" })
      .notNull(),
    serviceSettings: jsonb("service_settings").$type<AgentServiceSettings>(),
    addedAt: timestamp("added_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({
      name: "agent_profile_skills_profile_id_skill_id_pk",
      columns: [table.profileId, table.skillId],
    }),
    index("idx_agent_profile_skills_skill").on(table.skillId),
  ],
)

export const projectSkillDeliveries = pgTable(
  "project_skill_deliveries",
  {
    projectEnvironmentId: text("project_environment_id")
      .references(() => projectEnvironments.id, { onDelete: "cascade" })
      .notNull(),
    skillName: text("skill_name").notNull(),
    skillVersionId: text("skill_version_id").references(() => skillVersions.id, { onDelete: "set null" }),
    contentHash: text("content_hash").notNull(),
    deliveredAt: timestamp("delivered_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({
      name: "project_skill_deliveries_project_environment_id_skill_name_pk",
      columns: [table.projectEnvironmentId, table.skillName],
    }),
  ],
)

export const projectSkillDeliveryState = pgTable("project_skill_delivery_state", {
  projectEnvironmentId: text("project_environment_id")
    .primaryKey()
    .references(() => projectEnvironments.id, { onDelete: "cascade" }),
  converged: boolean("converged").notNull().default(false),
  pendingSkills: jsonb("pending_skills").$type<string[]>().notNull().default([]),
  omittedSkills: jsonb("omitted_skills").$type<string[]>().notNull().default([]),
  attempt: integer("attempt").notNull().default(0),
  failedAt: timestamp("failed_at"),
  error: text("error"),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
})

export const projectEnvironmentSkillsOff = pgTable(
  "project_environment_skills_off",
  {
    projectEnvironmentId: text("project_environment_id")
      .references(() => projectEnvironments.id, { onDelete: "cascade" })
      .notNull(),
    skillName: text("skill_name").notNull(),
    switchedOffBy: text("switched_off_by").references(() => users.id, { onDelete: "set null" }),
    switchedOffAt: timestamp("switched_off_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({
      name: "project_environment_skills_off_pk",
      columns: [table.projectEnvironmentId, table.skillName],
    }),
  ],
)

export const modelProviders = pgTable(
  "model_providers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }),
    bifrostProvider: text("bifrost_provider").notNull(),
    bifrostKey: text("bifrost_key"),
    baseFormat: text("base_format").$type<"openai" | "anthropic">(),
    chatEnabled: boolean("chat_enabled").notNull(),
    chatWeight: integer("chat_weight").notNull(),
    backendEnabled: boolean("backend_enabled").default(false).notNull(),
    backendWeight: integer("backend_weight").default(1).notNull(),
  },
  (table) => [
    unique("model_providers_tenant_id_bifrost_provider_bifrost_key_base_format_unique")
      .on(table.tenantId, table.bifrostProvider, table.bifrostKey, table.baseFormat)
      .nullsNotDistinct(),
    check("model_providers_chat_weight_check", sql`${table.chatWeight} between 0 and 100`),
    check("model_providers_backend_weight_check", sql`${table.backendWeight} between 0 and 100`),
    check("model_providers_base_format_check", sql`${table.baseFormat} in ('openai', 'anthropic')`),
  ],
)

export const modelProviderAvailability = pgTable(
  "model_provider_availability",
  {
    name: text("name").primaryKey(),
    mode: text("mode").$type<"every" | "chosen">().notNull(),
  },
  (table) => [check("model_provider_availability_mode_check", sql`${table.mode} in ('every', 'chosen')`)],
)

export const appliedModelCatalog = pgTable(
  "applied_model_catalog",
  {
    id: boolean("id").primaryKey().default(true),
    servedModels: jsonb("served_models").$type<Record<string, string[]>>().notNull(),
    appliedAt: timestamp("applied_at").defaultNow().notNull(),
  },
  (table) => [check("applied_model_catalog_single_row_check", sql`${table.id}`)],
)

export const modelProviderAvailabilityTenants = pgTable(
  "model_provider_availability_tenants",
  {
    name: text("name").notNull(),
    tenantId: text("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.name, table.tenantId] })],
)

export const projectModelProviderSwitches = pgTable(
  "project_model_provider_switches",
  {
    projectId: text("project_id")
      .references(() => projects.id, { onDelete: "cascade" })
      .notNull(),
    keyType: keyTypeEnum("key_type").notNull(),
    bifrostProvider: text("bifrost_provider").notNull(),
    bifrostKey: text("bifrost_key"),
    baseFormat: text("base_format").$type<"openai" | "anthropic">(),
    enabled: boolean("enabled").notNull(),
  },
  (table) => [
    unique("project_model_provider_switches_identity_unique")
      .on(table.projectId, table.keyType, table.bifrostProvider, table.bifrostKey, table.baseFormat)
      .nullsNotDistinct(),
  ],
)

export const linkedAccounts = pgTable("linked_accounts", {
  modelProviderId: uuid("model_provider_id")
    .primaryKey()
    .references(() => modelProviders.id, { onDelete: "cascade" }),
  vendor: text("vendor").notNull(),
  credential: text("credential"),
  statusReason: text("status_reason"),
  pendingSignIn: text("pending_sign_in"),
  callerSecretHash: text("caller_secret_hash").notNull().unique(),
})
