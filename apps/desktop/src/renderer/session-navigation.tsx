import { useId, useRef, useState } from "react";
import type { SessionSummary, Workspace, WorkspaceOpenFailure } from "../shared/desktop";
import { Button, IconButton } from "./board-ui/buttons";
import { Tooltip } from "./board-ui/tooltip";
import { AddGlyph, ChatGlyph, CopyGlyph, FolderGlyph } from "./icons";
import type { Messages } from "./messages";

export type ProjectSessions =
  | { status: "opening" | "loading" | "failed" }
  | { status: "folder-failed"; reason: WorkspaceOpenFailure }
  | { status: "ready"; sessions: SessionSummary[] };

export type WorkspaceTarget =
  | { kind: "draft"; workspaceId: string }
  | {
      kind: "session";
      workspaceId: string;
      sessionId: string;
      details: { status: "loading" | "failed" } | { status: "ready"; session: SessionSummary };
    };

export function ProjectRow({ workspace, branch, selectedSessionId, messages, toggle, retry, draft, select }: {
  workspace: Workspace;
  branch: ProjectSessions | undefined;
  selectedSessionId?: string;
  messages: Messages;
  toggle: () => void;
  retry: () => void;
  draft: () => void;
  select: (sessionId: string) => void;
}) {
  const branchId = useId();
  const branchLabelId = useId();
  const disclosureButton = useRef<HTMLButtonElement>(null);
  const expanded = branch !== undefined;
  const loading = branch?.status === "opening" || branch?.status === "loading";
  const error = branch?.status === "folder-failed" ? messages.folderFailures[branch.reason]
    : branch?.status === "failed" ? messages.sessionListError : null;

  return (
    <li className="project-row">
      <div className="rail-action-row">
        <Tooltip offset={32} trigger={(
          <Button
            className="action project-name"
            aria-expanded={expanded}
            aria-controls={branchId}
            aria-description={workspace.path}
            data-testid="project-row"
            data-open={expanded ? "true" : undefined}
            ref={disclosureButton}
            onClick={toggle}
          >
            <span className="action-content">
              <FolderGlyph open={expanded} />
              <span className="project-label">{workspace.name}</span>
            </span>
          </Button>
        )}>
          {workspace.path}
        </Tooltip>
        <IconButton
          className="action icon-action plus-action"
          icon={AddGlyph}
          label={messages.newSession}
          data-testid="new-session"
          disabled={branch?.status === "opening" || branch?.status === "folder-failed"}
          onClick={draft}
        />
      </div>
      <div
        id={branchId}
        className="project-sessions"
        role="group"
        aria-labelledby={branchLabelId}
        data-testid={expanded ? "project-sessions" : undefined}
        hidden={!expanded}
      >
        {expanded && (
          <>
            <span id={branchLabelId} hidden>{messages.projectSessions(workspace.name)}</span>
            {loading && <p className="project-feedback" role="status">{messages.loadingSessions}</p>}
            {error && (
              <div className="project-feedback">
                <p role="alert" data-testid="session-list-error">{error}</p>
                <Button className="action" data-testid="retry-session-list" onClick={() => {
                  disclosureButton.current?.focus({ preventScroll: true });
                  retry();
                }}>
                  {messages.retry}
                </Button>
              </div>
            )}
            {branch.status === "ready" && branch.sessions.length > 0 && (
              <ul className="session-list">
                {branch.sessions.map((session) => (
                  <li key={session.id}>
                    <Button
                      className="action session-row"
                      aria-current={selectedSessionId === session.id ? "true" : undefined}
                      data-testid="session-row"
                      onClick={() => select(session.id)}
                    >
                      <span className="action-content">
                        <ChatGlyph />
                        <span className="project-label">{session.title}</span>
                      </span>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </li>
  );
}

function SessionDetails({ messages, workspaceId, session }: {
  messages: Messages;
  workspaceId: string;
  session: SessionSummary;
}) {
  const headingId = useId();
  const copyLabelId = useId();
  const [copyStatus, setCopyStatus] = useState<"idle" | "pending" | "copied" | "failed">("idle");

  async function copySessionId() {
    if (copyStatus === "pending") return;
    setCopyStatus("pending");
    try {
      await window.foina.copySessionId(workspaceId, session.id);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
  }

  return (
    <section className="session-details" aria-labelledby={headingId} data-testid="session-details">
      <h1 id={headingId}>{session.title}</h1>
      <dl className="session-metadata">
        <dt>{messages.sessionId}</dt>
        <dd>
          <code data-testid="session-id">{session.id}</code>
          <span id={copyLabelId} hidden>{messages.copySessionId}</span>
          <Tooltip trigger={(
            <Button
              className="action session-copy"
              aria-labelledby={copyLabelId}
              aria-disabled={copyStatus === "pending"}
              data-testid="copy-session-id"
              onClick={() => void copySessionId()}
            >
              <span className="action-content"><CopyGlyph />{messages.copy}</span>
            </Button>
          )}>
            {messages.copySessionId}
          </Tooltip>
        </dd>
      </dl>
      <p className="session-feedback" role="status" data-testid="session-copy-status">
        {copyStatus === "copied" ? messages.sessionIdCopied : copyStatus === "failed" ? messages.sessionCopyError : null}
      </p>
    </section>
  );
}

export function SessionContent({ target, messages, retry }: {
  target: WorkspaceTarget;
  messages: Messages;
  retry: (workspaceId: string, sessionId: string) => void;
}) {
  const draftLabelId = useId();
  if (target.kind === "draft") {
    return (
      <section className="session-draft" aria-labelledby={draftLabelId} data-testid="session-draft">
        <span id={draftLabelId} hidden>{messages.newSession}</span>
      </section>
    );
  }

  switch (target.details.status) {
    case "ready":
      return (
        <SessionDetails
          key={target.details.session.id}
          session={target.details.session}
          workspaceId={target.workspaceId}
          messages={messages}
        />
      );
    case "failed":
      return (
        <div className="session-details session-open-error">
          <p role="alert">{messages.sessionOpenError}</p>
          <Button className="action" onClick={() => retry(target.workspaceId, target.sessionId)}>
            {messages.retry}
          </Button>
        </div>
      );
    case "loading":
      return <p className="session-details session-feedback" role="status">{messages.openingSession}</p>;
  }
}
