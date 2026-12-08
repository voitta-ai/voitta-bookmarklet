# browser_eval — JavaScript in the user's tab

`browser_eval(js, await_ms?)` executes arbitrary JavaScript in the user's currently-bookmarklet'd browser tab and returns the result.

## How it works

The tool is `side="hybrid"`: the server-side handler calls `call_browser("eval_js", ...)`, which uses Chainlit's `cl.CopilotFunction.acall()` to round-trip through the widget's `call_fn` socket event. The widget runs the JS in the page origin and returns the result back through the socket.

## What the script can access

The JS body runs in the page's origin with full access to:
- `document` / DOM
- `localStorage`, `sessionStorage`
- `document.cookie` (non-HttpOnly cookies)
- `fetch` with the page's credentials (session cookies, auth headers)
- `window` globals (frameworks, analytics objects, etc.)
- `performance` APIs

Top-level `await` is supported — the body is wrapped in an `async function`.

## Return value

The script must `return` the value it wants the model to receive.

```javascript
// Example: return all product names from a page
return Array.from(document.querySelectorAll('.product-name')).map(el => el.textContent.trim());
```

Success response:
```json
{"ok": true, "result": [...], "logs": [{"level": "log", "args": [...]}], "ms": 42}
```

Error response (script threw):
```json
{"ok": false, "error": "eval_threw", "message": "...", "stack": "...", "logs": [...], "ms": 12}
```

Transport error (no active tab):
```json
{"ok": false, "error": "no_session", "message": "..."}
```

Console output (`console.log/warn/error`) is always captured into `logs[]`.

## Timeout

`await_ms` — hard timeout in milliseconds. Default 30000, max 120000. If the script hasn't returned by then, the tool returns an error.

## Limitations

- Only works when the bookmarklet is active on the target tab. If the user has navigated away or the widget was injected on a different tab, the call will fail with `no_session` or `not_available`.
- Runs in the page origin — cross-origin iframes are not accessible.
- HttpOnly cookies are not readable (browser security).
- Pages whose Content-Security-Policy forbids eval (no `'unsafe-eval'` in `script-src`): every script fails with `eval_threw` and an `EvalError` message, even `return 1+1`. No script can run there. Use `read_page` instead.

## When the page forbids eval: `read_page`

`read_page(selector?, format?)` reads the page with DOM APIs only. A CSS selector is data, not code, so the page's CSP does not apply to it.

- `selector` — CSS selector. Omitted: the page's `<body>`.
- `format` — `text` (rendered text, the default) or `html` (`outerHTML`).

```json
{"ok": true, "url": "...", "title": "...", "format": "text", "selector": "main", "matches": 1, "truncated": false, "items": ["..."]}
```

`matches` is how many elements matched. `items` holds their text or HTML in document order. Long content is cut off and `truncated` is true; pass a narrower selector to read the rest. An invalid selector fails with the browser's `SyntaxError` message.

`read_page` is read-only. It does not read inside iframes or shadow roots.

## When the text is not in the DOM: `screenshot_page`

`screenshot_page(selector?)` captures the page as an image and gives it to the model to look at. Use it when the DOM text does not say what the page shows: text drawn with a custom font over scrambled characters, charts, layout.

- `selector` — CSS selector; the first match is captured. Omitted: the visible viewport. To capture something below the fold, pass a selector or scroll first.

```json
{"ok": true, "url": "...", "title": "...", "selector": null, "width": 1280, "height": 720, "truncated": false, "media_type": "image/webp"}
```

The image arrives next to that result as an image block. It is at most 1280 px wide; an element taller than 2400 px is cut off and `truncated` is true.

Limits:

- The image is a re-render of the DOM with the page's own styles and fonts (html-to-image, bundled in the widget), not a copy of the screen. Cross-origin iframes, video and WebGL canvases can come out blank.
- A page whose Content-Security-Policy refuses `data:` images makes the capture fail with an error.
- Only Claude models receive the image. Other providers get a note saying an image was captured.
- The Voitta widget is left out of the capture. To capture a report, use `screenshot_report`.

## Use cases

- Scraping structured data from any page without a dedicated plugin.
- Reading auth tokens or session state from `localStorage`.
- Injecting content or triggering UI actions (`document.querySelector('button').click()`).
- Inspecting framework state (`window.__vue_app__`, `window.React`, etc.).
- Measuring layout or performance metrics.

## When to use a plugin instead

If you need to scrape the same site repeatedly with a stable result shape, write a plugin tool (a `ToolSpec` registered via `python_module`). `browser_eval` is the escape hatch when no purpose-built primitive exists.
