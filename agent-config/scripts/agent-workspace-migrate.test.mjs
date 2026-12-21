import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"
import {
  buildOpenCodeConfig,
  createContext,
  createSummary,
  planSkills,
  provisionWorkspace,
  reconcileContent,
  withPlatformIgnores,
} from "./agent-workspace-migrate.mjs"

const IMAGE_CONFIG = {
  $schema: "https://opencode.ai/config.json",
  plugins: ["-opencode.websearch.exa", "/opt/opsiforce/opencode-plugins/observer", "/workspace/.opencode/opsiforce-plugins/websearch"],
  update: "disable",
  agents: { build: { disabled: true } },
  permissions: [
    { action: "*", resource: "*", effect: "allow" },
    { action: "edit", resource: ".opencode/**", effect: "deny" },
  ],
  model: "openai/gpt-5.6-sol",
}

const REGISTRY = { agents: { "app-builder": { version: "0.2.0", model: "openai/gpt-6-astra", variant: "high" } } }

async function makeRoots({ packages = ["app-builder"], skills = { "app-builder": ["charts", "ui"] } } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "agent-migrate-"))
  const workspace = path.join(root, "workspace")
  const agentsRoot = path.join(root, "agents")
  const opencodeRoot = path.join(root, "opencode")
  const imagePluginsRoot = path.join(root, "opencode-plugins")
  await mkdir(workspace, { recursive: true })
  for (const plugin of ["observer", "websearch"]) {
    await mkdir(path.join(imagePluginsRoot, plugin), { recursive: true })
    await writeFile(path.join(imagePluginsRoot, plugin, "index.js"), `// ${plugin} v1\n`)
  }
  await mkdir(opencodeRoot, { recursive: true })
  await writeFile(path.join(opencodeRoot, "opencode.json"), JSON.stringify(IMAGE_CONFIG))
  await writeFile(path.join(opencodeRoot, "agent-image-version.json"), JSON.stringify({ version: "0.11.0" }))
  await mkdir(agentsRoot, { recursive: true })
  await writeFile(path.join(agentsRoot, "agents.json"), JSON.stringify(REGISTRY))
  for (const name of packages) {
    await mkdir(path.join(agentsRoot, name), { recursive: true })
    if (name !== "custom") {
      await writeFile(path.join(agentsRoot, name, "agent.md"), `# ${name}\n`)
      await mkdir(path.join(agentsRoot, name, "template"), { recursive: true })
      await mkdir(path.join(agentsRoot, name, "template", "app"), { recursive: true })
      await writeFile(path.join(agentsRoot, name, "template", "app", "startup.sh"), "#!/bin/sh\n")
    }
    for (const skill of skills[name] ?? []) {
      await mkdir(path.join(agentsRoot, name, "skills", skill), { recursive: true })
      await writeFile(path.join(agentsRoot, name, "skills", skill, "SKILL.md"), `# ${skill} v1\n`)
    }
  }
  return { root, workspace, agentsRoot, opencodeRoot, imagePluginsRoot }
}

function contextFor(roots, agentName, env = {}) {
  return createContext({
    AGENT_NAME: agentName,
    WORKSPACE: roots.workspace,
    AGENTS_ROOT: roots.agentsRoot,
    OPENCODE_ROOT: roots.opencodeRoot,
    OPENCODE_PLUGINS_ROOT: roots.imagePluginsRoot,
    ...env,
  })
}

function summaryFor(context) {
  return createSummary(context)
}

async function readLedger(context) {
  return JSON.parse(await readFile(context.ledgerPath, "utf8"))
}

async function readConfig(context) {
  return JSON.parse(await readFile(context.opencodeConfigPath, "utf8"))
}

test("buildOpenCodeConfig starts from the image and drops keys the image removed", () => {
  const config = buildOpenCodeConfig({
    imageConfig: IMAGE_CONFIG,
    existingConfig: { ...IMAGE_CONFIG, retired_key: true, default_agent: "app-builder" },
    packageName: "app-builder",
    packageAgents: ["app-builder"],
    registryEntry: REGISTRY.agents["app-builder"],
  })
  assert.equal(config.retired_key, undefined)
  assert.deepEqual(config.permissions, IMAGE_CONFIG.permissions)
})

test("buildOpenCodeConfig carries default_agent forward and never invents one", () => {
  const carried = buildOpenCodeConfig({
    imageConfig: IMAGE_CONFIG,
    existingConfig: { default_agent: "acme-support" },
    packageName: "custom",
    packageAgents: [],
    registryEntry: {},
  })
  assert.equal(carried.default_agent, "acme-support")

  const unwritten = buildOpenCodeConfig({
    imageConfig: IMAGE_CONFIG,
    existingConfig: {},
    packageName: "app-builder",
    packageAgents: ["app-builder"],
    registryEntry: REGISTRY.agents["app-builder"],
  })
  assert.equal("default_agent" in unwritten, false)
})

