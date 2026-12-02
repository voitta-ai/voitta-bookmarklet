// Settings → Account → Project data: what the ACTIVE project holds on disk
// and a permanent wipe of it (files, optionally its conversations, and for
// Legacy the archive of deleted projects). Settings, keys, approved sites
// and other projects are never touched (backend: /api/projects/{slug}/wipe).

import { useCallback, useEffect, useState } from "react";

interface Usage {
  files_bytes: number;
  archived_bytes: number;
  conversations: number;
}

interface ProjectRef {
  slug: string;
  name: string;
  is_legacy: boolean;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export default function ProjectDataSection({ backendOrigin }: { backendOrigin: string }) {
  const [project, setProject] = useState<ProjectRef | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [withConversations, setWithConversations] = useState(true);
  const [withArchived, setWithArchived] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; err: boolean } | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`${backendOrigin}/api/projects`, { credentials: "include" });
      if (!r.ok) throw new Error(`status ${r.status}`);
      const data = (await r.json()) as { active: string; projects: ProjectRef[] };
      const active = data.projects.find((p) => p.slug === data.active) ?? null;
      setProject(active);
      if (!active) return;
      const u = await fetch(`${backendOrigin}/api/projects/${encodeURIComponent(active.slug)}/usage`, {
        credentials: "include",
      });
      if (!u.ok) throw new Error(`status ${u.status}`);
      setUsage((await u.json()) as Usage);
    } catch (e) {
      setStatus({ text: `Could not read project data: ${e}`, err: true });
    }
  }, [backendOrigin]);

  useEffect(() => {
    void load();
    const onSwitch = () => {
      setConfirming(false);
      setStatus(null);
      void load();
    };
    window.addEventListener("voitta-project-switched", onSwitch);
    return () => window.removeEventListener("voitta-project-switched", onSwitch);
  }, [load]);

  async function wipe() {
    if (!project) return;
    setBusy(true);
    try {
      const r = await fetch(`${backendOrigin}/api/projects/${encodeURIComponent(project.slug)}/wipe`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversations: withConversations,
          archived: project.is_legacy && withArchived,
        }),
      });
      if (!r.ok) throw new Error(`status ${r.status}`);
      const res = (await r.json()) as { freed_bytes: number; conversations_deleted: number };
      // The Workspace panel and conversation list re-read on this event.
      // Fired before the status is set: this section's own listener clears it.
      window.dispatchEvent(new Event("voitta-project-switched"));
      setStatus({
        text:
          `Deleted ${formatBytes(res.freed_bytes)}` +
          (withConversations ? ` and ${res.conversations_deleted} conversation(s).` : "."),
        err: false,
      });
    } catch (e) {
      setStatus({ text: `Wipe failed: ${e}`, err: true });
    } finally {
      setBusy(false);
      setConfirming(false);
      void load();
    }
  }

  if (!project || !usage) {
    return (
      <section>
        <div style={{ fontWeight: 600, marginBottom: 4 }}>Project data</div>
        <p className="muted">{status?.text ?? "Loading…"}</p>
      </section>
    );
  }

  const archivedShown = project.is_legacy && usage.archived_bytes > 0;
  const nothing =
    usage.files_bytes === 0 &&
    (!withConversations || usage.conversations === 0) &&
    (!archivedShown || !withArchived);

  return (
    <section>
      <div style={{ fontWeight: 600, marginBottom: 4 }}>Project data: {project.name}</div>
      <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
        Files (scripts, data, uploads, project memory): {formatBytes(usage.files_bytes)} · Conversations:{" "}
        {usage.conversations}
        {archivedShown && <> · Deleted projects kept in the archive: {formatBytes(usage.archived_bytes)}</>}
      </div>
      <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
        <input
          type="checkbox"
          checked={withConversations}
          onChange={(e) => {
            setWithConversations(e.target.checked);
            setConfirming(false);
          }}
        />
        Also delete this project's conversations
      </label>
      {archivedShown && (
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13, marginTop: 4 }}>
          <input
            type="checkbox"
            checked={withArchived}
            onChange={(e) => {
              setWithArchived(e.target.checked);
              setConfirming(false);
            }}
          />
          Also empty the archive of deleted projects
        </label>
      )}
      {!confirming ? (
        <button
          type="button"
          className="secondary-btn"
          style={{ marginTop: 10 }}
          disabled={busy || nothing}
          onClick={() => {
            setStatus(null);
            setConfirming(true);
          }}
        >
          Wipe project data…
        </button>
      ) : (
        <div className="status err" style={{ marginTop: 10 }}>
          <div style={{ marginBottom: 8 }}>
            Permanently delete {project.name}'s files ({formatBytes(usage.files_bytes)})
            {withConversations && <> and {usage.conversations} conversation(s)</>}
            {archivedShown && withArchived && <>, and the archive ({formatBytes(usage.archived_bytes)})</>}?
            This can't be undone. Settings, API keys and other projects are kept.
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="secondary-btn" disabled={busy} onClick={() => void wipe()}>
              {busy ? "Deleting…" : "Delete permanently"}
            </button>
            <button type="button" className="secondary-btn" disabled={busy} onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {status && <div className={`status ${status.err ? "err" : ""}`} style={{ marginTop: 8 }}>{status.text}</div>}
    </section>
  );
}
