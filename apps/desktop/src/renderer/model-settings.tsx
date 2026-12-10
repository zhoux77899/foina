import { useEffect, useEffectEvent, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { CloudDownloadIcon, ServerStack01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type {
  ChatGptConnection, CustomConnection, CustomProviderInput, ModelCommand, ModelConfiguration, ModelFailure, ModelOption, ModelProtocol,
} from "../../../../packages/runtime/src/conversation";
import type { DesktopModelResult } from "../shared/desktop";
import { accountLabel } from "./account-label";
import { AiBrandIcon } from "./ai-icons";
import { Button, IconButton } from "./board-ui/buttons";
import { Select, SelectItem } from "./board-ui/select";
import { Tooltip } from "./board-ui/tooltip";
import { AddGlyph, DismissGlyph, DownGlyph } from "./icons";
import type { Messages } from "./messages";
import { ModelPicker } from "./model-picker";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./shadcn-ui/collapsible";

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

function DiscoverGlyph({ className }: { className?: string }) {
  return <HugeiconsIcon icon={CloudDownloadIcon} className={className ?? "glyph"} size={16} strokeWidth={1.65} aria-hidden />;
}

function ProviderGlyph() {
  return <HugeiconsIcon icon={ServerStack01Icon} className="glyph" strokeWidth={1.65} aria-hidden />;
}

function matchesEndpoint(configured: string, input: string) {
  try {
    return new URL(input.trim()).href.replace(/\/+$/, "") === configured;
  } catch {
    return false;
  }
}

type ModelField = { key: number; id: string; source?: ModelOption };

function ProviderEditor({ connection, messages, onConfiguration, close }: {
  connection?: CustomConnection;
  messages: Messages;
  onConfiguration: (configuration: ModelConfiguration) => void;
  close: () => void;
}) {
  const idPrefix = useId();
  const [label, setLabel] = useState(connection?.label ?? "");
  const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? "");
  const [protocol, setProtocol] = useState(connection?.protocol ?? defaultProtocol);
  const [apiKey, setApiKey] = useState("");
  const [savedKeyRemoved, setSavedKeyRemoved] = useState(false);
  const [fields, setFields] = useState<ModelField[]>(() => (connection?.models ?? []).map((source, key) => ({ id: source.id, source, key })));
  const nextFieldKey = useRef(fields.length);
  const [catalog, setCatalog] = useState<ModelOption[] | null>(null);
  const [pending, setPending] = useState<"save" | "discover" | null>(null);
  const [error, setError] = useState<ModelFailure | "draft-discovery-unavailable" | null>(null);
  const usedKeyAuthentication = connection?.auth === "api-key";
  const hasSavedKey = connection?.credential === "configured";
  const savedKey = hasSavedKey && !savedKeyRemoved;
  const reusableKey = savedKey && connection.protocol === protocol && matchesEndpoint(connection.baseUrl, baseUrl);
  const enteredKey = apiKey.trim();
  const needsKeyDecision = savedKey && !reusableKey && !enteredKey;
  const models = fields.flatMap(({ id, source }) => {
    const modelId = id.trim();
    return modelId ? [{ id: modelId, label: source?.id === modelId ? source.label : modelId }] : [];
  });
  const remainingModels = catalog?.filter((item) => !models.some((model) => model.id === item.id)) ?? [];
  const duplicateModel = new Set(models.map(({ id }) => id)).size !== models.length;
  const busy = pending !== null;
  const canSubmit = Boolean(label.trim() && baseUrl.trim()) && !busy && !needsKeyDecision && !duplicateModel;

  function addModel(source?: ModelOption) {
    const field = { id: source?.id ?? "", source, key: nextFieldKey.current++ };
    setFields((previous) => [...previous, field]);
  }

  async function submit(action: "save" | "discover") {
    if (!canSubmit) return;
    const provider: CustomProviderInput = {
      id: connection?.id,
      label: label.trim(),
      baseUrl: baseUrl.trim(),
      protocol,
      auth: enteredKey || (usedKeyAuthentication && !savedKeyRemoved) ? "api-key" : "none",
      models,
      ...(enteredKey ? { apiKey: enteredKey } : {}),
    };
    setPending(action);
    setError(null);
    try {
      if (action === "discover") {
        setCatalog(null);
        const result = await command({ action: "discover-provider-draft", provider });
        if (result.status === "models") setCatalog(result.models);
        else setError(result.status === "draft-discovery-unavailable" ? result.status : failureOf(result));
        return;
      }
      const result = await command({ action: "save-provider", provider });
      if (result.status === "configuration") {
        onConfiguration(result.configuration);
        close();
      } else setError(failureOf(result));
    } finally {
      setPending(null);
    }
  }

  function saveForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submit("save");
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
        <label className="model-settings-field">
          <span>{savedKey ? messages.replaceApiKey : messages.apiKey}</span>
          <input disabled={busy} type="password" autoComplete="new-password" value={apiKey}
            aria-describedby={usedKeyAuthentication && !enteredKey ? `${idPrefix}-saved-key` : undefined}
            onChange={(event) => { setApiKey(event.target.value); setCatalog(null); }} />
        </label>
        {usedKeyAuthentication && (
          <div className="model-settings-credential">
            <p id={`${idPrefix}-saved-key`} className={needsKeyDecision ? modelSettingsErrors : "model-settings-muted"}>
              {hasSavedKey && savedKeyRemoved ? messages.savedKeyRemovalPending
                : savedKeyRemoved ? messages.noKey : needsKeyDecision ? messages.changedEndpointKey
                  : hasSavedKey ? messages.keyConfigured : messages.keyMissing}
            </p>
            <Button className="model-settings-button" disabled={busy} onClick={() => {
              setSavedKeyRemoved(!savedKeyRemoved);
              setApiKey("");
              setCatalog(null);
            }}>{hasSavedKey
                ? (savedKeyRemoved ? messages.keepSavedKey : messages.removeSavedKey)
                : (savedKeyRemoved ? messages.useApiKey : messages.useWithoutApiKey)}</Button>
          </div>
        )}
      </div>

      <div className="model-settings-selection" role="group" aria-labelledby={`${idPrefix}-models`}>
        <div className="model-settings-header">
          <span id={`${idPrefix}-models`}>{messages.models}</span>
          <div className="model-settings-actions">
            <IconButton className="model-settings-button model-settings-icon" icon={DiscoverGlyph} label={messages.discoverModels}
              data-testid="discover-provider-models" disabled={!canSubmit}
              onClick={(event) => { if (event.currentTarget.form?.reportValidity()) void submit("discover"); }} />
            <IconButton className="model-settings-button model-settings-icon" icon={AddGlyph} label={messages.addModel}
              data-testid="add-provider-model-id" disabled={busy} onClick={() => addModel()} />
          </div>
        </div>
        {fields.length > 0 && (
          <ul className="model-settings-models">
            {fields.map((field) => (
              <li className="model-settings-model-field" key={field.key}>
                <label className="model-settings-field">
                  <span className="sr-only">{messages.modelId}</span>
                  <input autoFocus={!field.id} disabled={busy} spellCheck={false} placeholder={messages.modelId} maxLength={256}
                    value={field.id} onChange={(event) => {
                      const id = event.target.value;
                      setFields((previous) => previous.map((model) => model.key === field.key ? { ...model, id } : model));
                    }} onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }} />
                </label>
                <IconButton className="model-settings-button model-settings-icon" icon={DismissGlyph}
                  label={field.id ? messages.removeModel(field.id) : messages.removeEmptyModel} disabled={busy}
                  onClick={() => setFields((previous) => previous.filter(({ key }) => key !== field.key))} />
              </li>
            ))}
          </ul>
        )}
        {duplicateModel && <p className={modelSettingsErrors} role="alert">{messages.duplicateModelId}</p>}
        {catalog !== null && (remainingModels.length > 0 ? <div className="model-settings-field">
          <span id={`${idPrefix}-catalog`}>{messages.discoveredModels}</span>
          <Select aria-labelledby={`${idPrefix}-catalog`} triggerTestId="provider-discovered-models" placeholder={messages.addModel} value={null} pending={false} isDisabled={busy} onChange={(value) => {
            const model = remainingModels.find(({ id }) => id === value);
            if (model) addModel(model);
          }}>
            {remainingModels.map((model) => <SelectItem key={model.id} id={model.id}>{model.label}</SelectItem>)}
          </Select>
        </div> : <p className="model-settings-muted" role="status">{messages.catalogEmpty}</p>)}
        {pending === "discover" && <p className="model-settings-muted" role="status">{messages.discoveringModels}</p>}
      </div>

      {error && <p className={modelSettingsErrors} role="alert">
        {error === "draft-discovery-unavailable" ? messages.draftDiscoveryUnavailable : messages.modelFailures[error]}
      </p>}
      <div className="model-settings-actions model-settings-footer">
        <Button className="model-settings-button" disabled={busy} onClick={close}>{messages.cancel}</Button>
        <Button className="model-settings-button" data-variant="primary" type="submit" disabled={!canSubmit}>
          {messages.saveProvider}
        </Button>
      </div>
    </form>
  );
}

