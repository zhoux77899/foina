import { contextBridge, ipcRenderer } from 'electron'
import { desktopChannel, type DesktopBridge } from '../shared/desktop'

const bridge: DesktopBridge = {
  platform: process.platform === 'win32' || process.platform === 'darwin' ? process.platform : 'other',
  getState: () => ipcRenderer.invoke(desktopChannel.getState),
  pickWorkspace: () => ipcRenderer.invoke(desktopChannel.pickWorkspace),
  openWorkspace: (id) => ipcRenderer.invoke(desktopChannel.openWorkspace, id),
  listSessions: (workspaceId) => ipcRenderer.invoke(desktopChannel.listSessions, workspaceId),
  openSession: (workspaceId, sessionId) =>
    ipcRenderer.invoke(desktopChannel.openSession, workspaceId, sessionId),
  copySessionId: (workspaceId, sessionId) =>
    ipcRenderer.invoke(desktopChannel.copySessionId, workspaceId, sessionId),
  setLanguagePreference: (preference) =>
    ipcRenderer.invoke(desktopChannel.setLanguagePreference, preference),
  setThemePreference: (preference) =>
    ipcRenderer.invoke(desktopChannel.setThemePreference, preference),
}

contextBridge.exposeInMainWorld('foina', bridge)
