import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  shell,
  type IpcMainInvokeEvent,
} from 'electron'
import { createRuntimeClient, type Session } from '../../../../packages/runtime/src/client'
import { isAgentAnswers } from '../../../../packages/runtime/src/agent-questions'
import type { ModelCommand, ModelRef } from '../../../../packages/runtime/src/conversation'
import { isApprovalDecision, parseModelCommand, RuntimeError, validText } from '../../../../packages/runtime/src/protocol'
import {
  desktopChannel,
  desktopTitleBarHeight,
  isLanguagePreference,
  isThemePreference,
  resolveSystemLanguage,
  type SessionSummary,
  type WorkspaceOpenResult,
  type DesktopBridge,
  type DesktopConversationEvent,
} from '../shared/desktop'
import { createWorkspaceController } from './workspaces'
import { writeConversationExport } from './session-export'

const isWindows = process.platform === 'win32'
const isMac = process.platform === 'darwin'
const appIcon = join(__dirname, '../../resources', isWindows ? 'foina-app.ico' : 'foina-app.png')

function sessionSummary({ id, title, createdAt }: Session): SessionSummary {
  return { id, title, createdAt }
}

function frameColors() {
  return nativeTheme.shouldUseDarkColors
    ? { color: '#222222', symbolColor: '#f0f1e9' }
    : { color: '#ebebeb', symbolColor: '#121718' }
}

function rendererURL(): string {
  const developmentURL = process.env.ELECTRON_RENDERER_URL
  if (!app.isPackaged && developmentURL) {
    const url = new URL(developmentURL)
    const protocols = ['http:', 'https:']
    const loopbackHosts = ['localhost', '127.0.0.1', '[::1]']
    if (protocols.includes(url.protocol) && loopbackHosts.includes(url.hostname)) {
      return url.href
    }
  }

  return pathToFileURL(join(__dirname, '../renderer/index.html')).href
}

