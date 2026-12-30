# Voitta Bookmarklet

An AI assistant you open on any web page with a **Chrome extension** or a
bookmarklet. It reads the page you are on, runs Python for analysis and
reports, and keeps your conversations and projects on your own machine. Bring
your own model: an Anthropic, OpenAI, Gemini, Requesty, OpenRouter or NVIDIA
API key, or a Claude subscription.

**Two ways to open it**, both connected to the same local backend:

- **Chrome extension (recommended for now):** needs no certificates or pop-up
  windows, and also works on pages whose Content-Security-Policy blocks
  bookmarklets. Download `voitta-extension-X.Y.Z.zip` from the
  [latest release](https://github.com/voitta-ai/voitta-bookmarklet/releases/latest)
  and follow [Install the Chrome extension](#install-the-chrome-extension).
- **Bookmarklet:** still works. Use it in another browser, with a shared server,
  or if you can't load an unpacked extension. See
  [Alternative: the bookmarklet](#alternative-the-bookmarklet).

## Contents

- [Quick start (Docker)](#quick-start-docker)
- [First run](#first-run)
  - [Install the Chrome extension](#install-the-chrome-extension)
  - [Optional: stories for the test recorder](#optional-stories-for-the-test-recorder)
  - [Choose a model](#choose-a-model)
  - [Alternative: the bookmarklet](#alternative-the-bookmarklet)
  - [Optional: HTTPS for the standard bookmarklet](#optional-https-for-the-standard-bookmarklet)
- [Other ways to run it](#other-ways-to-run-it)
  - [From source (macOS or Linux)](#from-source-macos-or-linux)
  - [macOS menu-bar app](#macos-menu-bar-app)
  - [Shared server with accounts (Docker)](#shared-server-with-accounts-docker)
  - [Sites Voitta may run on](#sites-voitta-may-run-on)
- [Upgrade, back up, remove](#upgrade-back-up-remove)
- [Configuration](#configuration)
- [Development](#development)
  - [Layout](#layout)
  - [lib-sources: vendored libraries](#lib-sources-vendored-libraries)
  - [RAG](#rag)
  - [MCP endpoint](#mcp-endpoint)
  - [Docs](#docs)
  - [Tests](#tests)
- [License](#license)

## Quick start (Docker)

You need Docker (Docker Desktop, Rancher Desktop, or Docker Engine on Linux).
Nothing else is installed on your machine.

```bash
docker run -d --name voitta-bookmarklet --restart unless-stopped \
  -p 127.0.0.1:12358:12358 -p 127.0.0.1:12359:12359 \
  -v voitta-bookmarklet-data:/data \
  ghcr.io/voitta-ai/voitta-bookmarklet:latest
```

Then continue with [First run](#first-run).

- Keep the `127.0.0.1:` prefix on both ports. A single-user install has no
  login, so it must not be reachable from other machines.
- Everything you create (conversations, projects, scripts, settings, API
  keys) lives in the `voitta-bookmarklet-data` volume, not in the container.
- To build the image yourself instead of pulling it:
  `git clone https://github.com/voitta-ai/voitta-bookmarklet && cd voitta-bookmarklet && docker build -t voitta-bookmarklet .`,
  then use `voitta-bookmarklet` as the image name above.

## First run

### Install the Chrome extension

The extension needs Chrome 135 or later. Get it at the version your backend
runs, in one of two ways:

- Download `voitta-extension-X.Y.Z.zip` from that version's
  [release](https://github.com/voitta-ai/voitta-bookmarklet/releases) and
  unzip it. It holds one folder, `voitta-extension/`. Releases after 0.3.0
  have it.
- Or build it in a checkout of this repo (with Node.js 20+):

  ```bash
  ./extension/build.sh        # builds the widget into extension/
  ```

1. Open `chrome://extensions`, turn on **Developer mode**, click **Load
   unpacked** and select the folder: `voitta-extension/` from the zip, or
   `extension/` in the checkout. The card should show the ID
   `cgcipboiieipdcbonhefjcgcikliboic`, the one the backend trusts by default.
2. On that card, click **Details** and turn on **Allow User Scripts**. The
   assistant needs it to act (click, type) on pages whose
   Content-Security-Policy forbids `eval`. Reading a page works without it.
3. Open any page, click the **Voitta** icon in the toolbar, and click
   **Allow** the first time on a site. The assistant panel opens beside the
   page.

The extension can also record a manual test of a site, with steps and pictures,
with the red circle in the panel's header, and ask the assistant about it. The
[step-by-step guide](docs/10-test-recorder.md) has pictures and all the settings.

The extension talks to `http://127.0.0.1:12359`, the plain-HTTP port that the
Docker quick start and `./start.sh` serve. To use another address, right-click
the Voitta icon and choose **Options**. That page is the extension's own: the
backend address is not in the assistant's Settings. The extension has not been
tried with a shared server yet.

If the panel opens but its status dot stays grey and messages get no reply,
the backend is older than the extension: upgrade it. After you upgrade Voitta,
bring the extension to the same version, because it carries its own copy of
the widget: replace the `voitta-extension/` folder, in the same place, with
the one from the new release's zip, or run `./extension/build.sh` again. Then
click reload on the extension's card.
[`extension/README.md`](extension/README.md) has the details and the limits.

### Optional: stories for the test recorder

If your project keeps numbered stories in a GitHub repository, the recorder can
offer them in a list and fill in what should happen. In the panel's Settings,
open **Plugins**, click **test-stories**, add your site's host under **Yours**,
and enter the repository, branch and folder. Without this,
the recorder has no list. The [guide](docs/10-test-recorder.md#3-connect-your-stories-optional)
shows it with pictures.

A private repository needs a GitHub token. On GitHub, open **Settings →
Developer settings → Personal access tokens → Fine-grained tokens → Generate new
token**, and choose:

| Field | Value |
| --- | --- |
| Resource owner | the account or organization that owns the repository |
| Repository access | **Only select repositories**, and that one repository |
| **Contents** permission | **Read-only**: lists the stories |
| **Issues** permission | **Read and write**, only if you want to create issues or post results as comments |

GitHub adds **Metadata: Read-only** by itself. Nothing else is needed. An
organization can require an owner's approval before the token works. Outside
collaborators can't use a fine-grained token for an organization's repository.
They need a classic token with the `repo` scope, which reaches every repository
they can open, with write access.

The token is stored in plain text in `settings.json`, like the API keys, and is
sent only to `api.github.com`. The page format and the details are in
[`plugins/test-stories/docs/test-stories.md`](plugins/test-stories/docs/test-stories.md).

### Choose a model

The first time it opens, the panel shows Settings (the gear icon brings it
back later). Pick a provider and paste its API key. Anthropic, OpenAI, Google
Gemini, Requesty, OpenRouter and NVIDIA are supported. If you have a Claude Pro or Max
subscription, choose **Claude (subscription)** if it is listed, and paste a
token from `claude setup-token` when the chat asks for it. It is listed when
Claude Code is available; see `docs/03-providers.md`.

Keys are stored in `settings.json` in your data directory (the data volume
under Docker).

### Alternative: the bookmarklet

Open <http://127.0.0.1:12358/bookmarklets>. It offers two bookmarklets. Drag
the one you need to your bookmarks bar:

- **Voitta (Salesforce)**, the bridge bookmarklet, works without
  certificates. It opens a small popup window that relays to the backend, so
  allow pop-ups for the site the first time. **Use this one with Docker
  unless you set up HTTPS.**
- **Voitta**, the standard bookmarklet, loads the assistant straight into the
  page. Browsers block a web page from loading scripts from `http://127.0.0.1`,
  so this one needs [HTTPS](#optional-https-for-the-standard-bookmarklet).

Click the bookmarklet on any page. The assistant panel opens beside it. Some
pages refuse both bookmarklets: their Content-Security-Policy blocks the
standard bookmarklet's script and the `eval` that the bridge bookmarklet
needs. On such a page a click shows no assistant; use the
[Chrome extension](#install-the-chrome-extension).

### Optional: HTTPS for the standard bookmarklet

Use [mkcert](https://github.com/FiloSottile/mkcert) to create a certificate
your browser trusts for `127.0.0.1`, and mount it into the container:

```bash
mkcert -install                        # once per machine
mkdir -p ~/.voitta-certs && cd ~/.voitta-certs
mkcert -cert-file 127.0.0.1+1.pem -key-file 127.0.0.1+1-key.pem 127.0.0.1 localhost

docker rm -f voitta-bookmarklet
docker run -d --name voitta-bookmarklet --restart unless-stopped \
  -p 127.0.0.1:12358:12358 -p 127.0.0.1:12359:12359 \
  -v voitta-bookmarklet-data:/data \
  -v ~/.voitta-certs:/app/backend/certs:ro \
  ghcr.io/voitta-ai/voitta-bookmarklet:latest
```

The backend then serves `https://127.0.0.1:12358`. Open
<https://127.0.0.1:12358/bookmarklets> again and drag the standard
bookmarklet. The bridge port, 12359, stays plain HTTP by design.

## Other ways to run it

### From source (macOS or Linux)

Needs Python 3.11+, Node.js 20+ and git.

```bash
git clone https://github.com/voitta-ai/voitta-bookmarklet
cd voitta-bookmarklet
git submodule update --init --recursive --depth 1   # optional: source for the code RAG corpus
./build.sh                                          # frontend bundle + backend venv
./start.sh                                          # http://127.0.0.1:12358
```

For the standard bookmarklet, create the TLS pair in `backend/certs/` before
`./start.sh`. The pair is per-machine and git-ignored:

```bash
mkcert -install
mkdir -p backend/certs && (cd backend/certs && \
  mkcert -cert-file 127.0.0.1+1.pem -key-file 127.0.0.1+1-key.pem 127.0.0.1 localhost)
```

Data defaults to `~/Library/Application Support/Voitta Bookmarklet/backend`. Set
`VOITTA_DATA_ROOT` to put it elsewhere.

On macOS, `./launchd.sh install` keeps the server running. It registers a per-user
LaunchAgent that starts `./start.sh` at login and restarts it if it exits. If a
`./start.sh` you started by hand still holds port 12358 or 12359, `install` refuses
and names its pid. The job gets launchd's environment (`launchctl setenv`), not
your shell's. Logs go to `~/Library/Logs/voitta-bookmarklet/server.log`.
`./launchd.sh status` shows the job and `./launchd.sh uninstall` removes it. The
agent points at this checkout, so uninstall it before you move or delete the
checkout.

#### Moving from Docker to source

Run from source instead of Docker when the assistant needs the host itself.
For example, the Claude Code session tools (`list_claude_sessions`,
`message_claude_session`, see `docs/04-tool-catalog.md`) need to see the Claude
Code sessions on your Mac, and the container cannot. The trade-off is isolation:
in Docker, scripts the assistant runs reach only the container and its volume.
From source they are ordinary Python under your user account.

To carry your data over (settings, API keys, chats, projects, approved sites):

```bash
docker stop voitta-bookmarklet
docker update --restart=no voitta-bookmarklet       # keep it from taking the ports at login
D="$HOME/Library/Application Support/Voitta Bookmarklet/backend"
mkdir -p "$D" ~/.config/voitta-bookmarklet
docker run --rm -v voitta-bookmarklet-data:/data alpine tar cf - -C /data . | tar xf - -C "$D"
mv "$D/config/settings.json" ~/.config/voitta-bookmarklet/ && rm -rf "$D/config" "$D/build-tmp"
# Mark both folders as already migrated, or the first start moves them aside (see below).
echo docker-volume > "$HOME/Library/Application Support/Voitta Bookmarklet/.brand-migrated"
echo docker-volume > ~/.config/voitta-bookmarklet/.brand-migrated
./build.sh && ./launchd.sh install
```

The volume stays as it was, as a backup. The markers matter because the first
start runs `app.brand_migration`, which moves any folder without one to
`*.legacy`. If an install under an older name (Voitta Compute) is on the Mac,
it also moves that old data into place. Either way the data you just copied is
no longer the data in use. If that happened, stop the server, swap the folders
back by hand, add the markers, and start again.

### macOS menu-bar app

`./tray.sh` runs the same backend from a menu-bar icon. The menu has About,
Open, Copy bookmarklet, Settings (with the MCP-debug toggle), Show data
folder, (Re)create TLS certs, Reset and Quit. `./build_app.sh` packages it as
`Voitta Bookmarklet.app`. See [OPERATIONS.md §15](OPERATIONS.md#15-packaging--release).

### Shared server with accounts (Docker)

With a Google sign-in client configured, the server is **invite only**: an admin
adds people by email in **Settings → Users**, and each person signs in with Google
or with a password, whichever they have (same email, same account). Owners listed
in `VOITTA_OWNERS` are always admins. Each user gets their own settings, chats and
files; separation beyond that is only what the container gives you.

On the server, from a checkout of this repo behind a TLS-terminating reverse
proxy that forwards to `127.0.0.1:12358`:

```bash
cp deploy/.env.example .env && chmod 600 .env   # Google client, public URL, owners
deploy/deploy.sh v0.2.14                        # build, start, wait for /health
docker compose -f deploy/compose.yml exec -w /app/backend app \
  .venv/bin/python -m app.users seed --password 'initial-pw' alice@x.com bob@y.org
deploy/deploy.sh --rollback                     # back to the previous image
```

All user data lives in `data/` next to the checkout (mounted at `/data`); back up
that folder. `deploy/migrate-from-host.sh` copies an older non-Docker install's data
in once. `./server-start.sh` still runs the same server without Docker. See
[OPERATIONS.md](OPERATIONS.md).

### Sites Voitta may run on

The widget only works on sites you've approved, on the desktop app and the server
alike: the first time you open it on a new site it asks you to **Connect this
site**, and a small Voitta window asks you to allow it. Remove sites in
**Settings → Account**. This stops other pages you visit from driving your agent.

## Upgrade, back up, remove

```bash
docker pull ghcr.io/voitta-ai/voitta-bookmarklet:latest
docker rm -f voitta-bookmarklet      # the data volume is kept
# then re-run the docker run command from Quick start

docker run --rm -v voitta-bookmarklet-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/voitta-bookmarklet-data.tgz -C /data .     # back up

docker rm -f voitta-bookmarklet && docker volume rm voitta-bookmarklet-data   # remove everything
```

Coming from **Voitta Compute** (the previous name)? The old
`ghcr.io/voitta-ai/voitta-compute` image gets no new releases. Your data
is in the `voitta-compute-data` volume; copy it into the new one before
the first `docker run`:

```bash
docker rm -f voitta-compute
docker volume create voitta-bookmarklet-data
docker run --rm -v voitta-compute-data:/from -v voitta-bookmarklet-data:/to \
  alpine cp -a /from/. /to/
```

The macOS app moves its data from `Voitta Compute` to `Voitta Bookmarklet`
on its first launch. Quit Voitta Compute first, then delete
`Voitta Compute.app`.

## Configuration

Settings are edited in the panel (gear icon). It has a Global tab and one tab
for each plugin with settings. They are stored in
`~/.config/voitta-bookmarklet/settings.json`, or `/data/config/settings.json`
under Docker. You don't need to edit that file by hand.

Plugins add site-specific tools and prompts. These ship today: `default`
(always on), `ebay`, `google`, `hedgehog`, `linkedin`, `runpod`, `test-stories`
(off until you add a site), `veed` and `voitta-enterprise`. See
[docs/05-plugins.md](docs/05-plugins.md).

## Development

### Layout

```
voitta-bookmarklet/
├── backend/          FastAPI + Chainlit, agent loop, tool registry
├── frontend/         Vite IIFE bundle, React widget, primitives
├── plugins/          Host-scoped extensions (manifest + BE module + FE widget + docs + prompt)
├── extension/        Chrome extension, the recommended way to open the widget
├── docs/             *** MASTER COPY of all prose docs ***
├── lib-sources/      Vendored libraries as git submodules (see below)
├── rag/              Built RAG indexes (gitignored, rebuildable)
├── scripts/          Dev tooling (RAG builder)
├── Dockerfile        Container image (frontend build + backend + docs RAG)
├── start.sh          Run uvicorn directly (also the container's entrypoint)
├── tray.sh           macOS menu-bar tray (uvicorn on a daemon thread)
└── build.sh          Install FE deps, build FE bundle, set up BE venv
```

Chainlit owns the chat context. The React frontend talks to it through
`@chainlit/react-client`. One FastAPI process at `127.0.0.1:12358` serves
both the Chainlit socket and the built bookmarklet bundle. A plain-HTTP
sibling listener on `:12359` serves the bridge for pages with a strict CSP.

> **Single source of truth for docs:**
> - Core docs → `docs/`
> - Plugin docs → `plugins/<name>/docs/`
>
> `build_app.sh` copies both into `src/voitta_bookmarklet/resources/` at build
> time. The `resources/` subdirectories (`docs/`, `frontend_dist/`,
> `plugins/`, `vendor_js/`) are gitignored — never edit them directly.

### lib-sources: vendored libraries

These libraries live here as git submodules so the LLM can grep through
their source via the RAG `code` corpus:

| Submodule              | Indexed roots                  | Why                          |
|------------------------|--------------------------------|------------------------------|
| `pallets/jinja`        | `src/jinja2/`, `docs/`, `examples/` | Python — Jinja2 template engine source + RST API docs |
| `kieler/elkjs`         | `src/`, `typings/`             | TypeScript — ELK layout engine (used by `kind="elk"`) |
| `eclipse/elk`          | `plugins/`, `docs/`, `test/`   | Java — Eclipse ELK algorithm implementations |
| `mrdoob/three.js`      | `src/`, `docs/`, `examples/jsm/` | JavaScript — three.js core + API docs |

After cloning, run:
```bash
git submodule update --init --recursive --depth 1
```

To bump pinned versions later:
```bash
git submodule update --remote --merge
git add lib-sources/<repo>
git commit -m "Bump <repo> to <sha>"
```

The Docker image leaves `lib-sources/` out, so it has the docs corpus only.

### RAG

Two corpora, both Chroma (dense) + bm25s (sparse) with hybrid score
fusion:

```bash
python scripts/build_rag.py                       # both corpora
python scripts/build_rag.py --corpus docs         # docs/ + plugins/*/docs/  (fast, ~1s)
python scripts/build_rag.py --corpus code         # lib-sources/*  (slower, ~1 min)
python scripts/build_rag.py --corpus code --repo three.js          # one repo only
python scripts/build_rag.py --corpus code --repo three.js,elkjs    # subset
```

Each run is a **full rewrite** of the named corpus — `--repo three.js`
REPLACES the code corpus with just three.js chunks, it doesn't merge.
Use it for fast iteration after bumping a submodule, then rebuild
all when you're done.

**After editing any file under `docs/` or `plugins/*/docs/`, always run:**
```bash
python scripts/build_rag.py --corpus docs
```
`--corpus docs` only touches the docs index, so you don't pay the
cost of re-walking `lib-sources/`.

The LLM queries them via the `rag_query` tool — pass `corpus="docs"`
(default) or `corpus="code"`. The code corpus returns chunks with
`repo`, `path`, `folder`, `lang`, `kind` (module / class / function /
method), and `symbol` metadata so the model can navigate to a
specific file or pull neighbouring chunks via `rag_get_chunk_range`.

Indexes live under `rag/.chroma{,_code}/` + `rag/.bm25{,_code}/` —
gitignored, ~few MB combined, rebuilt in ~1 min.

### MCP endpoint

The BE exposes a FastMCP server at `/mcp` (streamable HTTP, on the
app's own port) for external MCP clients such as Claude Code. It carries
three tool families, each behind its own switch in the tray's Settings
dialog (all off by default):

- **Agent tools** (`vb_*`, switch "Expose agent tools to external
  agents") — the tool registry the in-app agent uses, so an external
  agent can do everything the in-app agent can, with no API key in the
  app. `vb_sessions` → `vb_instructions` (the in-app agent's system
  prompt for that page) → `vb_list_tools` / `vb_describe_tools` →
  `vb_call_tool`. Page tools run in the chosen bookmarklet tab as its
  user. Not offered: `ask_user_question` (the external agent asks its
  own user). See [`backend/app/services/mcp_registry.py`](backend/app/services/mcp_registry.py).
- **Debugging tools** (`mcp_*`, switch "Enable MCP debugging tools") —
  inspect the app itself: `mcp_sessions`, `mcp_page`, `mcp_eval` (raw
  JS in a tab), `mcp_screenshot`, devtools capture.
  See [`backend/app/services/mcp_server.py`](backend/app/services/mcp_server.py).
- **In-app agent** (`mcp_inject_text`, switch "Let external agents
  message the in-app agent") — post a message into a tab's chat; the
  in-app agent runs it as the user's own message, on the app's model
  access.

A family that is off is neither listed nor callable. Every tool's
description starts with `[Agent tools]`, `[Debugging]` or `[In-app agent]`, and the server
instructions tell clients which family to use for what. The endpoint is
also loopback-only and refuses requests carrying a browser `Origin`.

Connect Claude Code (the URL is in the tray's Settings dialog):

```bash
claude mcp add --transport http voitta-bookmarklet https://127.0.0.1:12358/mcp/
```

**Shared server (accounts on):** `/mcp` is reachable over the internet but needs a
per-user API key. Each user creates keys at `/auth/keys` (Settings → Account →
API keys); a key is shown once, stored only as a hash, and stops working when
revoked or when its user is disabled. Instead of the tray switches, each key
carries its own permissions: agent tools (`vb_*`, on by default), debug tools
(`mcp_*`) and chat (`mcp_inject_text`). A key acts as its user: it only lists and
reaches that user's open tabs, and runs with that user's settings and data.
Admins can revoke a user's keys in Settings → Users. The keys page prints the
command:

```bash
claude mcp add --transport http voitta https://bookmarklet.voitta.ai/mcp/ \
  --header "Authorization: Bearer vbk_…"
```

### Docs

[`docs/`](docs/) has the numbered prose docs (overview, architecture,
frontend, providers, tool catalogue, plugins, reports, workspace). They're
indexed into the `docs` RAG corpus alongside every plugin's `docs/` tree,
so the LLM can look up its own design without leaving the chat.
[OPERATIONS.md](OPERATIONS.md) is the operator's reference.

### Tests

```bash
cd backend && ./.venv/bin/python -m pytest
```

## License

[AGPL-3.0-or-later](LICENSE).
