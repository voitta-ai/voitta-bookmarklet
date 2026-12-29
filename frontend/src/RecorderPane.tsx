// Frames the extension's recorder page above the chat. See lib/recorder.ts.

import { useEffect, useRef, useState } from "react";
import { recorderFrameUrl, type RecorderDraft } from "./lib/recorder";

interface Props {
  theme: "light" | "dark";
  visible: boolean;
  onRecording: (recording: boolean) => void;
  onAttach: (draft: RecorderDraft) => void;
}

export default function RecorderPane({ theme, visible, onRecording, onAttach }: Props) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(160);
  // The theme is read once: a new address would reload the frame.
  const [src] = useState(() => `${recorderFrameUrl()}?theme=${theme}`);
  const handlers = useRef({ onRecording, onAttach });
  handlers.current = { onRecording, onAttach };

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!frameRef.current || e.source !== frameRef.current.contentWindow) return;
      const d = e.data;
      if (d?.v !== "voitta-recorder") return;
      if (d.t === "height") setHeight(d.height + 1); // its border
      else if (d.t === "state") handlers.current.onRecording(d.recording);
      else if (d.t === "attach") handlers.current.onAttach({ files: d.files, question: d.question, send: d.send === true });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  return (
    <iframe
      ref={frameRef}
      className="recorder-pane"
      title="Test recorder"
      src={src}
      style={{ height, display: visible ? undefined : "none" }}
    />
  );
}