test("buildOpenCodeConfig keeps foreign agent blocks and rewrites the package model", () => {
  const config = buildOpenCodeConfig({
    imageConfig: IMAGE_CONFIG,
    existingConfig: {
      default_agent: "acme-support",
      agents: {
        "acme-support": { model: "anthropic/claude-opus-5", mode: "primary" },
        "app-builder": { model: "openai/stale-model#low", temperature: 0.9 },
      },
    },
    packageName: "app-builder",
    packageAgents: ["app-builder"],
    registryEntry: REGISTRY.agents["app-builder"],
  })
  assert.deepEqual(config.agents["acme-support"], { model: "anthropic/claude-opus-5", mode: "primary" })
  assert.deepEqual(config.agents["app-builder"], { model: "openai/gpt-6-astra#high" })
  assert.equal(config.agents.build.disabled, true)
  assert.equal(config.model, "openai/gpt-6-astra#high")
})

test("buildOpenCodeConfig keeps the existing top-level model for the custom package", () => {
  const config = buildOpenCodeConfig({
    imageConfig: IMAGE_CONFIG,
    existingConfig: { model: "anthropic/claude-sonnet-5", agents: { "acme-support": { mode: "primary" } } },
    packageName: "custom",
    packageAgents: [],
    registryEntry: {},
  })
  assert.equal(config.model, "anthropic/claude-sonnet-5")
  assert.equal(config.agents["custom"], undefined)
})

test("planSkills lets a built-in package take a colliding name and a custom package skip it", () => {
  const builtIn = planSkills({
    packageSkills: ["charts", "ui"],
    presentSkills: ["charts", "org-skill"],
    ownedSkills: ["ui"],
    builtInPackage: true,
  })
  assert.deepEqual(builtIn.write, ["charts", "ui"])
  assert.deepEqual(builtIn.skip, [])
  assert.deepEqual(builtIn.remove, [])

  const custom = planSkills({
    packageSkills: ["charts", "ui"],
    presentSkills: ["charts"],
    ownedSkills: [],
    builtInPackage: false,
  })
  assert.deepEqual(custom.write, ["ui"])
  assert.deepEqual(custom.skip, ["charts"])
  assert.deepEqual(custom.write, ["ui"])
})

test("planSkills removes only owned names the image dropped", () => {
  const plan = planSkills({
    packageSkills: ["ui"],
    presentSkills: ["ui", "charts", "org-skill"],
    ownedSkills: ["ui", "charts"],
    builtInPackage: true,
  })
  assert.deepEqual(plan.remove, ["charts"])
  assert.deepEqual(plan.write, ["ui"])
})

test("planSkills leaves a switched-off Skill unwritten, unowned and removed from the workspace", () => {
  const plan = planSkills({
    packageSkills: ["ui", "web-app"],
    presentSkills: ["ui", "web-app"],
    ownedSkills: ["ui", "web-app"],
    builtInPackage: true,
    switchedOffSkills: ["web-app"],
  })
  assert.deepEqual(plan.write, ["ui"])
  assert.deepEqual(plan.remove, ["web-app"])
})

test("first boot leaves a Skill the deployment does not offer unlaid, and a later update without the skip lays it", async (t) => {
  const roots = await makeRoots({ skills: { "app-builder": ["docker", "ui"] } })
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const unoffered = contextFor(roots, "app-builder", { SWITCHED_OFF_SKILLS: "docker" })
  await provisionWorkspace(unoffered, summaryFor(unoffered))

  assert.deepEqual(await readdir(unoffered.skillsDir), ["ui"])
  assert.deepEqual((await readLedger(unoffered)).ownedSkills, ["ui"])

  const offered = contextFor(roots, "app-builder")
  await reconcileContent(offered, summaryFor(offered))

  assert.deepEqual(await readdir(offered.skillsDir), ["docker", "ui"])
  assert.deepEqual((await readLedger(offered)).ownedSkills, ["docker", "ui"])
})

