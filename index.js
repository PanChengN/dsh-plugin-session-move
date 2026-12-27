/**
 * Host half: move one conversation (Session) from its current Workspace to
 * another registered Workspace.
 *
 * DSH 0.4 compatibility
 * ---------------------
 * Current DSH stores Workspace membership explicitly (`attachSession` /
 * `detachSession`); it is no longer inferred from the Session header's `cwd`.
 * A Workspace also names its directory through its default Environment, and
 * the Session header and persistence handle are immutable. This fork therefore
 * never moves or rewrites the stored log. It:
 *
 *   1. records the target directory with the official working-directory path
 *      (`workingDirectory.set` for a live Agent; a `workspace-root/change`
 *      event for a stored or agentless Session);
 *   2. moves the Workspace account from the old owner to the target using the
 *      public Workspace methods, with rollback if the transfer fails.
 *
 * The original log remains under its original project directory, which is
 * exactly where persistence still finds it from the immutable header.
 *
 * Endpoints:
 *   POST /api/dsh-session-move   { sessionId, workspaceId, dryRun? }
 *
 * Agent tool: `move_session_to_workspace`.
 */

import { statSync } from 'node:fs'
import { realpath } from 'node:fs/promises'

export const name = 'session-move'
export const inject = ['webServer', 'workspaceRegistry', 'sessionPersistence']

const ROUTE = '/api/dsh-session-move'
const TOOL_NAME = 'move_session_to_workspace'

function isDirectory(path) {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

async function samePath(left, right) {
  if (typeof left !== 'string' || left.length === 0 || typeof right !== 'string' || right.length === 0) return false
  if (left === right) return true
  try {
    return await realpath(left) === await realpath(right)
  } catch {
    return false
  }
}

// ------------------------------------------------------------ workspace lookup

/** The directory a new Session of this Workspace starts in. */
function workspacePath(registry, workspace) {
  const environments = registry.environments
  if (environments === undefined || typeof environments.mainDirectory !== 'function') return undefined
  if (typeof workspace?.defaultEnvironmentId !== 'string') return undefined
  try {
    const path = environments.mainDirectory(workspace.defaultEnvironmentId)
    return typeof path === 'string' && path.length > 0 ? path : undefined
  } catch {
    return undefined
  }
}

/** Resolve a Workspace by id, exact title, or canonical directory path. */
async function resolveWorkspace(registry, reference) {
  if (typeof reference !== 'string' || reference.length === 0) return { error: 'a target workspace is required' }
  const direct = registry.get(reference)
  if (direct !== undefined) return { workspace: direct }
  const byTitle = registry.list().filter((workspace) => workspace.title === reference)
  if (byTitle.length === 1) return { workspace: byTitle[0] }
  if (byTitle.length > 1) {
    return { error: `workspace title '${reference}' is ambiguous; use its id or directory path` }
  }
  if (reference.startsWith('/')) {
    try {
      const byPath = await registry.resolveByPath(reference)
      if (byPath !== undefined) return { workspace: byPath }
    } catch {
      return { error: `no registered workspace directory at '${reference}'` }
    }
  }
  return { error: `no registered workspace matches '${reference}'` }
}

/** Workspaces that currently account this Session. */
function accountingWorkspaces(registry, sessionId) {
  return registry.list().filter((workspace) =>
    Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(sessionId))
}

// ------------------------------------------------------- Session directories

/** The effective local directory after replaying `workspace-root/change` events. */
function effectiveDirectory(events, fallback) {
  let directory = fallback
  for (const event of events) {
    if (event.type === 'workspace-root/change') {
      const cwd = event.data?.cwd
      if (typeof cwd === 'string' && cwd.length > 0) directory = cwd
    }
  }
  return directory
}

async function readStoredEvents(persistence, sessionId) {
  const reader = await persistence.open(sessionId, 'read')
  try {
    return (await reader.read()).events
  } finally {
    await reader.close()
  }
}

/** Record a directory change through a persistence writer. */
async function setHandleDirectory(handle, nextDirectory) {
  const { events } = await handle.read()
  const previous = effectiveDirectory(events, handle.header.cwd)
  if (await samePath(previous, nextDirectory)) return { changed: false, previous }
  const last = events[events.length - 1]
  const seq = last === undefined ? 0 : last.seq + 1
  await handle.append([
    {
      type: 'workspace-root/change',
      seq,
      time: Date.now(),
      data: { cwd: nextDirectory },
    },
  ])
  await handle.flush()
  return { changed: true, previous }
}

// --------------------------------------------------------- membership transfer

/**
 * Move the explicit account to `target`. Every old owner is detached first
 * because current Workspace.attachSession refuses an id another Workspace
 * still accounts. On failure the old accounts are restored.
 */
async function transferMembership(registry, sessionId, target) {
  const currentTarget = registry.get(target.id) ?? target
  const owners = accountingWorkspaces(registry, sessionId)
  const alreadyOwned = owners.some((workspace) => workspace.id === currentTarget.id)
  const detached = []
  try {
    for (const owner of owners) {
      if (owner.id === currentTarget.id) continue
      await owner.detachSession(sessionId)
      detached.push(owner)
    }
    if (!alreadyOwned) await currentTarget.attachSession(sessionId)
  } catch (error) {
    const rollbackErrors = []
    for (const owner of [...detached].reverse()) {
      try {
        await owner.attachSession(sessionId)
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError)
      }
    }
    if (rollbackErrors.length > 0) {
      return { error: new AggregateError([error, ...rollbackErrors], `${String(error)}; restoring the workspace account also failed`) }
    }
    return { error }
  }
  return {
    transfer: {
      alreadyOwned,
      detached,
      async undo() {
        const errors = []
        if (!alreadyOwned) {
          try {
            await currentTarget.detachSession(sessionId)
          } catch (error) {
            errors.push(error)
          }
        }
        for (const owner of [...detached].reverse()) {
          try {
            await owner.attachSession(sessionId)
          } catch (error) {
            errors.push(error)
          }
        }
        if (errors.length > 0) throw new AggregateError(errors, 'restoring the previous workspace membership failed')
      },
    },
  }
}

