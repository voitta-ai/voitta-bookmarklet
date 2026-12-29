// The conversation this tab is on, so that the extension can bring it back
// after a page load (the widget lives in the page and goes away with it).

const KEY = "voitta-chat";

export interface ChatRef {
  /** true: a session of the Claude (subscription) brain; false: a Chainlit thread. */
  brain: boolean;
  id: string;
}

export function rememberChat(chat: ChatRef | null): void {
  try {
    if (chat) sessionStorage.setItem(KEY, JSON.stringify(chat));
    else sessionStorage.removeItem(KEY);
  } catch {
    /* storage is off: the next page starts a new chat */
  }
}

export function recallChat(): ChatRef | null {
  try {
    const d = JSON.parse(sessionStorage.getItem(KEY) || "null");
    return typeof d?.id === "string" && typeof d.brain === "boolean" ? d : null;
  } catch {
    return null;
  }
}

/** Arms the next turn to resume a subscription session, or (null) to start a new one. */
export async function selectSdkSession(backendOrigin: string, sessionId: string | null): Promise<void> {
  try {
    await fetch(`${backendOrigin}/api/agent_sdk/select`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "include",
      body: JSON.stringify(sessionId ? { session_id: sessionId } : { new: true }),
    });
  } catch (err) {
    console.warn("[voitta] could not select the session", err);
  }
}
