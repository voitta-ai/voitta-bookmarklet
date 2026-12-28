// The test recorder's page: starts a recording, shows its steps, and asks the
// AI about it. What goes to the AI is exactly what "What will be sent" shows.

import { getBackend, originOf, bufToB64 } from "./config.js";
import {
  deleteRecording, deleteStep, getRecording, listRecordings, listSteps, patchRecording, patchStep,
} from "./recorder-db.js";
import { zip } from "./recorder-zip.js";

const $ = (id) => document.getElementById(id);
const status = (text) => { $("status").textContent = text; };
const query = new URLSearchParams(location.search);
const MAX_PICTURES = 8;
const PRESELECTED = 3;
const HISTORY = 6; // earlier questions sent along with a new one

let rec = null;
let steps = [];
const picked = new Set(); // step keys whose picture goes to the AI
let pickedByHand = false;

function make(tag, props = {}, ...children) {
  const retval = Object.assign(document.createElement(tag), props);
  retval.append(...children);
  return retval;
}

const urls = new Map();
function pictureUrl(step) {
  if (!urls.has(step.key)) urls.set(step.key, URL.createObjectURL(step.shot));
  return urls.get(step.key);
}

// ── start ────────────────────────────────────────────────────────────────

async function showNew(tabId) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const origin = tab && originOf(tab.url);
  if (!origin) {
    status("Open the site you want to test, then right-click the Voitta icon there and choose \"Record a test on this page\".");
    return;
  }
  $("new").hidden = false;
  $("new-site").textContent = origin.replace(/^https?:\/\//, "");
  $("new").onsubmit = async (e) => {
    e.preventDefault();
    const u = new URL(origin);
    // Asked for this one site, so that the recording carries on when a page reloads.
    const origins = [`${u.protocol}//${u.hostname}/*`];
    try {
      if (!(await chrome.permissions.request({ origins }))) {
        status("Chrome did not get permission to read that site, so nothing is recorded.");
        return;
      }
      const r = await chrome.runtime.sendMessage({
        t: "rec-start", tabId, origin, title: tab.title || origin,
        example: $("example").value.trim(), expected: $("expected").value.trim(),
      });
      if (!r?.ok) throw new Error(r?.error || "unknown error");
      location.replace(`recorder.html?id=${r.id}`);
    } catch (err) {
      status(`Could not start: ${err.message}`);
    }
  };
}

// ── one recording ────────────────────────────────────────────────────────

const RESULT = { passed: "PASSED", failed: "FAILED", note: "Note" };

function stepLine(step) {
  const result = RESULT[step.kind];
  const what = result ? `${result}${step.example ? ` ${step.example}` : ""}${step.text ? `: ${step.text}` : ""}` : step.text;
  const retval = step.kind === "open" || !step.path ? what : `${what} (on ${step.path})`;
  return retval;
}

function stepsText() {
  const retval = steps.map((s, i) => {
    const t = Math.round((s.at - rec.started) / 1000);
    const line = `${i + 1}. [${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}] ${stepLine(s)}`;
    return line;
  }).join("\n");
  return retval;
}

function renderSent() {
  const withShot = steps.filter((s) => s.shot);
  if (!pickedByHand) {
    picked.clear();
    for (const s of withShot.slice(-PRESELECTED)) picked.add(s.key);
  }
  const expected = $("rec-expected").value.trim();
  const earlier = rec.chat.slice(-HISTORY).map((c) => `Q: ${c.question}\nA: ${c.answer}`).join("\n");
  $("sent-text").textContent = `What should happen:\n${expected || "(nothing written)"}\n\nSteps:\n${stepsText()}`
    + (earlier ? `\n\nEarlier questions and answers:\n${earlier}` : "");
  $("sent-summary").textContent = `What will be sent: your question, ${steps.length} steps and ${picked.size} pictures. Open to check or change.`;
  $("sent-pictures").replaceChildren(...withShot.map((s) => {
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
    const retval = make("label", {}, box, ` Step ${steps.indexOf(s) + 1}`, make("img", { src: pictureUrl(s), alt: stepLine(s) }));
    return retval;
  }));
}

function renderChat() {
  $("chat").replaceChildren(...rec.chat.flatMap((c) => [
    make("div", { className: "asked", textContent: c.question }),
    make("div", { className: "answer", textContent: c.answer }),
  ]));
}

function renderSteps() {
  $("steps").replaceChildren(...steps.map((s) => {
    const li = make("li", {}, make("div", { className: s.kind, textContent: stepLine(s) }));
    if (s.shot) {
      const drop = make("button", { type: "button", textContent: "Remove picture" });
      drop.onclick = async () => { await patchStep(s.key, { shot: undefined }); picked.delete(s.key); await load(); };
      li.append(make("img", { src: pictureUrl(s), alt: "" }), drop, " ");
    }
    const remove = make("button", { type: "button", textContent: "Remove step" });
    remove.onclick = async () => { await deleteStep(s.key); picked.delete(s.key); await load(); };
    li.append(remove);
    return li;
  }));
}

async function load() {
  rec = await getRecording(rec.id);
  if (!rec) { location.replace("recorder.html"); return; }
  steps = await listSteps(rec.id);
  $("stop").hidden = Boolean(rec.ended);
  $("rec-title").textContent = [rec.example, rec.title].filter(Boolean).join(" · ");
  $("rec-when").textContent = `${new Date(rec.started).toLocaleString()} · ${rec.origin}${rec.ended ? "" : " · recording now"}`;
  renderSteps();
  renderSent();
  renderChat();
}

