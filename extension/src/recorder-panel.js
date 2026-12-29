// The test recorder inside the assistant's panel. The widget frames this
// extension page, so the site under test can neither read it nor see what is
// typed in it.
//
// A framed extension page gets its own, per-site copy of IndexedDB, so
// recordings are read and changed through the service worker. Any site can
// frame this page. It therefore only shows recordings of the site that embeds
// it, takes no messages from that page, and hands over a recording only when
// the person clicks "Ask in chat".

import { b64ToBuf } from "./config.js";
import { MAX_PICTURES, PRESELECTED, chatFile, downloadReport, make, stepLine } from "./recorder-format.js";

const $ = (id) => document.getElementById(id);
const status = (text) => { $("status").textContent = text; };
const site = location.ancestorOrigins?.length === 1 ? location.ancestorOrigins[0] : null;
document.documentElement.dataset.theme = new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";

let rec = null;
let steps = []; // { key, at, kind, text, path, example, hasShot }
let shownId = null; // null: the running recording, if there is one
const picked = new Set(); // step keys whose picture goes to the chat
let pickedByHand = false;
const pictures = new Map(); // step key -> { blob, url }

const toWidget = (msg) => window.parent.postMessage({ ...msg, v: "voitta-recorder" }, site);

async function call(op, args = {}) {
  const r = await chrome.runtime.sendMessage({ t: "rec-panel", op, site, ...args });
  if (!r?.ok) throw new Error(r?.error || "the extension did not answer; reload the page");
  return r;
}

async function picture(key) {
  if (!pictures.has(key)) {
    const { b64 } = await call("shot", { key });
    const blob = new Blob([b64ToBuf(b64)], { type: "image/jpeg" });
    pictures.set(key, { blob, url: URL.createObjectURL(blob) });
  }
  const retval = pictures.get(key);
  return retval;
}

// ── drawing ──────────────────────────────────────────────────────────────

const opened = new Set(); // steps whose picture is open

function pickDefaults() {
  const withShot = steps.filter((s) => s.hasShot);
  if (!pickedByHand) {
    picked.clear();
    for (const s of withShot.slice(-PRESELECTED)) picked.add(s.key);
  }
  for (const key of [...picked]) if (!withShot.some((s) => s.key === key)) picked.delete(key);
}

function renderSent() {
  $("sent-hint").textContent = `"Ask in chat" adds ${steps.length} steps and ${picked.size} pictures to your message below. Nothing is sent until you send it.`;
}

function stepItem(s) {
  const li = make("li", {}, make("div", { className: s.kind, textContent: stepLine(s) }));
  const tools = make("div", { className: "tools" });
  if (s.hasShot) {
    const box = make("input", { type: "checkbox", checked: picked.has(s.key) });
    box.onchange = () => {
      pickedByHand = true;
      if (box.checked && picked.size >= MAX_PICTURES) {
        box.checked = false;
        status(`At most ${MAX_PICTURES} pictures at a time.`);
        return;
      }
      if (box.checked) picked.add(s.key); else picked.delete(s.key);
      renderSent();
    };
    const show = make("button", { type: "button", className: "link", textContent: opened.has(s.key) ? "Hide picture" : "Show picture" });
    show.onclick = () => { if (!opened.delete(s.key)) opened.add(s.key); render(); };
    const drop = make("button", { type: "button", className: "link", textContent: "Remove picture" });
    drop.onclick = () => act(() => call("drop-shot", { key: s.key }));
    tools.append(make("label", {}, box, "Send picture"), show, drop);
    if (opened.has(s.key)) {
      const img = make("img", { alt: stepLine(s) });
      picture(s.key).then(({ url }) => { img.src = url; }, () => img.remove());
      li.append(img);
    }
  }
  const remove = make("button", { type: "button", className: "link", textContent: "Remove step" });
  remove.onclick = () => act(() => call("drop-step", { key: s.key }));
  tools.append(remove);
  li.append(tools);
  return li;
}

function render() {
  const live = Boolean(rec && !rec.ended);
  $("new").hidden = Boolean(rec);
  $("view").hidden = !rec;
  if (rec) {
    $("dot").className = live ? "on" : "";
    $("title").textContent = live ? "Recording" : "Recording stopped";
    $("when").textContent = [rec.example, new Date(rec.started).toLocaleString()].filter(Boolean).join(" · ");
    $("note-form").hidden = !live;
    $("stop").hidden = !live;
    for (const id of ["download", "delete", "again"]) $(id).hidden = live;
    $("steps-summary").textContent = `Steps (${steps.length})`;
    pickDefaults();
    // Newest first while recording: the last step is what matters then.
    const items = steps.map((s, i) => Object.assign(stepItem(s), { value: i + 1 }));
    $("steps").replaceChildren(...(live ? items.reverse() : items));
    renderSent();
  }
}

