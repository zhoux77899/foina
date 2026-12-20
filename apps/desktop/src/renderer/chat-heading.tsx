import { Popover } from "@base-ui/react/popover";
import { useRef, useState } from "react";
import type { Run } from "../../../../packages/runtime/src/conversation";
import type { SessionSummary } from "../shared/desktop";
import { IconButton } from "./board-ui/buttons";
import { CopyGlyph, InfoGlyph } from "./icons";
import type { Messages } from "./messages";

interface RunDetailsProps {
  runs: Run[];
  waiting?: { id: string; runId: string; status: string };
  messages: Messages;
}

function RunDetails({ runs, waiting, messages }: RunDetailsProps) {
  if (!runs.length) return null;
  return (
    <ol reversed>
      {runs.toReversed().map((run, index) => {
        const request = waiting?.runId === run.id ? waiting : undefined;
        return (
          <li key={run.id} data-testid="run-details" data-status={run.status}>
            <div className="chat-details-label">
              {messages.runNumber(runs.length - index)}
              <span role="status">{request?.status ?? messages.runStatus[run.status]}</span>
            </div>
            <code>{run.id}</code>
            {request && (
              <>
                <div className="chat-details-label">{messages.agent.requestId}</div>
                <code>{request.id}</code>
              </>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export function ChatHeading({ workspaceId, session, runs, waiting, messages }: RunDetailsProps & {
  workspaceId: string;
  session: SessionSummary;
}) {
  const portal = useRef<HTMLDivElement>(null);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");

  async function copy() {
    try {
      await window.foina.copySessionId(workspaceId, session.id);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }

  return (
    <div className="chat-heading" data-testid="session-details">
      <h1>{session.title}</h1>
      <Popover.Root onOpenChange={() => setCopyState("idle")}>
        <Popover.Trigger render={<IconButton className="action icon-action" icon={InfoGlyph} label={messages.sessionDetails} />} />
        <div ref={portal} />
        <Popover.Portal container={portal}>
          <Popover.Positioner align="start" sideOffset={4} className="chat-popover-positioner">
            <Popover.Popup className="chat-popup chat-details">
              <Popover.Title className="sr-only">{messages.sessionDetails}</Popover.Title>
              <div>
                <div className="chat-details-label">
                  {messages.sessionId}
                  <span role="status">{copyState === "copied" && messages.sessionIdCopied}</span>
                  <IconButton className="action icon-action" icon={CopyGlyph} label={messages.copySessionId}
                    onClick={() => void copy()} />
                </div>
                <code data-testid="session-id">{session.id}</code>
                {copyState === "failed" && <p role="alert">{messages.copyFailed}</p>}
              </div>
              <RunDetails runs={runs} waiting={waiting} messages={messages} />
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}
