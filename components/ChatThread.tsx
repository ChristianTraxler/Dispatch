"use client";

import { useState, useRef, useEffect } from "react";
import type { CSSProperties } from "react";
import { uploadFile } from "@/lib/upload-client";
import { DISPLAY_TIME_ZONE, ensureUtcIso, zonedDayKey } from "@/lib/datetime";
import { Avatar } from "./Avatar";

export type SenderType = "CLIENT" | "ADMIN";
export type ViewerType = "client" | "admin";

export interface ChatMessage {
  id: string;
  senderType: SenderType;
  senderName: string;
  body: string;
  createdAt: string | Date;
  attachments?: ChatAttachment[];
  readAt?: string | Date | null;
  editedAt?: string | Date | null;
}

export interface ChatAttachment {
  filename: string;
  url: string;
  contentType: string;
  sizeBytes: number;
  /** Stable storage key, present after upload; sent to the server on POST. */
  path?: string;
}

export interface ChatThreadProps {
  messages: ChatMessage[];
  viewerType: ViewerType;
  /** Whether the other party is currently online */
  otherPartyOnline?: boolean;
  /** Label shown when other party is online (default "Online") */
  onlineLabel?: string;
  /** Label shown when other party is offline (default "Offline") */
  offlineLabel?: string;
  /** Whether the other party is currently typing (live, ephemeral) */
  otherPartyTyping?: boolean;
  /** Other party's display name (for header) */
  otherPartyName?: string;
  /** Submit handler, replaced with real /api call in production */
  onSendMessage?: (data: { body: string; attachments: ChatAttachment[] }) => void | Promise<void>;
  /** Fired with true when the viewer starts typing, false ~3s after they stop */
  onTypingChange?: (isTyping: boolean) => void;
  /** Whether sending is in progress */
  sending?: boolean;
  /** Avatar URL for client-side messages (signed URL or null for initials) */
  clientAvatarUrl?: string | null;
  /** Avatar URL for admin-side messages (defaults to /icon.png in callers) */
  adminAvatarUrl?: string | null;
  /** Display name for the client side (used for the avatar's initials fallback) */
  clientName?: string;
  /** Saves new text for one of the viewer's own messages. Resolve false to keep
   *  the composer in edit mode (the caller shows the error). Omit to disable editing. */
  onEditMessage?: (id: string, body: string) => Promise<boolean | void>;
  /** How long after sending a message stays editable; omit for no limit. */
  editWindowMs?: number;
  className?: string;
  style?: CSSProperties;
}

