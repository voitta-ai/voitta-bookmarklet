# Voitta Chrome extension

The recommended way to open Voitta for now. It works on ordinary pages and on
those where neither bookmarklet does. The normal bookmarklet loads
`widget.js` with a `<script>` tag, which a strict `script-src` blocks; the bridge
bookmarklet `eval`s it, which a CSP without `'unsafe-eval'` blocks
(robot.voitta.ai is one such page). The extension injects the widget with
`chrome.scripting`, which the page's CSP does not govern, and carries the
widget's backend traffic itself, so `connect-src` doesn't matter either.

```
page (MAIN world)                 content script (ISOLATED)       service worker
widget.js + src/page-shim.js ── MessagePort ──▶ src/relay.js ── runtime Port ──▶ fetch / WebSocket ──▶ backend
```

- `src/page-shim.js` replaces `fetch`, `XMLHttpRequest` and `WebSocket` for
  backend URLs only, as the bridge's boot shim (`backend/app/bridge.py`) does
  for the first and last. It sets bridge mode, so socket.io uses WebSockets and
  images load as `blob:` URLs. Chainlit uploads attachments with XHR; a
  tunnelled XHR stays a real `XMLHttpRequest` whose events are dispatched on
  it, and its upload is reported as one 100% progress step.
- `src/sw.js` makes the requests and tags each with the tab's
  browser-verified origin (`X-Voitta-Via` / `?voitta_via=`), so the backend
  applies that site's approval.
- `src/popup.js` is the toolbar popup. It approves the site (an extension
  page, so the site can't click Allow) and asks the worker to launch.

The backend trusts the tag only from the extension ID that `manifest.json`'s
`key` pins, `cgcipboiieipdcbonhefjcgcikliboic`
(`app.services.site_check.DEFAULT_EXTENSION_IDS`). Set
`VOITTA_TRUSTED_EXTENSIONS` to replace it, for example with a Web Store ID, or
set it empty to trust none.

## Reports on these pages

The report pane is an iframe of the backend's `/api/html-report`, which a
`frame-src` (or `default-src`) without the backend blocks. Under the extension
the pane frames `src/report-frame.html?u=<report URL>` instead. Chrome lets a
page frame an extension's web-accessible page whatever its CSP. That page
frames the report and relays `postMessage` both ways, so the report and
`screenshot_report` work unchanged.

Chrome sends neither `Origin` nor `Referer` when an extension page loads an
iframe, so the report request can't say which site it's for. The frame first
asks `POST /api/html-report/ticket` with `X-Voitta-Via: <embedding site>`
(`location.ancestorOrigins[0]`); the guard lets that through only for an
approved site. It then loads the report with `?voitta_ticket=`. A ticket is an
HMAC over the site, the path and an expiry (10 minutes), with a key held in
memory (`app.services.site_check.issue_ticket`).

Listing `report-frame.html` as web-accessible lets any site detect that the
extension is installed by trying to load it.

## browser_eval on these pages

The widget runs in the page's own world, where the page's CSP forbids `eval`,
so `browser_eval` can't run its scripts there. Under the extension,
`evalJs` (`frontend/src/lib/primitives.ts`) notices that `eval` is blocked
and sends the script through the tunnel instead. The worker runs it with
`chrome.userScripts.execute` in a `USER_SCRIPT` world: same DOM, its own JS
globals, and a CSP the extension sets (`script-src 'self' 'unsafe-eval'`). The
script runs only in the document whose relay asked (`documentIds`). The result
has the same envelope as before, plus `world: "user_script"`.

- Chrome allows this only after the user turns on **Allow User Scripts** on
  the extension's Details page (Chrome 138+). Until then the tool returns
  `error: "user_scripts_disabled"`, and its description tells the agent to ask
  for it.
- Scripts see the DOM, but not the page's own JavaScript variables
  (`window.someAppState` is `undefined`).
- On pages that allow `eval`, nothing changes: scripts still run in the
  page's world.
- Any script on the page can use this path too, as it can the network tunnel.
  That gives the page `eval` inside the user-script world, which its own CSP
  would otherwise forbid.

## Recording a test

For people who test a site by hand. It notes the steps, takes pictures, and
lets the tester ask the AI whether the site did what the story says. New to it?
Follow the [step-by-step guide](../docs/10-test-recorder.md), which has pictures.

1. Open the assistant on the site and click the red circle (**Record a test**)
   in its header, or right-click the Voitta icon and choose **Record a test on
   this page**.
2. If you like, write which example is being tried and what should happen, then
   click **Start recording**. The first time, Chrome asks for access to that site.
   **Help me get ready** first has the assistant say which page to start on and what
   has to exist, and set that up if you agree.
3. Test as usual. The panel lists the steps and takes notes, **Passed** and
   **Failed**. The square **Stop** button is there and in a small bar in the page;
   the red circle in the header blinks until then. When a page loads, the
   panel comes back by itself, with the same chat.
4. **Ask in chat** adds the steps and the ticked pictures to your message, during
   the recording or after it. Check it, then send: it goes to the provider and
   model that the assistant uses. Remove what should not be sent first. The
   recorder folds away to make room; the red circle in the header brings it back.
5. After **Stop**, the panel keeps the recording for review, with a download: a
   zip with `report.html` and the pictures.

### Stories to pick from

With the `test-stories` plugin set up for a site, the recorder offers the
examples of the project's stories, read from its GitHub repository. Picking one
fills in its number and what should happen, and adds to anything you typed.
After a **Failed**, **Create issue** drafts a new issue in that repository.
After a **Passed** or **Failed**, **GitHub comment** drafts a comment with the
results for the story's issue. You check it, and it is posted when you click
twice. It has no pictures. Setup and the token's permissions:
[`plugins/test-stories/docs/test-stories.md`](../plugins/test-stories/docs/test-stories.md).

The bookmarklets can't record: the pictures and the recording across page loads
need the extension.

### Without a backend

Where the assistant can't open (no backend, or a site that isn't approved),
**Record a test on this page** opens a recorder page in a tab of its own, and the
bar in the page takes the notes. Questions then need an Anthropic API key on the
options page.

