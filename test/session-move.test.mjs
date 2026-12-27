import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'

import * as plugin from '../index.js'

class MockSession {
  constructor(header, events = []) {
    this.id = header.id
    this.header = header
    this.events = events
  }

  append(type, data) {
    const last = this.events[this.events.length - 1]
    const event = { type, seq: last === undefined ? 0 : last.seq + 1, time: 1, data }
    this.events.push(event)
    return event
  }
}

class MockPersistence {
  constructor(sessions) {
    this.sessions = sessions
    this.claimed = new Set()
  }

  async stat(id) {
    const session = this.sessions.get(id)
    if (session === undefined) return undefined
    return { header: structuredClone(session.header), revision: 'test', eventCount: session.events.length }
  }

  async open(id, access) {
    const session = this.sessions.get(id)
    if (session === undefined) throw new Error(`no stored session ${id}`)
    if (access === 'write') {
      if (this.claimed.has(id)) throw new Error(`session ${id} is already owned`)
      this.claimed.add(id)
    }
    let closed = false
    const claimed = this.claimed
    return {
      id,
      header: session.header,
      access,
      async read() {
        if (closed) throw new Error('handle is closed')
        return { eventState: 'detached', events: structuredClone(session.events) }
      },
      async append(events) {
        if (closed) throw new Error('handle is closed')
        if (access !== 'write') throw new Error('read-only handle')
        for (const event of events) {
          const last = session.events[session.events.length - 1]
          const expected = last === undefined ? 0 : last.seq + 1
          assert.equal(event.seq, expected, 'events must be contiguous')
          session.events.push(structuredClone(event))
        }
      },
      async flush() {
        if (closed) throw new Error('handle is closed')
        if (access !== 'write') throw new Error('read-only handle')
        session.flushed = (session.flushed ?? 0) + 1
      },
      async close() {
        if (closed) return
        closed = true
        if (access === 'write') claimed.delete(id)
      },
    }
  }
}

class MockWorkspace {
  constructor(registry, id, title, environmentId) {
    this.registry = registry
    this.id = id
    this.title = title
    this.defaultEnvironmentId = environmentId
    this.sessionIds = []
    this.failAttach = false
    this.failDetach = false
  }

  async attachSession(sessionId) {
    if (this.failAttach) throw new Error('injected attach failure')
    if (this.sessionIds.includes(sessionId)) return
    const owner = this.registry.list().find((workspace) => workspace.sessionIds.includes(sessionId))
    if (owner !== undefined) throw new Error(`already owned by ${owner.id}`)
    this.sessionIds.unshift(sessionId)
  }

  async detachSession(sessionId) {
    if (this.failDetach) throw new Error('injected detach failure')
    this.sessionIds = this.sessionIds.filter((id) => id !== sessionId)
  }
}

class MockRegistry {
  constructor() {
    this.workspaces = []
    this.directories = new Map()
    this.environments = {
      mainDirectory: (environmentId) => {
        if (!this.directories.has(environmentId)) throw new Error(`unknown environment ${environmentId}`)
        return this.directories.get(environmentId)
      },
    }
  }

  add(id, title, path) {
    const environmentId = `env-${id}`
    this.directories.set(environmentId, path)
    const workspace = new MockWorkspace(this, id, title, environmentId)
    this.workspaces.push(workspace)
    return workspace
  }

  get(id) {
    return this.workspaces.find((workspace) => workspace.id === id)
  }

  list() {
    return this.workspaces
  }

  async resolveByPath(path) {
    return this.workspaces.find((workspace) =>
      this.environments.mainDirectory(workspace.defaultEnvironmentId) === path)
  }
}

async function invoke(handler, payload) {
  const request = Readable.from([Buffer.from(JSON.stringify(payload))])
  request.method = 'POST'
  let status
  let body
  const response = {
    writeHead(code) {
      status = code
    },
    end(text) {
      body = text
    },
  }
  await handler(request, response)
  return { status, body: JSON.parse(body) }
}