function ConnectionCheckDisclosure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Collapsible className="model-settings-check-disclosure">
      <CollapsibleTrigger data-testid="connection-check-toggle"
        render={<Button className="model-settings-button model-settings-check-toggle" />}>
        <span>{label}</span>
        <DownGlyph />
      </CollapsibleTrigger>
      <CollapsibleContent keepMounted className="model-settings-check-panel" data-testid="connection-check-panel">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}

function ConnectionCheck({ connection, configuration, messages, disabled = false }: {
  connection: CustomConnection | ChatGptConnection;
  configuration: ModelConfiguration;
  messages: Messages;
  disabled?: boolean;
}) {
  const { id: connectionId, models } = connection;
  const [modelId, setModelId] = useState<string>();
  const [check, setCheck] = useState<{ modelId: string; status: "pending" | "success" | ModelFailure }>();
  const recentModelId = configuration.recentModel?.connectionId === connectionId ? configuration.recentModel.modelId : undefined;
  const selected = models.find(({ id }) => id === modelId) ?? models.find(({ id }) => id === recentModelId) ?? models[0];
  const active = check?.modelId === selected?.id ? check?.status : undefined;
  const pending = check?.status === "pending";

  async function checkConnection() {
    if (!selected || pending) return;
    setCheck({ modelId: selected.id, status: "pending" });
    const result = await command({ action: "check-connection", model: { connectionId, modelId: selected.id } });
    setCheck({ modelId: selected.id, status: result.status === "success" ? "success" : failureOf(result) });
  }

  return (
    <>
      <div className="model-settings-actions model-settings-check">
        {models.length > 1 && selected && (
          <ModelPicker configuration={configuration} connections={[connectionId]} selected={{ connectionId, modelId: selected.id }}
            messages={messages} onChange={(model) => { setModelId(model.modelId); setCheck(undefined); }}
            triggerTestId="check-model-picker" pending={pending} />
        )}
        <Tooltip trigger={(
          <Button className="model-settings-button" data-testid="check-model-connection" disabled={disabled || pending || !selected}
            onClick={() => void checkConnection()}>
            {pending ? messages.testingConnection : messages.testConnection}
          </Button>
        )}>{messages.testUsesQuota}</Tooltip>
      </div>
      {active && active !== "pending" && (active === "success"
        ? <p className="model-settings-muted" role="status">{messages.testSucceeded}</p>
        : <p className={modelSettingsErrors} role="alert">{messages.modelFailures[active]}</p>)}
    </>
  );
}