async function start(): Promise<void> {
  let mainWindow: BrowserWindow | undefined
  let pickerOpen = false
  const observations = new Map<string, AbortController>()

  app.on('window-all-closed', () => {
    if (!isMac) app.quit()
  })
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore()
    mainWindow?.focus()
  })

  await app.whenReady()
  if (isMac) app.dock?.setIcon(appIcon)

  const url = rendererURL()
  const controller = await createWorkspaceController(
    join(app.getPath('userData'), 'preferences.json'),
    () => resolveSystemLanguage(app.getPreferredSystemLanguages()),
  )
  const runtime = createRuntimeClient({
    directory: process.env.FOINA_RUNTIME_DIRECTORY,
    launch: {
      executable: process.execPath,
      entry: join(__dirname, 'runtime.js'),
      env: { ELECTRON_RUN_AS_NODE: '1' },
    },
  })
  nativeTheme.themeSource = controller.getState().themePreference

  function requireAppWindow(event: IpcMainInvokeEvent): BrowserWindow {
    if (
      mainWindow &&
      event.sender === mainWindow.webContents &&
      event.senderFrame === mainWindow.webContents.mainFrame &&
      event.senderFrame.url === url
    ) {
      return mainWindow
    }
    throw new Error('UNTRUSTED_DESKTOP_SENDER')
  }

  function connectWorkspace(result: WorkspaceOpenResult): WorkspaceOpenResult {
    if (result.status === 'opened') {
      // The workspace stays open on failure. Listing its Sessions surfaces the error and retries.
      void runtime.connect().catch(() => undefined)
    }
    return result
  }

  function requireWorkspacePath(id: unknown): string {
    const workspace = controller.getState().openWorkspaces.find((workspace) => workspace.id === id)
    if (!workspace) throw new Error('WORKSPACE_NOT_OPEN')
    return workspace.path
  }

  async function requireSession(workspaceId: unknown, sessionId: unknown): Promise<Session> {
    const workspacePath = requireWorkspacePath(workspaceId)
    if (typeof sessionId !== 'string') throw new Error('INVALID_SESSION_ID')
    const session = await runtime.openSession(sessionId)
    if (session?.workspacePath !== workspacePath) throw new Error('SESSION_NOT_FOUND_IN_WORKSPACE')
    return session
  }

  ipcMain.handle(desktopChannel.getState, (event) => {
    requireAppWindow(event)
    return controller.getState()
  })
  ipcMain.handle(desktopChannel.pickWorkspace, async (event): Promise<WorkspaceOpenResult> => {
    const window = requireAppWindow(event)
    if (pickerOpen) return { status: 'canceled' }

    pickerOpen = true
    try {
      const defaultPath = controller.getState().activeWorkspace?.path
      const selection = await dialog.showOpenDialog(window, {
        properties: ['openDirectory'],
        ...(defaultPath ? { defaultPath } : {}),
      })
      if (selection.canceled) return { status: 'canceled' }

      const [path] = selection.filePaths
      return path
        ? connectWorkspace(await controller.openPickedWorkspace(path))
        : { status: 'failed', reason: 'unknown' }
    } catch {
      return { status: 'failed', reason: 'unknown' }
    } finally {
      pickerOpen = false
    }
  })
  ipcMain.handle(desktopChannel.openWorkspace, async (event, id: unknown): Promise<WorkspaceOpenResult> => {
    requireAppWindow(event)
    if (typeof id !== 'string') return { status: 'failed', reason: 'unknown-workspace' }
    return connectWorkspace(await controller.openWorkspace(id))
  })
  ipcMain.handle(desktopChannel.listSessions, async (event, workspaceId: unknown) => {
    requireAppWindow(event)
    return (await runtime.listSessions(requireWorkspacePath(workspaceId))).map(sessionSummary)
  })
  ipcMain.handle(desktopChannel.openSession, async (event, workspaceId: unknown, sessionId: unknown) => {
    requireAppWindow(event)
    return sessionSummary(await requireSession(workspaceId, sessionId))
  })
  ipcMain.handle(desktopChannel.copySessionId, async (event, workspaceId: unknown, sessionId: unknown) => {
    requireAppWindow(event)
    const session = await requireSession(workspaceId, sessionId)
    requireAppWindow(event)
    clipboard.writeText(session.id)
  })
  ipcMain.handle(desktopChannel.submitPrompt, async (
    event, input: Parameters<DesktopBridge['submitPrompt']>[0],
  ) => {
    requireAppWindow(event)
    const { workspaceId, sessionId, ...prompt } = input
    const workspacePath = requireWorkspacePath(workspaceId)
    if (sessionId !== undefined) {
      await requireSession(workspaceId, sessionId)
      return runtime.submitPrompt({ ...prompt, sessionId })
    }
    return runtime.submitPrompt({ ...prompt, workspacePath })
  })
  ipcMain.handle(desktopChannel.startObservation, async (
    event, workspaceId: unknown, sessionId: unknown, observationId: unknown,
  ) => {
    const window = requireAppWindow(event)
    if (typeof observationId !== 'string' || !/^[a-f0-9-]{36}$/.test(observationId)
      || observations.has(observationId)) throw new Error('INVALID_OBSERVATION')

    const controller = new AbortController()
    observations.set(observationId, controller)
    const send = (payload: DesktopConversationEvent) => {
      if (!controller.signal.aborted && !window.isDestroyed()) {
        window.webContents.send(desktopChannel.conversation, payload)
      }
    }
    void (async () => {
      try {
        const session = await requireSession(workspaceId, sessionId)
        if (controller.signal.aborted) return
        for await (const update of runtime.observeConversation(session.id, controller.signal)) {
          send({ observationId, update })
        }
        send({ observationId, error: 'unavailable' })
      } catch (error) {
        const code = error instanceof Error && error.message.includes('legacy-runtime-active')
          ? 'legacy-runtime-active' : 'unavailable'
        send({ observationId, error: code })
      } finally {
        observations.delete(observationId)
      }
    })()
  })
  ipcMain.handle(desktopChannel.stopObservation, (event, observationId: unknown) => {
    requireAppWindow(event)
    if (typeof observationId === 'string') observations.get(observationId)?.abort()
  })
  ipcMain.handle(desktopChannel.cancelRun, async (event, workspaceId: unknown, sessionId: unknown, runId: unknown) => {
    requireAppWindow(event)
    const session = await requireSession(workspaceId, sessionId)
    if (typeof runId !== 'string') throw new Error('INVALID_RUN_ID')
    await runtime.cancelRun(session.id, runId)
  })
  ipcMain.handle(desktopChannel.answerAgentApproval, async (
    event, workspaceId: unknown, sessionId: unknown, activityId: unknown, decision: unknown,
  ) => {
    requireAppWindow(event)
    const session = await requireSession(workspaceId, sessionId)
    if (!validText(activityId) || !isApprovalDecision(decision)) throw new Error('INVALID_APPROVAL')
    return runtime.answerAgentApproval(session.id, activityId, decision)
  })
  ipcMain.handle(desktopChannel.answerAgentQuestion, async (
    event, workspaceId: unknown, sessionId: unknown, activityId: unknown, answers: unknown,
  ) => {
    requireAppWindow(event)
    const session = await requireSession(workspaceId, sessionId)
    if (!validText(activityId) || !isAgentAnswers(answers)) throw new Error('INVALID_ANSWERS')
    return runtime.answerAgentQuestion(session.id, activityId, answers)
  })
  ipcMain.handle(desktopChannel.agentOutput, async (event, workspaceId: unknown, sessionId: unknown, activityId: unknown) => {
    requireAppWindow(event)
    const session = await requireSession(workspaceId, sessionId)
    if (!validText(activityId)) throw new Error('INVALID_ACTIVITY_ID')
    return runtime.agentOutput(session.id, activityId)
  })
  ipcMain.handle(desktopChannel.agentSkills, (event, workspaceId: unknown) => {
    requireAppWindow(event)
    return runtime.agentSkills(requireWorkspacePath(workspaceId))
  })
  ipcMain.handle(desktopChannel.setSessionModel, async (
    event, workspaceId: unknown, sessionId: unknown, model: ModelRef,
  ) => {
    requireAppWindow(event)
    const session = await requireSession(workspaceId, sessionId)
    await runtime.setSessionModel(session.id, model)
  })
  ipcMain.handle(desktopChannel.modelCommand, async (event, input: ModelCommand) => {
    requireAppWindow(event)
    const command = parseModelCommand(input)
    if (!command) return { status: 'failed', reason: 'invalid-configuration' }
    const result = await runtime.modelCommand(command).catch((error: unknown) => {
      if (command.action === 'discover-provider-draft' && error instanceof RuntimeError && error.code === 'invalid-request') {
        return { status: 'draft-discovery-unavailable' } as const
      }
      throw error
    })
    if (result.status !== 'sign-in-started') return result

    try {
      const url = new URL(result.authorizationUrl)
      if (url.origin !== 'https://auth.openai.com' || url.pathname !== '/api/accounts/authorize'
        || url.username || url.password) throw new Error('INVALID_AUTHORIZATION_URL')
      await shell.openExternal(url.href)
      return { status: 'sign-in-started', attemptId: result.attemptId }
    } catch {
      await runtime.modelCommand({ action: 'cancel-sign-in', attemptId: result.attemptId }).catch(() => undefined)
      return { status: 'failed', reason: 'provider-unavailable' }
    }
  })
  ipcMain.handle(desktopChannel.exportConversation, async (event, workspaceId: unknown, sessionId: unknown) => {
    const window = requireAppWindow(event)
    try {
      const session = await requireSession(workspaceId, sessionId)
      const selection = await dialog.showSaveDialog(window, {
        defaultPath: `${session.id}.jsonl`,
        filters: [{ name: 'JSON Lines', extensions: ['jsonl'] }],
      })
      if (selection.canceled || !selection.filePath) return 'canceled'
      requireAppWindow(event)
      const snapshot = await runtime.readConversation(session.id)
      await writeConversationExport(selection.filePath, snapshot)
      return 'saved'
    } catch {
      return 'failed'
    }
  })
  ipcMain.handle(desktopChannel.setLanguagePreference, (event, preference: unknown) => {
    requireAppWindow(event)
    if (!isLanguagePreference(preference)) throw new TypeError('INVALID_LANGUAGE_PREFERENCE')
    return controller.setLanguagePreference(preference)
  })
  ipcMain.handle(desktopChannel.setThemePreference, async (event, preference: unknown) => {
    requireAppWindow(event)
    if (!isThemePreference(preference)) throw new TypeError('INVALID_THEME_PREFERENCE')
    const state = await controller.setThemePreference(preference)
    nativeTheme.themeSource = state.themePreference
    return state
  })

  function createWindow(): void {
    const colors = frameColors()
    const window = new BrowserWindow({
      title: app.name,
      width: 1180,
      height: 780,
      minWidth: 640,
      minHeight: 520,
      show: false,
      backgroundColor: colors.color,
      icon: appIcon,
      titleBarStyle: isWindows ? 'hidden' : isMac ? 'hiddenInset' : 'default',
      ...(isWindows ? { titleBarOverlay: { ...colors, height: desktopTitleBarHeight } } : {}),
      ...(isMac ? { trafficLightPosition: { x: 16, y: 8 } } : {}),
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    mainWindow = window

    if (!isMac) window.removeMenu()
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.on('will-redirect', (event) => event.preventDefault())
    window.webContents.session.setPermissionCheckHandler(() => false)
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, respond) => {
      respond(false)
    })
    window.once('ready-to-show', () => window.show())
    window.on('closed', () => {
      for (const observation of observations.values()) observation.abort()
      observations.clear()
      mainWindow = undefined
    })

    void window.loadURL(url).catch((error: unknown) => {
      if (!window.isDestroyed()) exitWithStartupError(error)
    })
  }

  nativeTheme.on('updated', () => {
    if (!mainWindow) return
    const colors = frameColors()
    mainWindow.setBackgroundColor(colors.color)
    if (isWindows) mainWindow.setTitleBarOverlay({ ...colors, height: desktopTitleBarHeight })
  })
  app.on('activate', () => {
    if (!mainWindow) createWindow()
  })

  createWindow()
}

function exitWithStartupError(error: unknown): void {
  console.error('Unable to start Foina Desktop', error)
  app.exit(1)
}

app.setName('Foina')
if (app.requestSingleInstanceLock()) {
  void start().catch(exitWithStartupError)
} else {
  app.quit()
}
