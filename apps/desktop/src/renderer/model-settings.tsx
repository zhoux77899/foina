import { useEffect, useEffectEvent, useId, useRef, useState, type FormEvent } from "react";
import type {
  CustomConnection, CustomProviderInput, ModelCommand, ModelConfiguration, ModelFailure, ModelOption, ModelProtocol, ModelRef,
} from "../../../../packages/runtime/src/conversation";
import type { DesktopModelResult } from "../shared/desktop";
import { AiBrandIcon } from "./ai-icons";
import { Button } from "./board-ui/buttons";
import { Select, SelectItem } from "./board-ui/select";
import type { Messages } from "./messages";
import { ModelPicker, modelKey } from "./model-picker";

const defaultProtocol: ModelProtocol = "openai-completions";
const protocols: ModelProtocol[] = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"];
const modelSettingsErrors = "model-settings-notice";

type Notice = { failure: ModelFailure } | { message: "signedIn" | "signedOut" | "revocationUnconfirmed" | "signInCanceled" };

async function command(input: ModelCommand): Promise<DesktopModelResult> {
  try {
    return await window.foina.modelCommand(input);
  } catch {
    return { status: "failed", reason: "provider-unavailable" };
  }
}

function failureOf(result: DesktopModelResult): ModelFailure {
  return result.status === "failed" ? result.reason : "provider-unavailable";
}