test("first boot lays every owned file and writes the ledger last", async (t) => {
  const roots = await makeRoots()
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const context = contextFor(roots, "app-builder")
  await provisionWorkspace(context, summaryFor(context))

  const ledger = await readLedger(context)
  assert.deepEqual(ledger.ownedSkills, ["charts", "ui"])
  assert.equal(ledger.contentVersion, "0.2.0")
  assert.equal(ledger.imageVersion, "0.11.0")
  assert.equal(ledger.package, "app-builder")

  const ledgerAt = (await stat(context.ledgerPath)).mtimeMs
  for (const file of [
    context.opencodeConfigPath,
    path.join(context.promptDir, "app-builder.md"),
    path.join(context.skillsDir, "ui", "SKILL.md"),
    path.join(context.workspacePluginsDir, "websearch", "index.js"),
    path.join(roots.workspace, "app", "startup.sh"),
  ]) {
    assert.ok((await stat(file)).mtimeMs <= ledgerAt, `${file} was written after the ledger`)
  }
  assert.ok((await stat(path.join(roots.workspace, ".git"))).isDirectory())
})

test("second boot writes nothing", async (t) => {
  const roots = await makeRoots()
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const context = contextFor(roots, "app-builder")
  await provisionWorkspace(context, summaryFor(context))
  await writeFile(path.join(context.promptDir, "app-builder.md"), "user edited\n")

  const summary = summaryFor(context)
  await provisionWorkspace(context, summary)
  assert.equal(summary.status, "skipped")
  assert.equal(await readFile(path.join(context.promptDir, "app-builder.md"), "utf8"), "user edited\n")
})

test("a publish target with a cloned tree and no ledger still provisions", async (t) => {
  const roots = await makeRoots()
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  await mkdir(path.join(roots.workspace, "app"), { recursive: true })
  await writeFile(path.join(roots.workspace, "app", "startup.sh"), "cloned\n")
  const context = contextFor(roots, "app-builder")
  await provisionWorkspace(context, summaryFor(context))

  assert.equal(await readFile(path.join(roots.workspace, "app", "startup.sh"), "utf8"), "cloned\n")
  assert.deepEqual((await readLedger(context)).ownedSkills, ["charts", "ui"])
})

test("first boot keeps skills the backend wrote before the pod existed", async (t) => {
  const roots = await makeRoots()
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const context = contextFor(roots, "app-builder")
  await mkdir(path.join(context.skillsDir, "org-skill"), { recursive: true })
  await writeFile(path.join(context.skillsDir, "org-skill", "SKILL.md"), "# org\n")

  await provisionWorkspace(context, summaryFor(context))
  assert.deepEqual(await readdir(context.skillsDir), ["charts", "org-skill", "ui"])
  assert.deepEqual((await readLedger(context)).ownedSkills, ["charts", "ui"])
})

test("first boot on a custom package keeps a pinned skill the image also ships", async (t) => {
  const roots = await makeRoots({ packages: ["custom"], skills: { custom: ["llm-api"] } })
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const context = contextFor(roots, "custom")
  await mkdir(path.join(context.skillsDir, "llm-api"), { recursive: true })
  await writeFile(path.join(context.skillsDir, "llm-api", "SKILL.md"), "# pinned snapshot\n")

  const summary = summaryFor(context)
  await provisionWorkspace(context, summary)
  assert.equal(await readFile(path.join(context.skillsDir, "llm-api", "SKILL.md"), "utf8"), "# pinned snapshot\n")
  assert.deepEqual(summary.skippedSkills, ["llm-api"])
  assert.deepEqual((await readLedger(context)).ownedSkills, [])
})

test("first boot on a built-in package takes a colliding skill name", async (t) => {
  const roots = await makeRoots()
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const context = contextFor(roots, "app-builder")
  await mkdir(path.join(context.skillsDir, "ui"), { recursive: true })
  await writeFile(path.join(context.skillsDir, "ui", "SKILL.md"), "# backend copy\n")

  await provisionWorkspace(context, summaryFor(context))
  assert.equal(await readFile(path.join(context.skillsDir, "ui", "SKILL.md"), "utf8"), "# ui v1\n")
  assert.deepEqual((await readLedger(context)).ownedSkills, ["charts", "ui"])
})

test("the custom package provisions an empty app tree and a repository", async (t) => {
  const roots = await makeRoots({ packages: ["custom"], skills: { custom: ["llm-api"] } })
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const context = contextFor(roots, "custom")
  await provisionWorkspace(context, summaryFor(context))

  assert.deepEqual(await readdir(path.join(roots.workspace, "app")), [])
  assert.ok((await stat(path.join(roots.workspace, ".git"))).isDirectory())
  assert.deepEqual((await readLedger(context)).ownedSkills, ["llm-api"])
  assert.equal(await readFile(path.join(context.skillsDir, "llm-api", "SKILL.md"), "utf8"), "# llm-api v1\n")
  assert.equal((await readdir(context.promptDir).catch(() => [])).length, 0)
})

test("the custom package versions its content by the image", async (t) => {
  const roots = await makeRoots({ packages: ["custom"], skills: { custom: [] } })
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const context = contextFor(roots, "custom")
  await provisionWorkspace(context, summaryFor(context))
  assert.equal((await readLedger(context)).contentVersion, "0.11.0")
})

