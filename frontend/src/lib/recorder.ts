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
  openPanel?: boolean;
}

/** Fired on window by the extension's service worker. */
export const RECORDER_OPEN_EVENT = "voitta-recorder-open";
/** The same, for a click on the toolbar icon while the widget is on the page. */
export const PANEL_OPEN_EVENT = "voitta-open";

function ext(): VoittaExt | undefined {
  return (window as unknown as { __voittaExt?: VoittaExt }).__voittaExt;
}

export function recorderFrameUrl(): string | null {
  return ext()?.recorderFrame ?? null;
}

/** The toolbar icon was clicked: open the panel even if it was folded last time. */
export function panelOpenAtLaunch(): boolean {
  return ext()?.openPanel === true;
}

/** "show": open the panel at the recorder. "keep": the page was reloaded during a recording, or while getting ready for one. */
export function recorderAtLaunch(): "show" | "keep" | null {
  return ext()?.openRecorder ?? null;
}
