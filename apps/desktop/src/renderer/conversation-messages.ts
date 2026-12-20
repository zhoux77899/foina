import type { ModelFailure, ModelProtocol, RunEndReason, RunStatus } from "../../../../packages/runtime/src/conversation";
import type { AppLanguage } from "../shared/desktop";

export interface ConversationMessages {
  prompt: string;
  send: string;
  stop: string;
  userMessage: string;
  assistantMessage: string;
  model: string;
  models: string;
  chooseModel: string;
  configureModels: string;
  sessionDetails: string;
  sessionId: string;
  requestId: string;
  copySessionId: string;
  sessionIdCopied: string;
  copyFailed: string;
  runNumber: (number: number) => string;
  runBusy: (id: string) => string;
  notSent: string;
  canResend: string;
  runStatus: Record<RunStatus, string>;
  runEndReason: Record<RunEndReason, string>;
  modelFailures: Record<ModelFailure, string>;
  submitFailed: string;
  stopFailed: string;
  observationLost: string;
  legacyRuntime: string;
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
  apiKey: string;
  replaceApiKey: string;
  noKey: string;
  keyConfigured: string;
  keyMissing: string;
  removeSavedKey: string;
  keepSavedKey: string;
  useApiKey: string;
  useWithoutApiKey: string;
  savedKeyRemovalPending: string;
  changedEndpointKey: string;
  modelId: string;
  addModel: string;
  removeModel: (name: string) => string;
  removeEmptyModel: string;
  duplicateModelId: string;
  discoverModels: string;
  discoveringModels: string;
  draftDiscoveryUnavailable: string;
  catalogEmpty: string;
  connectionCheck: string;
  testConnection: string;
  testingConnection: string;
  testUsesQuota: string;
  testSucceeded: string;
  noConnectedModels: string;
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
    prompt: "Message Foina", send: "Send", stop: "Stop",
    userMessage: "Your message", assistantMessage: "Assistant reply",
    model: "Model", models: "Models", chooseModel: "Choose a model", configureModels: "Model settings",
    sessionDetails: "Session details", sessionId: "Session ID", requestId: "Request ID", copySessionId: "Copy session ID",
    sessionIdCopied: "Copied", copyFailed: "Could not copy the session ID.",
    runNumber: (number) => `Run ${number}`,
    runBusy: (id) => `Message not sent. Active Run ${id}.`,
    notSent: "Message not sent.",
    canResend: "Message not sent. You can send it now.",
    runStatus: {
      running: "Generating a reply…", completed: "Completed",
      failed: "Run failed", canceled: "Run canceled", interrupted: "Run interrupted",
    },
    runEndReason: {
      blocked: "Your input is needed to continue.",
      "incomplete-response": "The model did not return a complete reply.",
      "completion-unverified": "Foina could not verify that the task was complete.",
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
    observationLost: "Reconnecting to the chat…",
    legacyRuntime: "An earlier Foina Runtime is still running. Stop it, then try again.",
    signIn: "Sign in with ChatGPT", signOut: "Sign out", signInAgain: "Sign in again",
    waitingForSignIn: "Complete sign-in in your browser.", signedIn: "ChatGPT account connected.",
    signedOut: "Signed out of ChatGPT.", revocationUnconfirmed: "Signed out on this device. Disconnect Foina in ChatGPT settings to end remote access.",
    signInCanceled: "Sign-in canceled.", cancel: "Cancel",
    addProvider: "Add provider", editProvider: "Edit", removeProvider: "Remove", confirmRemove: "Remove provider", saveProvider: "Save",
    providerName: "Provider name", providerUrl: "API base URL", protocol: "Protocol", protocols,
    apiKey: "API key", replaceApiKey: "New API key", noKey: "No API key",
    keyConfigured: "API key configured", keyMissing: "API key missing",
    removeSavedKey: "Remove saved key", keepSavedKey: "Keep saved key",
    useApiKey: "Use an API key", useWithoutApiKey: "Connect without a key",
    savedKeyRemovalPending: "The saved key will be removed when you save.",
    changedEndpointKey: "Enter a new key for this endpoint or remove the saved key.",
    modelId: "Model ID", addModel: "Add model", removeModel: (name) => `Remove ${name}`,
    removeEmptyModel: "Remove model field", duplicateModelId: "Use a different ID for each model.",
    discoverModels: "Fetch model list", discoveringModels: "Fetching models…",
    draftDiscoveryUnavailable: "Restart the Foina Runtime to preview models. You can still add model IDs manually.",
    catalogEmpty: "No additional models found. You can enter a model ID.",
    connectionCheck: "Connection check", testConnection: "Check connection", testingConnection: "Checking model…",
    testUsesQuota: "Sends a short test request that may use quota.", testSucceeded: "The model replied successfully.",
    noConnectedModels: "No models available for this account.",
    settingsUnavailable: "Could not load model settings.",
    chatGptAccounts: "ChatGPT", customProviders: "Custom providers",
    loadingModelSettings: "Loading model settings…", discoveredModels: "Available models",
  },
  "zh-Hans": {
    prompt: "给 Foina 发消息", send: "发送", stop: "停止",
    userMessage: "你的消息", assistantMessage: "助手回复",
    model: "模型", models: "模型", chooseModel: "选择模型", configureModels: "模型设置",
    sessionDetails: "会话详情", sessionId: "会话 ID", requestId: "请求 ID", copySessionId: "复制会话 ID",
    sessionIdCopied: "已复制", copyFailed: "无法复制会话 ID。",
    runNumber: (number) => `第 ${number} 次运行`,
    runBusy: (id) => `消息未发送。当前运行中的任务为 ${id}。`,
    notSent: "消息未发送。",
    canResend: "消息未发送。现在可以重新发送。",
    runStatus: {
      running: "正在生成回复…", completed: "已完成",
      failed: "运行失败", canceled: "运行已取消", interrupted: "运行已中断",
    },
    runEndReason: {
      blocked: "需要你的输入才能继续。",
      "incomplete-response": "模型未能返回完整回复。",
      "completion-unverified": "Foina 无法确认任务是否完成。",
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
    observationLost: "正在重新连接聊天…",
    legacyRuntime: "旧版 Foina Runtime 仍在运行。请停止旧进程，然后重试。",
    signIn: "使用 ChatGPT 登录", signOut: "退出登录", signInAgain: "重新登录",
    waitingForSignIn: "请在浏览器中完成登录。", signedIn: "已连接 ChatGPT 账号。",
    signedOut: "已退出 ChatGPT。", revocationUnconfirmed: "已在此设备退出。请在 ChatGPT 设置中断开 Foina，以结束远程访问。",
    signInCanceled: "已取消登录。", cancel: "取消",
    addProvider: "添加供应商", editProvider: "编辑", removeProvider: "移除", confirmRemove: "移除供应商", saveProvider: "保存",
    providerName: "供应商名称", providerUrl: "API 基础地址", protocol: "协议", protocols,
    apiKey: "API 密钥", replaceApiKey: "新 API 密钥", noKey: "无需 API 密钥",
    keyConfigured: "已配置 API 密钥", keyMissing: "缺少 API 密钥",
    removeSavedKey: "移除已保存的密钥", keepSavedKey: "保留已保存的密钥",
    useApiKey: "使用 API 密钥", useWithoutApiKey: "无需密钥即可连接",
    savedKeyRemovalPending: "保存后将移除当前密钥。",
    changedEndpointKey: "请输入适用于此端点的新密钥，或移除已保存的密钥。",
    modelId: "模型 ID", addModel: "添加模型", removeModel: (name) => `移除 ${name}`,
    removeEmptyModel: "移除模型输入框", duplicateModelId: "请为每个模型使用不同的 ID。",
    discoverModels: "拉取模型列表", discoveringModels: "正在拉取模型…",
    draftDiscoveryUnavailable: "重启 Foina Runtime 后即可预览模型。你仍可手动添加模型 ID。",
    catalogEmpty: "没有找到其他模型。你可以手填模型 ID。",
    connectionCheck: "连接检查", testConnection: "检查连接", testingConnection: "正在检查模型…",
    testUsesQuota: "会发送一条短测试请求，可能消耗额度。", testSucceeded: "模型已成功回复。",
    noConnectedModels: "此账号暂无可用模型。",
    settingsUnavailable: "无法加载模型设置。",
    chatGptAccounts: "ChatGPT", customProviders: "自定义供应商",
    loadingModelSettings: "正在加载模型设置…", discoveredModels: "可用模型",
  },
};
