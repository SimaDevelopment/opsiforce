import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { after, before, test } from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const WRAPPER = path.join(path.dirname(fileURLToPath(import.meta.url)), "agent-browser.sh")
const PROFILES = "/workspace/.xdg/share/agent-browser/profiles"

let dir
let wrapper

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "agent-browser-"))
  const real = path.join(dir, "real")
  await writeFile(real, '#!/bin/sh\nprintf "%s\\n" "${AGENT_BROWSER_PROFILE:-none}" "$*"\n')
  await chmod(real, 0o755)
  wrapper = path.join(dir, "agent-browser")
  const source = await readFile(WRAPPER, "utf8")
  await writeFile(wrapper, source.replace(/^real=.*$/m, `real=${real}`))
})

after(() => rm(dir, { recursive: true, force: true }))

async function run(args, env = {}) {
  const { stdout } = await promisify(execFile)("bash", [wrapper, ...args], {
    env: { PATH: process.env.PATH, HOME: "/root", XDG_DATA_HOME: "/workspace/.xdg/share", ...env },
  })
  const [profile, passed] = stdout.split("\n")
  return { profile, passed }
}

test("the default session keeps its profile on the workspace and every argument reaches agent-browser", async () => {
  assert.deepEqual(await run(["open", "https://example.com"]), {
    profile: `${PROFILES}/default`,
    passed: "open https://example.com",
  })
})

test("a session named with --session keeps its own profile", async () => {
  assert.equal((await run(["--session", "test", "open"])).profile, `${PROFILES}/test`)
})

test("a session named in the environment keeps its own profile", async () => {
  assert.equal((await run(["snapshot"], { AGENT_BROWSER_SESSION: "child" })).profile, `${PROFILES}/child`)
})

test("sessions with different non-ASCII names keep separate profiles", async () => {
  assert.equal((await run(["--session", "café", "open"])).profile, `${PROFILES}/café`)
  assert.equal((await run(["--session", "cafè", "open"])).profile, `${PROFILES}/cafè`)
})

test("a session name that could leave the profiles folder gets no profile, as agent-browser refuses it", async () => {
  assert.equal((await run(["--session", "../x", "open"])).profile, "none")
})

test("a launch that loads saved state gets no profile, which agent-browser refuses beside it", async () => {
  assert.equal((await run(["--state", "auth.json", "open"])).profile, "none")
})

test("a running session keeps the browser it was launched with, so a --state launch is not relaunched on its next command", async () => {
  const sockets = path.join(dir, "sockets")
  await mkdir(sockets, { recursive: true })
  assert.equal((await run(["--session", "signed-in", "--state", "auth.json", "open"])).profile, "none")
  await writeFile(path.join(sockets, "signed-in.pid"), String(process.pid))

  assert.equal((await run(["--session", "signed-in", "snapshot"], { AGENT_BROWSER_SOCKET_DIR: sockets })).profile, "none")
})

test("a session whose browser was killed gets its profile back on the next launch", async () => {
  const sockets = path.join(dir, "stale")
  await mkdir(sockets, { recursive: true })
  await writeFile(path.join(sockets, "crashed.pid"), "2147483646")

  assert.equal(
    (await run(["--session", "crashed", "open"], { AGENT_BROWSER_SOCKET_DIR: sockets })).profile,
    `${PROFILES}/crashed`,
  )
})

test("a profile the caller already chose is kept", async () => {
  assert.equal((await run(["open"], { AGENT_BROWSER_PROFILE: "/tmp/mine" })).profile, "/tmp/mine")
})
