import type { AgentToolActivity, AgentToolFailure } from "../../../../packages/runtime/src/agent";
import type { AppLanguage } from "../shared/desktop";

export interface AgentMessages {
  actions: Record<AgentToolActivity["tool"]["action"], string>;
  createFile: string;
  replaceText: string;
  diffText: (diff: string) => string;
  pathPattern: string;
  literal: string;
  regex: string;
  caseInsensitive: string;
  includesIgnored: string;
  respectsIgnore: string;
  legacySearch: string;
  toolStatus: Record<AgentToolActivity["status"], string>;
  thinkingStatus: Record<"running" | "completed" | "interrupted", string>;
  failures: Record<AgentToolFailure, string>;
  waitingForApproval: string;
  waitingForAnswer: string;
  questions: string;
  answered: string;
  skipped: string;
  skip: string;
  undoSkip: string;
  recommended: string;
  chooseMultiple: string;
  writeIn: string;
  answer: string;
  answerTooLong: string;
  submitAnswers: string;
  answerFailed: string;
  requestHandled: string;
  requestId: string;
  readOnly: string;
  workspace: string;
  workingDirectory: string;
  externalPath: string;
  caseSensitive: string;
  lineRange: (start: number | undefined, end: number | undefined) => string;
  commandShell: (shell: string) => string;
  exitCode: (code: number) => string;
  approve: string;
  approved: string;
  automatic: string;
  deny: string;
  approvalFailed: string;
  changes: string;
  output: string;
  outputLoading: string;
  outputFailed: string;
  outputEmpty: string;
  outputTruncated: string;
  skills: string;
  skillsLoading: string;
  skillsUnavailable: string;
  noSkills: string;
  projectSkills: string;
  personalSkills: string;
  retry: string;
}

