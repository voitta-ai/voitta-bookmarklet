// Test recorder, service worker part. One recording at a time, of one tab and
// one site. Steps come from recorder-bar.js (the page's own document only) and
// pictures from a tab capture held by the offscreen page, so a recording
// carries on across page loads. On any other site it only notes that the tab
// left: no steps, no pictures.
//
// A recording is driven from the assistant's panel (recorder-panel.js) or,
// where the assistant can't open, from the recorder page (recorder.js).

import { bufToB64, getBackend, originOf } from "./config.js";
import {
  addRecording, addStep, deleteRecording, deleteStep, getRecording, getStep, listRecordings, listSteps, patchRecording,
  patchStep,
} from "./recorder-db.js";

const PAGE = chrome.runtime.getURL("src/recorder.html");
const PANEL = chrome.runtime.getURL("src/recorder-panel.html");
const POPUP = chrome.runtime.getURL("src/popup.html");
const SCRIPT_IDS = ["voitta-recorder-bar", "voitta-recorder-errors"];
const KINDS = ["open", "click", "field", "error", "note", "passed", "failed"];

// The API key is in local storage; scripts in web pages must not reach it.
chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });

// sw.js opens the assistant; it hands its function over to avoid an import cycle.
let launch = null;
export function setLauncher(fn) { launch = fn; }

// { id, tabId, origin, outside, panel }. Session storage: it outlives this worker,
// not the browser.
async function getActive() {
  const { recording } = await chrome.storage.session.get("recording");
  return recording || null;
}

async function setActive(recording) {
  await chrome.storage.session.set({ recording });
  await chrome.action.setBadgeBackgroundColor({ color: "#b42318" });
  await chrome.action.setBadgeText({ text: recording ? "REC" : "" });
}

// A recording cut short by closing the browser, or by reloading or turning off the
// extension, is still there to look at. All of these clear the session storage, and
// no single event covers them, so this runs whenever the worker starts. A recording
// that is still running keeps its entry there, and is left alone.
async function endCutShort() {
  const now = Date.now(); // a recording that starts meanwhile is not cut short
  if (await getActive()) return;
  for (const r of await listRecordings()) if (!r.ended && r.started < now) await patchRecording(r.id, { ended: now });
}
const tidied = endCutShort().catch((err) => console.warn("[voitta] could not end a recording that was cut short", err));

// What someone is getting ready to test: { tabId, origin, example, expected }.
// The assistant may load other pages for it, and the panel comes back with it.
async function getPrep() {
  const { prep } = await chrome.storage.session.get("prep");
  return prep || null;
}

function sitePattern(origin) {
  const u = new URL(origin);
  const retval = `${u.protocol}//${u.hostname}/*`;
  return retval;
}

async function injectBar(tabId) {
  await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", files: ["src/recorder-errors.js"] });
  await chrome.scripting.executeScript({ target: { tabId }, files: ["src/recorder-bar.js"] });
}

async function openRecorder(query) {
  await chrome.tabs.create({ url: `${PAGE}?${query}` });
}

// Tells an open panel to read the recording again.
function changed() {
  chrome.runtime.sendMessage({ t: "rec-changed" }).catch(() => {}); // no panel open
}

// Whether the assistant can open on this site: its backend answers and the site
// is approved. The same rule as the toolbar popup.
async function assistantReady(origin) {
  try {
    const r = await fetch(`${await getBackend()}/api/auth/sites/status?origin=${encodeURIComponent(origin)}`,
      { credentials: "include", signal: AbortSignal.timeout(3000) });
    const s = r.ok ? await r.json() : null;
    return Boolean(s && (s.approved || !s.signed_in));
  } catch {
    return false;
  }
}

// "Record a test" from the toolbar icon: the recorder in the assistant's panel,
// or the recorder page where the assistant can't open.
async function openFor(tabId) {
  const active = await getActive();
  if (active && !active.panel) { await openRecorder(`id=${active.id}`); return; }
  const target = active ? active.tabId : tabId;
  if (active) await chrome.tabs.update(target, { active: true });
  const tab = await chrome.tabs.get(target);
  const origin = originOf(tab.url);
  if (origin && await assistantReady(origin)) {
    try {
      const { state } = await launch(target, { recorder: "show" });
      if (state !== "bookmarklet") return; // that widget has no recorder
    } catch (err) {
      console.warn("[voitta] could not open the panel", err);
    }
  }
  await openRecorder(active ? `id=${active.id}` : `tab=${target}`);
}

