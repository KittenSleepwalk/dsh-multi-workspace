import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { apply } from '../lib/index.js'

const waitFor = async (predicate, timeoutMs = 3000) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  assert.fail('condition was not met before timeout')
}

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), 'dmw-host-'))
  const home = join(root, 'home')
  const dirA = join(root, 'A')
  const dirB = join(root, 'B')
  const dirC = join(root, 'C')
  mkdirSync(join(home, 'multi-workspace'), { recursive: true })
  for (const dir of [dirA, dirB, dirC]) mkdirSync(dir)
  const configFile = join(home, 'multi-workspace', 'config.json')
  writeFileSync(configFile, JSON.stringify({
    workspaces: { [dirA]: { folders: [{ path: dirB }] } },
    pinned: [dirC],
  }))

  const environments = new Map([
    ['e1', { resources: [{ kind: 'dir', path: dirA }] }],
    ['e2', { resources: [{ kind: 'dir', path: dirC }] }],
  ])
  const entities = [
    { id: 'w1', defaultEnvironmentId: 'e1', title: 'A', sessionIds: ['s1', 's2'] },
    { id: 'w2', defaultEnvironmentId: 'e2', title: 'C', sessionIds: [] },
  ]
  const order = ['w1', 'w2']
  const archived = new Set()
  const archiveCalls = []
  const registry = {
    environments: {
      get: (id) => environments.get(id),
      setResources: async (id, resources) => {
        const environment = environments.get(id)
        assert.ok(environment, `unknown environment ${id}`)
        environment.resources = resources.map((resource) => ({ ...resource }))
        return environment
      },
    },
    list: () => order.map((id) => entities.find((entity) => entity.id === id)),
    insertBefore: async (id, beforeId) => {
      const at = order.indexOf(id)
      assert.ok(at >= 0, `unknown workspace ${id}`)
      order.splice(at, 1)
      if (beforeId === undefined) order.push(id)
      else {
        const beforeAt = order.indexOf(beforeId)
        assert.ok(beforeAt >= 0, `unknown anchor ${beforeId}`)
        order.splice(beforeAt, 0, id)
      }
      return [...order]
    },
    get archivedSessionIds() { return [...archived] },
    archiveSession: async (sessionId, options = {}) => {
      archiveCalls.push({ sessionId, stopActivity: options.stopActivity === true })
      if (sessionId === 's1' && options.stopActivity !== true) {
        const error = new Error('active')
        error.name = 'WorkspaceActiveSessionError'
        throw error
      }
      archived.add(sessionId)
    },
  }

  const routes = new Map()
  const disposers = []
  const webServer = {
    register(route) {
      routes.set(route.path, route.handler)
      return () => routes.delete(route.path)
    },
  }
  const ctx = {
    logger: { info() {}, warn() {} },
    get(name) {
      if (name === 'profileContext') return { home }
      if (name === 'workspaceRegistry') return registry
      if (name === 'webServer') return webServer
      return undefined
    },
    inject(names, callback) {
      if (names.includes('webServer')) callback({ webServer })
      if (names.includes('workspaceRegistry')) callback({})
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
    on() {},
  }

  async function request(path, body) {
    const handler = routes.get(path)
    assert.ok(handler, `route ${path} is registered`)
    const req = {
      socket: { remoteAddress: '127.0.0.1' },
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body ?? {})) },
    }
    let payload = ''
    let end
    const ended = new Promise((resolve) => { end = resolve })
    const res = {
      writableEnded: false,
      writeHead() {},
      end(chunk) {
        payload += chunk ?? ''
        res.writableEnded = true
        end()
      },
    }
    await handler(req, res)
    await ended
    return JSON.parse(payload)
  }

  return {
    root, home, dirA, dirB, dirC, configFile, environments, entities, registry, order,
    archiveCalls, ctx, request, routes,
    dispose() {
      for (const dispose of disposers.reverse()) dispose()
      rmSync(root, { recursive: true, force: true })
    },
  }
}

test('migrates legacy folders and pins into the official workspace registry', async () => {
  const fixture = createFixture()
  try {
    apply(fixture.ctx, {})
    await waitFor(() => fixture.environments.get('e1').resources.length === 2)
    assert.deepEqual(
      fixture.environments.get('e1').resources.map((resource) => resource.path),
      [fixture.dirA, fixture.dirB],
    )
    await waitFor(() => fixture.order[0] === 'w2')
    const config = JSON.parse(readFileSync(fixture.configFile, 'utf8'))
    assert.deepEqual(config.workspaces, {})
    assert.deepEqual(config.pinnedWorkspaceIds, ['w2'])
    assert.deepEqual(config.legacyPinnedPaths, [])
    assert.equal(config.version, 2)
  } finally {
    fixture.dispose()
  }
})

test('pin, archive and health routes use the official registry', async () => {
  const fixture = createFixture()
  try {
    apply(fixture.ctx, {})
    await waitFor(() => fixture.order[0] === 'w2')

    let response = await fixture.request('/dsh-multi-workspace/menu/pin', { workspaceId: 'w2' })
    assert.equal(response.ok, true)
    assert.equal(response.pinned, false)
    // Unpinning only clears the preference; the workspace keeps its current registry position.
    assert.deepEqual(fixture.order, ['w2', 'w1'])

    response = await fixture.request('/dsh-multi-workspace/menu/pin', { workspaceId: 'w2' })
    assert.equal(response.ok, true)
    assert.equal(response.pinned, true)
    assert.deepEqual(fixture.order, ['w2', 'w1'])

    response = await fixture.request('/dsh-multi-workspace/menu/archive', { workspaceId: 'w1' })
    assert.equal(response.ok, true)
    assert.equal(response.archived, 2)
    assert.deepEqual(response.stopped, ['s1'])
    assert.deepEqual(response.skipped, [])
    assert.deepEqual(fixture.archiveCalls, [
      { sessionId: 's1', stopActivity: false },
      { sessionId: 's1', stopActivity: true },
      { sessionId: 's2', stopActivity: false },
    ])

    response = await fixture.request('/dsh-multi-workspace/health')
    assert.equal(response.ok, true)
    assert.equal(response.version, 2)
    assert.equal(response.pinnedWorkspaces, 1)
  } finally {
    fixture.dispose()
  }
})

