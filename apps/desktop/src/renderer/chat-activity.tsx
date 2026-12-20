import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import {
  recordedToolApproval, type AgentActivity, type AgentToolActivity, type AgentToolOutput, type ApprovalDecision,
} from "../../../../packages/runtime/src/agent";
import type { AgentMessages } from "./agent-messages";
import { Button } from "./board-ui/buttons";
import { QuestionActivity } from "./chat-questions";
import { DownGlyph } from "./icons";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./shadcn-ui/collapsible";

type ActivityProps = {
  messages: AgentMessages;
  workspaceId: string;
  workspacePath: string;
  sessionId: string;
  canAnswer: boolean;
};

function ActivityDisclosure({ label, children, onOpen }: {
  label: string;
  children: ReactNode;
  onOpen?: () => void;
}) {
  return (
    <Collapsible onOpenChange={(open) => { if (open) onOpen?.(); }}>
      <CollapsibleTrigger render={<Button className="action activity-disclosure-trigger" />}>
        <DownGlyph />{label}
      </CollapsibleTrigger>
      <CollapsibleContent className="activity-disclosure-content">{children}</CollapsibleContent>
    </Collapsible>
  );
}

function ActivityText({ text, label }: { text: string; label: string }) {
  const labelId = useId();
  return (
    <>
      <span className="sr-only" id={labelId}>{label}</span>
      <pre className="activity-text" tabIndex={0} aria-labelledby={labelId}>{text}</pre>
    </>
  );
}