async function start({ tabId, origin, title, example, expected, panel = false }) {
  if (await getActive()) throw new Error("A recording is already running. Stop it first.");
  // The capture is allowed because the person opened the extension on that tab.
  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  await chrome.offscreen.closeDocument().catch(() => {});
  await chrome.offscreen.createDocument({
    url: "src/recorder-offscreen.html",
    reasons: ["USER_MEDIA"],
    justification: "Takes the pictures of a test recording from the recorded tab.",
  });
  const cap = await chrome.runtime.sendMessage({ to: "offscreen", t: "capture", streamId });
  if (!cap?.ok) {
    await chrome.offscreen.closeDocument().catch(() => {});
    throw new Error(`Chrome did not allow pictures of that tab: ${cap?.error || "unknown error"}`);
  }
  const id = crypto.randomUUID();
  await addRecording({ id, origin, title, example, expected, started: Date.now(), ended: null, chat: [] });
  await setActive({ id, tabId, origin, outside: false, panel });
  await chrome.storage.session.remove("prep");
  try {
    const matches = [sitePattern(origin)];
    await chrome.scripting.unregisterContentScripts({ ids: SCRIPT_IDS }).catch(() => {});
    await chrome.scripting.registerContentScripts([
      { id: SCRIPT_IDS[0], matches, js: ["src/recorder-bar.js"], runAt: "document_start", persistAcrossSessions: false },
      { id: SCRIPT_IDS[1], matches, js: ["src/recorder-errors.js"], runAt: "document_start", world: "MAIN", persistAcrossSessions: false },
    ]);
    await injectBar(tabId);
  } catch (err) {
    await stop();
    throw err;
  }
  await chrome.tabs.update(tabId, { active: true });
  return id;
}

async function stop() {
  const active = await getActive();
  if (!active) return null;
  await setActive(null);
  await chrome.scripting.unregisterContentScripts({ ids: SCRIPT_IDS }).catch(() => {});
  await chrome.tabs.sendMessage(active.tabId, { t: "rec-stopped" }).catch(() => {});
  await chrome.offscreen.closeDocument().catch(() => {});
  await patchRecording(active.id, { ended: Date.now() });
  changed();
  return active.id;
}

// The stories of a site, which the backend reads from the project's repository.
// Asked for here and not by the widget: scripts of the page could call the
// widget's way to the backend. The backend refuses anyone but the extension.
async function storiesApi(path, init = {}) {
  const r = await fetch(`${await getBackend()}/api/stories${path}`, { credentials: "include", signal: AbortSignal.timeout(30_000), ...init });
  if (r.status === 404) return { configured: false, stories: [] }; // an older backend
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(typeof body.detail === "string" ? body.detail : `the backend answered ${r.status}`);
  return body;
}

// ── the panel ────────────────────────────────────────────────────────────
//
// `site` is what the panel's frame reports as the page that embeds it
// (location.ancestorOrigins). The panel only ever gets that site's recordings.

async function ownRecording(id, site) {
  const rec = await getRecording(id);
  if (rec?.origin !== site) throw new Error("That recording is no longer here.");
  return rec;
}

async function ownStep(key, site) {
  const step = await getStep(key);
  await ownRecording(step?.rec, site);
  return step;
}

const PANEL_OPS = {
  async state({ id, site }, tabId) {
    await tidied;
    const active = await getActive();
    const mine = active?.tabId === tabId && active.origin === site;
    const all = (await listRecordings()).filter((r) => r.origin === site);
    const rec = all.find((r) => r.id === (id || (mine && active.id))) || null;
    const steps = rec ? await listSteps(rec.id) : [];
    const prep = await getPrep();
    return {
      prep: prep?.tabId === tabId && prep.origin === site ? { example: prep.example, expected: prep.expected } : null,
      rec, steps: steps.map(({ shot, ...s }) => ({ ...s, hasShot: Boolean(shot) })),
      earlier: all.filter((r) => r.ended).slice(0, 10).map(({ id: i, started, example }) => ({ id: i, started, example })),
    };
  },
  async start({ site, example, expected }, tabId) {
    const tab = await chrome.tabs.get(tabId);
    return { id: await start({ tabId, origin: site, title: tab.title || site, example, expected, panel: true }) };
  },
  async prepare({ site, example, expected }, tabId) {
    if (await getActive()) throw new Error("A recording is already running. Stop it first.");
    await chrome.storage.session.set({ prep: { tabId, origin: site, example, expected } });
  },
  async stop({ site }, tabId) {
    const active = await getActive();
    if (active?.tabId === tabId && active.origin === site) await stop();
  },
  // The bar in the page writes it down, so that it gets a path and a picture.
  async note({ site, kind, text, example }, tabId) {
    const active = await getActive();
    if (active?.tabId !== tabId || active.origin !== site) throw new Error("Nothing is being recorded in this tab.");
    const r = await chrome.tabs.sendMessage(tabId, { t: "rec-note", kind, text, example }).catch(() => null);
    if (!r?.ok) throw new Error("The note was not saved. Reload the page and try again.");
  },
  async shot({ key, site }) {
    const { shot } = await ownStep(key, site);
    if (!shot) throw new Error("That picture is no longer here.");
    return { b64: bufToB64(await shot.arrayBuffer()) };
  },
  async "drop-shot"({ key, site }) { await ownStep(key, site); await patchStep(key, { shot: undefined }); },
  async "drop-step"({ key, site }) { await ownStep(key, site); await deleteStep(key); },
  async expected({ id, site, expected }) { await ownRecording(id, site); await patchRecording(id, { expected }); },
  async stories({ site }) { return storiesApi(`?site=${encodeURIComponent(site)}`); },
  async comment({ site, repo, issue, body }) {
    return storiesApi("/comment", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ site, repo, issue, body }),
    });
  },
  async issue({ site, repo, title, body }) {
    const r = await storiesApi("/issue", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ site, repo, title, body }),
    });
    if (!r.url) throw new Error("This Voitta backend is too old to create issues. Update it.");
    return r;
  },
  async delete({ id, site }) {
    await ownRecording(id, site);
    if ((await getActive())?.id === id) await stop();
    await deleteRecording(id);
  },
};

