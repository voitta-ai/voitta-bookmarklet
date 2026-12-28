// Test recorder, service worker part. One recording at a time, of one tab and
// one site. Steps come from recorder-bar.js (the page's own document only) and
// pictures from a tab capture held by the offscreen page, so a recording
// carries on across page loads. On any other site it only notes that the tab
// left: no steps, no pictures.

import { addRecording, addStep, getRecording, listRecordings, patchRecording } from "./recorder-db.js";

const PAGE = chrome.runtime.getURL("src/recorder.html");
const SCRIPT_IDS = ["voitta-recorder-bar", "voitta-recorder-errors"];
const KINDS = ["open", "click", "field", "error", "note", "passed", "failed"];

// The API key is in local storage; scripts in web pages must not reach it.
chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });

// { id, tabId, origin, outside }. Session storage: it outlives this worker,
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

async function start({ tabId, origin, title, example, expected }) {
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
  await setActive({ id, tabId, origin, outside: false });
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
  return active.id;
}

async function fromPage(msg, sender) {
  const active = await getActive();
  const mine = active && sender.tab?.id === active.tabId && sender.frameId === 0 && sender.origin === active.origin;
  if (!mine) return { ok: false };
  if (msg.t === "rec-hello") {
    if (active.outside) await setActive({ ...active, outside: false });
    const rec = await getRecording(active.id);
    return { ok: true, example: rec?.example || "" };
  }
  if (msg.t === "rec-step" && KINDS.includes(msg.kind)) {
    const clip = (v, n) => String(v ?? "").slice(0, n);
    const key = await addStep({
      rec: active.id, at: Date.now(), kind: msg.kind,
      text: clip(msg.text, 2000), path: clip(msg.path, 500), example: clip(msg.example, 100),
    });
    return { ok: true, key };
  }
  if (msg.t === "rec-grab" || msg.t === "rec-keep") {
    const retval = await chrome.runtime.sendMessage({
      to: "offscreen", t: msg.t === "rec-grab" ? "grab" : "keep",
      key: Number(msg.key), masks: msg.masks, mark: msg.mark, width: msg.width, height: msg.height,
    });
    return retval;
  }
  if (msg.t === "rec-ask") { await openRecorder(`id=${active.id}`); return { ok: true }; }
  if (msg.t === "rec-stop") { const id = await stop(); await openRecorder(`id=${id}`); return { ok: true }; }
  return { ok: false };
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !msg?.t?.startsWith("rec-")) return;
  const fromRecorder = sender.url?.split("?")[0] === PAGE;
  let work;
  if (msg.t === "rec-start" && fromRecorder) work = start(msg).then((id) => ({ ok: true, id }));
  else if (msg.t === "rec-end" && fromRecorder) work = stop().then((id) => ({ ok: true, id }));
  else work = fromPage(msg, sender);
  work.then(reply, (err) => reply({ ok: false, error: String(err?.message || err) }));
  return true;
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
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const active = await getActive();
  if (active?.tabId !== tabId) return;
  await openRecorder(`id=${await stop()}`);
});

// A recording cut short by closing the browser is still there to look at.
chrome.runtime.onStartup.addListener(async () => {
  for (const r of await listRecordings()) if (!r.ended) await patchRecording(r.id, { ended: Date.now() });
});

// Right-click on the toolbar icon. It also counts as opening the extension on
// the tab, for people whose popup goes straight to the assistant.
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: "voitta-record", title: "Record a test on this page", contexts: ["action"] });
});
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "voitta-record" && tab?.id) await openRecorder(`tab=${tab.id}`);
});
