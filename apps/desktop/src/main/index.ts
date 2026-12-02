import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeTheme,
  type IpcMainInvokeEvent,
} from 'electron'
import {
  desktopChannel,
  desktopTitleBarHeight,
  isLanguagePreference,
  isThemePreference,
  resolveSystemLanguage,
  type WorkspaceOpenResult,
} from '../shared/desktop'
import { createWorkspaceController } from './workspaces'

const isWindows = process.platform === 'win32'
const isMac = process.platform === 'darwin'
const appIcon = join(__dirname, '../../resources', isWindows ? 'foina-app.ico' : 'foina-app.png')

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
        ? await controller.openPickedWorkspace(path)
        : { status: 'failed', reason: 'unknown' }
    } catch {
      return { status: 'failed', reason: 'unknown' }
    } finally {
      pickerOpen = false
    }
  })
  ipcMain.handle(desktopChannel.openWorkspace, (event, id: unknown) => {
    requireAppWindow(event)
    if (typeof id !== 'string') return { status: 'failed', reason: 'unknown-workspace' }
    return controller.openWorkspace(id)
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
