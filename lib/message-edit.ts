/** How long a client can edit a message after sending it. The admin has no limit. */
export const CLIENT_EDIT_WINDOW_MS = 15 * 60 * 1000;

/**
 * PATCH a message's text. Shows the server's error in an alert and returns
 * null on failure, so the chat composer stays in edit mode.
 */
export async function saveMessageEdit(
  url: string,
  body: string,
): Promise<{ body: string; editedAt: string | null } | null> {
  try {
    const res = await fetch(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      message?: { body: string; editedAt: string | null };
    };
    if (!res.ok || !data.message) {
      alert(data.error ?? "Could not save the edit.");
      return null;
    }
    return data.message;
  } catch {
    alert("Network error. The edit was not saved.");
    return null;
  }
}
