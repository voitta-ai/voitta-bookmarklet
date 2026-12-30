// The test recorder inside the assistant's panel. The widget frames this
// extension page, so the site under test can neither read it nor see what is
// typed in it.
//
// A framed extension page gets its own, per-site copy of IndexedDB, so
// recordings are read and changed through the service worker. Any site can
// frame this page. It therefore only shows recordings of the site that embeds
// it, takes no messages from that page, and hands something over only when the
// person clicks "Ask in chat" or "Help me get ready".

import { b64ToBuf } from "./config.js";
import { MAX_PICTURES, PRESELECTED, chatFile, commentText, downloadReport, issueDraft, make, prepareText, stepLine, stepsText } from "./recorder-format.js";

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

// ── stories ──────────────────────────────────────────────────────────────
//
// Only there when the person set up a repository for this site; the rest of
// the recorder doesn't wait for them.

let repo = null;
let stories = []; // { id, title, issue, expected, examples: [{ id, text }] }
let filled = ""; // what a story put into the form, so that the next pick may replace it

const storyOf = (example) => stories.find((s) => s.examples.some((e) => e.id === example));
const hasResults = () => steps.some((s) => s.kind === "passed" || s.kind === "failed");

async function loadStories() {
  const r = await call("stories");
  repo = r.repo || null;
  stories = r.stories;
  $("stories-error").hidden = !r.error;
  $("stories-error").textContent = r.error ? `The stories could not be read. ${r.error}` : "";
  for (const box of document.querySelectorAll(".stories")) box.hidden = !stories.length;
  for (const id of ["story", "note-story"]) {
    $(id).replaceChildren(make("option", { value: "", textContent: "Choose an example" }), ...stories.map((s) => {
      const group = make("optgroup", { label: `${s.id}. ${s.title}` });
      group.append(...s.examples.map((e) => make("option", { value: e.id, textContent: `${e.id} ${e.text}`.slice(0, 120) })));
      return group;
    }));
  }
  if (rec) $("note-story").value = storyOf(rec.example) ? rec.example : "";
  else if (storyOf($("example").value)) $("story").value = $("example").value;
  render();
}

// Adds a story to what is written already. Never removes what a person typed.
function withStory(text, story) {
  if (text.includes(story.expected)) return text;
  const retval = !text.trim() || text === filled ? story.expected : `${text}\n\n${story.expected}`;
  return retval.slice(0, 8000);
}

$("story").onchange = () => {
  const story = storyOf($("story").value);
  if (!story) return;
  $("example").value = $("story").value;
  $("expected").value = withStory($("expected").value, story);
  filled = story.expected;
  render();
};

$("note-story").onchange = () => {
  const story = storyOf($("note-story").value);
  if (!story) return;
  $("note-example").value = $("note-story").value;
  $("expected-box").open = true; // so that the person sees what was filled in
  const text = withStory($("rec-expected").value, story);
  if (text === $("rec-expected").value) return;
  $("rec-expected").value = text;
  $("rec-expected").oninput();
};

function closeComment() {
  $("comment").hidden = true;
  delete $("post").dataset.sure;
}

function labelPost() {
  delete $("post").dataset.sure;
  $("post").textContent = $("issue").value ? `Post to #${$("issue").value}` : "Post";
}

function showPosted(before, url, text) {
  $("posted").replaceChildren(before, make("a", { href: url, target: "_blank", rel: "noreferrer", textContent: text }));
  $("posted").hidden = false;
}

// ── a new issue for a failure ────────────────────────────────────────────

let stepsAdded = ""; // what the checkbox put into the draft
let failedStep = null; // the step the draft is about

function labelIssue() {
  delete $("issue-create").dataset.sure;
  $("issue-create").textContent = "Create issue";
}

function closeIssue() {
  $("issue-form").hidden = true;
  labelIssue();
}

function draftIssue(step) {
  const story = storyOf(step.example);
  const { title, body } = issueDraft(rec, step, story?.examples.find((e) => e.id === step.example)?.text, story?.issue);
  failedStep = step;
  $("issue-title").value = title;
  $("issue-body").value = body;
  $("issue-steps").checked = false;
  stepsAdded = "";
  $("issue-repo").textContent = repo;
  $("posted").hidden = true;
  closeComment();
  labelIssue();
  $("issue-form").hidden = false;
  $("issue-form").scrollIntoView({ block: "nearest" });
}

