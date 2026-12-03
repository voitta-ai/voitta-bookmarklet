// Global tab — provider, API key, model, layout, theme.
//
// Extracted from the original single-tab SettingsView. Identical
// behaviour: per-provider api_keys + models so flipping providers
// preserves the saved key of the previous one (it reappears as a
// ``●●●● (saved)`` placeholder).

import { useEffect, useState } from "react";
import {
  AGENT_SDK_PROVIDER,
  apiKeyProblem,
  bootstrapSettings,
  saveSettings,
  type Layout,
  type ProviderId,
  type SettingsPatch,
  type Theme,
} from "../lib/settings";
import {
  fetchModels,
  getCachedModels,
  type ModelCatalog,
} from "../lib/models";
import { useSettings } from "../lib/useSettings";

export const PROVIDERS: { id: ProviderId; label: string }[] = [
  { id: "anthropic", label: "Anthropic (Claude)" },
  { id: "openai", label: "OpenAI (ChatGPT)" },
  { id: "gemini", label: "Google (Gemini)" },
  { id: "requesty", label: "Requesty (router)" },
  { id: "openrouter", label: "OpenRouter (router)" },
  { id: "nvidia", label: "NVIDIA (build.nvidia.com)" },
  { id: "codex", label: "Codex (ChatGPT subscription)" },
];

const MODEL_FILTER_THRESHOLD = 20;

const TOKENS_MIN = 256;
const TOKENS_MAX = 200000;
const ITERS_MIN = 1;
const ITERS_MAX = 200;