async function fromPanel(msg, sender) {
  if (!sender.tab || !Object.hasOwn(PANEL_OPS, msg.op) || !originOf(msg.site)) return { ok: false };
  const retval = { ok: true, ...(await PANEL_OPS[msg.op](msg, sender.tab.id)) };
  return retval;
}

async function fromPage(msg, sender) {
  const active = await getActive();
  const mine = active && sender.tab?.id === active.tabId && sender.frameId === 0 && sender.origin === active.origin;
  if (!mine) return { ok: false };
  if (msg.t === "rec-hello") {
    if (active.outside) await setActive({ ...active, outside: false });
    const rec = await getRecording(active.id);
    return { ok: true, example: rec?.example || "", panel: active.panel };
  }
  if (msg.t === "rec-step" && KINDS.includes(msg.kind)) {
    const clip = (v, n) => String(v ?? "").slice(0, n);
    const key = await addStep({
      rec: active.id, at: Date.now(), kind: msg.kind,
      text: clip(msg.text, 2000), path: clip(msg.path, 500), example: clip(msg.example, 100),
    });
    changed();
    return { ok: true, key };
  }
  if (msg.t === "rec-grab" || msg.t === "rec-keep") {
    const retval = await chrome.runtime.sendMessage({
      to: "offscreen", t: msg.t === "rec-grab" ? "grab" : "keep",
      key: Number(msg.key), masks: msg.masks, mark: msg.mark, width: msg.width, height: msg.height,
    });
    if (msg.t === "rec-keep" && retval?.ok) changed();
    return retval;
  }
  if (msg.t === "rec-ask") { await openRecorder(`id=${active.id}`); return { ok: true }; }
  if (msg.t === "rec-stop") { const id = await stop(); if (!active.panel) await openRecorder(`id=${id}`); return { ok: true }; }
  return { ok: false };
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !msg?.t?.startsWith("rec-")) return;
  const page = sender.url?.split("?")[0];
  const fromRecorder = page === PAGE;
  let work;
  if (msg.t === "rec-start" && fromRecorder) work = start(msg).then((id) => ({ ok: true, id }));
  else if (msg.t === "rec-end" && fromRecorder) work = stop().then((id) => ({ ok: true, id }));
  else if (msg.t === "rec-panel" && page === PANEL) work = fromPanel(msg, sender);
  else if (msg.t === "rec-open" && page === POPUP) work = openFor(msg.tabId).then(() => ({ ok: true }));
  else work = fromPage(msg, sender);
  work.then(reply, (err) => reply({ ok: false, error: String(err?.message || err) }));
  return true;
});

// A page load takes the assistant away; bring it back while it is recording, or
// getting things ready for a recording.
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (info.status !== "complete") return;
  const active = await getActive();
  const mine = [active?.panel && active, await getPrep()].find((x) => x && x.tabId === tabId);
  if (!mine) return;
  const tab = await chrome.tabs.get(tabId);
  if (originOf(tab.url) !== mine.origin) return;
  await launch(tabId, { recorder: "keep" }).catch((err) => console.warn("[voitta] could not reopen the panel", err));
});

chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (info.status !== "loading") return;
  const active = await getActive();
  if (!active || active.tabId !== tabId || active.outside) return;
  // Without access to the other site its address is not even visible here.
  const tab = await chrome.tabs.get(tabId);
  if (tab.url && new URL(tab.url).origin === active.origin) return;
  await setActive({ ...active, outside: true });
  await addStep({ rec: active.id, at: Date.now(), kind: "outside", text: "Went to another site (not recorded)", path: "", example: "" });
  changed();
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  if ((await getPrep())?.tabId === tabId) await chrome.storage.session.remove("prep");
  const active = await getActive();
  if (active?.tabId !== tabId) return;
  await openRecorder(`id=${await stop()}`);
});

// Right-click on the toolbar icon. It also counts as opening the extension on
// the tab, for people whose popup goes straight to the assistant.
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: "voitta-record", title: "Record a test on this page", contexts: ["action"] });
});
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "voitta-record" && tab?.id) await openFor(tab.id);
});