function SubscriptionAccountRow({ account, configuration, messages, disabled, reload, onToggleSignIn }: {
  account: ChatGptConnection;
  configuration: ModelConfiguration;
  messages: Messages;
  disabled: boolean;
  reload: () => void;
  onToggleSignIn: () => void;
}) {
  const [refresh, setRefresh] = useState<"pending" | ModelFailure | null>(null);
  const signedIn = account.credential === "configured";
  const refreshing = refresh === "pending";

  async function refreshCatalog() {
    if (refreshing || disabled) return;
    setRefresh("pending");
    const result = await command({ action: "discover-models", connectionId: account.id });
    if (result.status === "models") {
      setRefresh(null);
      reload();
    } else setRefresh(failureOf(result));
  }

  return (
    <li className="model-settings-row" data-testid="subscription-account-row">
      <div className="model-settings-row-heading">
        <span className="model-settings-identity">{accountLabel(account, configuration.connections)}</span>
        <Button className="model-settings-button" disabled={disabled || refreshing} onClick={onToggleSignIn}>
          {signedIn ? messages.signOut : messages.signInAgain}
        </Button>
      </div>
      {signedIn && (
        <ConnectionCheckDisclosure label={messages.connectionCheck}>
          {account.models.length > 0
            ? <ConnectionCheck connection={account} configuration={configuration} messages={messages} disabled={disabled} />
            : <>
              <div className="model-settings-actions model-settings-check">
                <p className="model-settings-muted" role="status">{messages.noConnectedModels}</p>
                <Button className="model-settings-button" data-testid="refresh-account-models" disabled={disabled || refreshing}
                  onClick={() => void refreshCatalog()}>{refreshing ? messages.discoveringModels : messages.retry}</Button>
              </div>
              {refresh && refresh !== "pending" && (
                <p className={modelSettingsErrors} role="alert">{messages.modelFailures[refresh]}</p>
              )}
            </>}
        </ConnectionCheckDisclosure>
      )}
    </li>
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

  const providers = configuration?.connections.filter((item): item is CustomConnection => item.kind === "custom") ?? [];
  const accounts = configuration?.connections.filter((item) => item.kind === "chatgpt") ?? [];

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
      } else setProviderError(failureOf(result));
    } finally {
      setRemoving(false);
    }
  }

  return (
    <div className="model-settings" data-testid="model-settings">
      {loadError && <div className="model-settings-actions">
        <p className={modelSettingsErrors} role="alert">{messages.settingsUnavailable}</p>
        <Button className="model-settings-button" onClick={reload}>{messages.retry}</Button>
      </div>}
      {!configuration && !loadError && <p className="model-settings-muted" role="status">{messages.loadingModelSettings}</p>}
      {configuration && <>
        <section className="model-settings-section" aria-labelledby={`${ids}-accounts`}>
          <div className="model-settings-header">
            <h2 className="model-settings-name" id={`${ids}-accounts`}><AiBrandIcon brand="chatgpt" />{messages.chatGptAccounts}</h2>
            <Button className="model-settings-button" data-testid="chatgpt-sign-in" disabled={accountBusy || attempt !== null} onClick={() => void startSignIn()}>
              {messages.signIn}
            </Button>
          </div>
          {accounts.length > 0 && <ul className="model-provider-card model-settings-subscription-list" data-testid="model-provider-card">
            {accounts.map((account) => <SubscriptionAccountRow key={account.id} account={account} configuration={configuration}
              messages={messages} disabled={accountBusy || attempt !== null} reload={reload}
              onToggleSignIn={() => void (account.credential === "configured" ? signOut(account.id) : startSignIn(account.id))} />)}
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
            <h2 id={`${ids}-providers`}>{messages.customProviders}</h2>
            <Button className="model-settings-button" data-testid="add-model-provider" disabled={editor !== null || removing || confirmRemoval !== null} onClick={() => setEditor("new")}>
              {messages.addProvider}
            </Button>
          </div>
          {(providers.length > 0 || editor === "new") && <ul className="model-settings-list model-settings-provider-list">
            {providers.map((item) => <li className="model-provider-card" key={item.id} data-testid="custom-provider-row">
              <div className="model-settings-row-heading">
                <div className="model-settings-identity">
                  <h3 className="model-settings-name"><ProviderGlyph /><span>{item.label}</span></h3>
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
                    onClick={() => {
                      if (confirmRemoval === item.id) void removeProvider(item.id);
                      else {
                        setProviderError(null);
                        setConfirmRemoval(item.id);
                      }
                    }}>
                    {confirmRemoval === item.id ? messages.confirmRemove : messages.removeProvider}
                  </Button>
                  {confirmRemoval === item.id && <Button className="model-settings-button" disabled={removing} onClick={() => setConfirmRemoval(null)}>{messages.cancel}</Button>}
                </div>
              </div>
              {item.credential !== "missing" && item.models.length > 0 && editor !== item.id && (
                <ConnectionCheckDisclosure label={messages.connectionCheck}>
                  <ConnectionCheck connection={item} configuration={configuration} messages={messages} disabled={confirmRemoval === item.id} />
                </ConnectionCheckDisclosure>
              )}
              {editor === item.id && <ProviderEditor connection={item} messages={messages}
                onConfiguration={onConfiguration} close={() => setEditor(null)} />}
              {confirmRemoval === item.id && providerError && <p className={modelSettingsErrors} role="alert">{messages.modelFailures[providerError]}</p>}
            </li>)}
            {editor === "new" && <li className="model-provider-card">
              <ProviderEditor messages={messages} onConfiguration={onConfiguration} close={() => setEditor(null)} />
            </li>}
          </ul>}
        </section>
      </>}
    </div>
  );
}
