# Providers

## Supported providers

| Provider | Default model |
|---|---|
| `anthropic` | `claude-sonnet-4-6` |
| `openai` | `gpt-4o` |
| `gemini` | `gemini-2.0-flash-exp` |
| `requesty` | `anthropic/claude-sonnet-5` |
| `openrouter` | `anthropic/claude-sonnet-5.5` |
| `nvidia` | `nvidia/nemotron-3.5-super-vl-120b-a12b` |
| `codex` | `gpt-5.5` |
| `claude_code` | `claude-opus-5` |

## Requesty

`requesty` goes through the Requesty router's Anthropic-compatible Messages endpoint and reuses the Anthropic adapter (streaming, tool use, inline images, `cache_control`). Model ids are router-qualified: `anthropic/claude-sonnet-5`, `openai/gpt-5.5`, `vertex/gemini-2.5-pro`. The base URL defaults to `https://router.requesty.ai`; set `REQUESTY_BASE_URL` for a private deployment (a trailing `/v1` is tolerated).

## OpenRouter

`openrouter` works the same way through OpenRouter's Anthropic-compatible endpoint. Model ids are router-qualified with dotted versions: `anthropic/claude-sonnet-5.5`, `openai/gpt-5.5`. The base URL defaults to `https://openrouter.ai/api`; set `OPENROUTER_BASE_URL` to override it (a trailing `/v1` is tolerated).

## NVIDIA

`nvidia` uses the hosted models on build.nvidia.com. Create an API key there (it starts with `nvapi-`) and paste it in Settings. The endpoint, `https://integrate.api.nvidia.com/v1`, speaks only OpenAI Chat Completions, so `nvidia` has its own adapter (`backend/app/services/llm/nvidia.py`) instead of reusing the Anthropic or OpenAI one. Streaming and tool use work; images in tool results are sent as a text note, as for non-Claude router models. Model ids are vendor-qualified: `nvidia/nemotron-3.5-super-vl-120b-a12b`, `mistralai/mistral-large-4-1t-a52b`, `moonshotai/kimi-k3.1-pro`. The model list is the hosted catalog without embedding, retrieval and safety models; the catalog has no capability fields, so that filter goes by name. Set `NVIDIA_BASE_URL` to use another OpenAI-compatible NVIDIA endpoint, such as a self-hosted NIM.

## Claude (subscription)

`claude_code` runs on a Claude Pro or Max plan instead of an API key. It is not one of the API adapters above: it drives the Claude Code engine through the Claude Agent SDK, which keeps its own conversation, tool loop and session history. Voitta's tools reach it over an in-process MCP server.

### When it is offered

Settings lists **Claude (subscription)** only when the engine can run: the `claude_agent_sdk` Python package is installed and a Claude Code binary is available, either the one bundled with the SDK or a system `claude` install. When both exist, the newer one is used, because new models need a recent engine. If the entry is missing, install Claude Code or let the app's installer finish adding the SDK; no restart is needed.

### Connecting

1. In Settings, choose **Claude (subscription)**. There is no API-key field.
2. Send a message. The first turn without a valid token asks for one in the chat.
3. In a terminal, run `claude setup-token` and approve in the browser. It prints a token starting with `sk-ant-oat01-`. On a shared server, run it on your own computer.
4. Paste the token into the masked box in the chat. Voitta checks it with a short probe turn and then runs your original message.

The token is not your existing `claude` login: Voitta keeps a separate Claude Code configuration per user and does not read `~/.claude`. The token never appears in the chat or the conversation database. It is stored in a file readable only by you, under the user's data directory, and passed to the engine as `CLAUDE_CODE_OAUTH_TOKEN`. `ANTHROPIC_API_KEY` is removed from the engine's environment, because an API key would take precedence over the subscription.

When the token expires or is revoked, the next turn asks for a new one. To remove it, click **Disconnect** under the provider in Settings.

### Models and history

The model list comes from Anthropic's Models API, called with the token, so it shows the models your plan includes. Without a token, or if that call fails, Settings shows a built-in list. In this mode the conversation picker lists the engine's own sessions rather than Voitta's chat threads; picking one continues that session.

### Server mode

On a shared server each user's token and sessions are kept apart under their own data directory. Holding users' subscription tokens on a server should be checked against Anthropic's commercial terms before a commercial launch; per-user API keys are the safe default there.

## Codex (ChatGPT subscription)

`codex` runs on a ChatGPT plan instead of an API key, using the login of the `codex` CLI. It reuses the OpenAI Responses adapter against `https://chatgpt.com/backend-api/codex/responses`, with the CLI's headers (`originator: codex_cli_rs`, `ChatGPT-Account-Id`), `store: false`, no `max_output_tokens`, and `strict: false` on tools. The access token and account id are read from `$CODEX_HOME/auth.json` (default `~/.codex/auth.json`) on every request. Voitta never refreshes or writes that file: the CLI owns it, so run `codex login` (or any `codex` command) when the token expires. A warning is logged within 24h of expiry. The model list comes from the CLI's `models_cache.json` (models the plan offers). There is no API-key field in Settings.


Located at `~/.config/voitta-bookmarklet/settings.json`.

```json
{
  "provider": "anthropic",
  "api_keys": {
    "anthropic": "sk-ant-...",
    "openai": "sk-...",
    "gemini": "AIza..."
  },
  "models": {
    "anthropic": "claude-sonnet-4-6",
    "openai": "gpt-4o",
    "gemini": "gemini-2.0-flash-exp"
  },
  "layout": "chat-right",
  "theme": "auto",
  "max_tool_iterations": 25,
  "max_tokens": 24576
}
```

Only `provider` and the matching `api_keys` entry are required. All other fields have defaults.

## Changing provider at runtime

The Settings panel in the widget writes to `settings.json` via `PUT /api/settings`. Changes take effect on the next user message (the agent loop reads settings at the top of each `run_turn()` call).

## Streaming

All three providers stream. The agent loop uses `async for ev in provider.stream(request)` over `BlockStart / BlockDelta / BlockStop / MessageStop / StreamError` events defined in `app/services/llm/stream.py`. Text tokens are forwarded to Chainlit via `cl.Message.stream_token()`.

## Tool results with images

Only Anthropic supports inline image blocks in tool results (also Requesty and OpenRouter with Claude models; for other models the routers are not trusted to pass them). When a screenshot is captured and the active provider is neither Anthropic nor a router with a Claude model, the agent injects a note: `"N image(s) captured but current provider doesn't accept inline images — switch to Anthropic to view them"`.

## Agent-loop caps

- `max_tool_iterations` — maximum tool-use cycles per user turn (default 25). When hit, the model sees a warning message.
- `max_tokens` — max assistant tokens per LLM call (default 24576). When hit, Chainlit surfaces a truncation warning.

Both are readable/writable from the Settings → Global tab.
