// Runs in the recorded page (isolated world): notes what the person does and
// shows the small recording bar. What they type into the page is never read:
// a field is named by its label only. When the recording is driven from the
// assistant's panel, the bar has only its dot and Stop: notes are written in the
// panel. See README.md, "Recording a test".
(async () => {
  if (window !== top || globalThis.__voittaRecorderBar) return;
  globalThis.__voittaRecorderBar = true;

  let hello;
  try { hello = await chrome.runtime.sendMessage({ t: "rec-hello" }); } catch { /* extension reloaded */ }
  if (!hello?.ok) { globalThis.__voittaRecorderBar = false; return; } // another tab of the same site

  const SHOT_DELAY_MS = 700;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let running = true;
  let example = hello.example;

  // ── what may be written down ───────────────────────────────────────────

  const clean = (s) => {
    const retval = String(s || "").replace(/\s+/g, " ").trim()
      .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "(email)")
      .replace(/\+?\d[\d\s().-]{7,}\d/g, "(number)")
      .slice(0, 120);
    return retval;
  };
  // No query or hash, and no long random part: a private link opens with those.
  const path = () => {
    const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
    const retval = location.pathname.split("/").map((p) => (p.length >= 32 && !uuid.test(p) ? "(private)" : p)).join("/");
    return retval;
  };

  // ── pictures ───────────────────────────────────────────────────────────

  // The assistant's own drawer and report pane, as rectangles. Its shadow root is
  // closed to the page, not to this script.
  function assistant() {
    const widget = document.getElementById("voitta-bookmarklet-host");
    const inside = widget && chrome.dom.openOrClosedShadowRoot(widget);
    const retval = inside ? [...inside.querySelectorAll(".drawer, .report-pane")].map((el) => el.getBoundingClientRect()) : [];
    return retval;
  }

  const NOT_TYPED = new Set(["button", "submit", "reset", "checkbox", "radio", "range", "color", "image", "hidden"]);
  function masks() {
    const out = [];
    const add = (r) => {
      if (r.width && r.height && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth) {
        out.push([r.x, r.y, r.width, r.height]);
      }
    };
    assistant().forEach(add);
    for (const el of document.querySelectorAll("input, textarea, [contenteditable]:not([contenteditable=false]), iframe, embed, object")) {
      if (el instanceof HTMLInputElement && NOT_TYPED.has(el.type)) continue;
      if ("value" in el && el.tagName !== "OBJECT" && !el.value) continue;
      add(el.getBoundingClientRect());
    }
    return out;
  }

  // The capture can lag behind the page, and just after a page load it can still
  // show the page before it, even another site's. So the bar's dot changes colour
  // for each picture, and a picture without that colour in that place is not used.
  const COLOURS = [[0, 200, 0], [0, 0, 255], [255, 0, 255], [0, 200, 200], [240, 200, 0]];
  let shots = Promise.resolve();
  let taken = Math.floor(Math.random() * COLOURS.length);
  function picture(key) {
    shots = shots.then(async () => {
      await sleep(SHOT_DELAY_MS);
      if (!running || document.hidden || !host.isConnected || (visualViewport && visualViewport.scale !== 1)) return;
      const [width, height] = [innerWidth, innerHeight];
      const rgb = COLOURS[taken++ % COLOURS.length];
      const dot = $("dot");
      const r = dot.getBoundingClientRect();
      dot.style.background = `rgb(${rgb})`;
      // Fields can move until the moment of the picture, so follow them.
      const covered = masks();
      const follow = setInterval(() => covered.push(...masks()), 50);
      try {
        const grabbed = await chrome.runtime.sendMessage({
          t: "rec-grab", key, width, height, mark: { x: r.x + r.width / 2, y: r.y + r.height / 2, rgb },
        });
        covered.push(...masks());
        if (grabbed?.ok) {
          await chrome.runtime.sendMessage({ t: "rec-keep", key, masks: covered, width: innerWidth, height: innerHeight });
        }
      } finally {
        clearInterval(follow);
        dot.style.background = "";
      }
    }).catch(() => {});
  }

  async function step(kind, text, withPicture = true) {
    if (!running) return;
    try {
      const r = await chrome.runtime.sendMessage({ t: "rec-step", kind, text, path: path(), example });
      if (r?.ok && withPicture) picture(r.key);
    } catch { running = false; host.remove(); }
  }

  // ── the bar ────────────────────────────────────────────────────────────

  const host = document.createElement("div");
  host.style.cssText = "all:initial;position:fixed;left:12px;bottom:12px;z-index:2147483647";
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `
    <style>
      div, form { font: 13px/1.4 system-ui, sans-serif; color: #e2e8f0; }
      #bar, form { background: #0b1220; border: 1px solid #334155; border-radius: 8px; padding: 6px 8px;
                   display: flex; gap: 6px; align-items: center; width: max-content; }
      form { margin-bottom: 6px; flex-direction: column; align-items: stretch; width: 260px; }
      form[hidden] { display: none; }
      #dot { width: 12px; height: 12px; border-radius: 50%; background: #ef4444; }
      #stop::before { content: ""; display: inline-block; width: 10px; height: 10px; margin-right: 6px; background: currentColor; }
      .row { display: flex; gap: 6px; justify-content: flex-end; }
      button { font: inherit; color: inherit; background: #1e293b; border: 1px solid #475569; border-radius: 6px;
               padding: 3px 9px; cursor: pointer; }
      input, textarea { font: inherit; padding: 5px 7px; border-radius: 6px; border: 1px solid #475569;
                        background: #0f172a; color: #e2e8f0; }
    </style>
    <form hidden>
      <label for="ex">Example being tried</label><input id="ex" maxlength="100" placeholder="EI5.2">
      <label for="note">What you saw</label><textarea id="note" rows="3" maxlength="1500"></textarea>
      <div class="row"><button type="button" data-kind="note">Save note</button>
        <button type="button" data-kind="failed">Failed</button>
        <button type="button" data-kind="passed">Passed</button></div>
    </form>
    <div id="bar"><span id="dot"></span><span>Recording</span>
      <button type="button" id="write">Note or result</button>
      <button type="button" id="ask">Ask the AI</button>
      <button type="button" id="stop">Stop</button></div>`;
  const $ = (id) => root.getElementById(id);
  const form = root.querySelector("form");
  $("ex").value = example;
  $("write").onclick = () => { form.hidden = !form.hidden; if (!form.hidden) $("note").focus(); };
  $("ask").onclick = () => chrome.runtime.sendMessage({ t: "rec-ask" });
  $("stop").onclick = () => chrome.runtime.sendMessage({ t: "rec-stop" });
  form.onsubmit = (e) => e.preventDefault();
  if (hello.panel) { $("write").remove(); $("ask").remove(); }
  for (const b of form.querySelectorAll("[data-kind]")) {
    b.onclick = () => {
      const text = $("note").value.trim();
      if (b.dataset.kind === "note" && !text) { $("note").focus(); return; }
      example = $("ex").value.trim();
      $("note").value = "";
      form.hidden = true;
      step(b.dataset.kind, text);
    };
  }
  // Typing in the bar must not reach the page's own shortcuts.
  for (const t of ["input", "change", "click"]) {
    host.addEventListener(t, (e) => e.stopPropagation());
  }
  // Nor may the page swallow it: many sites listen on the document before the
  // event gets here. Nothing in the bar listens for these, so stop them early.
  for (const t of ["keydown", "keyup", "keypress", "beforeinput", "paste", "copy", "cut", "pointerdown", "mousedown", "mouseup", "focusin"]) {
    addEventListener(t, (e) => { if (e.target === host) e.stopImmediatePropagation(); }, true);
  }
  // A dialog that keeps the focus to itself takes it back when it sees where it
  // went. It gets the event without that, as when the whole window loses focus.
  addEventListener("focusout", (e) => {
    if (!e.isTrusted || e.relatedTarget !== host) return;
    e.stopImmediatePropagation();
    e.target.dispatchEvent(new FocusEvent("focusout", { bubbles: true, composed: true }));
  }, true);
  const show = () => {
    if (!running) return;
    if (!host.isConnected) document.documentElement.append(host);
    // Keep clear of the assistant when it is on the left.
    const covered = assistant().some((r) => r.width && r.left <= 12 && r.right > 12 && r.right < innerWidth - 200);
    host.style.left = covered ? "auto" : "12px";
    host.style.right = covered ? "12px" : "auto";
  };

  // ── what the person does ───────────────────────────────────────────────

  const ours = (e) => {
    const retval = !e.isTrusted || e.target === host || e.target?.id === "voitta-bookmarklet-host";
    return retval;
  };
  const labelOf = (el) => {
    const byId = el.getAttribute("aria-labelledby");
    const retval = clean(el.getAttribute("aria-label") || (byId && document.getElementById(byId)?.textContent)
      || el.labels?.[0]?.textContent || el.placeholder || el.name);
    return retval;
  };

  addEventListener("click", (e) => {
    if (ours(e)) return;
    const el = e.target.closest?.("button, a, summary, [role=button], [role=tab], [role=menuitem], [role=option], input[type=submit], input[type=button]");
    if (el) {
      const name = clean(el.getAttribute("aria-label") || el.innerText || el.title || (el.matches("input") && el.value));
      step("click", `Clicked ${name ? `"${name}"` : "a button or link without a name"}`);
    } else if (!e.target.closest?.("input, textarea, select, label, [contenteditable]")) {
      step("click", "Clicked on the page, not on a button or link");
    }
  }, true);

  addEventListener("change", (e) => {
    if (ours(e)) return;
    const el = e.target;
    const name = labelOf(el) || "a field without a name";
    if (el.type === "checkbox") step("field", `${el.checked ? "Ticked" : "Unticked"} "${name}"`);
    else if (el.type === "radio" || el.tagName === "SELECT") step("field", `Chose an answer for "${name}"`);
    else if (el.type === "file") step("field", `Chose ${el.files.length} file(s) for "${name}"`);
    else step("field", `Filled in "${name}"`);
  }, true);

  let lastError = "";
  addEventListener("voitta-recorder-error", (e) => {
    const text = clean(e.detail);
    if (!text || text === lastError) return;
    lastError = text;
    step("error", text, false);
  });

  let address = location.href;
  const opened = () => { lastError = ""; step("open", `Opened ${path()}`); };
  const timer = setInterval(() => {
    if (!chrome.runtime?.id) { running = false; host.remove(); globalThis.__voittaRecorderBar = false; } // the extension was reloaded
    if (!running) { clearInterval(timer); return; }
    show();
    const now = location.href.split("#")[0];
    if (now !== address.split("#")[0]) { address = location.href; opened(); }
  }, 400);

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg?.t === "rec-note" && running) {
      example = msg.example;
      step(msg.kind, msg.text).then(() => reply({ ok: true }));
      return true;
    }
    if (msg?.t !== "rec-stopped") return;
    running = false;
    host.remove();
    globalThis.__voittaRecorderBar = false;
  });

  if (document.readyState === "loading") await new Promise((r) => addEventListener("DOMContentLoaded", r, { once: true }));
  show();
  opened();
})();
