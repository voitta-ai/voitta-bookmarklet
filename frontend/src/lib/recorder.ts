// The test recorder in the panel: an extension page (extension/src/recorder-panel.js)
// framed by the drawer. Only the Chrome extension offers it. The frame hands a
// recording over as files for the composer; nothing goes the other way.

export interface RecorderDraft {
  files: File[];
  question: string;
  /** Send it at once: the person clicked a button that says so. */
  send?: boolean;
}

interface VoittaExt {
  recorderFrame?: string;
  openRecorder?: "show" | "keep" | null;
}

/** Fired on window by the extension's service worker. */
export const RECORDER_OPEN_EVENT = "voitta-recorder-open";

function ext(): VoittaExt | undefined {
  return (window as unknown as { __voittaExt?: VoittaExt }).__voittaExt;
}

export function recorderFrameUrl(): string | null {
  return ext()?.recorderFrame ?? null;
}

/** "show": open the panel at the recorder. "keep": the page was reloaded during a recording, or while getting ready for one. */
export function recorderAtLaunch(): "show" | "keep" | null {
  return ext()?.openRecorder ?? null;
}