test('pin actions reorder precisely and sidebar drags are adopted', async () => {
  const fixture = createFixture()
  try {
    fixture.entities.push({ id: 'w3', defaultEnvironmentId: 'e2', title: 'D', sessionIds: [] })
    fixture.order.push('w3')
    apply(fixture.ctx, {})
    await waitFor(() => fixture.order[0] === 'w2')
    assert.deepEqual(fixture.order, ['w2', 'w1', 'w3'])

    // An unpinned workspace can move to the first slot below the pinned block without being pinned.
    let response = await fixture.request('/dsh-multi-workspace/menu/pin', { workspaceId: 'w3', action: 'unpinned-first' })
    assert.equal(response.ok, true)
    assert.equal(response.pinned, false)
    assert.equal(response.action, 'unpinned-first')
    assert.deepEqual(response.pinnedWorkspaces, ['w2'])
    assert.deepEqual(fixture.order, ['w2', 'w3', 'w1'])

    // Entering the pinned area puts the workspace first among pinned workspaces.
    response = await fixture.request('/dsh-multi-workspace/menu/pin', { workspaceId: 'w1', action: 'enter' })
    assert.equal(response.ok, true)
    assert.equal(response.pinned, true)
    assert.deepEqual(response.pinnedWorkspaces, ['w1', 'w2'])
    assert.deepEqual(fixture.order, ['w1', 'w2', 'w3'])

    // Re-pinning an already pinned workspace only reorders within the pinned block.
    response = await fixture.request('/dsh-multi-workspace/menu/pin', { workspaceId: 'w2', action: 'pinned-first' })
    assert.equal(response.ok, true)
    assert.equal(response.pinned, true)
    assert.deepEqual(response.pinnedWorkspaces, ['w2', 'w1'])
    assert.deepEqual(fixture.order, ['w2', 'w1', 'w3'])

    // Leaving the pinned area removes the pin preference without adding another layer.
    response = await fixture.request('/dsh-multi-workspace/menu/pin', { workspaceId: 'w2', action: 'leave' })
    assert.equal(response.ok, true)
    assert.equal(response.pinned, false)
    assert.deepEqual(response.pinnedWorkspaces, ['w1'])
    assert.deepEqual(fixture.order, ['w1', 'w2', 'w3'])

    response = await fixture.request('/dsh-multi-workspace/menu/pin', { workspaceId: 'w1', action: 'bogus' })
    assert.equal(response.ok, false)
    assert.equal(response.error, 'bad-request')

    // Put two workspaces back in the pinned area, then simulate a drag inside it.
    response = await fixture.request('/dsh-multi-workspace/menu/pin', { workspaceId: 'w2', action: 'enter' })
    assert.deepEqual(response.pinnedWorkspaces, ['w2', 'w1'])
    assert.deepEqual(fixture.order, ['w2', 'w1', 'w3'])
    await fixture.registry.insertBefore('w1', 'w2')
    assert.deepEqual(fixture.order, ['w1', 'w2', 'w3'])

    response = await fixture.request('/dsh-multi-workspace/menu/pinned')
    assert.equal(response.ok, true)
    assert.deepEqual(response.pinned, ['w1', 'w2'])
    assert.deepEqual(fixture.order, ['w1', 'w2', 'w3'])
    assert.deepEqual(JSON.parse(readFileSync(fixture.configFile, 'utf8')).pinnedWorkspaceIds, ['w1', 'w2'])

    // A drag that crosses the pinned boundary is snapped back: membership is not changed by dragging.
    await fixture.registry.insertBefore('w3', 'w1')
    assert.deepEqual(fixture.order, ['w3', 'w1', 'w2'])
    response = await fixture.request('/dsh-multi-workspace/menu/pinned')
    assert.equal(response.ok, true)
    assert.deepEqual(response.pinned, ['w1', 'w2'])
    assert.deepEqual(fixture.order, ['w1', 'w2', 'w3'])
  } finally {
    fixture.dispose()
  }
})

test('emblem asset route serves the plugin emblem as a PNG', async () => {
  const fixture = createFixture()
  try {
    apply(fixture.ctx, {})
    const handler = fixture.routes.get('/dsh-multi-workspace/ui-asset/emblem')
    assert.ok(handler, 'emblem route is registered')
    let status = 0
    let headers = {}
    const chunks = []
    const req = { method: 'GET', socket: { remoteAddress: '127.0.0.1' } }
    const res = {
      writableEnded: false,
      writeHead(code, nextHeaders) {
        status = code
        headers = nextHeaders || {}
      },
      end(chunk) {
        if (chunk) chunks.push(Buffer.from(chunk))
        this.writableEnded = true
      },
    }
    await handler(req, res)
    assert.equal(status, 200)
    assert.equal(headers['Content-Type'], 'image/png')
    assert.equal(headers['Cache-Control'], 'public, max-age=86400')
    const expected = readFileSync(new URL('../assets/emblem.png', import.meta.url))
    assert.ok(Buffer.concat(chunks).equals(expected))
  } finally {
    fixture.dispose()
  }
})
