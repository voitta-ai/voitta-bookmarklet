// Holds the capture of the recorded tab and turns moments of it into pictures.
// A picture is used only once it shows the colour the recording bar has just
// taken, which proves that it is this page and not an earlier one. It is saved
// only after the page has said where its typed-in fields and embedded frames
// were meanwhile, and those are painted over. If the page goes away in between,
// the picture is dropped.

import { patchStep } from "./recorder-db.js";

const MAX_SIDE = 1600;
const video = document.getElementById("video");
const MARK_WAIT_MS = 2500;
const waiting = new Map(); // step key -> { canvas, width, height }

// Chrome fits the page into the capture, centred, with bars where the shapes differ.
function fit(canvas, width, height) {
  const scale = Math.min(canvas.width / width, canvas.height / height);
  const [w, h] = [Math.round(width * scale), Math.round(height * scale)];
  const retval = { scale, w, h, x: Math.round((canvas.width - w) / 2), y: Math.round((canvas.height - h) / 2) };
  return retval;
}

async function capture(streamId) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId, maxWidth: MAX_SIDE, maxHeight: MAX_SIDE, maxFrameRate: 10 } },
  });
  video.srcObject = stream;
  await video.play();
}

async function grab({ key, width, height, mark }) {
  waiting.clear(); // one at a time: an unfinished picture is never saved
  const until = Date.now() + MARK_WAIT_MS;
  while (Date.now() < until) {
    const [w, h] = [video.videoWidth, video.videoHeight];
    if (!w || !h || video.srcObject?.getVideoTracks()[0]?.readyState !== "live") throw new Error("no picture");
    const canvas = new OffscreenCanvas(w, h);
    const g = canvas.getContext("2d");
    g.drawImage(video, 0, 0, w, h);
    const f = fit(canvas, width, height);
    const pixel = g.getImageData(Math.round(f.x + mark.x * f.scale), Math.round(f.y + mark.y * f.scale), 1, 1).data;
    if (mark.rgb.every((c, i) => Math.abs(c - pixel[i]) < 50)) {
      waiting.set(key, { canvas, width, height });
      return;
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error("the capture did not catch up with the page");
}

async function keep({ key, masks, width, height }) {
  const shot = waiting.get(key);
  waiting.delete(key);
  if (!shot) throw new Error("no picture");
  if (shot.width !== width || shot.height !== height) throw new Error("the page changed size");
  const f = fit(shot.canvas, width, height);
  const canvas = new OffscreenCanvas(f.w, f.h);
  const g = canvas.getContext("2d");
  g.drawImage(shot.canvas, f.x, f.y, f.w, f.h, 0, 0, f.w, f.h);
  g.fillStyle = "#64748b";
  for (const [x, y, w, h] of masks) g.fillRect(x * f.scale - 3, y * f.scale - 3, w * f.scale + 6, h * f.scale + 6);
  const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.75 });
  await patchStep(key, { shot: blob });
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.tab || msg?.to !== "offscreen") return;
  const work = { capture: async () => capture(msg.streamId), grab: () => grab(msg), keep: async () => keep(msg) }[msg.t];
  work().then(() => reply({ ok: true }), (err) => reply({ ok: false, error: String(err?.message || err) }));
  return true;
});