What is recorded (`src/recorder-bar.js`, `src/recorder-errors.js`):

- Pages opened, buttons and links clicked, which fields were filled in, errors
  on the page, and requests made with `fetch` that failed (method, address,
  status).
- Never what is typed: a field is named by its label, and filled-in fields and
  embedded frames are painted over in pictures. Emails and long numbers in
  labels and errors, the query part of addresses and long random parts of a
  path are left out.
- Anything else the page shows is in the pictures, including typed text that
  the page repeats elsewhere. Use demo accounts, and look before sharing.
- Only the one tab and the one site. On another site, such as a payment page,
  it notes that the tab left and takes no pictures. A new tab that the site
  opens is not recorded.

Recordings stay in this browser's IndexedDB until they are deleted. From the
panel, only **Ask in chat** passes one on, and then it is an ordinary chat message
with attachments. On the recorder page, a question goes from the browser straight
to the Claude API (`src/recorder-ai.js`), with exactly what the page lists under
"What will be sent" and no tools. The key is saved on the options page, unencrypted
in this browser's local storage, out of reach of web pages. Use a separate key with
a spending limit.

The recorder in the panel (`src/recorder-panel.js`) is an extension page that the
widget frames, so the site can't read it or see what is typed in it. It reads
recordings through the service worker, because Chrome gives a framed extension page
separate storage for each site. Any site can frame it, so it only ever shows the
recordings of the site that embeds it, and takes no messages from that site. What
"Ask in chat" adds is in the widget, which the site's scripts can reach, like
everything in the chat. The panel is painted over in pictures.

`chrome.tabCapture` supplies the pictures (`src/recorder-offscreen.js`), because
it carries on across page loads, where `activeTab` screenshots stop at the first
other site. The capture can lag and show the previous page, so the bar's dot
changes colour for each picture and a picture without that colour is dropped. A
step therefore has no picture when the page changed at once, or when a dialog
covers the bar.

## Build and load

```sh
./extension/build.sh          # builds frontend/dist, copies widget.js + icons
./extension/build.sh --no-frontend   # reuse an existing frontend/dist
```

Without a checkout: each GitHub release after 0.3.0 carries the built
extension as `voitta-extension-X.Y.Z.zip`. It holds one folder,
`voitta-extension/`, with the release's version in its manifest; load that
folder instead of `extension/`.

Then chrome://extensions → Developer mode → Load unpacked → `extension/`, and
on the extension's Details page turn on **Allow User Scripts** (for
`browser_eval`).
The backend is set on the extension's options page: right-click the toolbar
icon and choose **Options**. It is not in the assistant panel's Settings, and
the popup's "Settings" link is hard to reach, because the popup closes as soon
as it has launched the widget. The default is the desktop app's plain-HTTP
listener, `http://127.0.0.1:12359`. A backend that isn't on loopback needs a
host permission, which Save asks for.

`build.sh` re-emits the bundle with non-ASCII characters escaped:
`chrome.scripting` refuses a file that contains Unicode noncharacters, and the
widget bundle has `U+FFFF` literals.

## Limits

- The widget is bundled into the extension, so it can lag the backend. Rebuild
  and reload the extension after a frontend change.
- Only the top frame. The tunnel is as trusted as the page: page scripts can
  call the shimmed `fetch`, as with the bridge, and the backend still applies
  the site's approval.
- Chrome may stop the service worker. Open sockets then close and the widget's
  socket.io client reconnects; this path hasn't been exercised yet.