function ProviderEditor({ connection, configuration, messages, onConfiguration, close }: {
  connection?: CustomConnection;
  configuration: ModelConfiguration;
  messages: Messages;
  onConfiguration: (configuration: ModelConfiguration) => void;
  close: () => void;
}) {
  const idPrefix = useId();
  const [providerId, setProviderId] = useState(connection?.id);
  const [label, setLabel] = useState(connection?.label ?? "");
  const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? "");
  const [protocol, setProtocol] = useState(connection?.protocol ?? defaultProtocol);
  const [auth, setAuth] = useState<CustomProviderInput["auth"]>(connection?.auth ?? "api-key");
  const [apiKey, setApiKey] = useState("");
  const [models, setModels] = useState(connection?.models ?? []);
  const [modelId, setModelId] = useState("");
  const [catalog, setCatalog] = useState<ModelOption[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ModelFailure | null>(null);
  const saved = configuration.connections.find((item): item is CustomConnection => item.kind === "custom" && item.id === providerId);
  const matchingEndpoint = saved?.baseUrl === baseUrl.trim() && saved.protocol === protocol;
  const savedKey = matchingEndpoint && saved.credential === "configured";
  const remainingModels = catalog?.filter((item) => !models.some((model) => model.id === item.id)) ?? [];
  const canSave = Boolean(label.trim() && baseUrl.trim());
  const manualModelId = modelId.trim();
  const canAdd = Boolean(manualModelId) && !models.some((model) => model.id === manualModelId);
  const canDiscoverSaved = matchingEndpoint && saved.label === label.trim() && saved.auth === auth && !apiKey && !canAdd
    && models.length === saved.models.length && models.every((model, index) => model.id === saved.models[index].id
      && model.label === saved.models[index].label);

  function addModel(model: ModelOption) {
    setModels((previous) => previous.some(({ id }) => id === model.id) ? previous : [...previous, model]);
    setModelId("");
  }

  async function fetchCatalog(connectionId: string) {
    setCatalog(null);
    const result = await command({ action: "discover-models", connectionId });
    if (result.status === "models") setCatalog(result.models);
    else setError(failureOf(result));
  }

  async function save(discover: boolean) {
    if (!canSave || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (discover && canDiscoverSaved) {
        await fetchCatalog(saved.id);
        return;
      }
      const priorIds = new Set(configuration.connections.map(({ id }) => id));
      const input = { id: providerId, label: label.trim(), baseUrl: baseUrl.trim(), protocol, auth, models: [
        ...models,
        ...(canAdd ? [{ id: manualModelId, label: manualModelId }] : []),
      ] };
      const result = await command({
        action: "save-provider", provider: { ...input, ...(auth === "api-key" && apiKey ? { apiKey } : {}) },
      });
      if (result.status !== "configuration") {
        setError(failureOf(result));
        return;
      }
      setApiKey("");
      onConfiguration(result.configuration);
      if (!discover) {
        close();
        return;
      }

      const current = result.configuration.connections.find((item): item is CustomConnection => item.kind === "custom"
        && (providerId ? item.id === providerId : !priorIds.has(item.id) && item.label === input.label && item.protocol === protocol));
      if (!current) {
        setError("invalid-configuration");
        return;
      }
      setProviderId(current.id);
      setBaseUrl(current.baseUrl);
      setModels(current.models);
      setModelId("");
      await fetchCatalog(current.id);
    } finally {
      setBusy(false);
    }
  }

  function saveForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void save(false);
  }

  return (
    <form className="model-settings-form" data-testid="model-provider-editor" onSubmit={saveForm} aria-busy={busy}>
      <div className="model-settings-fields">
        <label className="model-settings-field">
          <span>{messages.providerName}</span>
          <input autoFocus required disabled={busy} value={label} maxLength={128} onChange={(event) => setLabel(event.target.value)} />
        </label>
        <label className="model-settings-field">
          <span>{messages.providerUrl}</span>
          <input required disabled={busy} type="url" spellCheck={false} value={baseUrl} onChange={(event) => {
            setBaseUrl(event.target.value);
            setApiKey("");
            setCatalog(null);
          }} />
        </label>
        <div className="model-settings-field">
          <span id={`${idPrefix}-protocol`}>{messages.protocol}</span>
          <Select aria-labelledby={`${idPrefix}-protocol`} triggerTestId="provider-protocol" value={protocol} pending={false} isDisabled={busy} onChange={(value) => {
            const next = protocols.find((item) => item === value);
            if (next) {
              setProtocol(next);
              if (next !== protocol) setApiKey("");
              setCatalog(null);
            }
          }}>
            {protocols.map((item) => <SelectItem key={item} id={item} textValue={messages.protocols[item]}>
              <AiBrandIcon brand={item} />{messages.protocols[item]}
            </SelectItem>)}
          </Select>
        </div>
        <div className="model-settings-field">
          <span id={`${idPrefix}-auth`}>{messages.authentication}</span>
          <Select aria-labelledby={`${idPrefix}-auth`} triggerTestId="provider-auth" value={auth} pending={false} isDisabled={busy} onChange={(value) => {
            if (value === "api-key" || value === "none") setAuth(value);
            if (value === "none") setApiKey("");
          }}>
            <SelectItem id="api-key">{messages.apiKey}</SelectItem>
            <SelectItem id="none">{messages.noKey}</SelectItem>
          </Select>
        </div>
        {auth === "api-key" && <label className="model-settings-field">
          <span>{savedKey ? messages.replaceApiKey : messages.apiKey}</span>
          <input disabled={busy} type="password" autoComplete="new-password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} />
        </label>}
      </div>

      <div className="model-settings-selection" role="group" aria-labelledby={`${idPrefix}-models`}>
        <span id={`${idPrefix}-models`}>{messages.models}</span>
        {models.length > 0 && <ul className="model-settings-list">
          {models.map((model) => <li className="model-settings-row" key={model.id}>
            <span className="model-settings-identity">{model.label}</span>
            <Button className="model-settings-button" disabled={busy} onClick={() => setModels((previous) => previous.filter(({ id }) => id !== model.id))}>
              {messages.removeModel(model.label)}
            </Button>
          </li>)}
        </ul>}
        <div className="model-settings-actions">
          <label className="model-settings-field">
            <span>{messages.modelId}</span>
            <input disabled={busy} spellCheck={false} value={modelId} onChange={(event) => setModelId(event.target.value)} onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                if (canAdd) addModel({ id: manualModelId, label: manualModelId });
              }
            }} />
          </label>
          <Button className="model-settings-button" disabled={!canAdd || busy} onClick={() => addModel({ id: manualModelId, label: manualModelId })}>
            {messages.addModel}
          </Button>
          <Button className="model-settings-button" data-testid="discover-provider-models" disabled={!canSave || busy} onClick={() => void save(true)}>
            {canDiscoverSaved ? messages.discoverModels : messages.saveAndDiscoverModels}
          </Button>
        </div>
        {catalog !== null && (remainingModels.length > 0 ? <div className="model-settings-field">
          <span id={`${idPrefix}-catalog`}>{messages.discoveredModels}</span>
          <Select aria-labelledby={`${idPrefix}-catalog`} triggerTestId="provider-discovered-models" placeholder={messages.addModel} value={null} pending={false} isDisabled={busy} onChange={(value) => {
            const model = remainingModels.find(({ id }) => id === value);
            if (model) addModel(model);
          }}>
            {remainingModels.map((model) => <SelectItem key={model.id} id={model.id}>{model.label}</SelectItem>)}
          </Select>
        </div> : <p className="model-settings-muted" role="status">{messages.catalogEmpty}</p>)}
      </div>

      {error && <p className={modelSettingsErrors} role="alert">{messages.modelFailures[error]}</p>}
      <div className="model-settings-actions">
        <Button className="model-settings-button" data-variant="primary" type="submit" disabled={!canSave || busy}>{messages.saveProvider}</Button>
        <Button className="model-settings-button" disabled={busy} onClick={close}>{messages.cancel}</Button>
      </div>
    </form>
  );
}