export const agentCatalog: Record<AppLanguage, AgentMessages> = {
  en: {
    actions: { read_file: "Read file", list_directory: "List directory", glob_files: "Find files", search_files: "Search files",
      edit_file: "Edit file", run_command: "Run command", use_skill: "Use skill", invalid: "Tool request" },
    createFile: "Create file",
    replaceText: "Replace text",
    diffText: (diff) => diff,
    pathPattern: "File pattern", literal: "Literal text", regex: "Regular expression", caseInsensitive: "Case insensitive",
    includesIgnored: "Includes ignored files", respectsIgnore: "Respects .gitignore", legacySearch: "Includes ignored files · 64 KiB per file",
    toolStatus: {
      pending: "Approval required", running: "In progress", succeeded: "Completed", failed: "Failed",
      denied: "Denied", expired: "Expired", interrupted: "Interrupted",
    },
    thinkingStatus: { running: "Thinking…", completed: "Thought summary", interrupted: "Thinking interrupted" },
    failures: {
      "unknown-tool": "This tool is unavailable.", "invalid-arguments": "The tool received invalid inputs.",
      "invalid-target": "This target is unavailable to the tool.", "not-found": "The target does not exist.",
      "access-denied": "The operating system denied access.", "read-failed": "The target could not be read.",
      "write-failed": "The file could not be saved.", "command-failed": "The command did not succeed.",
      "file-too-large": "The file exceeds the read limit.", "invalid-text": "The file does not contain valid UTF-8 text.",
      "target-changed": "The target changed after the request was made.", "timed-out": "The operation timed out.",
      "unknown-skill": "The skill is unavailable.",
      "no-match": "The original text was not found.", "ambiguous-match": "The original text matches more than once.",
    },
    waitingForAnswer: "Waiting for your answers…", questions: "Questions", answered: "Answered",
    skipped: "Skipped", skip: "Skip", undoSkip: "Undo skip", recommended: "Recommended", chooseMultiple: "Select all that apply",
    writeIn: "Other answer", answer: "Your answer", answerTooLong: "Shorten your answer to 4,096 UTF-8 bytes or fewer.",
    submitAnswers: "Submit answers", answerFailed: "Could not send your answers. Try again.",
    requestHandled: "This request has already been handled or expired.",
    requestId: "Request ID", readOnly: "Read-only",
    waitingForApproval: "Waiting for your approval…", workspace: "Workspace", workingDirectory: "Working directory",
    externalPath: "Outside the workspace",
    caseSensitive: "Case sensitive",
    lineRange: (start, end) => start === undefined ? `Through line ${end}`
      : end === undefined ? `From line ${start}` : `Lines ${start}–${end}`,
    commandShell: (shell) => `Shell: ${shell}`, exitCode: (code) => `Exit code ${code}`,
    approve: "Approve once", approved: "Approved once", automatic: "Automatic", deny: "Deny",
    approvalFailed: "Could not send your decision. Try again.",
    changes: "Proposed changes", output: "Output", outputLoading: "Loading output…",
    outputFailed: "Could not load the saved output.", outputEmpty: "No text output.", outputTruncated: "Output truncated.",
    skills: "Skills", skillsLoading: "Loading skills…", skillsUnavailable: "Could not load skills.", noSkills: "No skills available.",
    projectSkills: "Project skills", personalSkills: "Personal skills",
    retry: "Try again",
  },
  "zh-Hans": {
    actions: { read_file: "读取文件", list_directory: "列出目录", glob_files: "查找文件", search_files: "搜索文件",
      edit_file: "编辑文件", run_command: "运行命令", use_skill: "使用技能", invalid: "工具请求" },
    createFile: "创建文件",
    replaceText: "替换文本",
    diffText: (diff) => diff.split("\n").map((line) => {
      // Only annotations start with a backslash. Keep every line of source text intact.
      switch (line) {
        case "\\ CRLF line ending": return "\\ CRLF 换行符";
        case "\\ CR line ending": return "\\ CR 换行符";
        case "\\ No newline at end of file": return "\\ 文件末尾没有换行符";
        case "\\ No newline at end of fragment": return "\\ 片段末尾没有换行符";
        default: return line;
      }
    }).join("\n"),
    pathPattern: "文件匹配模式", literal: "字面文本", regex: "正则表达式", caseInsensitive: "不区分大小写",
    includesIgnored: "包含被忽略的文件", respectsIgnore: "遵守 .gitignore", legacySearch: "包含被忽略的文件 · 单文件上限 64 KiB",
    toolStatus: {
      pending: "等待批准", running: "正在执行", succeeded: "已完成", failed: "执行失败",
      denied: "已拒绝", expired: "已过期", interrupted: "已中断",
    },
    thinkingStatus: { running: "正在思考…", completed: "思考摘要", interrupted: "思考已中断" },
    failures: {
      "unknown-tool": "此工具不可用。", "invalid-arguments": "工具收到的参数无效。",
      "invalid-target": "工具无法访问此目标。", "not-found": "目标不存在。",
      "access-denied": "操作系统拒绝了访问。", "read-failed": "无法读取目标。",
      "write-failed": "无法保存文件。", "command-failed": "命令执行失败。",
      "file-too-large": "文件超出了读取上限。", "invalid-text": "文件不是有效的 UTF-8 文本。",
      "target-changed": "目标在发起请求后发生了变化。", "timed-out": "操作超时。", "unknown-skill": "此技能不可用。",
      "no-match": "没有找到原文。", "ambiguous-match": "原文在文件中出现了多次。",
    },
    waitingForAnswer: "正在等待你的回答…", questions: "需要你确认的问题", answered: "已回答",
    skipped: "已跳过", skip: "跳过", undoSkip: "撤销跳过", recommended: "推荐", chooseMultiple: "可多选",
    writeIn: "其他回答", answer: "你的回答", answerTooLong: "请将回答缩短至 4,096 个 UTF-8 字节以内。",
    submitAnswers: "提交回答", answerFailed: "无法提交回答，请重试。",
    requestHandled: "此请求已处理或已过期。",
    requestId: "请求 ID", readOnly: "只读",
    waitingForApproval: "正在等待你的批准…", workspace: "工作区", workingDirectory: "运行目录", externalPath: "工作区外",
    caseSensitive: "区分大小写",
    lineRange: (start, end) => start === undefined ? `读到第 ${end} 行`
      : end === undefined ? `从第 ${start} 行开始` : `第 ${start}–${end} 行`,
    commandShell: (shell) => `Shell：${shell}`, exitCode: (code) => `退出码 ${code}`,
    approve: "仅批准一次", approved: "已批准一次", automatic: "自动执行", deny: "拒绝",
    approvalFailed: "无法提交你的决定，请重试。",
    changes: "拟议变更", output: "输出", outputLoading: "正在加载输出…",
    outputFailed: "无法加载已保存的输出。", outputEmpty: "没有文本输出。", outputTruncated: "输出已截断。",
    skills: "技能", skillsLoading: "正在加载技能…", skillsUnavailable: "无法加载技能。", noSkills: "没有可用技能。",
    projectSkills: "项目技能", personalSkills: "个人技能",
    retry: "重试",
  },
};
