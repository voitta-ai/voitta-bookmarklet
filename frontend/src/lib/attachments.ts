// Attachment preparation for the composer. Images go through the
// resize+WebP pipeline; text, PDF and zip files are sent as they are and
// the backend reads them (backend/app/services/chat_attachments.py).
// Errors on individual files don't block the rest of the batch.

import { resizeAndEncode, type ImageAttachment } from "./image-attach";

export interface FileAttachment {
  file: File;
}

export type Attachment = ImageAttachment | FileAttachment;

// Non-image types the backend can read. Also the file picker's filter.
const FILE_SUFFIXES = [
  ".md", ".markdown", ".txt", ".text", ".csv", ".tsv", ".json", ".jsonl",
  ".yaml", ".yml", ".xml", ".html", ".htm", ".log", ".ini", ".toml",
  ".pdf", ".zip",
];

export const ATTACH_ACCEPT = ["image/*", "text/*", ...FILE_SUFFIXES].join(",");

export function isFileAttachment(att: Attachment): att is FileAttachment {
  return "file" in att;
}

export function isAttachable(f: File): boolean {
  const name = f.name.toLowerCase();
  return (
    f.type.startsWith("image/") ||
    f.type.startsWith("text/") ||
    FILE_SUFFIXES.some((s) => name.endsWith(s))
  );
}

export async function prepareAttachments(files: File[]): Promise<Attachment[]> {
  const out: Attachment[] = [];
  for (const f of files) {
    if (f.type.startsWith("image/")) {
      try {
        out.push(await resizeAndEncode(f));
      } catch (err) {
        console.warn("[voitta] image encode failed", f.name, err);
      }
    } else if (isAttachable(f)) {
      out.push({ file: f });
    } else {
      console.warn("[voitta] unsupported attachment type", f.name, f.type);
    }
  }
  return out;
}

/** Pull attachable files out of a DataTransfer item list (drag and drop). */
export function extractAttachableFiles(items: DataTransferItemList | null): File[] {
  if (!items) return [];
  const out: File[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.kind !== "file") continue;
    const f = it.getAsFile();
    if (f && isAttachable(f)) out.push(f);
  }
  return out;
}
