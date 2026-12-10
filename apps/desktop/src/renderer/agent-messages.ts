import type { AgentToolActivity, AgentToolFailure } from "../../../../packages/runtime/src/agent";
import type { AppLanguage } from "../shared/desktop";

export interface AgentMessages {
  actions: Record<AgentToolActivity["tool"]["action"], string>;
  createFile: string;
  toolStatus: Record<AgentToolActivity["status"], string>;
  thinkingStatus: Record<"running" | "completed" | "interrupted", string>;
  failures: Record<AgentToolFailure, string>;
  waitingForApproval: string;
  workspace: string;
  workingDirectory: string;
  externalPath: string;
  caseSensitive: string;
  lineRange: (start: number | undefined, end: number | undefined) => string;
  commandShell: (shell: string) => string;
  exitCode: (code: number) => string;
  approve: string;
  approved: string;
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
  trustProjectSkills: string;
  revokeProjectTrust: string;
  projectTrustExplanation: string;
  retry: string;
}

export const agentCatalog: Record<AppLanguage, AgentMessages> = {
  en: {
    actions: { read_file: "Read file", list_directory: "List directory", search_files: "Search files",
      edit_file: "Edit file", run_command: "Run command", use_skill: "Use skill", invalid: "Tool request" },
    createFile: "Create file",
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
    },
    waitingForApproval: "Waiting for your approval…", workspace: "Workspace", workingDirectory: "Working directory",
    externalPath: "Outside the workspace",
    caseSensitive: "Case sensitive",
    lineRange: (start, end) => start === undefined ? `Through line ${end}`
      : end === undefined ? `From line ${start}` : `Lines ${start}–${end}`,
    commandShell: (shell) => `Shell: ${shell}`, exitCode: (code) => `Exit code ${code}`,
    approve: "Approve once", approved: "Approved once", deny: "Deny", approvalFailed: "Could not send your decision. Try again.",
    changes: "Proposed changes", output: "Output", outputLoading: "Loading output…",
    outputFailed: "Could not load the saved output.", outputEmpty: "No text output.", outputTruncated: "Output truncated.",
    skills: "Skills", skillsLoading: "Loading skills…", skillsUnavailable: "Could not load skills.", noSkills: "No skills available.",
    projectSkills: "Project skills", personalSkills: "Personal skills", trustProjectSkills: "Trust project skills",
    revokeProjectTrust: "Stop trusting project skills", projectTrustExplanation: "Project skills can provide instructions to the model.",
    retry: "Try again",
  },
  "zh-Hans": {
    actions: { read_file: "读取文件", list_directory: "列出目录", search_files: "搜索文件",
      edit_file: "编辑文件", run_command: "运行命令", use_skill: "使用技能", invalid: "工具请求" },
    createFile: "创建文件",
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
    },
    waitingForApproval: "正在等待你的批准…", workspace: "工作区", workingDirectory: "运行目录", externalPath: "工作区外",
    caseSensitive: "区分大小写",
    lineRange: (start, end) => start === undefined ? `读到第 ${end} 行`
      : end === undefined ? `从第 ${start} 行开始` : `第 ${start}–${end} 行`,
    commandShell: (shell) => `Shell：${shell}`, exitCode: (code) => `退出码 ${code}`,
    approve: "仅批准一次", approved: "已批准一次", deny: "拒绝", approvalFailed: "无法提交你的决定，请重试。",
    changes: "拟议变更", output: "输出", outputLoading: "正在加载输出…",
    outputFailed: "无法加载已保存的输出。", outputEmpty: "没有文本输出。", outputTruncated: "输出已截断。",
    skills: "技能", skillsLoading: "正在加载技能…", skillsUnavailable: "无法加载技能。", noSkills: "没有可用技能。",
    projectSkills: "项目技能", personalSkills: "个人技能", trustProjectSkills: "信任项目技能",
    revokeProjectTrust: "取消对项目技能的信任", projectTrustExplanation: "项目技能可以向模型提供指令。",
    retry: "重试",
  },
};
