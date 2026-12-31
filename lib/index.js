/**
 * dsh-multi-workspace — 多文件夹工作区插件 · Host 半侧
 *
 * DSH 0.4 起，一个工作区的多个文件夹由官方 environment resources 保存：
 *   - `ctx.workspaceRegistry.environments` 管理每个工作区的目录资源，第一项是主目录；
 *   - `dsh-session-environment` 在每个会话步骤开始时读取该工作区环境，把额外目录加入
 *     沙盒可写根与提示词，因此本插件不再修改 sandboxPolicy / fs / sandbox，也不再维护
 *     Windows ACL。
 *
 * 本插件剩余的 host 职责：
 *   1. 把旧版 `<home>/multi-workspace/config.json` 里的每工作区文件夹迁移到官方环境；
 *   2. 保存“置顶工作区”的持久顺序（官方没有工作区级置顶），并调用 registry.insertBefore
 *      把置顶项移到列表最前；
 *   3. 提供 open-all 的 host 兜底（没有桌面应用目录时用 explorer/open/xdg-open 打开全部目录）。
 *
 * 与旧版本的配置兼容：旧配置用主目录路径作为工作区 key；迁移按官方主目录匹配，
 * 只迁移仍然存在的目录，迁移完成后对应 bucket 清空。旧 pinned 路径也转换成 workspace id。
 * 迁移失败不会删除配置，下一次启动继续重试。
 *
 * @module dsh-multi-workspace
 */

import { spawn } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'multi-workspace'

const ROUTE_PREFIX = '/dsh-multi-workspace'
const EMBLEM_FILE = fileURLToPath(new URL('../assets/emblem.png', import.meta.url))
const CONFIG_VERSION = 2
const MAX_BODY_BYTES = 64 * 1024

/* ------------------------------------------------------------------ utils -- */

function logOf(ctx) {
  return {
    info: (...args) => {
      try {
        ctx.logger?.info?.(...args)
      } catch {
        /* 日志失败不影响功能 */
      }
    },
    warn: (...args) => {
      try {
        ctx.logger?.warn?.(...args)
      } catch {
        /* 日志失败不影响功能 */
      }
    },
  }
}

function messageOf(error) {
  if (error === null || error === undefined) return 'unknown error'
  if (typeof error === 'string') return error
  return String(error.message ?? error)
}

function homeOf(ctx) {
  try {
    const home = ctx.get('profileContext')?.home
    if (typeof home === 'string' && home !== '') return home
  } catch {
    /* profileContext 可能缺失 */
  }
  const env = process.env.DSH_HOME
  if (typeof env === 'string' && env.trim() !== '') return env
  return join(homedir(), '.dsh')
}

function canonical(path) {
  try {
    return realpathSync.native(path)
  } catch {
    return resolvePath(path)
  }
}

function comparable(path) {
  return process.platform === 'win32' ? path.toLowerCase() : path
}

function samePath(left, right) {
  return comparable(canonical(left)) === comparable(canonical(right))
}

function isDirectory(path) {
  try {
    return existsSync(path)
  } catch {
    return false
  }
}

/** 旧配置 `folders` 里的目录；只保留仍然存在的绝对路径，避免官方 setResources 拒绝不存在目录。 */
function liveDirectory(path) {
  if (typeof path !== 'string' || path === '' || !isAbsolute(path)) return undefined
  if (!isDirectory(path)) return undefined
  const root = canonical(path)
  try {
    return statSync(root).isDirectory() ? root : undefined
  } catch {
    return undefined
  }
}

/* ------------------------------------------------------------------ store -- */

function configPathOf(ctx) {
  return join(homeOf(ctx), 'multi-workspace', 'config.json')
}

function emptyConfig() {
  return { version: CONFIG_VERSION, workspaces: {}, pinnedWorkspaceIds: [], legacyPinnedPaths: [] }
}

