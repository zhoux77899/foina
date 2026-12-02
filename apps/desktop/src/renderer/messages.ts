import type { AppLanguage, PreferencesFailure, WorkspaceOpenFailure } from "../shared/desktop";

export interface Messages {
  brand: string;
  projects: string;
  add: string;
  settings: string;
  workspace: string;
  chat: string;
  editor: string;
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
    brand: "Foina",
    projects: "Projects",
    add: "Add project",
    settings: "Settings",
    workspace: "Workspace",
    chat: "Chat",
    editor: "Editor",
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
    brand: "Foina",
    projects: "项目",
    add: "添加项目",
    settings: "设置",
    workspace: "工作区",
    chat: "对话",
    editor: "编辑器",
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