/** Typed text -> integer within [min, max]; ``fallback`` when not a number. */
function clampInt(text: string, min: number, max: number, fallback: number): number {
  const n = Math.round(Number(text));
  if (text.trim() === "" || !Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

const KEY_PLACEHOLDER: Record<ProviderId, string> = {
  anthropic: "sk-ant-...",
  openai: "sk-...",
  gemini: "AIza...",
  requesty: "sk-...",
  openrouter: "sk-or-...",
  nvidia: "nvapi-...",
  codex: "", // ChatGPT subscription via the codex CLI — no API key field
  claude_code: "", // subscription brain — no API key field
};

interface Props {
  backendOrigin: string;
}

export default function GlobalSettings({ backendOrigin }: Props) {
  const cached = useSettings();
  const [provider, setProvider] = useState<ProviderId>(cached.provider);
  const [models, setModels] = useState<Record<string, string>>(cached.models);
  const [layout, setLayout] = useState<Layout>(cached.layout);
  const [theme, setTheme] = useState<Theme>(cached.theme);
  // Kept as typed text and clamped on blur / save: clamping on every
  // keystroke made it impossible to backspace through a value below the min.
  const [maxToolIters, setMaxToolIters] = useState<string>(String(cached.max_tool_iterations));
  const [maxTokens, setMaxTokens] = useState<string>(String(cached.max_tokens));
  const [apiKey, setApiKey] = useState("");
  const [hasKey, setHasKey] = useState<Record<string, boolean>>(cached.has_api_keys);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ text: string; err: boolean } | null>(null);
  // Model catalog for the currently-selected provider. Seeded from the
  // module cache for an instant first paint, then revalidated over the wire.
  const [catalog, setCatalog] = useState<ModelCatalog>(() => getCachedModels(provider));
  const [modelsLoading, setModelsLoading] = useState(false);

  async function loadModels(p: ProviderId, opts: { force?: boolean } = {}) {
    setModelsLoading(true);
    // Show whatever we already have cached for this provider immediately.
    setCatalog(getCachedModels(p));
    try {
      const next = await fetchModels(backendOrigin, p, opts);
      // Guard against a stale response if the provider changed mid-flight.
      setProvider((cur) => {
        if (cur === p) setCatalog(next);
        return cur;
      });
    } finally {
      setModelsLoading(false);
    }
  }

  // Clear the in-flight unsaved key when switching providers so a
  // half-pasted key for OpenAI doesn't end up saved under Anthropic.
  useEffect(() => setApiKey(""), [provider]);
  const [modelFilter, setModelFilter] = useState("");
  useEffect(() => setModelFilter(""), [provider]);

  // Fetch the catalog whenever the selected provider changes (also fires on
  // mount / panel-open). Cache-first on the backend, so this is cheap.
  useEffect(() => {
    void loadModels(provider);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider]);

  useEffect(() => {
    setProvider(cached.provider);
    setModels(cached.models);
    setLayout(cached.layout);
    setTheme(cached.theme);
    setMaxToolIters(String(cached.max_tool_iterations));
    setMaxTokens(String(cached.max_tokens));
    setHasKey(cached.has_api_keys);
  }, [cached]);

  async function onSave() {
    setSaving(true);
    setStatus(null);
    const patch: SettingsPatch = { provider, layout, theme };
    // Send a limit only when it was edited, so saving an unrelated setting
    // never re-clamps a value saved earlier outside today's range.
    if (maxToolIters !== String(cached.max_tool_iterations)) {
      patch.max_tool_iterations = clampInt(maxToolIters, ITERS_MIN, ITERS_MAX, cached.max_tool_iterations);
    }
    if (maxTokens !== String(cached.max_tokens)) {
      patch.max_tokens = clampInt(maxTokens, TOKENS_MIN, TOKENS_MAX, cached.max_tokens);
    }
    if (models[provider]) patch.models = { [provider]: models[provider] };
    const key = apiKey.trim();
    const keyProblem = key ? apiKeyProblem(key) : apiKey ? "it is blank" : null;
    if (keyProblem) {
      setStatus({ text: `That is not a valid API key: ${keyProblem}. Nothing was saved.`, err: true });
      setSaving(false);
      return;
    }
    if (key) patch.api_keys = { [provider]: key };
    const keyWasSet = Boolean(key);
    try {
      await saveSettings(backendOrigin, patch);
      setApiKey("");
      setStatus({ text: "Saved.", err: false });
      // A newly-saved key means the backend can now fetch a live catalog —
      // force past the TTL so the dropdown updates immediately.
      if (keyWasSet) void loadModels(provider, { force: true });
    } catch (err) {
      setStatus({ text: err instanceof Error ? err.message : `Error: ${err}`, err: true });
    } finally {
      setSaving(false);
    }
  }

  async function onClearKey() {
    setSaving(true);
    try {
      await saveSettings(backendOrigin, { api_keys: { [provider]: "" } });
      setStatus({ text: "Key cleared.", err: false });
      // No credential now → catalog reverts to the bundled snapshot.
      void loadModels(provider, { force: true });
    } catch (err) {
      setStatus({ text: `Error: ${err}`, err: true });
    } finally {
      setSaving(false);
    }
  }

  const choices = catalog.models;
  const model = models[provider] ?? "";
  // A pinned model the provider no longer offers (renamed / retired). We keep
  // the pin selectable but warn, so the user can consciously switch.
  const pinnedButGone = Boolean(model) && choices.length > 0 && !choices.includes(model);
  const effectiveDefault = catalog.default || choices[0] || "";
  // Router catalogs run to hundreds of ids; a filter box narrows the list.
  // Every space-separated term must match. While a filter is typed the select
  // opens as a listbox of the matches, so they are visible without clicking.
  const showModelFilter = choices.length > MODEL_FILTER_THRESHOLD;
  const selectedModel = model && choices.includes(model) ? model : model ? "_custom" : effectiveDefault;
  const filterTerms = modelFilter.toLowerCase().split(/\s+/).filter(Boolean);
  const filtering = showModelFilter && filterTerms.length > 0;
  const shownChoices = filtering
    ? choices.filter((m) => filterTerms.every((t) => m.toLowerCase().includes(t)))
    : choices;
  const providerHasKey = Boolean(hasKey[provider]);
  const isBrain = provider === AGENT_SDK_PROVIDER;
  // The subscription brain is only offered when the Claude Code engine is
  // installed on this machine (Phase 4 gating).
  const providerOptions = cached.agent_sdk.available
    ? [...PROVIDERS, { id: AGENT_SDK_PROVIDER, label: "Claude (subscription)" }]
    : PROVIDERS;

  async function onDisconnectToken() {
    setSaving(true);
    try {
      await fetch(`${backendOrigin}/api/agent_sdk/disconnect`, {
        method: "POST",
        credentials: "include",
      });
      await bootstrapSettings(backendOrigin); // refresh has_token
      // Backend invalidated the claude_code catalog on disconnect; reload so
      // the dropdown reflects the snapshot instead of a stale list.
      void loadModels(provider, { force: true });
      setStatus({ text: "Disconnected.", err: false });
    } catch (err) {
      setStatus({ text: `Error: ${err}`, err: true });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="view-settings global-settings">
      <label htmlFor="vb-provider">Provider</label>
      <select
        id="vb-provider"
        value={provider}
        onChange={(e) => {
          setProvider(e.target.value as ProviderId);
          setStatus(null);
        }}
      >
        {providerOptions.map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}
            {p.id === AGENT_SDK_PROVIDER
              ? cached.agent_sdk.has_token
                ? " ✓"
                : ""
              : hasKey[p.id]
                ? " ✓"
                : ""}
          </option>
        ))}
      </select>
      <p className="muted">You can keep keys for all providers and switch any time.</p>

      {isBrain ? (
        // Subscription brain: no API key. Auth is a one-time token collected
        // in chat (claude setup-token) the first time you send a message.
        <div className="agent-sdk-auth" style={{ marginTop: 4 }}>
          {cached.agent_sdk.has_token ? (
            <div className="muted">
              ✓ Claude subscription connected.{" "}
              <button
                type="button"
                className="link-btn"
                onClick={onDisconnectToken}
                disabled={saving}
              >
                Disconnect
              </button>
              .
            </div>
          ) : (
            <p className="muted">
              No API key needed — uses your Claude Pro/Max subscription. The
              first time you send a message I'll walk you through pasting a
              one-time token (<code>claude setup-token</code>). It's stored
              locally and never shown in chat.
            </p>
          )}
        </div>
      ) : provider === "codex" ? (
        // ChatGPT subscription: credentials are the codex CLI's own
        // ~/.codex/auth.json, re-read on every request.
        <p className="muted" style={{ marginTop: 4 }}>
          {providerHasKey
            ? "✓ Signed in through the codex CLI."
            : "Not signed in. Run `codex login` in a terminal."}{" "}
          No API key needed — uses your ChatGPT plan via the <code>codex</code> CLI's login.
        </p>
      ) : (
        <>
          <label htmlFor="vb-key">API key</label>
          <input
            id="vb-key"
            type="text"
            className="secret"
            value={apiKey}
            placeholder={
              providerHasKey
                ? "●●●●●●●●●●●●●●●●  (saved — type to replace)"
                : KEY_PLACEHOLDER[provider]
            }
            onChange={(e) => setApiKey(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
          {providerHasKey && (
            <div className="muted">
              A key for {provider} is saved on disk.{" "}
              <button
                type="button"
                className="link-btn"
                onClick={onClearKey}
                disabled={saving}
              >
                Clear it
              </button>
              .
            </div>
          )}
        </>
      )}

      <div className="model-label-row" style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <label htmlFor="vb-model" style={{ marginRight: "auto" }}>
          Model
        </label>
        <button
          type="button"
          className="link-btn"
          onClick={() => void loadModels(provider, { force: true })}
          disabled={modelsLoading}
          title="Re-fetch this provider's model list"
        >
          {modelsLoading ? "Refreshing…" : "↻ Refresh"}
        </button>
      </div>
      {showModelFilter && (
        <input
          type="search"
          className="model-filter"
          value={modelFilter}
          placeholder={`Filter ${choices.length} models, e.g. "bedrock opus"`}
          onChange={(e) => setModelFilter(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          style={{ marginBottom: 4 }}
        />
      )}
      {filtering && (
        <p className="muted" style={{ margin: "0 0 4px" }}>
          {shownChoices.length
            ? `${shownChoices.length} of ${choices.length} models match. Click one to choose it.`
            : "No models match."}{" "}
          Current: <strong>{model || effectiveDefault || "none"}</strong>
        </p>
      )}
      <select
        id="vb-model"
        value={filtering && !shownChoices.includes(selectedModel) ? "" : selectedModel}
        size={filtering ? Math.max(2, Math.min(8, shownChoices.length)) : undefined}
        onChange={(e) => {
          setModels({ ...models, [provider]: e.target.value });
          setModelFilter("");
          // An earlier "Saved." no longer describes the form.
          setStatus(null);
        }}
        disabled={modelsLoading && choices.length === 0}
      >
        {choices.length === 0 && (
          <option value="">{modelsLoading ? "Loading models…" : "No models available"}</option>
        )}
        {/* While filtering, the current model is often not among the matches.
            React then marks the first option selected, so a match looks
            chosen but clicking it fires no change. This blank option takes
            that fallback instead, leaving every match unselected. */}
        {filtering && <option value="" hidden />}
        {shownChoices.map((m) => (
          <option key={m} value={m}>
            {m}
            {m === effectiveDefault ? "  (default)" : ""}
          </option>
        ))}
        {pinnedButGone && !filtering && <option value="_custom">custom: {model}</option>}
      </select>
      <p className="muted" style={{ marginTop: 4 }}>
        {catalog.error === "key_invalid" ? (
          <span className="err">
            The saved key can't be a valid key (it has spaces or non-ASCII characters), so the provider was not
            contacted. Clear it and paste the key again. Showing the{" "}
            {catalog.source === "cache" ? "last synced" : "built-in"} list.
          </span>
        ) : catalog.error === "key_rejected" ? (
          <span className="err">
            The provider rejected the saved key. Check or replace it. Showing the{" "}
            {catalog.source === "cache" ? "last synced" : "built-in"} list.
          </span>
        ) : catalog.source === "snapshot"
          ? isBrain
            ? "Built-in list (the subscription engine doesn't expose a live model list)."
            : providerHasKey
              ? "Offline list — couldn't reach the provider; showing the built-in snapshot."
              : "Built-in list. Add an API key to load this provider's live models."
          : catalog.source === "cache"
            ? "Cached list from a recent sync."
            : "Live list from the provider."}
        {pinnedButGone && (
          <>
            {" "}
            <span className="err">
              Your pinned model “{model}” is no longer offered — pick another or it falls back to{" "}
              {effectiveDefault || "the default"}.
            </span>
          </>
        )}
      </p>

      <label>Layout</label>
      <div className="radio-row">
        <label className="radio">
          <input
            type="radio"
            name="layout"
            checked={layout === "chat-right"}
            onChange={() => setLayout("chat-right")}
          />
          chat-right
        </label>
        <label className="radio">
          <input
            type="radio"
            name="layout"
            checked={layout === "chat-left"}
            onChange={() => setLayout("chat-left")}
          />
          chat-left
        </label>
      </div>

      <label htmlFor="vb-theme">Theme</label>
      <select
        id="vb-theme"
        value={theme}
        onChange={(e) => setTheme(e.target.value as Theme)}
      >
        <option value="auto">Auto (follow OS)</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>

      <label htmlFor="vb-max-tokens">Max response tokens per turn</label>
      <input
        id="vb-max-tokens"
        type="number"
        min={TOKENS_MIN}
        max={TOKENS_MAX}
        step={1024}
        value={maxTokens}
        onChange={(e) => setMaxTokens(e.target.value)}
        onBlur={() => setMaxTokens(String(clampInt(maxTokens, TOKENS_MIN, TOKENS_MAX, cached.max_tokens)))}
      />
      <p className="muted">
        Per-call response cap sent to the LLM as max_tokens. When the model
        hits it, the response truncates and you'll see a ⚠️ note explaining
        why. Default 24576 (~24K).
      </p>

      <label htmlFor="vb-max-tool-iters">Max tool-use iterations per turn</label>
      <input
        id="vb-max-tool-iters"
        type="number"
        min={ITERS_MIN}
        max={ITERS_MAX}
        value={maxToolIters}
        onChange={(e) => setMaxToolIters(e.target.value)}
        onBlur={() => setMaxToolIters(String(clampInt(maxToolIters, ITERS_MIN, ITERS_MAX, cached.max_tool_iterations)))}
      />
      <p className="muted">
        Hard cap on tool calls the agent can chain in a single turn before
        the loop aborts. Raise if you see ⚠️ tool-use loop exceeded warnings.
      </p>

      <div className="actions">
        <button
          className="save-btn"
          type="button"
          onClick={onSave}
          disabled={saving}
        >
          {saving ? "Saving…" : "Save"}
        </button>
        {status && (
          <span className={`status ${status.err ? "err" : ""}`}>{status.text}</span>
        )}
      </div>
    </div>
  );
}