test("reconcile carries default_agent and foreign agent blocks", async (t) => {
  const roots = await makeRoots()
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const context = contextFor(roots, "app-builder")
  await provisionWorkspace(context, summaryFor(context))

  const config = await readConfig(context)
  config.default_agent = "acme-support"
  config.agents["acme-support"] = { mode: "primary" }
  config.agents["app-builder"] = { model: "openai/stale-model#low" }
  await writeFile(context.opencodeConfigPath, JSON.stringify(config))

  await reconcileContent(context, summaryFor(context))
  const next = await readConfig(context)
  assert.equal(next.default_agent, "acme-support")
  assert.deepEqual(next.agents["acme-support"], { mode: "primary" })
  assert.deepEqual(next.agents["app-builder"], { model: "openai/gpt-6-astra#high" })
})

test("reconcile removes a dropped owned skill and leaves a foreign one alone", async (t) => {
  const roots = await makeRoots()
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const context = contextFor(roots, "app-builder")
  await provisionWorkspace(context, summaryFor(context))
  await mkdir(path.join(context.skillsDir, "org-skill"), { recursive: true })
  await writeFile(path.join(context.skillsDir, "org-skill", "SKILL.md"), "# org\n")

  await rm(path.join(roots.agentsRoot, "app-builder", "skills", "charts"), { recursive: true, force: true })
  await writeFile(path.join(roots.agentsRoot, "app-builder", "skills", "ui", "SKILL.md"), "# ui v2\n")

  await reconcileContent(context, summaryFor(context))
  assert.deepEqual(await readdir(context.skillsDir), ["org-skill", "ui"])
  assert.equal(await readFile(path.join(context.skillsDir, "ui", "SKILL.md"), "utf8"), "# ui v2\n")
  assert.deepEqual((await readLedger(context)).ownedSkills, ["ui"])
})

test("a ledger without ownedSkills adopts what is present, once", async (t) => {
  const roots = await makeRoots()
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const context = contextFor(roots, "app-builder")
  await provisionWorkspace(context, summaryFor(context))
  await mkdir(path.join(context.skillsDir, "legacy-skill"), { recursive: true })
  await writeFile(path.join(context.skillsDir, "legacy-skill", "SKILL.md"), "# legacy\n")
  const legacy = await readLedger(context)
  delete legacy.ownedSkills
  await writeFile(context.ledgerPath, JSON.stringify(legacy))

  await reconcileContent(context, summaryFor(context))
  assert.equal(await readdir(context.skillsDir).then((names) => names.includes("legacy-skill")), false)
  assert.deepEqual((await readLedger(context)).ownedSkills, ["charts", "ui"])

  await mkdir(path.join(context.skillsDir, "org-skill"), { recursive: true })
  await writeFile(path.join(context.skillsDir, "org-skill", "SKILL.md"), "# org\n")
  await reconcileContent(context, summaryFor(context))
  assert.ok((await readdir(context.skillsDir)).includes("org-skill"))
})

test("reconcile on an unprovisioned workspace adopts nothing and keeps foreign skills", async (t) => {
  const roots = await makeRoots()
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const context = contextFor(roots, "app-builder")
  await mkdir(path.join(context.skillsDir, "org-skill"), { recursive: true })
  await writeFile(path.join(context.skillsDir, "org-skill", "SKILL.md"), "# org\n")

  await reconcileContent(context, summaryFor(context))
  assert.deepEqual(await readdir(context.skillsDir), ["charts", "org-skill", "ui"])
  assert.deepEqual((await readLedger(context)).ownedSkills, ["charts", "ui"])
})

test("a skipped first boot writes no summary file", async (t) => {
  const roots = await makeRoots()
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const context = contextFor(roots, "app-builder")
  await provisionWorkspace(context, summaryFor(context))
  await rm(context.summaryPath, { force: true })

  const summary = summaryFor(context)
  await provisionWorkspace(context, summary)
  assert.equal(summary.status, "skipped")
  assert.equal(await stat(context.summaryPath).catch(() => null), null)
})

test("reconcile leaves no discoverable temporary entries under skills", async (t) => {
  const roots = await makeRoots()
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const context = contextFor(roots, "app-builder")
  await provisionWorkspace(context, summaryFor(context))
  await reconcileContent(context, summaryFor(context))

  for (const name of await readdir(context.skillsDir)) {
    assert.ok(!name.includes(".tmp-"), name)
    for (const entry of await readdir(path.join(context.skillsDir, name))) {
      assert.ok(!entry.endsWith(".md") || entry === "SKILL.md", entry)
    }
  }
  assert.equal(await readdir(context.stagingRoot).catch(() => null), null)
})