export function ModelSettings({ configuration, loadError, onConfiguration, reload, messages }: {
  configuration: ModelConfiguration | null;
  loadError: boolean;
  onConfiguration: (configuration: ModelConfiguration) => void;
  reload: () => void;
  messages: Messages;
}) {
  const ids = useId();
  const [attempt, setAttempt] = useState<string | null>(null);
  const activeAttempt = useRef<string | null>(null);
  const [accountBusy, setAccountBusy] = useState(false);
  const [accountNotice, setAccountNotice] = useState<Notice | null>(null);
  const [editor, setEditor] = useState<string | null>(null);
  const [confirmRemoval, setConfirmRemoval] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [providerError, setProviderError] = useState<ModelFailure | null>(null);
  const [chosenModel, setChosenModel] = useState<ModelRef | null>(null);
  const [check, setCheck] = useState<{ key: string; status: "pending" | "success" | ModelFailure } | null>(null);

  const selected = chosenModel ?? configuration?.recentModel ?? null;
  const selectedExists = selected !== null && Boolean(configuration?.connections.some((item) => item.id === selected.connectionId
    && item.models.some(({ id }) => id === selected.modelId)));
  const providers = configuration?.connections.filter((item): item is CustomConnection => item.kind === "custom") ?? [];
  const accounts = configuration?.connections.filter((item) => item.kind === "chatgpt") ?? [];
  const editedProvider = providers.find(({ id }) => id === editor);

  function completeSignIn(id: string, result: DesktopModelResult) {
    if (activeAttempt.current !== id || result.status === "pending") return;
    activeAttempt.current = null;
    setAttempt(null);
    if (result.status === "connected") {
      setAccountNotice({ message: "signedIn" });
      reload();
    } else if (result.status === "canceled") {
      setAccountNotice({ message: "signInCanceled" });
    } else {
      setAccountNotice({ failure: failureOf(result) });
      reload();
    }
  }

  const onSignInStatus = useEffectEvent(completeSignIn);
  useEffect(() => {
    if (!attempt) return;
    let closed = false;
    let next: ReturnType<typeof setTimeout>;
    const status = async () => {
      const result = await command({ action: "sign-in-status", attemptId: attempt });
      if (closed) return;
      if (result.status === "pending") next = setTimeout(status, 500);
      else onSignInStatus(attempt, result);
    };
    next = setTimeout(status, 500);
    return () => { closed = true; clearTimeout(next); };
  }, [attempt]);

  async function startSignIn(connectionId?: string) {
    setAccountBusy(true);
    setAccountNotice(null);
    try {
      const result = await command({ action: "start-sign-in", connectionId });
      if (result.status === "sign-in-started") {
        activeAttempt.current = result.attemptId;
        setAttempt(result.attemptId);
      } else setAccountNotice({ failure: failureOf(result) });
    } finally {
      setAccountBusy(false);
    }
  }

  async function cancelSignIn() {
    if (!attempt) return;
    setAccountBusy(true);
    try {
      const result = await command({ action: "cancel-sign-in", attemptId: attempt });
      if (result.status === "failed") setAccountNotice({ failure: result.reason });
      else completeSignIn(attempt, result);
    } finally {
      setAccountBusy(false);
    }
  }

  async function signOut(connectionId: string) {
    setAccountBusy(true);
    setAccountNotice(null);
    try {
      const result = await command({ action: "sign-out", connectionId });
      if (result.status === "success" || result.status === "revocation-unconfirmed") {
        setAccountNotice({ message: result.status === "success" ? "signedOut" : "revocationUnconfirmed" });
        reload();
      } else setAccountNotice({ failure: failureOf(result) });
    } finally {
      setAccountBusy(false);
    }
  }

  async function removeProvider(connectionId: string) {
    setRemoving(true);
    setProviderError(null);
    try {
      const result = await command({ action: "remove-provider", connectionId });
      if (result.status === "configuration") {
        onConfiguration(result.configuration);
        setConfirmRemoval(null);
        if (chosenModel?.connectionId === connectionId) setChosenModel(null);
      } else setProviderError(failureOf(result));
    } finally {
      setRemoving(false);
    }
  }

  async function checkConnection() {
    if (!selected) return;
    const key = modelKey(selected)!;
    setCheck({ key, status: "pending" });
    const result = await command({ action: "check-connection", model: selected });
    setCheck({ key, status: result.status === "success" ? "success" : failureOf(result) });
  }

  return (
    <section className="model-settings" aria-labelledby={`${ids}-title`} data-testid="model-settings">
      <h2 id={`${ids}-title`}>{messages.models}</h2>
      {loadError && <div className="model-settings-actions">
        <p className={modelSettingsErrors} role="alert">{messages.settingsUnavailable}</p>
        <Button className="model-settings-button" onClick={reload}>{messages.retry}</Button>
      </div>}
      {!configuration && !loadError && <p className="model-settings-muted" role="status">{messages.loadingModelSettings}</p>}
      {configuration && <>
        <section className="model-settings-section" aria-labelledby={`${ids}-accounts`}>
          <div className="model-settings-header">
            <h3 id={`${ids}-accounts`}>{messages.chatGptAccounts}</h3>
            <Button className="model-settings-button" data-testid="chatgpt-sign-in" disabled={accountBusy || attempt !== null} onClick={() => void startSignIn()}>
              <AiBrandIcon brand="chatgpt" />{messages.signIn}
            </Button>
          </div>
          {accounts.length > 0 && <ul className="model-settings-list">
            {accounts.map((item) => <li className="model-settings-row" key={item.id}>
              <span className="model-settings-identity"><AiBrandIcon brand="chatgpt" />{item.label}</span>
              <Button className="model-settings-button" disabled={accountBusy || attempt !== null} onClick={() => void (item.credential === "configured" ? signOut(item.id) : startSignIn(item.id))}>
                {item.credential === "configured" ? messages.signOut : messages.signInAgain}
              </Button>
            </li>)}
          </ul>}
          {attempt && <div className="model-settings-actions">
            <p className="model-settings-muted" role="status">{messages.waitingForSignIn}</p>
            <Button className="model-settings-button" disabled={accountBusy} onClick={() => void cancelSignIn()}>{messages.cancel}</Button>
          </div>}
          {accountNotice && ("failure" in accountNotice
            ? <p className={modelSettingsErrors} role="alert">{messages.modelFailures[accountNotice.failure]}</p>
            : <p className="model-settings-muted" role="status">{messages[accountNotice.message]}</p>)}
        </section>

        <section className="model-settings-section" aria-labelledby={`${ids}-providers`}>
          <div className="model-settings-header">
            <h3 id={`${ids}-providers`}>{messages.customProviders}</h3>
            <Button className="model-settings-button" data-testid="add-model-provider" disabled={editor !== null || removing || confirmRemoval !== null} onClick={() => setEditor("new")}>
              {messages.addProvider}
            </Button>
          </div>
          {providers.length > 0 && <ul className="model-settings-list">
            {providers.map((item) => <li className="model-settings-row" key={item.id}>
              <div className="model-settings-identity">
                <strong>{item.label}</strong>
                <div className="model-settings-provider-meta model-settings-muted">
                  <span>{messages.protocols[item.protocol]}</span>
                  <span>{item.credential === "configured" ? messages.keyConfigured
                    : item.credential === "missing" ? messages.keyMissing : messages.noKey}</span>
                </div>
              </div>
              <div className="model-settings-actions">
                <Button className="model-settings-button" disabled={editor !== null || removing || confirmRemoval !== null} onClick={() => setEditor(item.id)}>
                  {messages.editProvider}
                </Button>
                <Button className="model-settings-button" data-variant={confirmRemoval === item.id ? "danger" : undefined}
                  disabled={editor !== null || removing || (confirmRemoval !== null && confirmRemoval !== item.id)}
                  onClick={() => { if (confirmRemoval === item.id) void removeProvider(item.id); else setConfirmRemoval(item.id); }}>
                  {confirmRemoval === item.id ? messages.confirmRemove : messages.removeProvider}
                </Button>
                {confirmRemoval === item.id && <Button className="model-settings-button" disabled={removing} onClick={() => setConfirmRemoval(null)}>{messages.cancel}</Button>}
              </div>
            </li>)}
          </ul>}
          {editor !== null && <ProviderEditor key={editor} connection={editedProvider} configuration={configuration} messages={messages} onConfiguration={onConfiguration} close={() => setEditor(null)} />}
          {providerError && <p className={modelSettingsErrors} role="alert">{messages.modelFailures[providerError]}</p>}
        </section>

        <section className="model-settings-section" aria-labelledby={`${ids}-connection`}>
          <h3 id={`${ids}-connection`}>{messages.modelConnection}</h3>
          <div className="model-settings-actions">
            <ModelPicker configuration={configuration} selected={selected} messages={messages} onChange={setChosenModel} triggerTestId="check-model-picker" />
            <Button className="model-settings-button" data-testid="check-model-connection" disabled={!selectedExists || check?.status === "pending"} onClick={() => void checkConnection()}>
              {check?.status === "pending" ? messages.testingConnection : messages.testConnection}
            </Button>
          </div>
          <p className="model-settings-muted">{messages.testUsesQuota}</p>
          {check?.key === modelKey(selected) && check.status !== "pending" && (check.status === "success"
            ? <p className="model-settings-muted" role="status">{messages.testSucceeded}</p>
            : <p className={modelSettingsErrors} role="alert">{messages.modelFailures[check.status]}</p>)}
        </section>
      </>}
    </section>
  );
}
