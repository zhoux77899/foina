import { Popover } from "@base-ui/react/popover";
import { useRef, useState } from "react";
import type { AgentSkill, AgentSkills } from "../../../../packages/runtime/src/agent";
import type { AgentMessages } from "./agent-messages";
import { Button } from "./board-ui/buttons";
import { DownGlyph } from "./icons";

function SkillsList({ skills, label, onSelect }: {
  skills: AgentSkill[];
  label: string;
  onSelect: (name: string) => void;
}) {
  if (!skills.length) return null;
  return (
    <div className="chat-skills-group">
      <h3>{label}</h3>
      <ul>
        {skills.map((skill) => (
          <li key={skill.path}>
            <Button className="action chat-skill" onClick={() => onSelect(skill.name)}>
              <code>${skill.name}</code>
              {skill.description && <span>{skill.description}</span>}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ChatSkills({ workspaceId, messages, disabled, onSelect }: {
  workspaceId: string;
  messages: AgentMessages;
  disabled: boolean;
  onSelect: (name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [catalog, setCatalog] = useState<AgentSkills | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const portal = useRef<HTMLDivElement>(null);
  const selected = useRef(false);

  async function load(trusted?: boolean) {
    if (loading) return;
    setLoading(true);
    setError(false);
    try {
      setCatalog(trusted === undefined
        ? await window.foina.agentSkills(workspaceId)
        : await window.foina.trustProjectSkills(workspaceId, trusted));
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }

  function select(name: string) {
    selected.current = true;
    setOpen(false);
    onSelect(name);
  }

  return (
    <Popover.Root open={open && !disabled} onOpenChange={(next) => {
      setOpen(next);
      if (next) {
        selected.current = false;
        void load();
      }
    }}>
      <Popover.Trigger disabled={disabled} render={<Button className="action chat-skills-trigger" />}>
        {messages.skills}<DownGlyph />
      </Popover.Trigger>
      <div ref={portal} />
      <Popover.Portal container={portal}>
        <Popover.Positioner side="top" align="start" sideOffset={8} className="chat-skills-positioner">
          <Popover.Popup className="chat-skills-popup" finalFocus={() => selected.current ? false : undefined}>
            <Popover.Title className="sr-only">{messages.skills}</Popover.Title>
            {catalog && (
              <>
                <SkillsList label={messages.personalSkills} onSelect={select}
                  skills={catalog.skills.filter(({ source }) => source === "personal")} />
                <SkillsList label={messages.projectSkills} onSelect={select}
                  skills={catalog.skills.filter(({ source }) => source === "project")} />
                {!catalog.skills.length && !loading && <p className="activity-meta">{messages.noSkills}</p>}
                <div className="chat-project-trust">
                  {!catalog.projectTrusted && <p className="activity-meta">{messages.projectTrustExplanation}</p>}
                  <Button className="action" aria-disabled={loading} onClick={() => void load(!catalog.projectTrusted)}>
                    {catalog.projectTrusted ? messages.revokeProjectTrust : messages.trustProjectSkills}
                  </Button>
                </div>
              </>
            )}
            {loading && <p className="activity-meta" role="status">{messages.skillsLoading}</p>}
            {error && (
              <div className="activity-actions">
                <p className="activity-meta" role="alert">{messages.skillsUnavailable}</p>
                <Button className="action" onClick={() => void load()}>{messages.retry}</Button>
              </div>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