/** Clean de-duplicated absolute path list. */
function normalizePinned(raw) {
  const list = []
  if (!Array.isArray(raw)) return list
  const seen = new Set()
  for (const entry of raw) {
    if (typeof entry !== 'string' || entry === '' || !isAbsolute(entry)) continue
    const path = canonical(entry)
    const key = comparable(path)
    if (seen.has(key)) continue
    seen.add(key)
    list.push(path)
  }
  return list
}

function normalizeConfig(raw) {
  const config = emptyConfig()
  if (raw === null || typeof raw !== 'object') return config
  if (Array.isArray(raw.pinnedWorkspaceIds)) {
    const seen = new Set()
    for (const id of raw.pinnedWorkspaceIds) {
      if (typeof id !== 'string' || id === '' || seen.has(id)) continue
      seen.add(id)
      config.pinnedWorkspaceIds.push(id)
    }
  }
  config.legacyPinnedPaths = normalizePinned(raw.pinned)
  const workspaces = raw.workspaces
  if (workspaces === null || typeof workspaces !== 'object') return config
  for (const [rawKey, value] of Object.entries(workspaces)) {
    if (value === null || typeof value !== 'object' || !Array.isArray(value.folders)) continue
    if (typeof rawKey !== 'string' || rawKey === '' || !isAbsolute(rawKey)) continue
    const key = canonical(rawKey)
    const bucket = (config.workspaces[key] ??= { folders: [] })
    const existing = new Set(bucket.folders.map((entry) => comparable(entry.path)))
    for (const entry of value.folders) {
      const path = liveDirectory(typeof entry === 'string' ? entry : entry?.path)
      if (path === undefined) continue
      if (existing.has(comparable(path))) continue
      existing.add(comparable(path))
      bucket.folders.push({ path })
    }
    if (bucket.folders.length === 0) delete config.workspaces[key]
  }
  return config
}

function loadConfigSync(ctx) {
  try {
    const file = configPathOf(ctx)
    if (!existsSync(file)) return emptyConfig()
    return normalizeConfig(JSON.parse(readFileSync(file, 'utf8')))
  } catch (error) {
    logOf(ctx).warn(`multi-workspace: config read failed (${messageOf(error)}); starting empty`)
    return emptyConfig()
  }
}

/* --------------------------------------------------------------- plugin -- */

