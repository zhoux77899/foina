import { Claude, Gemini, ModelIcon, OpenAI } from "@lobehub/icons";
import type { ModelProtocol } from "../../../../packages/runtime/src/conversation";

const brands = {
  chatgpt: OpenAI,
  "openai-completions": OpenAI,
  "openai-responses": OpenAI,
  "anthropic-messages": Claude,
  "google-generative-ai": Gemini,
};

export function AiBrandIcon({ brand }: { brand: ModelProtocol | "chatgpt" }) {
  const Icon = brands[brand];
  return <span className="ai-brand-icon" aria-hidden="true"><Icon size={16} /></span>;
}

export function AiModelIcon({ modelId }: { modelId: string }) {
  return <span className="ai-brand-icon" aria-hidden="true"><ModelIcon model={modelId} size={16} type="mono" /></span>;
}
