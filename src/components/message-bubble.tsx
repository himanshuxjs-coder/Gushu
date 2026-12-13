import { memo, useEffect, useRef, useState, useCallback, useMemo, Suspense } from "react";
import { createPortal } from "react-dom";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { Copy, Reply, Smile, Trash2, Check, CheckCheck, RotateCcw, CreditCard as Edit2, Box, FileText, Play, Pause, Trash, MoreVertical, Plus, RefreshCw, Info, X, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { editMessage, saveMessage, unsaveMessage, signedMediaUrl, sendMessage } from "@/lib/messages.functions";
import { deleteForMe, deleteForEveryone } from "@/lib/message-delete.functions";
import { addReaction, removeReaction } from "@/lib/reactions.functions";
import { formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { MessageInfoDialog } from "@/components/message-info-dialog";
import { LazyEmojiPicker } from "@/lib/lazy-emoji-picker";

export type Message = {
  id: string;
  conversation_id: string;
  sender_id: string;
  content: string | null;
  media_path: string | null;
  media_mime: string | null;
  media_name: string | null;
  media_size: number | null;
  message_type: "text" | "image" | "video" | "file" | "audio";
  edited: boolean;
  read_at: string | null;
  first_read_at?: string | null;
  viewed_at?: string | null;
  created_at: string;
  reply_to?: string | null;
  replied_message?: { id: string; content: string | null; message_type: string; media_name?: string | null; sender_id?: string; sender_name?: string } | null;
  viewed_at?: string | null;
  deleted_for_all?: boolean;
  deleted_for_everyone_at?: string | null;
  deleted_by_id?: string | null;
  deleted_by_name?: string | null;
  reactions?: { user_id: string; emoji: string }[];
  is_saved?: boolean;
  saved_by_me?: boolean;
  is_optimistic?: boolean;
  send_failed?: boolean;
};

const DEFAULT_REACTIONS = ["❤️", "😂", "🔥", "👍", "😮", "😢"];

const COMMON_PUBLIC_SUFFIXES = new Set([
  "com", "org", "net", "edu", "gov", "mil", "int", "in", "co", "io", "ai",
  "app", "dev", "me", "info", "biz", "xyz", "online", "site", "tech", "store",
  "blog", "cloud", "uk", "us", "ca", "au", "nz", "de", "fr", "es", "it", "nl",
  "be", "ch", "at", "se", "no", "dk", "fi", "ie", "pt", "pl", "cz", "jp",
  "kr", "cn", "sg", "hk", "tw", "br", "mx", "za", "ae", "sa", "pk", "bd",
  "lk", "np", "ru", "ua", "tv", "fm", "gg", "sh",
]);

function isValidLinkCandidate(candidate: string): boolean {
  const normalized = /^(https?|ftp):\/\//i.test(candidate) ? candidate : \`https://\${candidate}\`;
  try {
    const parsed = new URL(normalized);
    if (!["http:", "https:", "ftp:"].includes(parsed.protocol)) return false;
    const hostname = parsed.hostname.toLowerCase().replace(/^www\./, "");
    if (!hostname || hostname.length > 253 || !hostname.includes(".")) return false;
    const labels = hostname.split(".");
    if (labels.some((label) => !label || label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))) return false;
    const suffix = labels[labels.length - 1];
    // Unknown two-letter endings are rejected to avoid false positives like "abc.vd".
    return COMMON_PUBLIC_SUFFIXES.has(suffix) || (suffix.length >= 3 && /^[a-z]{3,}$/.test(suffix));
  } catch {
    return false;
  }
}

function LinkifiedText({ text }: { text: string }) {
  const urlPattern = /(https?:\/\/[^\s<>]+|ftp:\/\/[^\s<>]+|www\.[^\s<>]+|(?<![@\w])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d+)?(?:[/?#][^\s<>]*)?)/gi;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = urlPattern.exec(text)) !== null) {
    const raw = match[0];
    let url = raw;
    let trailing = "";
    while (/[.,!?;:)]$/.test(url)) {
      trailing = url.slice(-1) + trailing;
      url = url.slice(0, -1);
    }
    if (!url || !isValidLinkCandidate(url)) continue;
    if (match.index > lastIndex) parts.push(text.slice(lastIndex, match.index));
    const href = /^(https?|ftp):\/\//i.test(url) ? url : \`https://\${url}\`;
    parts.push(
      <a key={\`\${match.index}-\${url}\`} href={href} target="_blank" rel="noopener noreferrer"
        className="break-all font-medium underline decoration-current/40 underline-offset-2 transition-colors hover:decoration-current"
        onClick={(event) => event.stopPropagation()}>
        {url}
      </a>,
    );
    if (trailing) parts.push(trailing);
    lastIndex = match.index + raw.length;
  }
  if (lastIndex === 0) return <>{text}</>;
  if (lastIndex < text.length) parts.push(text.slice(lastIndex));
  return <>{parts}</>;
}


export const MessageBubble = memo(function MessageBubble({
  m,
  mine,
  onEdited,
  onReply,
  onJumpToReply,
  highlighted,
  meId,
  theme,
}: {
  m: Message & { is_saved?: boolean; saved_by_me?: boolean };
  mine: boolean;
  onEdited: () => void;
  onReply?: (m: Message) => void;
  onJumpToReply?: (replyToId: string) => void;
  highlighted?: boolean;
  meId: string;
  theme?: string;
}) {
  const savedMessage = Boolean(m.is_saved || m.saved_by_me);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(m.content ?? "");
  const [slideOffset, setSlideOffset] = useState(0);
  const [hovering, setHovering] = useState(false);
  const [showInfoDialog, setShowInfoDialog] = useState(false);
  const [showSavedCube, setShowSavedCube] = useState(savedMessage);
  const [savedCubeExiting, setSavedCubeExiting] = useState(false);
  const savedCubeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [localReactions, setLocalReactions] = useState<{ user_id: string; emoji: string }[]>(
    m.reactions ?? []
  );
  const touchStartXRef = useRef(0);
  const touchStartYRef = useRef(0);
  const longPressRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const lastPointerTypeRef = useRef<React.PointerEvent<HTMLDivElement>["pointerType"] | null>(null);
  const longPressTriggeredRef = useRef(false);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const save = useServerFn(saveMessage);
  const unsave = useServerFn(unsaveMessage);
  const edit = useServerFn(editMessage);
  const delMe = useServerFn(deleteForMe);
  const delAll = useServerFn(deleteForEveryone);
  const retrySend = useServerFn(sendMessage);
  const addReact = useServerFn(addReaction);
  const removeReact = useServerFn(removeReaction);
  const queryClient = useQueryClient();
  const messageQueryKey = ["messages", m.conversation_id];

  const updateCachedMessage = useCallback(
    (updater: (msg: any) => any) => {
      queryClient.setQueryData(messageQueryKey, (old: any) => {
        if (!Array.isArray(old)) return old;
        return old.map((msg: any) => {
          if (msg.id !== m.id) return msg;
          return updater(msg);
        });
      });
    },
    [messageQueryKey, m.id, queryClient],
  );

  const setMessageField = useCallback(
    (partial: Record<string, any>) => {
      updateCachedMessage((msg) => ({ ...msg, ...partial }));
    },
    [updateCachedMessage],
  );

  const setMessageReactions = useCallback(
    (reactions: { user_id: string; emoji: string }[]) => {
      setLocalReactions(reactions);
      updateCachedMessage((msg) => ({ ...msg, reactions }));
    },
    [updateCachedMessage],
  );

  const setSavedState = useCallback(
    (saved: boolean, savedByMe: boolean) => {
      updateCachedMessage((msg) => ({ ...msg, is_saved: saved, saved_by_me: savedByMe }));
    },
    [updateCachedMessage],
  );

  const [recentEmojis, setRecentEmojis] = useState<string[]>(() => {
    if (typeof window === "undefined") return DEFAULT_REACTIONS;
    const saved = localStorage.getItem("recent_emojis");
    return saved ? JSON.parse(saved) : DEFAULT_REACTIONS;
  });

  const updateRecent = useCallback((emoji: string) => {
    setRecentEmojis((prev) => {
      const next = [emoji, ...prev.filter((e) => e !== emoji)].slice(0, 6);
      localStorage.setItem("recent_emojis", JSON.stringify(next));
      return next;
    });
  }, []);

  useEffect(() => {
    setLocalReactions(m.reactions ?? []);
  }, [m.reactions]);

  useEffect(() => {
    return () => {
      if (longPressRef.current) clearTimeout(longPressRef.current);
    };
  }, []);

  useEffect(() => {
    if (savedCubeTimerRef.current) {
      clearTimeout(savedCubeTimerRef.current);
      savedCubeTimerRef.current = null;
    }

    if (savedMessage) {
      setShowSavedCube(true);
      setSavedCubeExiting(false);
    } else if (showSavedCube) {
      setSavedCubeExiting(true);
      savedCubeTimerRef.current = setTimeout(() => {
        setShowSavedCube(false);
        setSavedCubeExiting(false);
        savedCubeTimerRef.current = null;
      }, 420);
    }

    return () => {
      if (savedCubeTimerRef.current) {
        clearTimeout(savedCubeTimerRef.current);
        savedCubeTimerRef.current = null;
      }
    };
  }, [savedMessage, showSavedCube]);

  const isDeleted = m.deleted_for_all && m.deleted_for_everyone_at;
  const hasSeenReceipt = Boolean(m.seen_at || m.read_at || m.first_read_at || m.viewed_at);

  const bubbleBg = mine
    ? theme === "emerald"
      ? "bg-emerald-600 text-white"
      : theme === "neon"
        ? "bg-violet-600 text-white"
        : theme === "midnight"
          ? "bg-blue-600 text-white"
          : theme === "graphite"
            ? "bg-neutral-600 text-white"
            : "bg-foreground text-background"
    : "bg-muted text-foreground";

  const ringColor = mine
    ? theme === "emerald" ? "ring-emerald-500/20"
    : theme === "neon" ? "ring-violet-500/20"
    : theme === "midnight" ? "ring-blue-500/20"
    : theme === "graphite" ? "ring-neutral-500/20"
    : "ring-foreground/10"
    : "ring-border";

  const editTextareaTextColor = "text-black dark:text-white";

  async function commit() {
    const text = draft.trim();
    if (!text || text === m.content) { setEditing(false); return; }
    setMessageField({ content: text, edited: true });
    setEditing(false);
    try {
      await edit({ data: { id: m.id, content: text } });
    } catch (e: any) {
      toast.error(e?.message ?? "Edit failed");
      setMessageField({ content: m.content, edited: m.edited });
    }
  }

  async function handleDeleteForMe() {
    const previous = m;
    updateCachedMessage((msg) => ({ ...msg, deleted_for_all: false, deleted_for_everyone_at: new Date().toISOString(), deleted_by_name: "You" }));
    try {
      await delMe({ data: { messageId: m.id, conversationId: m.conversation_id } });
      toast.success("Message deleted for you");
    } catch (e: any) {
      toast.error(e?.message ?? "Delete failed");
      updateCachedMessage(() => previous);
    }
  }

  async function handleDeleteForEveryone() {
    const previous = m;
    updateCachedMessage((msg) => ({ ...msg, deleted_for_all: true, deleted_for_everyone_at: new Date().toISOString(), deleted_by_name: "You" }));
    try {
      await delAll({ data: { messageId: m.id, conversationId: m.conversation_id } });
      toast.success("Message deleted for everyone");
    } catch (e: any) {
      toast.error(e?.message ?? "Delete failed");
      updateCachedMessage(() => previous);
    }
  }

  async function handleReact(emoji: string) {
    const myReact = localReactions.find((r) => r.user_id === meId);
    if (myReact?.emoji === emoji) {
      const optimistic = localReactions.filter((r) => r.user_id !== meId);
      setMessageReactions(optimistic);
      try {
        await removeReact({ data: { messageId: m.id } });
      } catch (e: any) {
        toast.error(e?.message ?? "React failed");
        setMessageReactions(localReactions);
      }
    } else {
      const next = [...localReactions.filter((r) => r.user_id !== meId), { user_id: meId, emoji }];
      setMessageReactions(next);
      updateRecent(emoji);
      try {
        await addReact({ data: { messageId: m.id, emoji } });
      } catch (e: any) {
        toast.error(e?.message ?? "React failed");
        setMessageReactions(localReactions);
      }
    }
  }

  async function handleCopy() {
    if (!m.content) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(m.content);
      } else {
        const textarea = document.createElement("textarea");
        textarea.value = m.content;
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.focus();
        textarea.select();        document.execCommand("copy");        document.body.removeChild(textarea);
      }
      toast.success("Message copied");
    } catch (e: any) {
      toast.error(e?.message ?? "Copy failed");
    }
  }

  const clearLongPress = () => {
    if (longPressRef.current) clearTimeout(longPressRef.current);
    longPressRef.current = null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!e.isPrimary || e.pointerType === "mouse") return;
    clearLongPress();
    activePointerIdRef.current = e.pointerId;
    lastPointerTypeRef.current = e.pointerType;
    touchStartXRef.current = e.clientX;
    touchStartYRef.current = e.clientY;
    longPressTriggeredRef.current = false;
    e.currentTarget.setPointerCapture(e.pointerId);
    longPressRef.current = setTimeout(() => {
      longPressTriggeredRef.current = true;
      setContextMenuOpen(true);
    }, 500);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== activePointerIdRef.current) return;
    const dx = e.clientX - touchStartXRef.current;
    const dy = e.clientY - touchStartYRef.current;
    if (Math.abs(dx) > 8 || Math.abs(dy) > 8) {
      clearLongPress();
    }
    if (Math.abs(dx) > Math.abs(dy)) {
      if (!mine && dx > 0) setSlideOffset(Math.min(dx, 60));
      else if (mine && dx < 0) setSlideOffset(Math.max(dx, -60));
    }
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== activePointerIdRef.current) return;
    clearLongPress();
    const dx = e.clientX - touchStartXRef.current;
    const dy = e.clientY - touchStartYRef.current;
    if (!longPressTriggeredRef.current && Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) {
      onReply?.(m);
    }
    setSlideOffset(0);
    activePointerIdRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handlePointerCancel = () => {
    clearLongPress();
    activePointerIdRef.current = null;
    setSlideOffset(0);
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    if (lastPointerTypeRef.current !== "touch" && lastPointerTypeRef.current !== "pen") return;
    e.preventDefault();
    clearLongPress();
    longPressTriggeredRef.current = true;
    setContextMenuOpen(true);
  };

  const reactionCounts: Record<string, number> = {};
  const myReact = localReactions.find((r) => r.user_id === meId);
  for (const r of localReactions) {
    reactionCounts[r.emoji] = (reactionCounts[r.emoji] || 0) + 1;
  }

  if (isDeleted) {
    const deletedByText = mine
      ? "You deleted this message for everyone"
      : `Message deleted by ${m.deleted_by_name || "sender"}`;
    return (
      <div className={cn("flex flex-col py-1", mine ? "items-end" : "items-start")}>
        <div className={cn(
          "max-w-[75%] rounded-2xl px-4 py-2.5 text-sm shadow-sm ring-1 flex items-center gap-2",
          bubbleBg, ringColor,
          mine ? "rounded-tr-md" : "rounded-tl-md",
        )}>
          <Trash className="size-3.5 opacity-50" />
          <span className="italic opacity-70">{deletedByText}</span>
        </div>
      </div>
    );
  }

  return (
    <ContextMenu open={contextMenuOpen} onOpenChange={setContextMenuOpen}>
      <div className={cn("group relative flex items-center gap-2 w-full", mine ? "flex-row-reverse" : "flex-row")}>
        <ContextMenuTrigger asChild>
          <div
            className={cn("w-full flex flex-col", mine ? "items-end" : "items-start")}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerEnd}
            onPointerCancel={handlePointerCancel}
            onContextMenu={handleContextMenu}
          >
            {slideOffset !== 0 && (
              <div className={cn("absolute top-1/2 z-10 -translate-y-1/2 text-muted-foreground pointer-events-none", !mine ? "left-2" : "right-2")}>
                <RotateCcw className="size-4 animate-pulse" />
              </div>
            )}

            <div className={cn("flex flex-col w-full", mine ? "items-end" : "items-start")}>
              <div className="max-w-[75%] md:max-w-[70%] space-y-1">
                <div
                  onClick={async (e) => {
                    if (longPressTriggeredRef.current) {
                      longPressTriggeredRef.current = false;
                      return;
                    }
                    if (editing) return;

                    // Don't trigger if selecting text
                    if (window.getSelection()?.toString()) return;
                    
                    // Don't trigger if it's already being handled by media click
                    if (m.media_path && e.target instanceof Element && e.target.closest('button, a')) return;

                    if (m.is_saved) {
                      if (m.saved_by_me) {
                        const prev = m;
                        setSavedState(false, false);
                        try {
                          await unsave({ data: { messageId: m.id } });
                          toast.success("Message unsaved");
                        } catch (err: any) {
                          toast.error(err.message);
                          setSavedState(prev.is_saved ?? false, prev.saved_by_me ?? false);
                        }
                      } else {
                        toast.info("Saved by other user");
                      }
                    } else {
                      const prev = m;
                      setSavedState(true, true);
                      try {
                        await save({ data: { messageId: m.id } });
                        onEdited();
                        toast.success("Message saved");
                      } catch (err: any) {
                        toast.error(err.message);
                        setSavedState(prev.is_saved ?? false, prev.saved_by_me ?? false);
                      }
                    }
                  }}
                  className={cn(
                    "relative inline-block max-w-full min-w-[2rem] rounded-2xl px-4 py-2.5 text-sm leading-relaxed shadow-sm ring-1 transition-[transform,opacity,background-color,box-shadow,border-color] duration-150 ease-out select-text cursor-pointer active:scale-[0.98] hover:ring-primary/20",
                    bubbleBg, ringColor,
                    highlighted && "ring-2 ring-amber-400/60 bg-amber-200/10 dark:bg-amber-500/10",
                    mine ? "rounded-tr-md" : "rounded-tl-md",
                    savedMessage && "rounded-md pr-8 ring-1 ring-primary/35 saved-message-aura",
                    m.is_optimistic && "opacity-70 grayscale-[0.3]"
                  )}
                style={{ transform: `translateX(${slideOffset}px)`, maxWidth: "100%", overflowWrap: "anywhere" }}
              >
                {m.replied_message && (
                  <button
                    type="button"
                    aria-label="Jump to referenced message"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (m.reply_to) onJumpToReply?.(m.reply_to);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        e.stopPropagation();
                        if (m.reply_to) onJumpToReply?.(m.reply_to);
                      }
                    }}
                    className="mb-2 w-full max-w-full rounded-lg border border-white/10 bg-white/10 px-3 py-2 text-left text-xs transition-colors hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                  >
                    <div className="break-all whitespace-normal text-[11px] font-medium leading-relaxed opacity-80" style={{ overflowWrap: "anywhere" }}>
                      {m.replied_message.sender_name ? `${m.replied_message.sender_name}: ` : ""}
                      {m.replied_message.message_type === "text" ? m.replied_message.content : m.replied_message.media_name}
                    </div>
                  </button>
                )}

                {m.media_path && (
                  <MediaBlock
                    m={m}
                    mine={mine}
                  />
                )}

                {editing ? (
                  <div
                    className={cn(
                      "space-y-3 rounded-2xl border border-border/70 bg-background/80 p-3 shadow-sm ring-1 ring-border/60 transition-all duration-200",
                      highlighted && "ring-2 ring-amber-400/60 bg-amber-200/10 dark:bg-amber-500/10",
                    )}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">Edit message</span>
                      <span className="text-[11px] text-muted-foreground">Ctrl+Enter to save</span>
                    </div>
                    <Textarea
                      autoFocus
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                          e.preventDefault();
                          commit();
                        }
                      }}
                      rows={3}
                      className={cn(
                        "min-h-[5rem] resize-none rounded-2xl border border-border/70 bg-background px-3 py-2 text-sm outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/10",
                        editTextareaTextColor,
                      )}
                    />
                    <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
                      <Button size="sm" onClick={commit} className="h-9 rounded-xl text-xs">
                        Save
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setEditing(false)} className="h-9 rounded-xl text-xs">
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : (
                  m.content && <p className="min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]"><LinkifiedText text={m.content} /></p>
                )}

                {showSavedCube && (
                  <div className={cn("absolute right-2 top-2 text-primary", savedCubeExiting ? "saved-cube-exit" : "saved-cube-enter")}>
                    <Box className="size-4 stroke-[2.5] saved-cube-glow" />
                  </div>
                )}
              </div>
            </div>

              {Object.keys(reactionCounts).length > 0 && (
                <div className={cn("flex flex-wrap gap-1", mine && "flex-row-reverse")}>
                  {Object.entries(reactionCounts).map(([emoji, count]) => (
                    <button
                      key={emoji}
                      onClick={() => handleReact(emoji)}
                      className={cn(
                        "flex items-center gap-0.5 rounded-full border px-2 py-0.5 text-xs transition-all active:scale-110",
                        myReact?.emoji === emoji
                          ? "bg-primary/20 border-primary/30 text-primary"
                          : "bg-background/80 border-border text-foreground hover:bg-muted",
                      )}
                    >
                      <span>{emoji}</span>
                      {count > 1 && <span className="text-[10px] opacity-70">{count}</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className={cn("mt-1 flex items-center gap-2 px-1 text-[10px] text-muted-foreground", mine && "flex-row-reverse")}>
              <span>{formatTime(m.created_at)}</span>
              {m.edited && <span className="italic">edited</span>}
              {m.is_optimistic ? (
                <Check className="size-3 text-primary/80" aria-label="Sending" />
              ) : mine && (
                hasSeenReceipt ? <CheckCheck className="size-3 text-foreground/70" /> : <Check className="size-3" />
              )}
              {m.send_failed && (
                <button
                  onClick={async () => {
                    setMessageField({ is_optimistic: true, send_failed: false });
                    try {
                      await retrySend({
                        data: {
                          conversationId: m.conversation_id,
                          content: m.content ?? undefined,
                          replyTo: m.reply_to ?? undefined,
                        },
                      });
                    } catch (err) {
                      setMessageField({ is_optimistic: false, send_failed: true });
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-full border border-red-400/20 bg-red-400/10 px-2 py-1 text-red-400 transition-all duration-200 hover:border-red-400/40 hover:bg-red-400/15 hover:text-red-300 active:scale-95"
                  aria-label="Retry send"
                >
                  <RefreshCw className="size-3" />
                </button>
              )}
              {mine && !editing && m.content && (
                <button
                  onClick={() => { setDraft(m.content ?? ""); setEditing(true); }}
                  className="opacity-0 transition-opacity group-hover:opacity-100"                >
                  <Edit2 className="size-3" />                </button>
              )}
              <button
                onClick={() => onReply?.(m)}
                onMouseEnter={() => setHovering(true)}
                onMouseLeave={() => setHovering(false)}
                className="hidden md:block opacity-0 transition-all duration-200 group-hover:opacity-100"
              >
                <div className={cn("flex items-center gap-1.5 px-2 py-1 rounded transition-all", hovering && "scale-110")}>
                  <RotateCcw className={cn("transition-all", hovering ? "size-4" : "size-3")} />
                  <span className={cn("text-xs font-medium transition-all opacity-0", hovering && "opacity-100")}>Reply</span>
                </div>
              </button>
            </div>
          </div>
        </ContextMenuTrigger>

        {!isDeleted && (
          <div className="hidden md:flex opacity-0 group-hover:opacity-100 transition-opacity self-start mt-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="size-8 rounded-full hover:bg-muted/50">
                  <MoreVertical className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align={mine ? "end" : "start"} className="w-56 text-black dark:text-white">
                <div className="flex items-center gap-1 p-2 border-b border-border/50 overflow-x-auto no-scrollbar">
                  {recentEmojis.slice(0, 4).map((emoji) => (
                    <button
                      key={emoji}
                      onClick={() => handleReact(emoji)}
                      className={cn(
                        "text-xl p-1.5 rounded-lg transition-all active:scale-125 hover:bg-accent",
                        myReact?.emoji === emoji && "bg-primary/20 scale-110"
                      )}
                    >
                      {emoji}
                    </button>
                  ))}
                  
                  <Popover>
                    <PopoverTrigger asChild>
                      <button className="flex size-9 shrink-0 items-center justify-center rounded-lg hover:bg-accent border border-dashed border-border/50">
                        <Plus className="size-4 opacity-70" />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent side="bottom" align="center" className="w-auto p-0 border-0 shadow-2xl">
                      <Suspense fallback={<div className="grid h-[320px] w-[320px] place-items-center text-xs text-muted-foreground">Loading emoji…</div>}>
                        <LazyEmojiPicker
                          theme={typeof document !== "undefined" && document.documentElement.classList.contains("dark") ? "dark" : "light"}
                          onEmojiClick={(e) => {
                            handleReact(e.emoji);
                          }}
                        />
                      </Suspense>
                    </PopoverContent>
                  </Popover>
                </div>
                <div className="p-1">
                  <DropdownMenuItem onClick={() => onReply?.(m)} className="gap-2 px-3 py-2.5">
                    <RotateCcw className="size-4 opacity-70" />
                    <span>Reply</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={handleCopy} disabled={!m.content} className="gap-2 px-3 py-2.5">
                    <Copy className="size-4 opacity-70" />
                    <span>Copy</span>
                  </DropdownMenuItem>
                  
                  {m.is_saved ? (
                    m.saved_by_me ? (
                      <DropdownMenuItem
                        onClick={async () => {
                          const prev = m;
                          setSavedState(false, false);
                          try {
                            await unsave({ data: { messageId: m.id } });
                            onEdited();
                            toast.success("Message unsaved");
                          } catch (e: any) {
                            toast.error(e.message);
                            setSavedState(prev.is_saved ?? false, prev.saved_by_me ?? false);
                          }
                        }}
                        className="gap-2 px-3 py-2.5"
                      >
                        <Box className="size-4 text-primary saved-cube-glow" />
                        <span>Unsave</span>
                      </DropdownMenuItem>
                    ) : (
                      <DropdownMenuItem disabled className="gap-2 px-3 py-2.5 opacity-50 cursor-not-allowed">
                        <Box className="size-4 text-primary saved-cube-glow" />
                        <span>Saved by other user</span>
                      </DropdownMenuItem>
                    )
                  ) : (
                    <DropdownMenuItem
                      onClick={async () => {
                        const prev = m;
                        setSavedState(true, true);
                        try {
                          await save({ data: { messageId: m.id } });
                          onEdited();
                          toast.success("Message saved");
                        } catch (e: any) {
                          toast.error(e.message);
                          setSavedState(prev.is_saved ?? false, prev.saved_by_me ?? false);
                        }
                      }}
                      className="gap-2 px-3 py-2.5"
                    >
                      <Box className="size-4 text-primary saved-cube-glow" />
                      <span>Save Chat</span>
                    </DropdownMenuItem>
                  )}

                  {mine && m.content && (
                    <DropdownMenuItem onClick={() => { setDraft(m.content ?? ""); setEditing(true); }} className="gap-2 px-3 py-2.5">
                      <Edit2 className="size-4 opacity-70" />
                      <span>Edit</span>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onClick={() => setShowInfoDialog(true)} className="gap-2 px-3 py-2.5">
                    <Info className="size-4 opacity-70" />
                    <span>Message Info</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={handleDeleteForMe} className="gap-2 px-3 py-2.5 text-muted-foreground">
                    <Trash className="size-4 opacity-70" />
                    <span>Delete for me</span>
                  </DropdownMenuItem>
                  {mine && (
                    <DropdownMenuItem onClick={handleDeleteForEveryone} className="gap-2 px-3 py-2.5 text-destructive focus:text-destructive">
                      <Trash2 className="size-4 opacity-70" />
                      <span>Delete for everyone</span>
                    </DropdownMenuItem>
                  )}
                </div>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>

      <ContextMenuContent className="w-56">
        <div className="flex items-center gap-1 p-2 border-b border-border/50 overflow-x-auto no-scrollbar">
          {recentEmojis.slice(0, 4).map((emoji) => (
            <button
              key={emoji}
              onClick={() => handleReact(emoji)}
              className={cn(
                "text-xl p-1.5 rounded-lg transition-all active:scale-125 hover:bg-accent",
                myReact?.emoji === emoji && "bg-primary/20 scale-110"
              )}
            >
              {emoji}
            </button>
          ))}

          <Popover>
            <PopoverTrigger asChild>
              <button className="flex size-9 shrink-0 items-center justify-center rounded-lg hover:bg-accent border border-dashed border-border/50">
                <Plus className="size-4 opacity-70" />
              </button>
            </PopoverTrigger>
            <PopoverContent side="bottom" align="center" className="w-auto p-0 border-0 shadow-2xl">
              <Suspense fallback={<div className="grid h-[320px] w-[320px] place-items-center text-xs text-muted-foreground">Loading emoji…</div>}>
                <LazyEmojiPicker
                  theme={typeof document !== "undefined" && document.documentElement.classList.contains("dark") ? "dark" : "light"}
                  onEmojiClick={(e) => {
                    handleReact(e.emoji);
                  }}
                />
              </Suspense>
            </PopoverContent>
          </Popover>
        </div>
        
        <div className="p-1">
          <ContextMenuItem onClick={() => onReply?.(m)} className="gap-2 px-3 py-2.5">
            <RotateCcw className="size-4 opacity-70" />
            <span>Reply</span>
          </ContextMenuItem>
          <ContextMenuItem onClick={handleCopy} disabled={!m.content} className="gap-2 px-3 py-2.5">
            <Copy className="size-4 opacity-70" />
            <span>Copy</span>
          </ContextMenuItem>
          
          {m.is_saved ? (
            m.saved_by_me ? (
              <ContextMenuItem
                onClick={async () => {
                          const prev = m;
                          setSavedState(false, false);
                          try {
                            await unsave({ data: { messageId: m.id } });
                            onEdited();
                            toast.success("Message unsaved");
                          } catch (e: any) {
                            toast.error(e.message);
                            setSavedState(prev.is_saved ?? false, prev.saved_by_me ?? false);
                          }
                        }}
                        className="gap-2 px-3 py-2.5"
                      >
                          <Box className="size-4 text-primary saved-cube-glow" />
                        <span>Unsave</span>
                      </ContextMenuItem>
                    ) : (
                      <ContextMenuItem disabled className="gap-2 px-3 py-2.5 opacity-50 cursor-not-allowed">
                          <Box className="size-4 text-primary saved-cube-glow" />
                        <span>Saved by other user</span>
                      </ContextMenuItem>
                    )
                  ) : (
                    <ContextMenuItem
                      onClick={async () => {
                        const prev = m;
                        setSavedState(true, true);
                        try {
                          await save({ data: { messageId: m.id } });
                          onEdited();
                          toast.success("Message saved");
                        } catch (e: any) {
                          toast.error(e.message);
                          setSavedState(prev.is_saved ?? false, prev.saved_by_me ?? false);
                        }
                      }}
                      className="gap-2 px-3 py-2.5"
                    >
                        <Box className="size-4 text-primary saved-cube-glow" />
                      <span>Save Chat</span>
                    </ContextMenuItem>
                  )}

                  {mine && m.content && (
                    <ContextMenuItem onClick={() => { setDraft(m.content ?? ""); setEditing(true); }} className="gap-2 px-3 py-2.5">
                      <Edit2 className="size-4 opacity-70" />
                      <span>Edit</span>
                    </ContextMenuItem>
                  )}

          <ContextMenuItem onClick={() => setShowInfoDialog(true)} className="gap-2 px-3 py-2.5">
            <Info className="size-4 opacity-70" />
            <span>Message Info</span>
          </ContextMenuItem>

          <ContextMenuSeparator />
          
          <ContextMenuItem onClick={handleDeleteForMe} className="gap-2 px-3 py-2.5 text-muted-foreground">
            <Trash className="size-4 opacity-70" />
            <span>Delete for me</span>
          </ContextMenuItem>
          
          {mine && (
            <ContextMenuItem onClick={handleDeleteForEveryone} className="gap-2 px-3 py-2.5 text-destructive focus:text-destructive">
              <Trash2 className="size-4 opacity-70" />
              <span>Delete for everyone</span>
            </ContextMenuItem>
          )}
        </div>
      </ContextMenuContent>

      <MessageInfoDialog
        open={showInfoDialog}
        onOpenChange={setShowInfoDialog}
        message={m}
        meId={meId}
      />
    </ContextMenu>
  );
});

function MediaBlock({ m, mine }: { m: Message; mine: boolean }) {
  const sign = useServerFn(signedMediaUrl);
  const [url, setUrl] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [loadingOriginal, setLoadingOriginal] = useState(false);
  const [viewerOpen, setViewerOpen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const touchState = useRef<{ distance: number; x: number; y: number; centerX: number; centerY: number } | null>(null);
  const lastTouch = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!m.media_path) return;
    let cancel = false;
    const path = m.message_type === "image" || m.message_type === "video"
      ? `${m.media_path}.thumb.webp`
      : m.media_path;
    sign({ data: { path } })
      .then((r) => {
        if (cancel) return;
        if (m.message_type === "image" || m.message_type === "video") setPreviewUrl(r.url);
        else setUrl(r.url);
      })
      .catch(() => {});
    return () => { cancel = true; };
  }, [m.media_path, m.message_type, sign]);

  const loadOriginal = async () => {
    if (url || loadingOriginal || !m.media_path) return url;
    setLoadingOriginal(true);
    try {
      const result = await sign({ data: { path: m.media_path } });
      setUrl(result.url);
      return result.url;
    } catch {
      toast.error("Couldn't load media. Please try again.");
      return null;
    } finally { setLoadingOriginal(false); }
  };

  useEffect(() => {
    if (!viewerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setViewerOpen(false);
    };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = "";
      window.removeEventListener("keydown", onKeyDown);
    };  }, [viewerOpen]);

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const openViewer = async (event?: React.MouseEvent) => {
    event?.preventDefault();
    event?.stopPropagation();
    resetView();
    setViewerOpen(true);
    await loadOriginal();
  };

  const touchDistance = (touches: TouchList) => {
    const dx = touches[0].clientX - touches[1].clientX;
    const dy = touches[0].clientY - touches[1].clientY;
    return Math.hypot(dx, dy);
  };

  const handleViewerTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
    if (event.touches.length === 2) {
      const rect = event.currentTarget.getBoundingClientRect();
      const centerX = (event.touches[0].clientX + event.touches[1].clientX) / 2 - rect.left;
      const centerY = (event.touches[0].clientY + event.touches[1].clientY) / 2 - rect.top;
      touchState.current = { distance: touchDistance(event.touches), x: pan.x, y: pan.y, centerX, centerY };
      lastTouch.current = null;
    } else if (event.touches.length === 1) {
      lastTouch.current = { x: event.touches[0].clientX, y: event.touches[0].clientY };
    }
  };

  const handleViewerTouchMove = (event: React.TouchEvent<HTMLDivElement>) => {
    if (event.cancelable) event.preventDefault();
    if (event.touches.length === 2 && touchState.current) {
      const nextZoom = Math.min(6, Math.max(1, zoom * (touchDistance(event.touches) / Math.max(1, touchState.current.distance))));
      setZoom(nextZoom);
      touchState.current.distance = touchDistance(event.touches);
    } else if (event.touches.length === 1 && lastTouch.current && zoom > 1) {
      const current = event.touches[0];
      const dx = current.clientX - lastTouch.current.x;
      const dy = current.clientY - lastTouch.current.y;
      setPan((value) => ({ x: value.x + dx, y: value.y + dy }));
      lastTouch.current = { x: current.clientX, y: current.clientY };
    }
  };

  if (m.message_type === "image") {
    return (
      <>
        <div className="mb-2 overflow-hidden rounded-xl ring-1 ring-black/10">
          <button
            type="button"
            onClick={(event) => openViewer(event)}
            className="group block w-full cursor-zoom-in text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            aria-label="Open image"
          >
            {previewUrl ? (
              <div className="relative">
                <img src={previewUrl} alt={m.media_name ?? "Image preview"} loading="lazy" decoding="async" className="max-h-80 w-full object-cover transition-transform duration-200 group-hover:scale-[1.01]" />
                <div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-end bg-gradient-to-t from-black/40 to-transparent px-2 py-2 text-[10px] text-white opacity-0 transition-opacity group-hover:opacity-100">
                  Tap to open original
                </div>
              </div>
            ) : (
              <div className="grid h-40 place-items-center bg-muted-foreground/10 text-xs text-muted-foreground">Image</div>
            )}
          </button>
        </div>

        {viewerOpen && typeof document !== "undefined" && createPortal(
          <div
            className="fixed inset-0 z-[90] flex flex-col bg-black/95 px-3 pb-[max(12px,env(safe-area-inset-bottom))] pt-[max(12px,env(safe-area-inset-top))] backdrop-blur-sm"
            role="dialog"
            aria-modal="true"
            onClick={() => setViewerOpen(false)}
          >
            <div className="flex shrink-0 items-center justify-end gap-2 pb-3" onClick={(event) => event.stopPropagation()}>
              <Button type="button" variant="ghost" size="icon" aria-label="Zoom out" className="size-10 rounded-full bg-white/10 text-white hover:bg-white/20 hover:text-white" onClick={() => setZoom((value) => Math.max(1, value - 0.25))}>
                <ZoomOut className="size-5" />
              </Button>
              <Button type="button" variant="ghost" size="icon" aria-label="Zoom in" className="size-10 rounded-full bg-white/10 text-white hover:bg-white/20 hover:text-white" onClick={() => setZoom((value) => Math.min(6, value + 0.25))}>
                <ZoomIn className="size-5" />
              </Button>
              <Button type="button" variant="ghost" size="icon" aria-label="Reset zoom" className="size-10 rounded-full bg-white/10 text-white hover:bg-white/20 hover:text-white" onClick={resetView}>
                <RotateCcw className="size-5" />
              </Button>
              <Button type="button" variant="ghost" size="icon" aria-label="Close image" className="size-10 rounded-full bg-white/10 text-white hover:bg-white/20 hover:text-white" onClick={() => setViewerOpen(false)}>
                <X className="size-5" />
              </Button>
            </div>

            <div
              className="flex min-h-0 flex-1 items-center justify-center overflow-hidden"
              style={{ touchAction: "none" }}
              onClick={(event) => event.stopPropagation()}
              onTouchStart={handleViewerTouchStart}
              onTouchMove={handleViewerTouchMove}
              onTouchEnd={() => { touchState.current = null; lastTouch.current = null; }}
              onWheel={(event) => {
                event.preventDefault();
                setZoom((value) => Math.min(6, Math.max(1, value + (event.deltaY < 0 ? 0.25 : -0.25))));
              }}
            >
              {url ? (
                <img src={url} alt={m.media_name ?? ""} draggable={false} className="max-h-full max-w-full select-none object-contain" style={{ transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`, transformOrigin: "center center" }} />
              ) : (
                <div className="text-sm text-white/70">{loadingOriginal ? "Loading original image…" : "Original image unavailable"}</div>
              )}
            </div>
          </div>,
          document.body
        )}
      </>
    );
  }

  if (m.message_type === "video") {
    return (
      <div className="mb-2 overflow-hidden rounded-xl ring-1 ring-black/10">
        {url ? (
          <video src={url} controls autoPlay className="max-h-80 w-full bg-black" />
        ) : (
          <button type="button" onClick={async (event) => { event.preventDefault(); event.stopPropagation(); await loadOriginal(); }} disabled={loadingOriginal} aria-label="Load and play video" className="group relative block min-h-40 w-full bg-black text-white">
            {previewUrl ? (
              <img src={previewUrl} alt={m.media_name ?? "Video preview"} loading="lazy" decoding="async" className="max-h-80 w-full object-cover opacity-90 transition-opacity group-hover:opacity-100" />
            ) : (
              <div className="grid h-40 place-items-center bg-muted-foreground/10 text-xs text-white/70">{loadingOriginal ? "Loading video…" : "Video"}</div>
            )}
            <span className="absolute inset-0 grid place-items-center">
              <span className="grid size-14 place-items-center rounded-full bg-black/65 ring-1 ring-white/30 backdrop-blur-sm">
                {loadingOriginal ? <RefreshCw className="size-6 animate-spin" /> : <Play className="ml-1 size-6 fill-current" />}
              </span>
            </span>
          </button>
        )}
      </div>
    );
  }

  if (m.message_type === "audio") {
    return (
      <div className="mb-2 p-1">
        {url ? <AudioPlayer src={url} /> : <div className="h-10 w-48 animate-pulse bg-muted-foreground/10 rounded-lg" />}
      </div>
    );
  }

  return (
    <a href={url ?? "#"} target="_blank" rel="noreferrer" className="mb-2 flex items-center gap-3 rounded-xl bg-black/10 p-3 text-xs">
      <FileText className="size-5 shrink-0" />
      <div className="min-w-0">
        <div className="truncate font-medium">{m.media_name}</div>
        {m.media_size && <div className="text-[10px] opacity-70">{(m.media_size / 1024).toFixed(0)} KB</div>}
      </div>
    </a>
  );
}