async function ask(question) {
  const backend = await getBackend();
  const images = [];
  for (const s of steps.filter((x) => x.shot && picked.has(x.key))) {
    images.push({ step: steps.indexOf(s) + 1, data: bufToB64(await s.shot.arrayBuffer()) });
  }
  const body = {
    question, images, expected: $("rec-expected").value.trim(), steps: stepsText(),
    history: rec.chat.slice(-HISTORY).map(({ question: q, answer }) => ({ question: q, answer })),
  };
  let r;
  try {
    r = await fetch(`${backend}/api/recorder/ask`, {
      method: "POST", credentials: "include",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
  } catch {
    throw new Error(`Can't reach Voitta at ${backend}. Is it running, and is its address right in Settings?`);
  }
  const data = await r.json().catch(() => ({}));
  if (r.status === 401) {
    await chrome.tabs.create({ url: `${backend}/auth/signin` });
    throw new Error("Sign in to Voitta in the tab that just opened, then send again.");
  }
  if (r.status === 404) throw new Error(`Voitta at ${backend} is older than this extension. Update it first.`);
  if (!r.ok) throw new Error(typeof data.detail === "string" ? data.detail : `Voitta answered ${r.status}.`);
  return data.answer;
}

async function showRecording(id) {
  rec = await getRecording(id);
  if (!rec) { status("That recording is no longer here."); await showList(); return; }
  $("view").hidden = false;
  $("rec-expected").value = rec.expected;
  $("rec-expected").oninput = async () => { renderSent(); await patchRecording(id, { expected: $("rec-expected").value }); };
  $("refresh").onclick = load;
  $("stop").onclick = async () => { await chrome.runtime.sendMessage({ t: "rec-end" }); await load(); };
  $("download").onclick = download;
  $("delete").onclick = async () => {
    if ($("delete").dataset.sure !== "yes") {
      $("delete").dataset.sure = "yes";
      $("delete").textContent = "Click again to delete it for good";
      return;
    }
    if (!rec.ended) await chrome.runtime.sendMessage({ t: "rec-end" });
    await deleteRecording(id);
    location.replace("recorder.html");
  };
  $("ask-form").onsubmit = async (e) => {
    e.preventDefault();
    const question = $("question").value.trim();
    if (!question) return;
    $("send").disabled = true;
    status("Asking the AI…");
    try {
      const answer = await ask(question);
      const { chat } = await getRecording(id);
      await patchRecording(id, { chat: [...chat, { question, answer }] });
      $("question").value = "";
      status("");
      rec = await getRecording(id);
      renderChat();
      renderSent();
    } catch (err) {
      status(err.message);
    } finally {
      $("send").disabled = false;
    }
  };
  await load();
}

// ── download ─────────────────────────────────────────────────────────────

async function download() {
  const doc = document.implementation.createHTMLDocument(`Test recording ${rec.example}`);
  doc.head.append(make("style", { textContent: "body{font:15px/1.5 system-ui,sans-serif;max-width:900px;margin:24px auto;padding:0 16px}img{max-width:100%;border:1px solid #ccc}pre{white-space:pre-wrap}" }));
  const list = make("ol");
  const files = [];
  steps.forEach((s, i) => {
    const li = make("li", {}, make("p", { textContent: `${new Date(s.at).toLocaleTimeString()} ${stepLine(s)}` }));
    if (s.shot) {
      const name = `pictures/step-${String(i + 1).padStart(3, "0")}.jpg`;
      files.push({ name, blob: s.shot });
      const img = make("img", { alt: "" });
      img.setAttribute("src", name);
      li.append(img);
    }
    list.append(li);
  });
  doc.body.append(
    make("h1", { textContent: `Test recording ${rec.example}` }),
    make("p", { textContent: `${rec.origin}, ${new Date(rec.started).toLocaleString()}` }),
    make("h2", { textContent: "What should happen" }), make("pre", { textContent: rec.expected || "(nothing written)" }),
    make("h2", { textContent: "Steps" }), list,
  );
  if (rec.chat.length) doc.body.append(make("h2", { textContent: "Questions to the AI" }));
  for (const c of rec.chat) doc.body.append(make("h3", { textContent: c.question }), make("pre", { textContent: c.answer }));
  const html = new Blob([`<!doctype html><meta charset="utf-8">${doc.documentElement.outerHTML}`], { type: "text/html" });
  const blob = await zip([{ name: "report.html", blob: html }, ...files]);
  const name = `test-${rec.example || "recording"}-${new Date(rec.started).toISOString().slice(0, 16)}`.replace(/[^\w.-]+/g, "-");
  const url = URL.createObjectURL(blob);
  make("a", { href: url, download: `${name}.zip` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// ── all recordings ───────────────────────────────────────────────────────

async function showList() {
  $("list").hidden = false;
  const all = await listRecordings();
  $("recordings").replaceChildren(...all.map((r) => {
    const name = `${new Date(r.started).toLocaleString()} · ${[r.example, r.title].filter(Boolean).join(" · ")}${r.ended ? "" : " · recording now"}`;
    const retval = make("li", {}, make("a", { href: `recorder.html?id=${r.id}`, textContent: name }));
    return retval;
  }));
  if (!all.length) $("recordings").replaceWith(make("p", { textContent: "None yet." }));
}

if (query.get("id")) await showRecording(query.get("id"));
else if (query.get("tab")) await showNew(Number(query.get("tab")));
else await showList();