async function writeMigration(roots, agentName, id, migration) {
  const dir = path.join(roots.agentsRoot, agentName, "migrations", id)
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, "migration.json"), JSON.stringify({ id, ...migration }))
  return dir
}

test("the ledger carries only the current keys", async (t) => {
  const roots = await makeRoots()
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const context = contextFor(roots, "app-builder")

  await provisionWorkspace(context, summaryFor(context))
  const ledger = await readLedger(context)

  assert.deepEqual(Object.keys(ledger).toSorted(), [
    "appliedMigrations",
    "contentVersion",
    "imageVersion",
    "ownedSkills",
    "package",
    "updatedAt",
  ])
  assert.equal(ledger.package, "app-builder")
  assert.equal(ledger.contentVersion, "0.2.0")
  assert.equal(ledger.imageVersion, "0.11.0")
})

test("content mode applies no migration and never asks for a pod recreate", async (t) => {
  const roots = await makeRoots()
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const context = contextFor(roots, "app-builder")
  await provisionWorkspace(context, summaryFor(context))
  const dir = await writeMigration(roots, "app-builder", "0001-baked-binary", {
    requiresPodRecreate: true,
    operations: [{ type: "copy", source: "note.txt", target: "app/note.txt" }],
  })
  await writeFile(path.join(dir, "note.txt"), "migrated\n")

  const summary = await reconcileContent(context, summaryFor(context), { withMigrations: false })

  assert.equal(summary.requiresPodRecreate, false)
  assert.deepEqual(summary.appliedMigrations, [])
  assert.equal(await readFile(path.join(roots.workspace, "app", "note.txt"), "utf8").catch(() => null), null)
  assert.deepEqual((await readLedger(context)).appliedMigrations, [])
})

test("full mode applies the migration and takes requiresPodRecreate only from it", async (t) => {
  const roots = await makeRoots()
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const context = contextFor(roots, "app-builder")
  await provisionWorkspace(context, summaryFor(context))
  const quiet = await writeMigration(roots, "app-builder", "0001-quiet", {
    operations: [{ type: "copy", source: "note.txt", target: "app/quiet.txt" }],
  })
  await writeFile(path.join(quiet, "note.txt"), "quiet\n")

  const first = await reconcileContent(context, summaryFor(context), { withMigrations: true })
  assert.deepEqual(first.appliedMigrations, ["0001-quiet"])
  assert.equal(first.requiresPodRecreate, false)

  const loud = await writeMigration(roots, "app-builder", "0002-loud", {
    requiresPodRecreate: true,
    operations: [{ type: "copy", source: "note.txt", target: "app/loud.txt" }],
  })
  await writeFile(path.join(loud, "note.txt"), "loud\n")

  const second = await reconcileContent(context, summaryFor(context), { withMigrations: true })
  assert.deepEqual(second.appliedMigrations, ["0002-loud"])
  assert.deepEqual(second.skippedMigrations, ["0001-quiet"])
  assert.equal(second.requiresPodRecreate, true)
  assert.deepEqual((await readLedger(context)).appliedMigrations, ["0001-quiet", "0002-loud"])
})

test("a migration whose command runs in a folder the workspace lacks is skipped until that folder exists", async (t) => {
  const roots = await makeRoots()
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const context = contextFor(roots, "app-builder")
  await writeMigration(roots, "app-builder", "0001-app-command", {
    requiresPodRecreate: true,
    operations: [
      {
        type: "command",
        command: process.execPath,
        args: ["-e", "require('node:fs').writeFileSync('migrated.txt', 'yes')"],
        cwd: "app",
      },
    ],
  })

  const without = await reconcileContent(context, summaryFor(context), { withMigrations: true })
  assert.equal(without.status, "applied")
  assert.deepEqual(without.failedMigrations, [])
  assert.deepEqual(without.appliedMigrations, [])
  assert.deepEqual(without.skippedMigrations, ["0001-app-command"])
  assert.equal(without.requiresPodRecreate, false)
  assert.deepEqual((await readLedger(context)).appliedMigrations, [])

  await mkdir(path.join(roots.workspace, "app"), { recursive: true })
  const withApp = await reconcileContent(context, summaryFor(context), { withMigrations: true })
  assert.deepEqual(withApp.appliedMigrations, ["0001-app-command"])
  assert.equal(withApp.requiresPodRecreate, true)
  assert.equal(await readFile(path.join(roots.workspace, "app", "migrated.txt"), "utf8"), "yes")
})

