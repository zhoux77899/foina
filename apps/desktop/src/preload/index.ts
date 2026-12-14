import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { desktopChannel, type DesktopBridge, type DesktopConversationEvent } from '../shared/desktop'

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
  submitPrompt: (input) => ipcRenderer.invoke(desktopChannel.submitPrompt, input),
  startObservation: (workspaceId, sessionId, observationId) =>
    ipcRenderer.invoke(desktopChannel.startObservation, workspaceId, sessionId, observationId),
  stopObservation: (observationId) => ipcRenderer.invoke(desktopChannel.stopObservation, observationId),
  onConversation: (listener) => {
    const receive = (_event: IpcRendererEvent, message: DesktopConversationEvent) => listener(message)
    ipcRenderer.on(desktopChannel.conversation, receive)
    return () => ipcRenderer.removeListener(desktopChannel.conversation, receive)
  },
  cancelRun: (workspaceId, sessionId, runId) =>
    ipcRenderer.invoke(desktopChannel.cancelRun, workspaceId, sessionId, runId),
  answerAgentApproval: (workspaceId, sessionId, activityId, decision) =>
    ipcRenderer.invoke(desktopChannel.answerAgentApproval, workspaceId, sessionId, activityId, decision),
  answerAgentQuestion: (workspaceId, sessionId, activityId, answers) =>
    ipcRenderer.invoke(desktopChannel.answerAgentQuestion, workspaceId, sessionId, activityId, answers),
  agentOutput: (workspaceId, sessionId, activityId) =>
    ipcRenderer.invoke(desktopChannel.agentOutput, workspaceId, sessionId, activityId),
  agentSkills: (workspaceId) => ipcRenderer.invoke(desktopChannel.agentSkills, workspaceId),
  setSessionModel: (workspaceId, sessionId, model) =>
    ipcRenderer.invoke(desktopChannel.setSessionModel, workspaceId, sessionId, model),
  modelCommand: (command) => ipcRenderer.invoke(desktopChannel.modelCommand, command),
  exportConversation: (workspaceId, sessionId) =>
    ipcRenderer.invoke(desktopChannel.exportConversation, workspaceId, sessionId),
  setLanguagePreference: (preference) =>
    ipcRenderer.invoke(desktopChannel.setLanguagePreference, preference),
  setThemePreference: (preference) =>
    ipcRenderer.invoke(desktopChannel.setThemePreference, preference),
}

contextBridge.exposeInMainWorld('foina', bridge)