async function setup({ live = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-move-test-'))
  const pathA = join(root, 'Alpha')
  const pathB = join(root, 'Beta')
  await mkdir(pathA)
  await mkdir(pathB)

  const registry = new MockRegistry()
  const alpha = registry.add('ws-a', 'Alpha', pathA)
  const beta = registry.add('ws-b', 'Beta', pathB)
  const header = { version: 4, id: 'session-1', createdAt: 1, cwd: pathA, isSeeded: false }
  const storedEvents = [{ type: 'user/message', seq: 0, time: 1, data: { text: 'original' } }]
  const stored = new MockSession(header, storedEvents)
  alpha.sessionIds.push(header.id)
  const persistence = new MockPersistence(new Map([[header.id, stored]]))

  const services = {
    workspaceRegistry: registry,
    sessionPersistence: persistence,
    webServer: {
      register(route) {
        services.route = route
        return () => {}
      },
    },
  }
  const ctx = {
    workspaceRegistry: registry,
    sessionPersistence: persistence,
    get(name) {
      return services[name]
    },
    inject() {},
    effect(fn) {
      fn()
    },
    logger: { warn() {}, info() {} },
    async waterfall() {
      return services.activity ?? []
    },
  }

  let liveSession
  let agent
  let workingDirectory
  if (live) {
    liveSession = new MockSession(header, structuredClone(storedEvents))
    agent = { id: header.id, session: liveSession }
    const setCalls = []
    workingDirectory = {
      defaultDirectory: pathA,
      get(session) {
        let directory = session.header.cwd
        for (const event of session.events) {
          if (event.type === 'workspace-root/change') directory = event.data.cwd
        }
        return directory
      },
      async set(targetAgent, path) {
        setCalls.push(path)
        targetAgent.session.append('workspace-root/change', { cwd: path })
      },
      setCalls,
    }
    services.workingDirectory = workingDirectory
    services.sessions = {
      get: (id) => id === header.id ? liveSession : undefined,
      flush: async () => true,
    }
    services.agents = {
      get: (id) => id === header.id ? agent : undefined,
    }
  }

  plugin.apply(ctx)
  assert.ok(services.route, 'plugin should register its HTTP route')

  const cleanup = async () => {
    await rm(root, { recursive: true, force: true })
  }

  return { root, pathA, pathB, registry, alpha, beta, header, stored, persistence, services, ctx, liveSession, agent, workingDirectory, cleanup }
}

test('stored session: moves membership, records the new directory, keeps the immutable header', async (t) => {
  const s = await setup()
  t.after(s.cleanup)

  const response = await invoke(s.services.route.handler, { sessionId: s.header.id, workspaceId: 'ws-b' })

  assert.equal(response.status, 200)
  assert.equal(response.body.ok, true)
  assert.equal(response.body.moved, true)
  assert.equal(response.body.fromPath, s.pathA)
  assert.equal(response.body.toPath, s.pathB)
  assert.deepEqual(s.alpha.sessionIds, [])
  assert.deepEqual(s.beta.sessionIds, [s.header.id])
  assert.equal(s.stored.header.cwd, s.pathA, 'header cwd must stay the original project for persistence lookup')
  assert.deepEqual(s.stored.events[0], { type: 'user/message', seq: 0, time: 1, data: { text: 'original' } })
  const last = s.stored.events.at(-1)
  assert.equal(last.type, 'workspace-root/change')
  assert.deepEqual(last.data, { cwd: s.pathB })
  assert.equal(last.seq, 1)
  assert.equal(s.stored.flushed, 1)
})

test('dry run reports the plan without writing or claiming the log', async (t) => {
  const s = await setup()
  t.after(s.cleanup)
  const before = structuredClone(s.stored.events)

  const response = await invoke(s.services.route.handler, { sessionId: s.header.id, workspaceId: 'ws-b', dryRun: true })

  assert.equal(response.status, 200)
  assert.equal(response.body.ok, true)
  assert.equal(response.body.dryRun, true)
  assert.equal(response.body.moved, false)
  assert.equal(response.body.fromPath, s.pathA)
  assert.equal(response.body.toPath, s.pathB)
  assert.deepEqual(s.stored.events, before)
  assert.deepEqual(s.alpha.sessionIds, [s.header.id])
  assert.deepEqual(s.beta.sessionIds, [])
  assert.equal(s.persistence.claimed.size, 0)
})

test('live conversation: uses workingDirectory.set and refuses while a turn is active', async (t) => {
  const s = await setup({ live: true })
  t.after(s.cleanup)

  s.services.activity = [{ kind: 'turn' }]
  const blocked = await invoke(s.services.route.handler, { sessionId: s.header.id, workspaceId: 'ws-b' })
  assert.equal(blocked.status, 409)
  assert.equal(blocked.body.code, 'session/active')
  assert.deepEqual(s.liveSession.events, [{ type: 'user/message', seq: 0, time: 1, data: { text: 'original' } }])
  assert.deepEqual(s.alpha.sessionIds, [s.header.id])

  s.services.activity = []
  const moved = await invoke(s.services.route.handler, { sessionId: s.header.id, workspaceId: 'ws-b' })
  assert.equal(moved.status, 200)
  assert.equal(moved.body.ok, true)
  assert.equal(moved.body.moved, true)
  assert.deepEqual(s.workingDirectory.setCalls, [s.pathB])
  assert.deepEqual(s.liveSession.events.at(-1).data, { cwd: s.pathB })
  assert.deepEqual(s.alpha.sessionIds, [])
  assert.deepEqual(s.beta.sessionIds, [s.header.id])
})

test('a conversation already in the target workspace and directory is a no-op', async (t) => {
  const s = await setup()
  t.after(s.cleanup)
  const before = structuredClone(s.stored.events)

  const response = await invoke(s.services.route.handler, { sessionId: s.header.id, workspaceId: 'ws-a' })

  assert.equal(response.status, 200)
  assert.equal(response.body.ok, true)
  assert.equal(response.body.moved, false)
  assert.equal(response.body.code, 'session/same-workspace')
  assert.deepEqual(s.stored.events, before)
  assert.deepEqual(s.alpha.sessionIds, [s.header.id])
})

test('a missing target directory changes nothing', async (t) => {
  const s = await setup()
  t.after(s.cleanup)
  await rm(s.pathB, { recursive: true, force: true })
  const before = structuredClone(s.stored.events)

  const response = await invoke(s.services.route.handler, { sessionId: s.header.id, workspaceId: 'ws-b' })

  assert.equal(response.status, 409)
  assert.equal(response.body.ok, false)
  assert.equal(response.body.code, 'workspace/missing-dir')
  assert.deepEqual(s.stored.events, before)
  assert.deepEqual(s.alpha.sessionIds, [s.header.id])
})

test('an unavailable writer changes nothing', async (t) => {
  const s = await setup()
  t.after(s.cleanup)
  const claim = await s.persistence.open(s.header.id, 'write')
  t.after(() => claim.close())
  const before = structuredClone(s.stored.events)

  const response = await invoke(s.services.route.handler, { sessionId: s.header.id, workspaceId: 'ws-b' })

  assert.equal(response.status, 409)
  assert.equal(response.body.ok, false)
  assert.equal(response.body.code, 'session/writer-unavailable')
  assert.deepEqual(s.stored.events, before)
  assert.deepEqual(s.alpha.sessionIds, [s.header.id])
  assert.deepEqual(s.beta.sessionIds, [])
})

test('a membership failure restores both the directory and the old workspace', async (t) => {
  const s = await setup()
  t.after(s.cleanup)
  s.beta.failAttach = true

  const response = await invoke(s.services.route.handler, { sessionId: s.header.id, workspaceId: 'ws-b' })

  assert.equal(response.status, 500)
  assert.equal(response.body.ok, false)
  assert.equal(response.body.code, 'move/workspace-failed')
  assert.deepEqual(s.alpha.sessionIds, [s.header.id])
  assert.deepEqual(s.beta.sessionIds, [])
  assert.deepEqual(s.stored.events.map((event) => event.type), [
    'user/message',
    'workspace-root/change',
    'workspace-root/change',
  ])
  assert.equal(s.stored.events.at(-1).data.cwd, s.pathA)
  assert.equal(s.persistence.claimed.size, 0, 'the temporary writer is closed after the rollback')
})
