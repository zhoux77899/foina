import type { AppLanguage, PreferencesFailure, WorkspaceOpenFailure } from "../shared/desktop";
import { agentCatalog, type AgentMessages } from "./agent-messages";
import { conversationCatalog, type ConversationMessages } from "./conversation-messages";

export interface Messages extends ConversationMessages {
  agent: AgentMessages;
  brand: string;
  projects: string;
  add: string;
  settings: string;
  settingsGeneral: string;
  settingsModelProviders: string;
  workspace: string;
  chat: string;
  editor: string;
  projectChats: (name: string) => string;
  newChat: string;
  loadingChats: string;
  chatListError: string;
  openingChat: string;
  chatOpenError: string;
  language: string;
  theme: string;
  lightTheme: string;
  darkTheme: string;
  followSystem: string;
  english: string;
  simplifiedChinese: string;
  back: string;
  notifications: string;
  dismissNotification: string;
  folderError: string;
  folderFailures: Record<WorkspaceOpenFailure, string>;
  retry: string;
  storageFailures: Record<PreferencesFailure, string>;
  startupError: string;
}

export const catalogs: Record<AppLanguage, Messages> = {
  en: {
    ...conversationCatalog.en,
    agent: agentCatalog.en,
    brand: "Foina",
    projects: "Projects",
    add: "Add project",
    settings: "Settings",
    settingsGeneral: "General",
    settingsModelProviders: "Model Providers",
    workspace: "Workspace",
    chat: "Chat",
    editor: "Editor",
    projectChats: (name) => `Chats in ${name}`,
    newChat: "New chat",
    loadingChats: "Loading chats…",
    chatListError: "Could not load chats.",
    openingChat: "Opening chat…",
    chatOpenError: "Could not open the chat.",
    language: "Language",
    theme: "Theme",
    lightTheme: "Light",
    darkTheme: "Dark",
    followSystem: "Follow system",
    english: "English",
    simplifiedChinese: "简体中文",
    back: "Back to app",
    notifications: "Notifications",
    dismissNotification: "Dismiss notification",
    folderError: "Cannot open folder",
    folderFailures: {
      missing: "The folder may have been moved or deleted.",
      unavailable: "The folder is inaccessible. Check its permissions or choose another folder.",
      "not-directory": "The selected path is not a folder.",
      "unknown-workspace": "This project is no longer available. Choose its folder again.",
      unknown: "Choose another folder or try again.",
    },
    retry: "Try again",
    storageFailures: {
      read: "Could not load saved preferences. Changes apply until Foina closes.",
      write: "Could not save desktop preferences. Try again.",
    },
    startupError: "Foina couldn’t load your desktop preferences.",
  },
  "zh-Hans": {
    ...conversationCatalog["zh-Hans"],
    agent: agentCatalog["zh-Hans"],
    brand: "Foina",
    projects: "项目",
    add: "添加项目",
    settings: "设置",
    settingsGeneral: "常规",
    settingsModelProviders: "模型供应商",
    workspace: "工作区",
    chat: "聊天",
    editor: "编辑器",
    projectChats: (name) => `${name}的聊天`,
    newChat: "新建聊天",
    loadingChats: "正在加载聊天…",
    chatListError: "无法加载聊天。",
    openingChat: "正在打开聊天…",
    chatOpenError: "无法打开该聊天。",
    language: "语言",
    theme: "主题",
    lightTheme: "浅色",
    darkTheme: "深色",
    followSystem: "跟随系统",
    english: "English",
    simplifiedChinese: "简体中文",
    back: "返回应用",
    notifications: "通知",
    dismissNotification: "关闭通知",
    folderError: "无法打开文件夹",
    folderFailures: {
      missing: "文件夹可能已被移动或删除。",
      unavailable: "无法访问此文件夹。请检查权限或选择其他文件夹。",
      "not-directory": "所选路径不是文件夹。",
      "unknown-workspace": "此项目已不可用。请重新选择它的文件夹。",
      unknown: "请选择其他文件夹，或重试。",
    },
    retry: "重试",
    storageFailures: {
      read: "无法加载已保存的偏好设置。更改仅在 Foina 关闭前有效。",
      write: "无法保存桌面偏好设置，请重试。",
    },
    startupError: "Foina 无法加载桌面偏好设置。",
  },
};
