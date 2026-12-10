import { useId } from "react";
import type { ModelConfiguration, ModelRef } from "../../../../packages/runtime/src/conversation";
import { accountLabel } from "./account-label";
import { Select, SelectItem } from "./board-ui/select";
import type { Messages } from "./messages";
import { AiBrandIcon, AiModelIcon } from "./ai-icons";

export function modelKey(ref: ModelRef | null) {
  return ref === null ? null : JSON.stringify([ref.connectionId, ref.modelId]);
}

export function ModelPicker({ configuration, selected, messages, onChange, connections, triggerTestId,
  pending = false, variant }: {
  configuration: ModelConfiguration | null;
  selected: ModelRef | null;
  messages: Messages;
  onChange: (model: ModelRef) => void;
  connections?: string[];
  triggerTestId?: string;
  pending?: boolean;
  variant?: "ghost";
}) {
  const labelId = useId();
  const allConnections = configuration?.connections ?? [];
  const availableConnections = connections
    ? allConnections.filter((connection) => connections.includes(connection.id))
    : allConnections;
  const hasMultipleChatGptAccounts = availableConnections.filter(
    (connection) => connection.kind === "chatgpt" && connection.models.length > 0,
  ).length > 1;
  const options = availableConnections.flatMap((connection) => {
    const chatGpt = connection.kind === "chatgpt";
    const provider = chatGpt ? messages.chatGptAccounts : connection.label;
    const account = chatGpt && hasMultipleChatGptAccounts ? accountLabel(connection, allConnections) : undefined;
    return connection.models.map((model) => ({
      ref: { connectionId: connection.id, modelId: model.id },
      model: model.label,
      provider,
      account,
      chatGpt,
    }));
  });
  const selectedKey = modelKey(selected);
  const missing = selected !== null && !options.some((option) => modelKey(option.ref) === selectedKey);
  return (
    <div className="model-picker" data-variant={variant}>
      <span className="sr-only" id={labelId}>{messages.model}</span>
      <Select
        aria-labelledby={labelId}
        triggerTestId={triggerTestId ?? "chat-model"}
        popoverClassName="model-picker-menu"
        placeholder={messages.chooseModel}
        value={selectedKey}
        pending={pending}
        showChevron={variant !== "ghost"}
        disabledKeys={missing && selectedKey ? [selectedKey] : []}
        isDisabled={!options.length && !missing}
        onChange={(key) => {
          const option = options.find((item) => modelKey(item.ref) === key);
          if (option) onChange(option.ref);
        }}
      >
        {missing && selectedKey && <SelectItem id={selectedKey}>{selected.modelId}</SelectItem>}
        {options.map(({ ref, model, provider, account, chatGpt }) => {
          const name = [model, provider, account].filter(Boolean).join(" · ");
          return (
            <SelectItem key={modelKey(ref)} id={modelKey(ref)!} textValue={name}>
              <span className="model-option">
                <span className="sr-only">{name}</span>
                {chatGpt ? <AiBrandIcon brand="chatgpt" /> : <AiModelIcon modelId={ref.modelId} />}
                <span className="model-option-label" aria-hidden="true">{model}</span>
                <span className="model-option-provider" data-account={account ? "true" : undefined} aria-hidden="true">
                  <span className="model-option-vendor">{provider}</span>
                  {account && <span className="model-option-account">{account}</span>}
                </span>
              </span>
            </SelectItem>
          );
        })}
      </Select>
    </div>
  );
}