$("new-issue").onclick = () => draftIssue(steps.findLast((s) => s.kind === "failed"));
$("issue-title").oninput = labelIssue;
$("issue-body").oninput = labelIssue;
$("issue-steps").onchange = () => {
  const box = $("issue-body");
  if ($("issue-steps").checked) {
    stepsAdded = `\n**Steps**\n\n${stepsText(rec, steps.slice(0, steps.findIndex((s) => s.key === failedStep.key) + 1))}\n`;
    box.value += stepsAdded;
  } else box.value = box.value.replace(stepsAdded, () => "");
  labelIssue();
};
$("issue-close").onclick = closeIssue;
$("issue-form").onsubmit = (e) => {
  e.preventDefault();
  const button = $("issue-create");
  if (button.dataset.sure !== "yes") {
    button.dataset.sure = "yes";
    button.textContent = `Click again to create it in ${repo}`;
    return;
  }
  button.disabled = true;
  act(async () => {
    try {
      const { url, number } = await call("issue", { repo, title: $("issue-title").value.trim(), body: $("issue-body").value });
      closeIssue();
      showPosted("Created: ", url, `${repo}#${number}`);
    } finally {
      button.disabled = false;
      labelIssue();
    }
  });
};

$("draft").onclick = () => {
  closeIssue();
  const last = steps.findLast((s) => (s.kind === "passed" || s.kind === "failed") && storyOf(s.example)?.issue);
  $("comment-body").value = commentText(rec, steps, (id) => storyOf(id)?.examples.find((e) => e.id === id)?.text);
  $("issue").value = last ? storyOf(last.example).issue : "";
  $("repo").textContent = repo;
  $("posted").hidden = true;
  labelPost();
  $("comment").hidden = false;
};
$("issue").oninput = labelPost;
$("comment-body").oninput = labelPost;
$("comment-close").onclick = closeComment;
$("comment").onsubmit = (e) => {
  e.preventDefault();
  const issue = Number($("issue").value);
  if ($("post").dataset.sure !== "yes") {
    $("post").dataset.sure = "yes";
    $("post").textContent = `Click again to post to ${repo}#${issue}`;
    return;
  }
  $("post").disabled = true;
  act(async () => {
    try {
      const { url } = await call("comment", { repo, issue, body: $("comment-body").value });
      closeComment();
      showPosted("Posted: ", url, `${repo}#${issue}`);
    } finally {
      $("post").disabled = false;
      labelPost();
    }
  });
};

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
  if (s.kind === "failed" && repo) {
    const report = make("button", { type: "button", className: "link", textContent: "Create issue" });
    report.onclick = () => draftIssue(s);
    tools.append(report);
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
  for (const id of ["prepare", "prepare-hint"]) $(id).hidden = !$("expected").value.trim();
  if (rec) {
    $("dot").className = live ? "on" : "";
    $("title").textContent = live ? "Recording" : "Recording stopped";
    $("when").textContent = [rec.example, new Date(rec.started).toLocaleString()].filter(Boolean).join(" · ");
    $("note-form").hidden = !live;
    $("stop").hidden = !live;
    for (const id of ["download", "delete", "again"]) $(id).hidden = live;
    $("new-issue").hidden = !(repo && steps.some((s) => s.kind === "failed"));
    $("draft").hidden = !(repo && stories.length && hasResults());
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
    closeComment();
    closeIssue();
    $("posted").hidden = true;
    if (rec) {
      $("note-story").value = storyOf(rec.example) ? rec.example : "";
      $("rec-expected").value = rec.expected;
      $("note-example").value = rec.example;
    }
  }
  if (r.prep && !$("example").value && !$("expected").value) {
    $("example").value = r.prep.example;
    $("expected").value = r.prep.expected;
    if (storyOf(r.prep.example)) $("story").value = r.prep.example;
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

// Asked for this one site, so that the panel and a recording carry on when a page
// reloads. It has to come first: Chrome wants it right after the click.
function askAccess() {
  const u = new URL(site);
  const retval = chrome.permissions.request({ origins: [`${u.protocol}//${u.hostname}/*`] });
  return retval;
}

const formValues = () => ({ example: $("example").value.trim(), expected: $("expected").value.trim() });

$("new").onsubmit = async (e) => {
  e.preventDefault();
  await act(async () => {
    if (!await askAccess()) throw new Error("Chrome did not get permission to read this site, so nothing is recorded.");
    await call("start", formValues());
    shownId = null;
  });
};

$("expected").oninput = render;
$("prepare").onclick = () => act(async () => {
  if (!await askAccess()) throw new Error("Chrome did not get permission to read this site, so the assistant could not come back after a page load.");
  await call("prepare", formValues());
  toWidget({ t: "attach", files: [], question: prepareText(formValues()), send: true });
});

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
  loadStories().catch((err) => console.warn("[voitta] stories", err));
} else {
  status("This page only works inside the Voitta panel.");
}