function AudioPlayer({ src }: { src: string }) {
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const audioRef = useRef<HTMLAudioElement>(null);

  const toggle = () => {
    if (audioRef.current) {
      if (playing) audioRef.current.pause();
      else audioRef.current.play();
      setPlaying(!playing);
    }
  };

  const format = (s: number) => {
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${m}:${sec.toString().padStart(2, "0")}`;
  };

  return (
    <div className="flex items-center gap-3 bg-black/5 rounded-xl p-2 min-w-[200px]">
      <Button size="icon" variant="ghost" className="size-8 shrink-0" onClick={toggle}>
        {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
      </Button>
      <div className="flex-1 space-y-1">
        <div className="h-1 bg-black/10 rounded-full overflow-hidden">
          <div className="h-full bg-primary transition-all duration-100" style={{ width: `${(currentTime / (duration || 1)) * 100}%` }} />
        </div>
        <div className="flex justify-between text-[10px] tabular-nums opacity-70">
          <span>{format(currentTime)}</span>
          <span>{format(duration)}</span>
        </div>
      </div>
      <audio ref={audioRef} src={src}
        onTimeUpdate={() => audioRef.current && setCurrentTime(audioRef.current.currentTime)}
        onLoadedMetadata={() => audioRef.current && setDuration(audioRef.current.duration)}
        onEnded={() => setPlaying(false)}
        className="hidden"
      />
    </div>
  );
}