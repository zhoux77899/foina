import type { ModelFailure, ModelProtocol, RunStatus } from "../../../../packages/runtime/src/conversation";
import type { AppLanguage } from "../shared/desktop";

export interface ConversationMessages {
  prompt: string;
  send: string;
  stop: string;
  you: string;
  model: string;
  models: string;
  chooseModel: string;
  configureModels: string;
  runBusy: string;
  runStatus: Record<RunStatus, string>;
  modelFailures: Record<ModelFailure, string>;
  submitFailed: string;
  stopFailed: string;
  observationLost: string;
  legacyRuntime: string;
  exportJsonl: string;
  exportSaved: string;
  exportFailed: string;
  signIn: string;
  signOut: string;
  signInAgain: string;
  waitingForSignIn: string;
  signedIn: string;
  signedOut: string;
  revocationUnconfirmed: string;
  signInCanceled: string;
  cancel: string;
  addProvider: string;
  editProvider: string;
  removeProvider: string;
  confirmRemove: string;
  saveProvider: string;
  providerName: string;
  providerUrl: string;
  protocol: string;
  protocols: Record<ModelProtocol, string>;
  authentication: string;
  apiKey: string;
  replaceApiKey: string;
  noKey: string;
  keyConfigured: string;
  keyMissing: string;
  modelId: string;
  addModel: string;
  removeModel: (name: string) => string;
  discoverModels: string;
  saveAndDiscoverModels: string;
  catalogEmpty: string;
  testConnection: string;
  modelConnection: string;
  testingConnection: string;
  testUsesQuota: string;
  testSucceeded: string;
  settingsUnavailable: string;
  chatGptAccounts: string;
  customProviders: string;
  loadingModelSettings: string;
  discoveredModels: string;
}

const protocols: Record<ModelProtocol, string> = {
  "openai-completions": "OpenAI Chat Completions",
  "openai-responses": "OpenAI Responses",
  "anthropic-messages": "Anthropic Messages",
  "google-generative-ai": "Google Gemini",
};