test("the result reports the owned skills written and removed and whether the config changed", async (t) => {
  const roots = await makeRoots()
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const context = contextFor(roots, "app-builder")

  const first = await provisionWorkspace(context, summaryFor(context))
  assert.deepEqual(first.ownedSkills, { written: ["charts", "ui"], removed: [] })
  assert.equal(first.configChanged, true)

  const unchanged = await reconcileContent(context, summaryFor(context))
  assert.deepEqual(unchanged.ownedSkills, { written: ["charts", "ui"], removed: [] })
  assert.equal(unchanged.configChanged, false)

  await rm(path.join(roots.agentsRoot, "app-builder", "skills", "charts"), { recursive: true, force: true })
  const dropped = await reconcileContent(context, summaryFor(context))
  assert.deepEqual(dropped.ownedSkills, { written: ["ui"], removed: ["charts"] })
})

async function readWorkspacePlugin(context, name) {
  return readFile(path.join(context.workspacePluginsDir, name, "index.js"), "utf8")
}

test("a content run lays the image's workspace plugins before the config that loads them", async (t) => {
  const roots = await makeRoots()
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const context = contextFor(roots, "app-builder")
  await provisionWorkspace(context, summaryFor(context))
  await rm(context.workspacePluginsDir, { recursive: true, force: true })
  await writeFile(context.opencodeConfigPath, JSON.stringify({ plugins: ["/opt/opsiforce/opencode-plugins/observer"] }))

  const summary = await reconcileContent(context, summaryFor(context))

  assert.deepEqual(await readdir(context.workspacePluginsDir), ["websearch"])
  assert.equal(await readWorkspacePlugin(context, "websearch"), "// websearch v1\n")
  assert.deepEqual((await readConfig(context)).plugins, IMAGE_CONFIG.plugins)
  const pluginAt = (await stat(path.join(context.workspacePluginsDir, "websearch", "index.js"))).mtimeMs
  assert.ok(pluginAt <= (await stat(context.opencodeConfigPath)).mtimeMs, "the config was written before its plugin")
  assert.equal(summary.configChanged, true)
})

test("a custom package's content run lays the workspace plugins too", async (t) => {
  const roots = await makeRoots({ packages: ["custom"], skills: { custom: [] } })
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const context = contextFor(roots, "custom")

  await reconcileContent(context, summaryFor(context))

  assert.equal(await readWorkspacePlugin(context, "websearch"), "// websearch v1\n")
})

test("a changed or dropped workspace plugin counts as a config change, and an unchanged one does not", async (t) => {
  const roots = await makeRoots()
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const context = contextFor(roots, "app-builder")
  await provisionWorkspace(context, summaryFor(context))
  assert.equal((await reconcileContent(context, summaryFor(context))).configChanged, false)

  await writeFile(path.join(roots.imagePluginsRoot, "websearch", "index.js"), "// websearch v2\n")
  await writeFile(path.join(context.workspacePluginsDir, "websearch", "stale.js"), "// left behind\n")
  assert.equal((await reconcileContent(context, summaryFor(context))).configChanged, true)
  assert.deepEqual(await readdir(path.join(context.workspacePluginsDir, "websearch")), ["index.js"])
  assert.equal(await readWorkspacePlugin(context, "websearch"), "// websearch v2\n")

  await writeFile(
    path.join(roots.opencodeRoot, "opencode.json"),
    JSON.stringify({ ...IMAGE_CONFIG, plugins: ["/opt/opsiforce/opencode-plugins/observer"] }),
  )
  assert.equal((await reconcileContent(context, summaryFor(context))).configChanged, true)
  assert.deepEqual(await readdir(context.workspacePluginsDir), [])
})

test("an image without a plugin its config loads from the workspace fails the run and leaves the config alone", async (t) => {
  const roots = await makeRoots()
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const context = contextFor(roots, "app-builder")
  await mkdir(path.dirname(context.opencodeConfigPath), { recursive: true })
  await writeFile(context.opencodeConfigPath, "{}\n")
  await rm(path.join(roots.imagePluginsRoot, "websearch"), { recursive: true, force: true })

  await assert.rejects(reconcileContent(context, summaryFor(context)), /no opencode plugin/)
  assert.equal(await readFile(context.opencodeConfigPath, "utf8"), "{}\n")
})