function liveSessionOf(ctx, sessionId) {
  try {
    const sessions = ctx.get('sessions')
    if (sessions === undefined || typeof sessions.get !== 'function') return undefined
    return sessions.get(sessionId)
  } catch {
    return undefined
  }
}

function liveAgentOf(ctx, sessionId) {
  try {
    const agents = ctx.get('agents')
    if (agents === undefined || typeof agents.get !== 'function') return undefined
    return agents.get(sessionId)
  } catch {
    return undefined
  }
}

// ------------------------------------------------------------------- the move

function ok(extra) {
  return { ok: true, ...extra }
}

function fail(code, message, extra) {
  return { ok: false, code, message, ...extra }
}

/**
 * Move one conversation to another Workspace.
 * @returns a plain result object; failures carry `ok: false` and a stable `code`.
 */
async function moveSession(ctx, request) {
  const registry = ctx.workspaceRegistry
  const persistence = ctx.sessionPersistence
  const sessionId = typeof request.sessionId === 'string' ? request.sessionId.trim() : ''
  if (sessionId.length === 0) return fail('request/missing-session', 'sessionId is required')

  const resolved = await resolveWorkspace(registry, request.workspaceId ?? request.workspaceRef)
  if (resolved.error !== undefined) return fail('workspace/not-found', resolved.error)
  const target = resolved.workspace
  const targetPath = workspacePath(registry, target)
  if (targetPath === undefined) {
    return fail('runtime/incompatible', 'the target workspace has no readable default environment directory')
  }

  const snapshot = await persistence.stat(sessionId)
  if (snapshot === undefined) return fail('session/not-found', `no stored conversation '${sessionId}'`)

  const wd = ctx.get('workingDirectory')
  const liveSession = liveSessionOf(ctx, sessionId)
  const liveAgent = liveAgentOf(ctx, sessionId)
  const isLive = liveSession !== undefined || liveAgent !== undefined

  if (liveAgent !== undefined) {
    let activity
    try {
      activity = await ctx.waterfall('workspace/session-activity', { sessionId }, () => Promise.resolve([]))
    } catch (error) {
      return fail('session/activity-unknown', `could not confirm the conversation is idle: ${String(error)}`, { live: true })
    }
    if (Array.isArray(activity) && activity.length > 0) {
      const kinds = activity.map((entry) => entry?.kind).filter((kind) => typeof kind === 'string')
      return fail(
        'session/active',
        `the conversation is still working${kinds.length > 0 ? ` (${kinds.join(', ')})` : ''}; wait for the current turn to finish`,
        { activity: kinds, live: true },
      )
    }
  }

  if (!isDirectory(targetPath)) {
    return fail('workspace/missing-dir', `the workspace directory ${targetPath} no longer exists`)
  }

  const live = liveSession ?? liveAgent?.session
  let previousDir
  if (live !== undefined) {
    previousDir = wd?.get(live) ?? snapshot.header.cwd
    if (previousDir === undefined && typeof wd?.defaultDirectory === 'string') previousDir = wd.defaultDirectory
  } else {
    try {
      const events = await readStoredEvents(persistence, sessionId)
      previousDir = effectiveDirectory(events, snapshot.header.cwd ?? wd?.defaultDirectory)
    } catch (error) {
      return fail('session/open', `could not read the stored conversation: ${String(error)}`)
    }
  }

  let owners = accountingWorkspaces(registry, sessionId)
  if (owners.some((workspace) => workspace.id === target.id) && await samePath(previousDir, targetPath)) {
    return ok({
      moved: false,
      code: 'session/same-workspace',
      message: 'the conversation already belongs to this workspace and directory',
      sessionId,
      workspaceId: target.id,
      workspacePath: targetPath,
    })
  }

  if (request.dryRun === true) {
    return ok({
      moved: false,
      dryRun: true,
      sessionId,
      live: isLive,
      writerFound: isLive ? liveSession !== undefined : true,
      fromWorkspaceIds: owners.map((workspace) => workspace.id),
      fromPath: previousDir,
      toWorkspaceId: target.id,
      toPath: targetPath,
    })
  }

  let changedDirectory = false
  let directoryMode
  let writer
  let transfer

  try {
    // Keep the write claim while membership is being transferred so the
    // conversation cannot be resumed halfway through the move.
    if (liveAgent !== undefined && typeof wd?.set === 'function' && typeof wd?.get === 'function') {
      directoryMode = 'agent'
      if (!(await samePath(previousDir, targetPath))) {
        await wd.set(liveAgent, targetPath)
        changedDirectory = true
      }
    } else if (live !== undefined) {
      directoryMode = 'session'
      const sessions = ctx.get('sessions')
      if (sessions === undefined || typeof sessions.flush !== 'function' || typeof live.append !== 'function') {
        return fail('runtime/incompatible', 'the live conversation no longer exposes its session store interfaces')
      }
      if (!(await samePath(previousDir, targetPath))) {
        live.append('workspace-root/change', { cwd: targetPath })
        await sessions.flush(live)
        changedDirectory = true
      }
    } else {
      directoryMode = 'stored'
      try {
        writer = await persistence.open(sessionId, 'write')
      } catch (error) {
        return fail('session/writer-unavailable', `the conversation log cannot be opened for update: ${String(error)}`)
      }
      const change = await setHandleDirectory(writer, targetPath)
      previousDir = change.previous
      changedDirectory = change.changed
    }

    const outcome = await transferMembership(registry, sessionId, target)
    if (outcome.error !== undefined) {
      let rollbackWarning
      if (changedDirectory) {
        try {
          if (directoryMode === 'agent') await wd.set(liveAgent, previousDir)
          else if (directoryMode === 'session') {
            live.append('workspace-root/change', { cwd: previousDir })
            await ctx.get('sessions').flush(live)
          } else if (writer !== undefined) await setHandleDirectory(writer, previousDir)
        } catch (error) {
          rollbackWarning = `restoring the previous directory also failed: ${String(error)}`
        }
      }
      return fail('move/workspace-failed', `could not update workspace membership: ${String(outcome.error)}`, {
        ...(rollbackWarning === undefined ? {} : { warning: rollbackWarning }),
      })
    }
    transfer = outcome.transfer
  } catch (error) {
    return fail('move/directory-failed', `could not update the conversation directory: ${String(error)}`)
  } finally {
    if (writer !== undefined) {
      try {
        await writer.close()
      } catch (error) {
        ctx.logger.warn(`session-move: closing the temporary writer failed: ${String(error)}`)
      }
    }
  }

  return ok({
    moved: true,
    sessionId,
    fromWorkspaceIds: transfer.detached.map((workspace) => workspace.id),
    fromPath: previousDir,
    toWorkspaceId: target.id,
    toPath: targetPath,
    directoryChanged: changedDirectory,
    membershipChanged: transfer.detached.length > 0 || !transfer.alreadyOwned,
  })
}