export const conversationCatalog: Record<AppLanguage, ConversationMessages> = {
  en: {
    prompt: "Message Foina", send: "Send", stop: "Stop", you: "You",
    model: "Model", models: "Models", chooseModel: "Choose a model", configureModels: "Model settings",
    runBusy: "Another request is already running in this session.",
    runStatus: {
      running: "Generating a reply…", completed: "Reply complete",
      failed: "Run failed", canceled: "Run canceled", interrupted: "Run interrupted",
    },
    modelFailures: {
      "model-required": "Choose a model before sending.",
      "model-unavailable": "This model is unavailable. Check the model ID or choose another model.",
      "missing-credentials": "Add an API key in model settings and try again.",
      "invalid-credentials": "The provider rejected the credentials. Update them and try again.",
      "provider-unavailable": "The provider could not respond. Check the connection and try again.",
      "rate-limited": "The provider reached a limit. Check your usage or try again later.",
      "invalid-configuration": "Check the provider address and model settings.",
      storage: "Foina could not save the change. Try again.",
      "sign-in-required": "Sign in to this ChatGPT account again, then retry.",
      "authorization-declined": "ChatGPT plan access was declined. Sign in again to grant access.",
      "authorization-expired": "The sign-in attempt expired. Start again.",
    },
    submitFailed: "Foina could not send the message. Try again.",
    stopFailed: "Foina could not stop the run. Try again.",
    observationLost: "Reconnecting to the conversation…",
    legacyRuntime: "An earlier Foina Runtime is still running. Stop it, then try again.",
    exportJsonl: "Export JSONL", exportSaved: "Conversation exported.", exportFailed: "Could not export the conversation.",
    signIn: "Sign in with ChatGPT", signOut: "Sign out", signInAgain: "Sign in again",
    waitingForSignIn: "Complete sign-in in your browser.", signedIn: "ChatGPT account connected.",
    signedOut: "Signed out of ChatGPT.", revocationUnconfirmed: "Signed out on this device. Disconnect Foina in ChatGPT settings to end remote access.",
    signInCanceled: "Sign-in canceled.", cancel: "Cancel",
    addProvider: "Add provider", editProvider: "Edit", removeProvider: "Remove", confirmRemove: "Remove provider", saveProvider: "Save provider",
    providerName: "Provider name", providerUrl: "API base URL", protocol: "Protocol", protocols,
    authentication: "Authentication", apiKey: "API key", replaceApiKey: "New API key", noKey: "No API key",
    keyConfigured: "API key configured", keyMissing: "API key missing",
    modelId: "Model ID", addModel: "Add model", removeModel: (name) => `Remove ${name}`,
    discoverModels: "Fetch model list", saveAndDiscoverModels: "Save and fetch model list",
    catalogEmpty: "No additional models found. You can enter a model ID.",
    modelConnection: "Connection", testConnection: "Check connection", testingConnection: "Checking model…",
    testUsesQuota: "Sends a short test request that may use quota.", testSucceeded: "The model replied successfully.",
    settingsUnavailable: "Could not load model settings.",
    chatGptAccounts: "ChatGPT", customProviders: "Custom providers",
    loadingModelSettings: "Loading model settings…", discoveredModels: "Available models",
  },
  "zh-Hans": {
    prompt: "给 Foina 发消息", send: "发送", stop: "停止", you: "你",
    model: "模型", models: "模型", chooseModel: "选择模型", configureModels: "模型设置",
    runBusy: "这个会话已经有一个请求在运行。",
    runStatus: {
      running: "正在生成回复…", completed: "回复已完成",
      failed: "运行失败", canceled: "运行已取消", interrupted: "运行已中断",
    },
    modelFailures: {
      "model-required": "发送前请选择模型。",
      "model-unavailable": "此模型不可用。请检查模型 ID 或换一个模型。",
      "missing-credentials": "请在模型设置中添加 API 密钥，然后重试。",
      "invalid-credentials": "供应商拒绝了凭据。请更新凭据，然后重试。",
      "provider-unavailable": "供应商未能响应。请检查连接后重试。",
      "rate-limited": "已达到供应商限制。请检查用量或稍后重试。",
      "invalid-configuration": "请检查供应商地址和模型设置。",
      storage: "Foina 无法保存更改。请重试。",
      "sign-in-required": "请重新登录这个 ChatGPT 账号，然后重试。",
      "authorization-declined": "尚未授权使用 ChatGPT 套餐额度。请重新登录并授权。",
      "authorization-expired": "登录已超时。请重新开始。",
    },
    submitFailed: "Foina 无法发送消息。请重试。",
    stopFailed: "Foina 无法停止运行。请重试。",
    observationLost: "正在重新连接会话…",
    legacyRuntime: "旧版 Foina Runtime 仍在运行。请停止旧进程，然后重试。",
    exportJsonl: "导出 JSONL", exportSaved: "已导出会话。", exportFailed: "无法导出会话。",
    signIn: "使用 ChatGPT 登录", signOut: "退出登录", signInAgain: "重新登录",
    waitingForSignIn: "请在浏览器中完成登录。", signedIn: "已连接 ChatGPT 账号。",
    signedOut: "已退出 ChatGPT。", revocationUnconfirmed: "已在此设备退出。请在 ChatGPT 设置中断开 Foina，以结束远程访问。",
    signInCanceled: "已取消登录。", cancel: "取消",
    addProvider: "添加供应商", editProvider: "编辑", removeProvider: "移除", confirmRemove: "移除供应商", saveProvider: "保存供应商",
    providerName: "供应商名称", providerUrl: "API 基础地址", protocol: "协议", protocols,
    authentication: "认证方式", apiKey: "API 密钥", replaceApiKey: "新 API 密钥", noKey: "无需 API 密钥",
    keyConfigured: "已配置 API 密钥", keyMissing: "缺少 API 密钥",
    modelId: "模型 ID", addModel: "添加模型", removeModel: (name) => `移除 ${name}`,
    discoverModels: "拉取模型列表", saveAndDiscoverModels: "保存并拉取模型列表",
    catalogEmpty: "没有找到其他模型。你可以手填模型 ID。",
    modelConnection: "连接", testConnection: "检查连接", testingConnection: "正在检查模型…",
    testUsesQuota: "会发送一条短测试请求，可能消耗额度。", testSucceeded: "模型已成功回复。",
    settingsUnavailable: "无法加载模型设置。",
    chatGptAccounts: "ChatGPT", customProviders: "自定义供应商",
    loadingModelSettings: "正在加载模型设置…", discoveredModels: "可用模型",
  },
};