test("a custom package skips a colliding skill it does not own and never adopts it", async (t) => {
  const roots = await makeRoots({ packages: ["custom"], skills: { custom: ["charts"] } })
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const context = contextFor(roots, "custom")
  await provisionWorkspace(context, summaryFor(context))

  // The snapshot the Project was created with, written by the backend after first boot.
  await writeFile(path.join(context.skillsDir, "charts", "SKILL.md"), "# snapshot wins\n")
  await mkdir(path.join(context.skillsDir, "acme"), { recursive: true })
  await writeFile(path.join(context.skillsDir, "acme", "SKILL.md"), "# acme\n")
  const ledger = await readLedger(context)
  await writeFile(context.ledgerPath, JSON.stringify({ ...ledger, ownedSkills: [] }))
  await writeFile(path.join(roots.agentsRoot, "custom", "skills", "charts", "SKILL.md"), "# image v2\n")

  const summary = await reconcileContent(context, summaryFor(context))

  assert.deepEqual(summary.skippedSkills, ["charts"])
  assert.deepEqual(summary.ownedSkills, { written: [], removed: [] })
  assert.equal(await readFile(path.join(context.skillsDir, "charts", "SKILL.md"), "utf8"), "# snapshot wins\n")
  assert.equal(await readFile(path.join(context.skillsDir, "acme", "SKILL.md"), "utf8"), "# acme\n")
  assert.deepEqual((await readLedger(context)).ownedSkills, [])
})

function git(workspace, ...args) {
  return execFileSync("git", args, { cwd: workspace, encoding: "utf8" })
}

function commitSubjects(workspace) {
  return git(workspace, "log", "--format=%s").trim().split("\n")
}

function committedPaths(workspace) {
  return git(workspace, "ls-files").trim().split("\n").filter(Boolean).sort()
}

const PLATFORM_LINES = [
  ".config/",
  ".cache/",
  ".bun/",
  ".opencode/",
  ".opsiforce/",
  ".xdg/",
  "node_modules/",
  "data/",
  "/user_uploaded_files/",
  "/generated_files/",
  "**/.yarn/cache",
  "**/.yarn/unplugged",
  "**/.yarn/build-state.yml",
  "**/.yarn/install-state.gz",
  "**/.yarn/sdks",
  "**/.pnp.*",
]

async function layCustomTemplate(workspace, files) {
  for (const [relative, contents] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(workspace, relative)), { recursive: true })
    await writeFile(path.join(workspace, relative), contents)
  }
}

test("a custom Project whose Template was laid commits it as Initial template", async (t) => {
  const roots = await makeRoots({ packages: ["custom"], skills: { custom: [] } })
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  await layCustomTemplate(roots.workspace, { "README.md": "# Acme\n", "reference/brand.md": "brand\n" })
  const context = contextFor(roots, "custom")
  await provisionWorkspace(context, summaryFor(context))

  assert.deepEqual(commitSubjects(roots.workspace), ["Initial template"])
  assert.deepEqual(committedPaths(roots.workspace), [".gitignore", "README.md", "reference/brand.md"])
  assert.deepEqual(await readdir(path.join(roots.workspace, "app")), [])
})

test("a custom Project with nothing but platform folders commits Initial workspace", async (t) => {
  const roots = await makeRoots({ packages: ["custom"], skills: { custom: [] } })
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  await mkdir(path.join(roots.workspace, ".xdg", "code-server"), { recursive: true })
  const context = contextFor(roots, "custom")
  await provisionWorkspace(context, summaryFor(context))

  assert.deepEqual(commitSubjects(roots.workspace), ["Initial workspace"])
  assert.deepEqual(committedPaths(roots.workspace), [".gitignore"])
})

test("a Template that ships app/ keeps it and no package template is laid over it", async (t) => {
  const roots = await makeRoots({ packages: ["custom"], skills: { custom: [] } })
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  await layCustomTemplate(roots.workspace, { "app/startup.sh": "#!/bin/sh\necho acme\n" })
  const context = contextFor(roots, "custom")
  await provisionWorkspace(context, summaryFor(context))

  assert.equal(await readFile(path.join(roots.workspace, "app", "startup.sh"), "utf8"), "#!/bin/sh\necho acme\n")
  assert.deepEqual(commitSubjects(roots.workspace), ["Initial template"])
})

test("a laid app/ with an initial commit message commits under that message and drops the message file", async (t) => {
  const roots = await makeRoots({ packages: ["custom"], skills: { custom: [] } })
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  await layCustomTemplate(roots.workspace, {
    "app/service.json": "{}\n",
    ".opsiforce/initial-commit-message": "Copied from Boards\n",
  })
  const context = contextFor(roots, "custom")
  await provisionWorkspace(context, summaryFor(context))

  assert.deepEqual(commitSubjects(roots.workspace), ["Copied from Boards"])
  assert.equal(existsSync(path.join(roots.workspace, ".opsiforce", "initial-commit-message")), false)
})