function ToolActivity({ activity, messages, workspaceId, workspacePath, sessionId, canAnswer }: ActivityProps & {
  activity: AgentToolActivity;
}) {
  const titleId = useId();
  const [decisionState, setDecisionState] = useState<"idle" | "sending" | "accepted" | "stale" | "error">("idle");
  const decisionBusy = useRef(false);
  const approvalFocus = useRef<HTMLButtonElement | null>(null);
  const statusText = useRef<HTMLSpanElement>(null);
  const [output, setOutput] = useState<AgentToolOutput | "loading" | "error" | null>(null);
  const { id, tool, status, failure } = activity;
  const pending = status === "pending";

  useLayoutEffect(() => {
    // Move focus only if the action holding it was replaced by the recorded decision.
    if (!pending && approvalFocus.current && document.activeElement === document.body) {
      statusText.current?.focus({ preventScroll: true });
    }
    if (!pending) approvalFocus.current = null;
  }, [pending]);

  async function decide(decision: ApprovalDecision) {
    if (!canAnswer || decisionBusy.current) return;
    decisionBusy.current = true;
    setDecisionState("sending");
    try {
      const result = await window.foina.answerAgentApproval(workspaceId, sessionId, id, decision);
      setDecisionState(result.status);
    } catch {
      decisionBusy.current = false;
      setDecisionState("error");
    }
  }

  async function loadOutput() {
    if (output && output !== "error") return;
    setOutput("loading");
    try {
      setOutput(await window.foina.agentOutput(workspaceId, sessionId, id) ?? "error");
    } catch {
      setOutput("error");
    }
  }

  const disabled = !canAnswer || (decisionState !== "idle" && decisionState !== "error");
  const target = tool.action === "invalid" ? tool.name : tool.path;
  const edited = tool.action === "edit_file";
  const diff = edited ? tool.diff : "";
  const preview = useMemo(() => messages.diffText(diff), [messages, diff]);
  const title = edited && tool.mode === "create" ? messages.createFile
    : edited && tool.mode === "replace" ? messages.replaceText : messages.actions[tool.action];
  const pattern = tool.action === "glob_files" ? tool.pattern : tool.action === "search_files" ? tool.glob : undefined;
  const approval = recordedToolApproval(activity);
  return (
    <li className="chat-activity" data-status={status} data-testid="chat-tool-activity">
      <section aria-labelledby={titleId} className="activity-body">
        <div className="activity-heading">
          <h2 id={titleId}>{title}</h2>
          <span className="activity-status" ref={statusText} tabIndex={-1} role="status">
            {pending && tool.action === "read_file" && `${messages.readOnly} · `}
            {approval === "automatic" && `${messages.automatic} · `}
            {approval === "user" && `${messages.approved} · `}
            {messages.toolStatus[status]}
          </span>
        </div>
        <div className="activity-target">
          {tool.action === "run_command" && <span className="activity-meta">{messages.workingDirectory} </span>}
          <bdi>{target}</bdi>
        </div>
        {pending && workspacePath && (
          <div className="activity-meta">{messages.workspace} <bdi>{workspacePath}</bdi></div>
        )}
        {"external" in tool && tool.external && <p className="activity-meta">{messages.externalPath}</p>}
        {tool.action === "use_skill" && (
          <p className="activity-meta">{tool.name} · {tool.source === "personal" ? messages.personalSkills : messages.projectSkills}</p>
        )}
        {tool.action === "read_file" && (tool.startLine !== undefined || tool.endLine !== undefined) && (
          <p className="activity-meta">{messages.lineRange(tool.startLine, tool.endLine)}</p>
        )}
        {tool.action === "search_files" && (
          <div className="activity-target">
            <span className="activity-meta">{tool.mode === "regex" ? messages.regex : messages.literal} · </span>
            <bdi>{JSON.stringify(tool.query)}</bdi>
            <span className="activity-meta"> · {tool.caseSensitive ? messages.caseSensitive : messages.caseInsensitive}</span>
          </div>
        )}
        {pattern && (
          <div className="activity-target">
            <span className="activity-meta">{messages.pathPattern} </span><bdi>{pattern}</bdi>
          </div>
        )}
        {(tool.action === "glob_files" || tool.action === "search_files") && (
          <p className="activity-meta">{tool.includeIgnored === undefined ? messages.legacySearch
            : tool.includeIgnored ? messages.includesIgnored : messages.respectsIgnore}</p>
        )}
        {tool.action === "run_command" && (
          <>
            <p className="activity-meta">{messages.commandShell(tool.shell)}</p>
            <ActivityText text={tool.command} label={messages.actions.run_command} />
          </>
        )}
        {edited && (pending ? <ActivityText text={preview} label={messages.changes} /> : (
          <ActivityDisclosure label={messages.changes}>
            <ActivityText text={preview} label={messages.changes} />
          </ActivityDisclosure>
        ))}
        {activity.exitCode !== undefined && <p className="activity-meta">{messages.exitCode(activity.exitCode)}</p>}
        {failure && <p className="activity-meta">{messages.failures[failure]}</p>}
        {activity.truncated && <p className="activity-meta">{messages.outputTruncated}</p>}
        {pending && <div className="activity-meta">{messages.requestId} <code>{id}</code></div>}
        {pending && (
          <div className="activity-actions" onFocusCapture={(event) => {
            if (event.target instanceof HTMLButtonElement) approvalFocus.current = event.target;
          }} onBlurCapture={(event) => {
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) approvalFocus.current = null;
          }}>
            <Button className="action activity-approve" aria-disabled={disabled} onClick={() => void decide("approve")}>
              {messages.approve}
            </Button>
            <Button className="action" aria-disabled={disabled} onClick={() => void decide("deny")}>
              {messages.deny}
            </Button>
          </div>
        )}
        {pending && decisionState === "error" && <p className="activity-meta" role="alert">{messages.approvalFailed}</p>}
        {decisionState === "stale" && <p className="activity-meta" role="status">{messages.requestHandled}</p>}
        {activity.hasOutput && (
          <ActivityDisclosure label={messages.output} onOpen={() => void loadOutput()}>
            {output === "loading" && <p className="activity-meta" role="status">{messages.outputLoading}</p>}
            {output === "error" && (
              <div className="activity-actions">
                <p className="activity-meta" role="alert">{messages.outputFailed}</p>
                <Button className="action" onClick={() => void loadOutput()}>{messages.retry}</Button>
              </div>
            )}
            {output && typeof output === "object" && (output.text
              ? <ActivityText text={output.text} label={messages.output} />
              : <p className="activity-meta">{messages.outputEmpty}</p>)}
          </ActivityDisclosure>
        )}
      </section>
    </li>
  );
}

export function ChatActivity({ activity, questionRef, ...props }: ActivityProps & {
  activity: AgentActivity;
  questionRef?: Ref<HTMLLIElement>;
}) {
  if (activity.kind === "tool") return <ToolActivity activity={activity} {...props} />;
  if (activity.kind === "question") return <QuestionActivity ref={questionRef} activity={activity} {...props} />;

  const label = props.messages.thinkingStatus[activity.status];
  return (
    <li className="chat-thinking" data-testid="chat-thinking-activity">
      {activity.summary ? (
        <ActivityDisclosure label={label}>
          <p className="message-text">{activity.summary}</p>
        </ActivityDisclosure>
      ) : <p className="activity-meta">{label}</p>}
    </li>
  );
}