function show(r) {
  const changed = r.rec?.id !== rec?.id;
  rec = r.rec;
  steps = r.steps;
  if (rec && !rec.ended) shownId = rec.id; // stay on it once it is stopped, for the review
  if (changed) {
    picked.clear();
    opened.clear();
    pickedByHand = false;
    $("delete").textContent = "Delete";
    delete $("delete").dataset.sure;
    if (rec) {
      $("rec-expected").value = rec.expected;
      $("note-example").value = rec.example;
    }
  }
  $("earlier").hidden = !r.earlier.length;
  $("recordings").replaceChildren(...r.earlier.map((e) => {
    const open = make("button", {
      type: "button", className: "link",
      textContent: [new Date(e.started).toLocaleString(), e.example].filter(Boolean).join(" · "),
    });
    open.onclick = () => { shownId = e.id; load(); };
    return make("li", {}, open);
  }));
  render();
  toWidget({ t: "state", recording: Boolean(rec && !rec.ended) });
}

let loading = Promise.resolve();
function load() {
  loading = loading.then(async () => show(await call("state", { id: shownId }))).catch((err) => status(err.message));
  return loading;
}

async function act(work) {
  status("");
  try {
    await work();
    await load();
  } catch (err) {
    status(err.message);
  }
}

// ── what the person does ─────────────────────────────────────────────────

$("new").onsubmit = async (e) => {
  e.preventDefault();
  await act(async () => {
    const u = new URL(site);
    // Asked for this one site, so that the recording carries on when a page
    // reloads. It has to come first: Chrome wants it right after the click.
    const granted = await chrome.permissions.request({ origins: [`${u.protocol}//${u.hostname}/*`] });
    if (!granted) throw new Error("Chrome did not get permission to read this site, so nothing is recorded.");
    await call("start", { example: $("example").value.trim(), expected: $("expected").value.trim() });
    shownId = null;
  });
};

for (const b of document.querySelectorAll("[data-kind]")) {
  b.onclick = () => {
    const text = $("note").value.trim();
    if (b.dataset.kind === "note" && !text) { $("note").focus(); return; }
    act(async () => {
      await call("note", { kind: b.dataset.kind, text, example: $("note-example").value.trim() });
      $("note").value = "";
    });
  };
}
$("note-form").onsubmit = (e) => e.preventDefault();

$("rec-expected").oninput = () => {
  rec.expected = $("rec-expected").value;
  call("expected", { id: rec.id, expected: rec.expected }).catch((err) => status(err.message));
};

$("stop").onclick = () => act(() => call("stop"));
$("again").onclick = () => { shownId = null; act(async () => {}); };
$("delete").onclick = () => {
  if ($("delete").dataset.sure !== "yes") {
    $("delete").dataset.sure = "yes";
    $("delete").textContent = "Click again to delete it for good";
    return;
  }
  act(async () => { await call("delete", { id: rec.id }); shownId = null; });
};
$("download").onclick = () => act(async () => {
  const full = await Promise.all(steps.map(async (s) => ({ ...s, shot: s.hasShot ? (await picture(s.key)).blob : undefined })));
  await downloadReport(rec, full);
});

$("ask").onclick = () => act(async () => {
  const chosen = steps.map((s, i) => ({ s, n: i + 1 })).filter(({ s }) => s.hasShot && picked.has(s.key));
  const files = [chatFile(rec, steps, chosen.map((c) => c.n))];
  for (const { s, n } of chosen) {
    const { blob } = await picture(s.key);
    files.push(new File([blob], `step-${String(n).padStart(3, "0")}.jpg`, { type: "image/jpeg" }));
  }
  toWidget({ t: "attach", files, question: rec.expected ? "Did this do what the story says?" : "What went wrong in this test, if anything?" });
});

// ── start ────────────────────────────────────────────────────────────────

if (site && /^https?:/.test(site)) {
  new ResizeObserver(() => toWidget({ t: "height", height: $("main").offsetHeight })).observe($("main"));
  chrome.runtime.onMessage.addListener((msg) => { if (msg?.t === "rec-changed") load(); });
  load();
} else {
  status("This page only works inside the Voitta panel.");
}