test("a Template's root .gitignore keeps its lines and gains the missing platform ones under # platform", async (t) => {
  const roots = await makeRoots({ packages: ["custom"], skills: { custom: [] } })
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  await layCustomTemplate(roots.workspace, {
    ".gitignore": "dist/\nnode_modules/\n",
    "README.md": "# Acme\n",
    "dist/bundle.js": "built\n",
    "data/app.db": "rows\n",
  })
  const context = contextFor(roots, "custom")
  await provisionWorkspace(context, summaryFor(context))

  const gitignore = await readFile(path.join(roots.workspace, ".gitignore"), "utf8")
  const missing = PLATFORM_LINES.filter((line) => line !== "node_modules/")
  assert.equal(gitignore, `dist/\nnode_modules/\n# platform\n${missing.join("\n")}\n`)
  assert.deepEqual(committedPaths(roots.workspace), [".gitignore", "README.md"])
})

test("appending the platform lines again adds nothing", () => {
  const once = withPlatformIgnores("dist/")
  assert.equal(once, `dist/\n# platform\n${PLATFORM_LINES.join("\n")}\n`)
  assert.equal(withPlatformIgnores(once), once)
  const complete = `${PLATFORM_LINES.join("\n")}\n`
  assert.equal(withPlatformIgnores(complete), complete)
})

test("a platform line the image adds later lands under the existing marker, once", () => {
  const older = `dist/\n# platform\n${PLATFORM_LINES.slice(1).join("\n")}\n`
  const next = withPlatformIgnores(older)
  assert.equal(next, `${older}${PLATFORM_LINES[0]}\n`)
  assert.equal(withPlatformIgnores(next), next)
})

test("a Built-in lay is unchanged: the package template, the platform .gitignore and Initial template", async (t) => {
  const roots = await makeRoots()
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const context = contextFor(roots, "app-builder")
  await provisionWorkspace(context, summaryFor(context))

  assert.equal(
    await readFile(path.join(roots.workspace, ".gitignore"), "utf8"),
    `${PLATFORM_LINES.join("\n")}\n`
  )
  assert.deepEqual(commitSubjects(roots.workspace), ["Initial template"])
  assert.deepEqual(committedPaths(roots.workspace), [".gitignore", "app/startup.sh"])
})

test("a package template variant named at creation is laid over the package template, and its marker dropped", async (t) => {
  const roots = await makeRoots()
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  const variant = path.join(roots.agentsRoot, "app-builder", "template-variants", "personal", "app")
  await mkdir(variant, { recursive: true })
  await writeFile(path.join(variant, "service.json"), '{"mode":"personal"}\n')
  await layCustomTemplate(roots.workspace, { ".opsiforce/template-variant": "personal\n" })
  const context = contextFor(roots, "app-builder")
  await provisionWorkspace(context, summaryFor(context))

  assert.equal(await readFile(path.join(roots.workspace, "app", "service.json"), "utf8"), '{"mode":"personal"}\n')
  assert.deepEqual(committedPaths(roots.workspace), [".gitignore", "app/service.json", "app/startup.sh"])
  assert.equal(existsSync(path.join(roots.workspace, ".opsiforce", "template-variant")), false)
})

test("a variant the package does not ship lays the package template alone", async (t) => {
  const roots = await makeRoots()
  t.after(() => rm(roots.root, { recursive: true, force: true }))
  await layCustomTemplate(roots.workspace, { ".opsiforce/template-variant": "../../elsewhere\n" })
  const context = contextFor(roots, "app-builder")
  await provisionWorkspace(context, summaryFor(context))

  assert.deepEqual(committedPaths(roots.workspace), [".gitignore", "app/startup.sh"])
})

async function invokeScript(...args) {
  const workspace = await mkdtemp(path.join(tmpdir(), "migrate-args-"))
  try {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [path.join(import.meta.dirname, "agent-workspace-migrate.mjs"), ...args],
      { env: { ...process.env, WORKSPACE: workspace }, encoding: "utf8", timeout: 10000 },
    )
    return { status, stdout, stderr, written: await readdir(workspace) }
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
}

for (const flag of ["--help", "-h"]) {
  test(`${flag} prints the usage and leaves the workspace alone`, async () => {
    const { status, stdout, written } = await invokeScript(flag)
    assert.equal(status, 0)
    assert.match(stdout, /agent-workspace-migrate --reconcile-content/)
    assert.deepEqual(written, [])
  })
}

for (const args of [[], ["--migrate"], ["--reconcile-content", "--dry-run"], ["--sync-agent-files", "--migrate"]]) {
  test(`${args.join(" ") || "no arguments"} is refused without touching the workspace`, async () => {
    const { status, stdout, stderr, written } = await invokeScript(...args)
    assert.equal(status, 2)
    assert.equal(stdout, "")
    assert.match(stderr, /agent-workspace-migrate --reconcile-content/)
    assert.deepEqual(written, [])
  })
}