// -------------------------------------------------------------- HTTP endpoint

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function statusFor(result) {
  if (result.ok === true) return 200
  switch (result.code) {
    case 'request/missing-session':
      return 400
    case 'session/not-found':
    case 'session/log-not-found':
    case 'workspace/not-found':
      return 404
    case 'session/active':
    case 'session/writer-unavailable':
    case 'session/same-workspace':
    case 'session/target-exists':
    case 'workspace/missing-dir':
      return 409
    default:
      return 500
  }
}

async function handle(ctx, req, res) {
  const send = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
  }
  if (req.method !== 'POST') return send(405, fail('request/method', 'POST is required'))
  let payload
  try {
    payload = JSON.parse(await readBody(req))
  } catch {
    return send(400, fail('request/json', 'the request body is not valid JSON'))
  }
  const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : ''
  const workspaceId = typeof payload?.workspaceId === 'string' ? payload.workspaceId.trim() : ''
  if (sessionId.length === 0 || workspaceId.length === 0) {
    return send(400, fail('request/missing-session', 'sessionId and workspaceId are required'))
  }
  try {
    const result = await moveSession(ctx, {
      sessionId,
      workspaceId,
      dryRun: payload?.dryRun === true,
    })
    return send(statusFor(result), result)
  } catch (error) {
    ctx.logger.warn(`session-move: unhandled failure: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
    return send(500, fail('move/failed', error instanceof Error ? error.message : String(error)))
  }
}

// ------------------------------------------------------------------- agent tool

function toolDefinition(ctx) {
  return {
    name: TOOL_NAME,
    description:
      'Move one existing conversation (Session) from its current Workspace to another registered Workspace, ' +
      'so it is grouped under that Workspace and continues in that Workspace\'s main directory. A conversation ' +
      'that is open in the current window moves too, but a turn that is still running refuses. Identify the ' +
      'target Workspace by id, exact title, or canonical directory path.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['sessionId', 'workspace'],
      properties: {
        sessionId: {
          type: 'string',
          description: 'The conversation (Session) id to move.',
        },
        workspace: {
          type: 'string',
          description: "Target Workspace id, exact title, or canonical directory path.",
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        required: ['ok'],
        properties: {
          ok: { type: 'boolean', description: 'Whether the move succeeded.' },
          moved: { type: 'boolean', description: 'Whether a change was applied (false for a no-op).' },
          code: { type: 'string', description: 'Stable failure or no-op code.' },
          message: { type: 'string', description: 'Human-readable detail.' },
          sessionId: { type: 'string', description: 'The conversation id.' },
          workspaceId: { type: 'string', description: 'The target Workspace id.' },
          workspacePath: { type: 'string', description: 'The target Workspace directory.' },
          fromPath: { type: 'string', description: 'The previous directory.' },
          warning: { type: 'string', description: 'A non-fatal caveat.' },
        },
      },
      render: (_args, value) => {
        if (value !== null && typeof value === 'object' && value.ok === true) {
          if (value.moved === false) {
            return [{ type: 'text', text: `No move was needed: ${value.message ?? 'the conversation is already in that workspace'}` }]
          }
          return [
            {
              type: 'text',
              text:
                `Moved conversation ${value.sessionId} from ${value.fromPath ?? 'its previous workspace'} ` +
                `to ${value.workspacePath ?? value.workspaceId}.` +
                (typeof value.warning === 'string' ? ` Note: ${value.warning}` : ''),
            },
          ]
        }
        const code = value !== null && typeof value === 'object' ? value.code : undefined
        const message = value !== null && typeof value === 'object' ? value.message : undefined
        return [{ type: 'text', text: `Move failed${code === undefined ? '' : ` (${code})`}: ${message ?? 'unknown error'}` }]
      },
    },
    async execute(args) {
      const result = await moveSession(ctx, { sessionId: args.sessionId, workspaceRef: args.workspace })
      const { ok, moved, code, message, sessionId, workspaceId, workspacePath, fromPath, warning } = result
      const value = { ok }
      if (moved !== undefined) value.moved = moved
      if (code !== undefined) value.code = code
      if (message !== undefined) value.message = message
      if (sessionId !== undefined) value.sessionId = sessionId
      if (workspaceId !== undefined) value.workspaceId = workspaceId
      if (workspacePath !== undefined) value.workspacePath = workspacePath
      if (fromPath !== undefined) value.fromPath = fromPath
      if (warning !== undefined) value.warning = warning
      return value
    },
  }
}

// ----------------------------------------------------------------- entry point

export function apply(ctx) {
  const webServer = ctx.get('webServer')
  if (webServer !== undefined) {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: ROUTE,
          handler: (req, res) => handle(ctx, req, res),
        }),
      'session-move:route',
    )
  }

  ctx.inject(['tools'], (scope) => {
    scope.effect(() => scope.tools.register(toolDefinition(ctx)), 'session-move:tool')
  })
}
