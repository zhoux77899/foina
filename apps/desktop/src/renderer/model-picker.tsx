import { useId } from "react";
import type { ModelConfiguration, ModelRef } from "../../../../packages/runtime/src/conversation";
import { Select, SelectItem } from "./board-ui/select";
import type { Messages } from "./messages";
import { AiBrandIcon, AiModelIcon } from "./ai-icons";

export function modelKey(ref: ModelRef | null) {
  return ref === null ? null : JSON.stringify([ref.connectionId, ref.modelId]);
}

export function ModelPicker({ configuration, selected, messages, onChange, connections, triggerTestId, pending = false }: {
  configuration: ModelConfiguration | null;
  selected: ModelRef | null;
  messages: Messages;
  onChange: (model: ModelRef) => void;
  connections?: string[];
  triggerTestId?: string;
  pending?: boolean;
}) {
  const labelId = useId();
  const options = configuration?.connections.flatMap((connection) => {
    if (connections && !connections.includes(connection.id)) return [];
    return connection.models.map((model) => ({
      ref: { connectionId: connection.id, modelId: model.id },
      label: `${model.label} · ${connection.label}`,
      chatGpt: connection.kind === "chatgpt",
    }));
  }) ?? [];
  const selectedKey = modelKey(selected);
  const missing = selected !== null && !options.some((option) => modelKey(option.ref) === selectedKey);
  return (
    <div className="model-picker">
      <span className="sr-only" id={labelId}>{messages.model}</span>
      <Select
        aria-labelledby={labelId}
        triggerTestId={triggerTestId ?? "chat-model"}
        placeholder={messages.chooseModel}
        value={selectedKey}
        pending={pending}
        disabledKeys={missing && selectedKey ? [selectedKey] : []}
        isDisabled={!options.length && !missing}
        onChange={(key) => {
          const option = options.find((item) => modelKey(item.ref) === key);
          if (option) onChange(option.ref);
        }}
      >
        {missing && selectedKey && <SelectItem id={selectedKey}>{selected.modelId}</SelectItem>}
        {options.map(({ ref, label, chatGpt }) => (
          <SelectItem key={modelKey(ref)} id={modelKey(ref)!} textValue={label}>
            <span className="model-option">
              {chatGpt ? <AiBrandIcon brand="chatgpt" /> : <AiModelIcon modelId={ref.modelId} />}
              <span className="model-option-label">{label}</span>
            </span>
          </SelectItem>
        ))}
      </Select>
    </div>
  );
}