export function apply(ctx, entryConfig) {
  const log = logOf(ctx)
  const configFile = configPathOf(ctx)
  let config = loadConfigSync(ctx)
  let configWriteChain = Promise.resolve()

  function persist() {
    const snapshot = JSON.stringify(config, null, 2)
    configWriteChain = configWriteChain
      .then(async () => {
        await mkdir(dirname(configFile), { recursive: true })
        const tmp = `${configFile}.tmp-${process.pid}-${Date.now()}`
        await writeFile(tmp, snapshot, 'utf8')
        await rename(tmp, configFile)
      })
      .catch((error) => {
        log.warn(`multi-workspace: config write failed (${messageOf(error)})`)
      })
    return configWriteChain
  }

  const workspaceRegistryOf = () => {
    try {
      return ctx.get('workspaceRegistry')
    } catch {
      return undefined
    }
  }

  function entityOfId(id) {
    const registry = workspaceRegistryOf()
    if (registry === null || registry === undefined || typeof registry.list !== 'function') return undefined
    if (typeof id !== 'string' || id === '') return undefined
    try {
      return registry.list().find((entity) => String(entity.id) === id)
    } catch {
      return undefined
    }
  }

  function resourcesOf(entity) {
    const registry = workspaceRegistryOf()
    try {
      const environment = registry?.environments?.get(entity.defaultEnvironmentId)
      return Array.isArray(environment?.resources) ? environment.resources.map((resource) => resource.path) : []
    } catch {
      return []
    }
  }

  function mainPathOf(entity) {
    const resources = resourcesOf(entity)
    return resources.length > 0 ? canonical(resources[0]) : ''
  }

  /** Resolve a menu request body by stable workspace id first, then by any of its directory paths. */
  function resolveMenuWorkspace(body) {
    const registry = workspaceRegistryOf()
    if (registry === null || registry === undefined || typeof registry.list !== 'function') return undefined
    let entity
    const id = typeof body?.workspaceId === 'string' ? body.workspaceId : ''
    if (id !== '') entity = entityOfId(id)
    if (entity === undefined && typeof body?.workspace === 'string' && body.workspace !== '' && isAbsolute(body.workspace)) {
      const target = comparable(canonical(body.workspace))
      entity = registry.list().find((candidate) =>
        resourcesOf(candidate).some((path) => comparable(canonical(path)) === target),
      )
    }
    if (entity === undefined) return undefined
    const paths = resourcesOf(entity)
    return {
      entity,
      id: String(entity.id),
      title: typeof entity.title === 'string' ? entity.title : '',
      path: paths.length > 0 ? canonical(paths[0]) : '',
      paths,
    }
  }

  /* ---------------------------------------------------- legacy migration -- */

  let migrationPromise = null
  let migrationDone = false

  /** Move legacy per-path folders into official environment resources and legacy pins into ids. */
  async function migrateLegacy() {
    const registry = workspaceRegistryOf()
    if (registry === null || registry === undefined || typeof registry.list !== 'function') return false
    const environments = registry.environments
    if (environments === undefined || environments === null || typeof environments.setResources !== 'function') return false
    let changed = false
    let entities
    try {
      entities = registry.list()
    } catch {
      return false
    }
    for (const entity of entities) {
      const main = mainPathOf(entity)
      if (main === '') continue
      const env = environments.get(entity.defaultEnvironmentId)
      if (env === undefined) continue
      const keys = Object.keys(config.workspaces).filter((key) => samePath(key, main))
      for (const key of keys) {
        const bucket = config.workspaces[key]
        const current = env.resources.map((resource) => comparable(canonical(resource.path)))
        const additions = []
        for (const folder of bucket.folders) {
          const path = liveDirectory(folder.path)
          if (path === undefined) continue
          const value = comparable(path)
          if (current.includes(value)) continue
          current.push(value)
          additions.push({ kind: 'dir', path })
        }
        if (additions.length > 0) {
          try {
            await environments.setResources(entity.defaultEnvironmentId, [...env.resources, ...additions])
            changed = true
          } catch (error) {
            log.warn(`multi-workspace: migrating folders for ${entity.id} failed: ${messageOf(error)}`)
            continue
          }
        } else {
          changed = true
        }
        delete config.workspaces[key]
      }
    }
    if (config.legacyPinnedPaths.length > 0) {
      for (const path of config.legacyPinnedPaths) {
        const target = comparable(canonical(path))
        const entity = entities.find((candidate) => {
          const main = mainPathOf(candidate)
          return main !== '' && comparable(main) === target
        })
        if (entity === undefined) continue
        const id = String(entity.id)
        if (!config.pinnedWorkspaceIds.includes(id)) config.pinnedWorkspaceIds.push(id)
      }
      config.legacyPinnedPaths = []
      changed = true
    }
    if (config.version !== CONFIG_VERSION) {
      config.version = CONFIG_VERSION
      changed = true
    }
    if (changed) await persist()
    migrationDone = true
    return true
  }

  function ensureMigration() {
    if (migrationDone) return Promise.resolve(true)
    if (migrationPromise !== null) return migrationPromise
    migrationPromise = migrateLegacy()
      .then((done) => {
        if (done) schedulePinOrder('legacy migration')
        return done
      })
      .catch((error) => {
        log.warn(`multi-workspace: legacy migration failed: ${messageOf(error)}`)
        return false
      })
      .finally(() => {
        migrationPromise = null
      })
    return migrationPromise
  }

  /* -------------------------------------------------------- pinned order -- */

  const pinnedIds = () => (Array.isArray(config.pinnedWorkspaceIds) ? config.pinnedWorkspaceIds : [])

  const sameIdList = (left, right) =>
    left.length === right.length && left.every((value, index) => value === right[index])

  function registryIdsOf(registry) {
    try {
      return registry.list().map((entity) => String(entity.id))
    } catch {
      return undefined
    }
  }

  /**
   * Desired registry order: pinned ids in `pinnedOrder` first, then the remaining
   * ids in their current order. `options.unpinnedFirst` additionally places one
   * non-pinned id at the head of the non-pinned block.
   */
  function desiredWorkspaceOrder(currentIds, pinnedOrder, options = {}) {
    const current = new Set(currentIds)
    const ordered = []
    const used = new Set()
    for (const rawId of pinnedOrder) {
      const id = String(rawId)
      if (!current.has(id) || used.has(id)) continue
      used.add(id)
      ordered.push(id)
    }
    const unpinnedFirst = options.unpinnedFirst === undefined ? undefined : String(options.unpinnedFirst)
    if (unpinnedFirst !== undefined && current.has(unpinnedFirst) && !used.has(unpinnedFirst)) {
      used.add(unpinnedFirst)
      ordered.push(unpinnedFirst)
    }
    for (const id of currentIds) {
      if (used.has(id)) continue
      used.add(id)
      ordered.push(id)
    }
    return ordered
  }

  let pinChain = Promise.resolve()
  let pinTimer = null
  // The saved pin order wins on the first sync after startup; afterwards a
  // registry reorder inside the pinned area (sidebar drag) becomes the saved order.
  let pinOrderReady = false

  /** Serialize pin mutations and order syncs; a failed task never poisons the chain. */
  function enqueuePinTask(task) {
    const result = pinChain.then(task, task)
    pinChain = result.then(
      () => undefined,
      (error) => {
        log.warn(`multi-workspace: pinned order failed: ${messageOf(error)}`)
      },
    )
    return result
  }

  async function applyOrderToRegistry(registry, ordered, reason) {
    let live = registryIdsOf(registry)
    if (live === undefined || live.length === 0) return false
    if (sameIdList(live, ordered)) return true
    for (let index = ordered.length - 1; index >= 0; index -= 1) {
      try {
        await registry.insertBefore(ordered[index], ordered[index + 1])
      } catch (error) {
        log.warn(`multi-workspace: pin reorder failed for ${ordered[index]}: ${messageOf(error)}`)
      }
    }
    live = registryIdsOf(registry)
    if (live !== undefined && sameIdList(live, ordered)) {
      log.info(`multi-workspace: pinned order enforced (${reason ?? 'manual'})`)
      return true
    }
    return false
  }

  /**
   * Keep the pinned block at the top. With `adopt: true` the registry's current
   * relative order of pinned ids replaces the saved pinned order, so drag results
   * inside the pinned area are persisted; without it the saved order wins.
   */
  function enforcePinOrder(reason, options = {}) {
    return enqueuePinTask(async () => {
      const registry = workspaceRegistryOf()
      if (registry === null || registry === undefined || typeof registry.list !== 'function') return
      const live = registryIdsOf(registry)
      if (live === undefined || live.length === 0) return
      if (!pinOrderReady) {
        pinOrderReady = await applyOrderToRegistry(registry, desiredWorkspaceOrder(live, pinnedIds()), reason)
        return
      }
      let pinnedOrder = pinnedIds()
      if (options.adopt === true) {
        const saved = pinnedIds().map((value) => String(value))
        const savedSet = new Set(saved)
        const adopt = (ids) => [...ids.filter((id) => savedSet.has(id)), ...saved.filter((id) => !ids.includes(id))]
        let next = adopt(live)
        if (!sameIdList(next, saved)) {
          config.pinnedWorkspaceIds = next
          await persist()
        }
        // Re-read once after the async write so a drag that finished meanwhile is not reverted.
        const fresh = registryIdsOf(registry) ?? live
        next = adopt(fresh)
        if (!sameIdList(next, pinnedIds())) {
          config.pinnedWorkspaceIds = next
          await persist()
        }
        pinnedOrder = next
        await applyOrderToRegistry(registry, desiredWorkspaceOrder(fresh, pinnedOrder), reason)
        return
      }
      const current = registryIdsOf(registry) ?? live
      await applyOrderToRegistry(registry, desiredWorkspaceOrder(current, pinnedOrder), reason)
    })
  }

  function schedulePinOrder(reason) {
    if (pinTimer !== null) clearTimeout(pinTimer)
    pinTimer = setTimeout(() => {
      pinTimer = null
      void enforcePinOrder(reason, { adopt: true })
    }, 250)
  }

  const PIN_ACTIONS = new Set(['enter', 'leave', 'pinned-first', 'unpinned-first'])

  /** Omitted/toggle keeps the legacy toggle semantics; unknown actions yield undefined. */
  function resolvePinAction(rawAction, currentlyPinned) {
    if (rawAction === undefined || rawAction === null || rawAction === '') return currentlyPinned ? 'leave' : 'enter'
    if (typeof rawAction !== 'string') return undefined
    const action = rawAction.trim()
    if (action === 'toggle') return currentlyPinned ? 'leave' : 'enter'
    return PIN_ACTIONS.has(action) ? action : undefined
  }

  /** Run one pin action inside the pin chain so adopt syncs never race it. */
  function applyPinAction(id, action) {
    return enqueuePinTask(async () => {
      const registry = workspaceRegistryOf()
      if (registry === null || registry === undefined || typeof registry.list !== 'function') {
        throw Object.assign(new Error('工作区注册表不可用'), { status: 409, error: 'registry-unavailable' })
      }
      const saved = pinnedIds().map((value) => String(value))
      const key = String(id)
      let nextList = saved
      let unpinnedFirst
      if (action === 'enter' || action === 'pinned-first') {
        nextList = [key, ...saved.filter((value) => value !== key)]
      } else if (action === 'leave') {
        nextList = saved.filter((value) => value !== key)
      } else if (action === 'unpinned-first') {
        nextList = saved.filter((value) => value !== key)
        unpinnedFirst = key
      }
      if (!sameIdList(nextList, saved)) {
        config.pinnedWorkspaceIds = nextList
        await persist()
      }
      const live = registryIdsOf(registry) ?? []
      if (live.length > 0) {
        await applyOrderToRegistry(registry, desiredWorkspaceOrder(live, nextList, { unpinnedFirst }), `pin ${action}`)
      }
      return { pinned: action === 'enter' || action === 'pinned-first', list: nextList }
    })
  }

  /** Workspace projections for the client's sidebar annotation (order = registry order). */
  function workspaceSummaries() {
    const registry = workspaceRegistryOf()
    if (registry === null || registry === undefined || typeof registry.list !== 'function') return []
    const pinned = new Set(pinnedIds().map((id) => String(id)))
    try {
      return registry.list().map((entity) => ({
        id: String(entity.id),
        path: mainPathOf(entity),
        title: entity.title,
        pinned: pinned.has(String(entity.id)),
      }))
    } catch {
      return []
    }
  }

  /** Hand one directory to the platform file manager. */
  function launchPath(target) {
    try {
      if (process.platform === 'win32') {
        const child = spawn('explorer.exe', [target], { detached: true, stdio: 'ignore', windowsHide: true })
        child.on('error', () => {})
        child.unref()
        return true
      }
      const command = process.platform === 'darwin' ? 'open' : 'xdg-open'
      const child = spawn(command, [target], { detached: true, stdio: 'ignore' })
      child.on('error', () => {})
      child.unref()
      return true
    } catch {
      return false
    }
  }

  /* --------------------------------------------------------------- routes -- */

  const isLoopback = (req) => {
    const address = req?.socket?.remoteAddress
    if (typeof address !== 'string' || address === '') return false
    return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
  }

  const json = (res, status, body) => {
    let payload
    try {
      payload = JSON.stringify(body ?? null)
    } catch {
      payload = '{"ok":false,"error":"internal","message":"unserializable response"}'
    }
    try {
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': Buffer.byteLength(payload),
      })
      res.end(payload)
    } catch {
      /* 连接可能已断开 */
    }
  }

  const readBody = async (req) => {
    const chunks = []
    let total = 0
    for await (const chunk of req) {
      total += chunk.length
      if (total > MAX_BODY_BYTES) return null
      chunks.push(chunk)
    }
    if (chunks.length === 0) return {}
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      return null
    }
  }

  const badRequest = (message, code = 'bad-request') => Object.assign(new Error(message), { status: 400, error: code })

  function serveEmblem(req, res) {
    if ((req.method || 'GET').toUpperCase() !== 'GET') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET' })
      res.end('method not allowed')
      return
    }
    let data
    try {
      data = readFileSync(EMBLEM_FILE)
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('not found')
      return
    }
    res.writeHead(200, {
      'Content-Type': 'image/png',
      'Content-Length': data.length,
      'Cache-Control': 'public, max-age=86400',
    })
    res.end(data)
  }

  function route(inner, path, handler) {
    return inner.webServer.register({
      kind: 'exact',
      path: ROUTE_PREFIX + path,
      handler: async (req, res) => {
        try {
          if (!isLoopback(req)) {
            json(res, 403, { ok: false, error: 'forbidden', message: 'multi-workspace routes accept loopback requests only' })
            return
          }
          const result = await handler(req)
          if (res.writableEnded !== true) json(res, 200, result)
        } catch (error) {
          if (res.writableEnded === true) return
          const status = Number.isInteger(error?.status) ? error.status : 500
          json(res, status, { ok: false, error: error?.error ?? 'internal', message: messageOf(error) })
        }
      },
    })
  }

  ctx.inject(['webServer'], (inner) => {
    const disposers = []
    disposers.push(inner.webServer.register({
      kind: 'exact',
      path: ROUTE_PREFIX + '/ui-asset/emblem',
      auth: 'required',
      handler: serveEmblem,
    }))
    disposers.push(
      route(inner, '/menu/open-all', async (req) => {
        const body = await readBody(req)
        if (body === null) throw badRequest('invalid JSON body')
        await ensureMigration().catch(() => {})
        const resolved = resolveMenuWorkspace(body)
        if (resolved === undefined) throw badRequest('缺少可解析的工作区', 'workspace-unknown')
        const paths = []
        for (const candidate of resolved.paths) {
          const path = liveDirectory(candidate)
          if (path === undefined || paths.some((existing) => comparable(existing) === comparable(path))) continue
          paths.push(path)
        }
        if (paths.length === 0) throw badRequest('没有可打开的文件夹', 'no-folders')
        const opened = []
        for (const target of paths) if (launchPath(target)) opened.push(target)
        return { ok: true, workspace: resolved.path, opened, count: opened.length }
      }),
    )
    disposers.push(
      route(inner, '/menu/pin', async (req) => {
        const body = await readBody(req)
        if (body === null) throw badRequest('invalid JSON body')
        await ensureMigration().catch(() => {})
        const resolved = resolveMenuWorkspace(body)
        if (resolved?.entity === undefined) throw badRequest('该工作区不在注册表中', 'workspace-unknown')
        const id = resolved.id
        const currentlyPinned = pinnedIds().some((value) => String(value) === String(id))
        const action = resolvePinAction(body?.action, currentlyPinned)
        if (action === undefined) throw badRequest('未知的置顶动作', 'bad-request')
        const result = await applyPinAction(id, action)
        return {
          ok: true,
          action,
          pinned: result.pinned,
          workspace: resolved.path,
          workspaceId: id,
          pinnedWorkspaces: result.list,
          workspaces: workspaceSummaries(),
        }
      }),
    )
    disposers.push(
      route(inner, '/menu/pinned', async () => {
        await ensureMigration().catch(() => {})
        await enforcePinOrder('pinned query', { adopt: true })
        return { ok: true, pinned: pinnedIds(), workspaces: workspaceSummaries() }
      }),
    )
    disposers.push(
      route(inner, '/menu/archive', async (req) => {
        const body = await readBody(req)
        if (body === null) throw badRequest('invalid JSON body')
        await ensureMigration().catch(() => {})
        const registry = workspaceRegistryOf()
        if (registry === null || registry === undefined || typeof registry.archiveSession !== 'function') {
          throw Object.assign(new Error('工作区注册表不可用'), { status: 409, error: 'registry-unavailable' })
        }
        const resolved = resolveMenuWorkspace(body)
        if (resolved?.entity === undefined) throw badRequest('该工作区不在注册表中', 'workspace-unknown')
        const archivedSet = new Set((registry.archivedSessionIds ?? []).map(String))
        const sessionIds = [...resolved.entity.sessionIds].map(String)
        let archived = 0
        const stopped = []
        const skipped = []
        for (const sessionId of sessionIds) {
          if (archivedSet.has(sessionId)) continue
          try {
            await registry.archiveSession(sessionId)
            archived += 1
            continue
          } catch (error) {
            const name = error?.name
            const active = name === 'WorkspaceActiveSessionError' || name === 'WorkspaceActiveSessionsError'
            if (!active) {
              skipped.push({ sessionId, message: messageOf(error) })
              continue
            }
            try {
              await registry.archiveSession(sessionId, { stopActivity: true })
              archived += 1
              stopped.push(sessionId)
            } catch (retryError) {
              skipped.push({ sessionId, message: messageOf(retryError) })
            }
          }
        }
        return { ok: true, workspace: resolved.path, archived, stopped, skipped, total: sessionIds.length }
      }),
    )
    disposers.push(
      route(inner, '/health', async () => ({
        ok: true,
        platform: process.platform,
        configPath: configFile,
        home: homeOf(ctx),
        version: CONFIG_VERSION,
        workspaces: Object.keys(config.workspaces).length,
        pinnedWorkspaces: pinnedIds().length,
        migrated: migrationDone,
      })),
    )
    ctx.effect(
      () => () => {
        for (const dispose of disposers) {
          try {
            dispose()
          } catch {
            /* 幂等卸载 */
          }
        }
      },
      'multi-workspace: routes cleanup',
    )
  })

  ctx.inject(['workspaceRegistry'], () => {
    void ensureMigration()
  })

  // 置顶是持久的：启动时、工作区列表变化时（尤其新建工作区）重新压到最上面。
  try {
    ctx.on('domain/changed', (change) => {
      if (change === null || typeof change !== 'object') return
      if (change.domain !== 'workspace') return
      if (change.table !== 'workspaces') return
      schedulePinOrder('workspace change')
    })
  } catch {
    /* 旧宿主没有该事件；下面的轮询仍会兜底 */
  }
  schedulePinOrder('startup')
  const pinInterval = setInterval(() => {
    if (pinnedIds().length > 0) void enforcePinOrder('interval', { adopt: true })
  }, 15000)
  try {
    pinInterval.unref?.()
  } catch {
    /* ignore */
  }
  ctx.effect(
    () => () => {
      clearInterval(pinInterval)
      if (pinTimer !== null) {
        clearTimeout(pinTimer)
        pinTimer = null
      }
    },
    'multi-workspace: pinned order watcher',
  )

  log.info(`multi-workspace: ready (home=${homeOf(ctx)}, config=${configFile}, platform=${process.platform})`)
}

/* ------------------------------------------------------------------ test -- */

/** Pure helpers exposed for unit tests (no service access). */
export const __test = { canonical, samePath, isDirectory }