function formatTime(value: string | Date): string {
  const d = typeof value === "string" ? new Date(ensureUtcIso(value)) : value;
  // "Today" is the desk's day, not the runtime's: getDate() reads the local
  // clock, which is UTC on the server and the viewer's zone in the browser, so
  // a late-evening message would be "today" on one side and dated on the other.
  const sameDay = zonedDayKey(d) === zonedDayKey(new Date());
  if (sameDay) {
    return d.toLocaleTimeString("en-US", {
      timeZone: DISPLAY_TIME_ZONE,
      hour: "numeric",
      minute: "2-digit",
    });
  }
  return d.toLocaleString("en-US", {
    timeZone: DISPLAY_TIME_ZONE,
    month: "short",
    day: "2-digit",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function ChatThread({
  messages,
  viewerType,
  otherPartyOnline = false,
  onlineLabel = "Online",
  offlineLabel = "Offline",
  otherPartyTyping = false,
  otherPartyName,
  onSendMessage,
  onTypingChange,
  sending = false,
  clientAvatarUrl,
  adminAvatarUrl,
  clientName,
  onEditMessage,
  editWindowMs,
  className = "",
  style,
}: ChatThreadProps) {
  const [draft, setDraft] = useState("");
  // The message being edited in the composer, and the unsent draft to restore after.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftBeforeEdit, setDraftBeforeEdit] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  // Clock for the edit window, ticking only when there is one.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!editWindowMs) return;
    const t = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(t);
  }, [editWindowMs]);
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const typingActiveRef = useRef(false);
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Auto-focus the composer on mount so the user can start typing immediately
  // without having to click into the box. Skipped if sending is disabled
  // (e.g. ended inquiry).
  useEffect(() => {
    if (!onSendMessage) return;
    textareaRef.current?.focus({ preventScroll: true });
  }, [onSendMessage]);

  const uploadEndpoint =
    viewerType === "admin" ? "/api/admin/uploads" : "/api/portal/uploads";

  async function handleFilesPicked(files: FileList | null) {
    if (!files || files.length === 0) return;
    setUploadError(null);
    setUploading(true);
    try {
      const uploaded: ChatAttachment[] = [];
      for (const file of Array.from(files)) {
        const result = await uploadFile(uploadEndpoint, file);
        uploaded.push({
          filename: result.filename,
          url: URL.createObjectURL(file),
          contentType: result.contentType,
          sizeBytes: result.sizeBytes,
          path: result.path,
        });
      }
      setPendingAttachments((prev) => [...prev, ...uploaded]);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  // Auto-scroll to latest message when messages change OR when the typing
  // indicator appears, so it stays visible.
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages.length, otherPartyTyping]);

  // If the parent unmounts mid-type, make sure we don't leave a dangling "typing" signal.
  useEffect(() => {
    return () => {
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
      if (typingActiveRef.current) {
        onTypingChange?.(false);
        typingActiveRef.current = false;
      }
    };
  }, [onTypingChange]);

  function bumpTypingSignal() {
    if (!onTypingChange) return;
    if (!typingActiveRef.current) {
      onTypingChange(true);
      typingActiveRef.current = true;
    }
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    typingTimerRef.current = setTimeout(() => {
      onTypingChange(false);
      typingActiveRef.current = false;
    }, 3000);
  }

  function stopTypingSignalNow() {
    if (typingTimerRef.current) {
      clearTimeout(typingTimerRef.current);
      typingTimerRef.current = null;
    }
    if (typingActiveRef.current) {
      onTypingChange?.(false);
      typingActiveRef.current = false;
    }
  }

  function handleDraftChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    const next = e.target.value;
    setDraft(next);
    if (next.trim().length > 0) bumpTypingSignal();
    else stopTypingSignalNow();
  }

  const ownSender: SenderType = viewerType === "admin" ? "ADMIN" : "CLIENT";
  // Editing needs a live composer: onSendMessage is undefined once a chat has ended.
  function canEdit(m: ChatMessage): boolean {
    if (!onEditMessage || !onSendMessage || m.senderType !== ownSender) return false;
    if (m.id.startsWith("temp-") || m.id.startsWith("optimistic")) return false;
    if (!editWindowMs) return true;
    const sent = new Date(typeof m.createdAt === "string" ? ensureUtcIso(m.createdAt) : m.createdAt).getTime();
    return now - sent < editWindowMs;
  }

  function beginEdit(m: ChatMessage) {
    if (!canEdit(m)) return;
    stopTypingSignalNow();
    if (!editingId) setDraftBeforeEdit(draft);
    setEditingId(m.id);
    setDraft(m.body);
    textareaRef.current?.focus();
  }

  function cancelEdit() {
    setEditingId(null);
    setDraft(draftBeforeEdit);
    setDraftBeforeEdit("");
  }

  const editingMessage = editingId ? messages.find((m) => m.id === editingId) : undefined;
  const editHasAttachments = (editingMessage?.attachments?.length ?? 0) > 0;
  const canSaveEdit =
    !!editingMessage &&
    draft.trim() !== editingMessage.body &&
    (draft.trim().length > 0 || editHasAttachments);

  async function handleSaveEdit() {
    if (!editingId || !onEditMessage || savingEdit) return;
    if (!canSaveEdit) {
      if (editingMessage && draft.trim() === editingMessage.body) cancelEdit();
      return;
    }
    setSavingEdit(true);
    try {
      const ok = await onEditMessage(editingId, draft.trim());
      if (ok !== false) cancelEdit();
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleSend() {
    const trimmed = draft.trim();
    if (!trimmed && pendingAttachments.length === 0) return;
    stopTypingSignalNow();
    if (!onSendMessage) {
      setDraft("");
      setPendingAttachments([]);
      return;
    }
    await onSendMessage({ body: trimmed, attachments: pendingAttachments });
    setDraft("");
    setPendingAttachments([]);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    // Enter sends (or saves an edit); Shift+Enter inserts a newline.
    if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      if (editingId) handleSaveEdit();
      else handleSend();
      return;
    }
    if (e.key === "Escape" && editingId) {
      e.preventDefault();
      cancelEdit();
      return;
    }
    // Up in an empty box edits your last message, as in most chat apps.
    if (e.key === "ArrowUp" && !editingId && !draft && pendingAttachments.length === 0) {
      const last = [...messages].reverse().find((m) => m.senderType === ownSender);
      if (last && canEdit(last)) {
        e.preventDefault();
        beginEdit(last);
      }
    }
  }

  return (
    <div
      data-chat="root"
      className={`flex flex-col bg-parchment-warm border border-rule rounded-2xl ${className}`}
      style={style}
    >
      {/* Header, newsroom dateline */}
      <div data-chat="header" className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-4 py-3 rule-thin">
        <div className="flex items-center gap-3 min-w-0">
          <span data-chat="sigil" className="font-mono text-[0.8125rem] text-accent">
            §
          </span>
          <span data-chat="title" className="font-mono text-[0.8125rem] text-ink-mute">
            Correspondence
          </span>
          {otherPartyName && (
            <>
              <span className="text-ink-fade">·</span>
              <span className="font-display text-sm text-ink-soft truncate">
                {otherPartyName}
              </span>
            </>
          )}
        </div>
        {otherPartyName && (
          <div className="flex items-center gap-2 flex-shrink-0">
            <span
              className={`presence-dot ${otherPartyOnline ? "online pulse" : "offline"}`}
              aria-hidden="true"
            />
            <span className="font-mono text-[0.8125rem] text-ink-mute">
              {otherPartyOnline ? onlineLabel : offlineLabel}
            </span>
          </div>
        )}
      </div>

      {/* Message column */}
      <div
        ref={scrollRef}
        data-chat="messages"
        className="flex-1 overflow-y-auto px-4 py-3 space-y-5"
        style={{ minHeight: "200px", maxHeight: "500px" }}
      >
        {messages.length === 0 && (
          <div data-chat="empty" className="text-center py-8 font-display italic text-ink-mute text-sm">
            No correspondence yet. Start a conversation below.
          </div>
        )}
        {messages.map((m) => (
          <MessageBlock
            key={m.id}
            message={m}
            viewerType={viewerType}
            clientAvatarUrl={clientAvatarUrl ?? null}
            adminAvatarUrl={adminAvatarUrl ?? null}
            clientName={clientName ?? otherPartyName}
            editing={m.id === editingId}
            onEdit={canEdit(m) ? () => beginEdit(m) : undefined}
          />
        ))}

        {otherPartyTyping && (
          <div
            className="flex items-center gap-2 font-mono text-[0.8125rem] text-ink-mute italic pt-1"
            aria-live="polite"
          >
            <span className="inline-flex items-end gap-[2px] not-italic" aria-hidden="true">
              <span
                className="block w-[3px] h-[3px] rounded-full bg-ink-mute"
                style={{ animation: "typing-bounce 1.2s ease-in-out infinite" }}
              />
              <span
                className="block w-[3px] h-[3px] rounded-full bg-ink-mute"
                style={{
                  animation: "typing-bounce 1.2s ease-in-out infinite",
                  animationDelay: "0.15s",
                }}
              />
              <span
                className="block w-[3px] h-[3px] rounded-full bg-ink-mute"
                style={{
                  animation: "typing-bounce 1.2s ease-in-out infinite",
                  animationDelay: "0.3s",
                }}
              />
            </span>
            <span className="font-display normal-case tracking-normal text-xs text-ink-mute">
              {otherPartyName ?? "The other party"} is typing…
            </span>
          </div>
        )}
      </div>

      {/* Composer */}
      <div data-chat="composer" className="rule-thin border-t">
        <div className="px-4 py-3">
          {editingId && (
            <div className="font-mono text-[0.75rem] uppercase tracking-[0.12em] text-accent mb-1">
              Editing message
            </div>
          )}
          <textarea
            ref={textareaRef}
            value={draft}
            onChange={handleDraftChange}
            onKeyDown={handleKeyDown}
            placeholder={editingId ? "Edit your message…" : "Type a message…"}
            rows={2}
            className="input-line resize-none w-full"
            style={{ borderBottom: "none" }}
            disabled={sending || savingEdit}
            aria-label={editingId ? "Edit message" : "Message"}
          />

          {!editingId && pendingAttachments.length > 0 && (
            <div className="flex flex-wrap gap-2 mt-2 mb-1">
              {pendingAttachments.map((a, i) => (
                <span
                  key={i}
                  className="inline-flex items-center gap-2 px-2 py-1 border border-rule bg-parchment font-mono text-[0.8125rem] text-ink-mute rounded-full"
                >
                  ↳ {a.filename}
                  <button
                    type="button"
                    onClick={() =>
                      setPendingAttachments((prev) => prev.filter((_, j) => j !== i))
                    }
                    className="hover:text-accent transition-colors"
                    aria-label={`Remove ${a.filename}`}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        {uploadError && (
          <div
            role="alert"
            className="mx-4 mb-2 border border-signal-red/20 bg-signal-red/5 px-3 py-2 font-mono text-[0.8125rem] text-signal-redDeep rounded-xl"
          >
            {uploadError}
          </div>
        )}

        <div data-chat="bar" className="flex items-center justify-between gap-2 px-4 py-2 rule-thin border-t border-ruleSoft bg-parchment">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp,image/gif,application/pdf,application/zip,.zip"
            className="hidden"
            onChange={(e) => handleFilesPicked(e.target.files)}
          />
          {editingId ? (
            <>
              <button type="button" className="btn-ghost whitespace-nowrap shrink-0" onClick={cancelEdit}>
                Cancel
              </button>
              <div className="flex items-center gap-3 min-w-0">
                <span className="font-mono text-[0.8125rem] text-ink-fade hidden md:inline truncate min-w-0">
                  Enter to save · Esc to cancel
                </span>
                <button
                  type="button"
                  onClick={handleSaveEdit}
                  disabled={savingEdit || !canSaveEdit}
                  className="btn-dispatch whitespace-nowrap shrink-0"
                >
                  {savingEdit ? "Saving…" : "Save"}
                </button>
              </div>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn-ghost whitespace-nowrap shrink-0"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
              >
                {uploading ? "Uploading…" : "↳ Attach"}
              </button>
              <div className="flex items-center gap-3 min-w-0">
                <span className="font-mono text-[0.8125rem] text-ink-fade hidden md:inline truncate min-w-0">
                  Enter to send · Shift+Enter newline
                </span>
                <button
                  type="button"
                  onClick={handleSend}
                  disabled={sending || uploading || (!draft.trim() && pendingAttachments.length === 0)}
                  className="btn-dispatch whitespace-nowrap shrink-0"
                >
                  {sending ? "Sending…" : "Send →"}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/* ============================================
   MESSAGE BLOCK
   ============================================ */
interface MessageBlockProps {
  message: ChatMessage;
  viewerType: ViewerType;
  clientAvatarUrl: string | null;
  adminAvatarUrl: string | null;
  clientName?: string;
  /** This message is open in the composer for editing. */
  editing?: boolean;
  /** Present when the viewer may edit this message. */
  onEdit?: () => void;
}

function MessageBlock({
  message,
  viewerType,
  clientAvatarUrl,
  adminAvatarUrl,
  clientName,
  editing = false,
  onEdit,
}: MessageBlockProps) {
  const isFromViewer =
    (viewerType === "client" && message.senderType === "CLIENT") ||
    (viewerType === "admin" && message.senderType === "ADMIN");
  const isAdmin = message.senderType === "ADMIN";
  const avatarSrc = isAdmin ? adminAvatarUrl : clientAvatarUrl;
  const avatarTone = isAdmin ? "admin" : "client";
  const avatarFallbackName = isAdmin
    ? message.senderName || "Christian"
    : clientName || message.senderName;

  return (
    <article
      className={`flex flex-col ${isFromViewer ? "items-end text-right" : "items-start"}`}
    >
      {/* Byline, avatar + sender + time */}
      <div
        className={`flex items-center gap-2 mb-1 ${
          isFromViewer ? "flex-row-reverse" : ""
        }`}
      >
        <Avatar
          src={avatarSrc}
          name={avatarFallbackName}
          size={24}
          tone={avatarTone}
        />
        <span
          className={[
            "font-mono text-[0.8125rem]",
            isAdmin ? "text-accent" : "text-ink-soft",
          ].join(" ")}
        >
          {message.senderName}
        </span>
        <span className="text-ink-fade text-xs">·</span>
        <time
          dateTime={
            typeof message.createdAt === "string"
              ? message.createdAt
              : message.createdAt.toISOString()
          }
          className="font-mono text-[0.8125rem] text-ink-mute"
        >
          {formatTime(message.createdAt)}
        </time>
        {message.editedAt && (
          <span
            className="font-mono text-[0.75rem] text-ink-fade"
            title={`Edited ${formatTime(message.editedAt)}`}
          >
            (edited)
          </span>
        )}
      </div>

      {/* Body */}
      <div
        className={[
          "max-w-[85%] md:max-w-[75%]",
          isFromViewer ? "text-right" : "text-left",
        ].join(" ")}
      >
        <p
          data-chat-bubble={isFromViewer ? "own" : "other"}
          className={[
            // Workbench bubbles: the viewer's own messages sit in orange,
            // the other side's in white on the panel.
            "inline-block max-w-full break-words text-left text-[0.975rem] leading-relaxed px-4 py-2.5 rounded-[20px]",
            isFromViewer
              ? "bg-accent-fill text-onAccent rounded-br-md"
              : "bg-parchment text-ink border border-rule-soft rounded-bl-md",
            editing ? "ring-2 ring-accent ring-offset-2 ring-offset-parchment-warm" : "",
          ].join(" ")}
        >
          {message.body}
        </p>

        {/* Attachments */}
        {message.attachments && message.attachments.length > 0 && (
          <div
            className={`flex flex-wrap gap-2 mt-2 ${
              isFromViewer ? "justify-end" : "justify-start"
            }`}
          >
            {message.attachments.map((a, i) => (
              <a
                key={i}
                href={a.url}
                className="inline-flex items-center gap-2 px-2 py-1 border border-rule bg-parchment font-mono text-[0.8125rem] text-ink-mute hover:border-accent hover:text-accent transition-colors rounded-full"
              >
                ↳ {a.filename}
              </a>
            ))}
          </div>
        )}

        {/* Read receipt and edit link, only for sent messages */}
        {isFromViewer && (message.readAt || onEdit) && (
          <div className="flex items-center justify-end gap-3 mt-1">
            {onEdit && !editing && (
              <button
                type="button"
                onClick={onEdit}
                className="font-mono text-[0.75rem] text-ink-mute hover:text-accent focus-visible:text-accent underline-offset-2 hover:underline min-h-[24px]"
              >
                Edit
              </button>
            )}
            {message.readAt && (
              <span className="font-mono text-[0.75rem] text-ink-fade">
                ─ read {formatTime(message.readAt)}
              </span>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
