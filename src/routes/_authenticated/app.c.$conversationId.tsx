import { createFileRoute, useLocation, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { getConversation } from "@/lib/conversations.functions";
import { getMessage, listMessages, markConversationSeenIfVisible, markRead } from "@/lib/messages.functions";
import { getConversationSettings, verifyConversationSecretCode } from "@/lib/conversation-settings.functions";
import { ChatHeader } from "@/components/chat-header";
import { MessageBubble } from "@/components/message-bubble";
import { DraftBubble, TypingBubble } from "@/components/typing-indicator";
import { Composer } from "@/components/composer";
import { PinDialog } from "@/components/pin-dialog";
import { SecretCodeDialog } from "@/components/secret-code-dialog";
import { DateSeparator, shouldShowSeparator } from "@/components/date-separator";
import { expireMessage } from "@/lib/message-delete.functions";
import { ArrowDown, Loader as Loader2, CircleAlert as AlertCircle, Lock, KeyRound, Image as ImageIcon, Video, FileText, UploadCloud, X } from "lucide-react";
import { cn, mergeRealtimeMessage, mergeMessages } from "@/lib/utils";
import { subscribeWithReconnect } from "@/lib/realtime-utils";
import { useHiddenStore } from "@/lib/hidden-store";
import { useIsMobile } from "@/hooks/use-mobile";
import { useRemoteViewingPresence } from "@/hooks/use-remote-viewing-presence";
import { useChatVisibility } from "@/hooks/use-chat-visibility";
import { ActivityIndicator } from "@/components/activity-indicator";
import { verifyConversationPin } from "@/lib/conversation-settings.functions";
import { getUniversalDecoyConversation } from "@/lib/privacy.functions";
import { toast } from "sonner";
import {
  readCachedMessages,
  writeCachedMessages,
  writeCachedPrivacySettings,
} from "@/lib/local-chat-cache";

export const Route = createFileRoute("/_authenticated/app/c/$conversationId")({
  component: ChatPage,
});

const THEME_BG: Record<string, string> = {
  obsidian: "",
  midnight: "bg-blue-950/30",
  neon: "bg-violet-950/30",
  emerald: "bg-emerald-950/30",
  graphite: "bg-neutral-800/30",
};

const WALLPAPER_STYLE: Record<string, string> = {
  none: "",
  grid: "",
  dots: "",
  waves: "",
  aurora: "",
};

const MESSAGE_PAGE_SIZE = 300;
const OLDER_MESSAGES_PAGE_SIZE = 100;

type PendingMediaUpload = {
  uploadId: string;
  senderId: string;
  fileName: string;
  mime: string;
  size: number;
  path?: string;
  progress: number;
  action: "start" | "progress" | "complete" | "failed";
  updatedAt: number;
};

function withTimeout<T>(task: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out`)), timeoutMs);
  });
  return Promise.race([task, timeout]).finally(() => clearTimeout(timer!));
}

function ChatPage() {
  const { conversationId } = Route.useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = Route.useRouteContext();
  const meId = user.id;


  const currentUserVerified = useQuery({
    queryKey: ["me"],
    staleTime: 60000,
  });
  const getConv = useServerFn(getConversation);
  const listMsgsServer = useServerFn(listMessages);
  const listMsgsServerRef = useRef(listMsgsServer);
  listMsgsServerRef.current = listMsgsServer;
  const listMsgs = useCallback(
    (args: any) => withTimeout(listMsgsServerRef.current(args), 12_000, "Message loading"),
    [],
  );
  const getMsg = useServerFn(getMessage);
  const mark = useServerFn(markRead);
  const expireMsg = useServerFn(expireMessage);
  const getSettings = useServerFn(getConversationSettings);
  const verifyPin = useServerFn(verifyConversationPin);
  const getDecoyConversation = useServerFn(getUniversalDecoyConversation);
  const verifySecret = useServerFn(verifyConversationSecretCode);
  const queryClient = useQueryClient();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const [showJumpToLatestButton, setShowJumpToLatestButton] = useState(false);
  const [unreadBelowScroll, setUnreadBelowScroll] = useState(0);
  const initialScrollDoneRef = useRef(false);
  const focusScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const viewportResizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollAnimationFrameRef = useRef<number | null>(null);
  const scrollingToEndOnFocusRef = useRef(false);
  const isAnimatingScrollRef = useRef(false);
  const userScrolledUpRef = useRef(false); // Track if user intentionally scrolled up
  const lastScrollTopRef = useRef(0);
  const isNearBottomRef = useRef(true);
  const [isTyping, setIsTyping] = useState(false);
  const [otherUserDraft, setOtherUserDraft] = useState<string | null>(null);
  const [pendingUploads, setPendingUploads] = useState<Record<string, PendingMediaUpload>>({});
  const pendingUploadTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [replyTarget, setReplyTarget] = useState<any | null>(null);
  const pinUnlockStorageKey = `gushu:pin-unlocked:${conversationId}`;
  const pinAwayStorageKey = `gushu:pin-away-at:${conversationId}`;
  const [isUnlocked, setIsUnlocked] = useState(() => {
    if (typeof window === "undefined") return false;
    const unlocked = sessionStorage.getItem(pinUnlockStorageKey) === "1";
    const awayAt = Number(sessionStorage.getItem(pinAwayStorageKey) || 0);
    if (awayAt && Date.now() - awayAt >= 7_000) {
      sessionStorage.removeItem(pinUnlockStorageKey);
      sessionStorage.removeItem(pinAwayStorageKey);
      return false;
    }
    return unlocked;
  });
  const lastObservedLockAtRef = useRef<string | null>(null);
  const [isSecretUnlocked, setIsSecretUnlocked] = useState(false);
  const [showPinPrompt, setShowPinPrompt] = useState(false);
  const [showSecretPrompt, setShowSecretPrompt] = useState(false);
  const [isInputFocused, setIsInputFocused] = useState(false);
  const hiddenSinceRef = useRef<number | null>(null);
  const isMobile = useIsMobile();
  // Capacitor WebViews can report a desktop-sized CSS viewport on some devices.
  // Keep touch gestures enabled on actual phones even when the width breakpoint misses.
  const isMobileDevice =
    isMobile ||
    (typeof navigator !== "undefined" && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent));
  const isUnlockedGlobally = useHiddenStore((s: any) => s.isUnlocked(conversationId));
  const unlockGlobally = useHiddenStore((s: any) => s.unlock);
  const realtimeRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  const presenceTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const scrollUpdateFrameRef = useRef<number | null>(null);
  const scrollIdleTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const markReadRef = useRef(false);
  const markReadTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const markReadCooldownRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initialMessagesLoadedRef = useRef(false);
  const previousMessageCountRef = useRef(0);
  const loadingOlderRef = useRef(false);
  const preserveScrollRef = useRef<{ height: number; top: number } | null>(null);
  const historyBackfilledRef = useRef(false);
  const [visibleMessageLimit, setVisibleMessageLimit] = useState(MESSAGE_PAGE_SIZE);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderLoadStatus, setOlderLoadStatus] = useState<string | null>(null);
  const [pullToLoadProgress, setPullToLoadProgress] = useState(0);
  const pullToLoadProgressRef = useRef(0);
  const historyGestureStartYRef = useRef<number | null>(null);
  const pullStartYRef = useRef<number | null>(null);
  const pullTriggeredRef = useRef(false);
  const [pullToRefreshProgress, setPullToRefreshProgress] = useState(0);
  const pullToRefreshProgressRef = useRef(0);
  const [isPullRefreshing, setIsPullRefreshing] = useState(false);
  const [pullRefreshStatus, setPullRefreshStatus] = useState<string | null>(null);
  const pullRefreshFoundMessagesRef = useRef(false);
  const pullRefreshFailedRef = useRef(false);
  const pullRefreshStatusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pullRefreshStartYRef = useRef<number | null>(null);
  const pullRefreshTriggeredRef = useRef(false);
  const pullRefreshRequestedRef = useRef(false);
  const [refreshingOnEntry, setRefreshingOnEntry] = useState(true);
  const [newMessagesSeparator, setNewMessagesSeparator] = useState<{ firstMessageId: string; count: number; messageIds: string[] } | null>(null);
  const separatorShownRef = useRef(false);
  const separatorClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Share one incremental catch-up between chat entry and Realtime subscription recovery.
  const syncNewMessagesRef = useRef<(() => void) | null>(null);
  const messageSyncInFlightRef = useRef(false);
  const messageSyncRequestedRef = useRef(false);

  const conv = useQuery({
    queryKey: ["conversation", conversationId],
    queryFn: async () => {
      try {
        const conversation = await withTimeout(
          getConv({ data: { id: conversationId } }),
          10_000,
          "Conversation loading",
        );
        if (conversation) return conversation;

        const cachedConversations = queryClient.getQueryData<any[]>(["conversations"]);
        const cachedConversation = cachedConversations?.find((item) => item.id === conversationId);
        if (cachedConversation) {
          return { id: conversationId, other: cachedConversation.other ?? null };
        }
        throw new Error("Conversation not found or access denied");
      } catch (error) {
        const cachedConversations = queryClient.getQueryData<any[]>(["conversations"]);
        const cachedConversation = cachedConversations?.find((item) => item.id === conversationId);
        if (cachedConversation) {
          return { id: conversationId, other: cachedConversation.other ?? null };
        }
        throw error;
      }
    },
    staleTime: 30000,
    retry: 1,
    retryDelay: 500,
    refetchOnWindowFocus: false,
  });

  const settingsQuery = useQuery({
    queryKey: ["conv-settings", conversationId],
    queryFn: async () => {
      // Privacy state is security-sensitive: never treat a stale local cache as
      // authoritative when the server cannot be reached. A cached "unlocked"
      // value could otherwise expose messages after the other participant locks
      // this conversation. Let the query fail so the UI shows the verification
      // error state instead of rendering messages from stale settings.
      const settings = await withTimeout(
        getSettings({ data: { conversationId } }),
        10_000,
        "Privacy settings check",
      );
      void writeCachedPrivacySettings(meId, conversationId, settings).catch(() => {});
      return settings;
    },
    // Settings are warmed before navigation and then kept fresh by the
    // conversation_settings Realtime subscription. Avoid a 2-second polling
    // loop: it creates constant reads while a chat is open.
    staleTime: 10_000,
    retry: 1,
    retryDelay: 500,
    refetchOnWindowFocus: true,
  });

  const settings = settingsQuery.data ?? null;
  const isVerified = currentUserVerified.data?.verified ?? false;

  // A shared lock is a new security event even when this user had already
  // unlocked the chat locally. Track the dedicated lock timestamp (not the
  // general updated_at field, which also changes for themes and preferences).
  useEffect(() => {
    const lockAt = settings?.locked_at ?? null;
    if (!lockAt) return;

    const previousLockAt = lastObservedLockAtRef.current;
    lastObservedLockAtRef.current = lockAt;

    if (previousLockAt && previousLockAt !== lockAt && settings?.is_locked) {
      setIsUnlocked(false);
      setShowPinPrompt(true);
    }
  }, [settings?.locked_at, settings?.is_locked]);

  useEffect(() => {
    if (settings?.pin_hash && settings.pin_hash !== "device-locked") {
      void import("bcryptjs").catch(() => {});
    }
  }, [settings?.pin_hash]);

  const isLocked = !!settings?.is_locked && !!settings?.pin_hash && !isUnlocked;
  const isHiddenLocked =
    !!settings?.is_hidden && !!settings?.secret_code_hash && !isSecretUnlocked && !isUnlockedGlobally;

  const hasSeenReceipt = useCallback((message: any) => {
    return Boolean(message?.seen_at || message?.read_at || message?.first_read_at || message?.viewed_at);
  }, []);

  const otherIsViewing = useRemoteViewingPresence(conversationId, meId, conv.data?.other?.id);
  const isDocumentVisible = useChatVisibility(conversationId);
  // Track the selected route as well as document visibility. This catches
  // chat-list -> conversation navigation even if the WebView stays focused.
  const isConversationRouteActive = location.pathname.includes(`/app/c/${conversationId}`);
  const isChatVisible = isDocumentVisible && isConversationRouteActive;

  const showNewMessagesSeparator = useCallback((messages: any[]) => {
    const incoming = messages
      .filter((message: any) => message.sender_id !== meId && message.message_type !== "system")
      .sort((a: any, b: any) => {
        const timeDiff = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
        return timeDiff || String(a.id).localeCompare(String(b.id));
      });
    // Messages returned by catch-up were absent locally. Do not suppress this
    // marker based on potentially stale remote-presence information.
    if (!incoming.length) return;

    setNewMessagesSeparator({ firstMessageId: incoming[0].id, count: incoming.length, messageIds: incoming.map((message: any) => message.id) });
  }, [meId]);

  // Match the chat-viewing presence signal: leaving the actual visible chat
  // starts a 7-second grace period, including route changes and app backgrounding.
  useEffect(() => {
    if (!settings?.is_locked || !settings.pin_hash || typeof window === "undefined") return;
    let lockTimer: ReturnType<typeof setTimeout> | null = null;

    const lockIfDue = () => {
      const awayAt = Number(sessionStorage.getItem(pinAwayStorageKey) || 0);
      if (!awayAt) return;
      const remaining = 7_000 - (Date.now() - awayAt);
      if (remaining > 0) {
        lockTimer = setTimeout(lockIfDue, remaining);
        return;
      }
      sessionStorage.removeItem(pinUnlockStorageKey);
      sessionStorage.removeItem(pinAwayStorageKey);
      setIsUnlocked(false);
      setShowPinPrompt(true);
    };

    const markAway = () => {
      if (!sessionStorage.getItem(pinAwayStorageKey)) {
        sessionStorage.setItem(pinAwayStorageKey, String(Date.now()));
      }
      lockIfDue();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden" || !isChatVisible) {
        markAway();
      } else {
        lockIfDue();
        const awayAt = Number(sessionStorage.getItem(pinAwayStorageKey) || 0);
        if (awayAt && Date.now() - awayAt < 7_000) {
          if (lockTimer) clearTimeout(lockTimer);
          sessionStorage.removeItem(pinAwayStorageKey);
        }
      }
    };

    if (isChatVisible && document.visibilityState === "visible") {
      lockIfDue();
      const awayAt = Number(sessionStorage.getItem(pinAwayStorageKey) || 0);
      if (awayAt && Date.now() - awayAt < 7_000) {
        if (lockTimer) clearTimeout(lockTimer);
        sessionStorage.removeItem(pinAwayStorageKey);
      }
    } else {
      markAway();
    }

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      if (lockTimer) clearTimeout(lockTimer);
      if (!sessionStorage.getItem(pinAwayStorageKey)) {
        sessionStorage.setItem(pinAwayStorageKey, String(Date.now()));
      }
    };
  }, [settings?.is_locked, settings?.pin_hash, isChatVisible, pinAwayStorageKey, pinUnlockStorageKey]);

  useEffect(() => {
    if (isLocked) {
      setIsUnlocked(false);
      setShowPinPrompt(true);
    }
  }, [isLocked, conversationId]);

  useEffect(() => {
    if (isHiddenLocked) {
      setIsSecretUnlocked(false);
      setShowSecretPrompt(true);
    }
  }, [isHiddenLocked, conversationId]);

  const msgs = useQuery({
    queryKey: ["messages", conversationId],
    queryFn: async () => {
      try {
        if (!navigator.onLine) {
          const cached = await readCachedMessages(meId, conversationId);
          if (cached) {
            queryClient.setQueryData(["messages-pagination", conversationId], {
              hasMoreOlder: cached.length > 0,
              beforeCreatedAt: cached[0]?.created_at ?? null,
              beforeId: cached[0]?.id ?? null,
            });
            return cached;
          }
        }
        const previous = queryClient.getQueryData<any[]>(["messages", conversationId]) ?? [];
        // Pending/failed local messages can have newer local timestamps than the
        // server timeline. Never use them as a server catch-up cursor or older
        // incoming messages can be skipped after reconnect.
        const confirmedPrevious = previous.filter(
          (message: any) => !message.is_optimistic && !message.send_failed,
        );
        const latestConfirmed = confirmedPrevious[confirmedPrevious.length - 1];
        const isIncremental = Boolean(latestConfirmed) && previous.length >= MESSAGE_PAGE_SIZE;
        let cursor = isIncremental ? latestConfirmed?.created_at : undefined;
        let cursorId = isIncremental ? latestConfirmed?.id : undefined;
        let incoming: any[] = [];
        let page: any;

        // Initial load gets the latest page. Subsequent catch-ups fetch only rows newer
        // than the newest cached message, in small batches, until fully caught up.
        do {
          page = await listMsgs({
            data: {
              conversationId,
              limit: MESSAGE_PAGE_SIZE,
              ...(cursor ? { afterCreatedAt: cursor, ...(cursorId ? { afterId: cursorId } : {}) } : {}),
            },
          });
          incoming = incoming.concat(page.messages);
          if (isIncremental && page.hasMoreOlder && page.nextAfterCreatedAt && page.nextAfterId) {
            cursor = page.nextAfterCreatedAt;
            cursorId = page.nextAfterId;
          } else {
            break;
          }
        } while (true);

        // A message can be sent optimistically while this fetch is in flight.
        // Merge against the latest cache (not the snapshot captured when the
        // request started), otherwise this response can erase that new message
        // and make it appear only after the send request finishes.
        const latestCached = queryClient.getQueryData<any[]>(["messages", conversationId]) ?? previous;
        const merged = mergeMessages(latestCached, incoming);
        if (!isIncremental) {
          queryClient.setQueryData(["messages-pagination", conversationId], {
            hasMoreOlder: page.hasMoreOlder,
            beforeCreatedAt: page.nextBeforeCreatedAt,
            beforeId: page.nextBeforeId,
          });
        }
        await writeCachedMessages(meId, conversationId, merged).catch(() => {});
        return merged;
      } catch (error) {
        console.error("[Gushu] Initial message query failed", { conversationId, error });
        const cached = await readCachedMessages(meId, conversationId);
        if (cached) {
          queryClient.setQueryData(["messages-pagination", conversationId], {
            hasMoreOlder: cached.length > 0,
            beforeCreatedAt: cached[0]?.created_at ?? null,
            beforeId: cached[0]?.id ?? null,
          });
          return cached;
        }
        throw error;
      }
    },
    enabled: !!settingsQuery.data && !isLocked && !isHiddenLocked,
    staleTime: 15000,
    retry: 1,
    retryDelay: 500,
    // Message inserts arrive through Realtime. Catch-up is event-driven (resume/reconnect),
    // not periodic polling.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  // On every chat entry—including returning from the chat list—reconcile messages
  // newer than the local cache. Watching the URL also covers routers that retain
  // the route component while navigating between the list and a conversation.
  useEffect(() => {
    // Run an incremental server catch-up every time this chat becomes actively
    // visible again (including returning from another screen or app focus).
    // This uses the same bounded cursor query as the initial entry/reconnect path.
    if (!isChatVisible) return;

    let cancelled = false;
    setRefreshingOnEntry(true);

    const syncNewMessages = async () => {
      if (messageSyncInFlightRef.current) {
        messageSyncRequestedRef.current = true;
        return;
      }
      messageSyncInFlightRef.current = true;
      try {
        const cached = queryClient.getQueryData<any[]>(["messages", conversationId]) ?? [];
        const confirmedCached = cached.filter(
          (message: any) => !message.is_optimistic && !message.send_failed,
        );
        if (confirmedCached.length === 0) {
          // Fetch the latest server page when there is no confirmed server
          // cursor yet. Merge it with local pending messages instead of replacing
          // the cache, so offline sends remain visible and queued.
          const page = await listMsgs({
            data: { conversationId, limit: MESSAGE_PAGE_SIZE },
          });
          const loaded = mergeMessages(cached, page.messages);
          if (!cancelled) {
            queryClient.setQueryData(["messages", conversationId], loaded);
            queryClient.setQueryData(["messages-pagination", conversationId], {
              hasMoreOlder: page.hasMoreOlder,
              beforeCreatedAt: page.nextBeforeCreatedAt,
              beforeId: page.nextBeforeId,
            });
            await writeCachedMessages(meId, conversationId, loaded).catch(() => {});
            // With no confirmed local cursor, this is the baseline history page,
            // not a provable batch of messages received since the user's last visit.
            // Treating every row as "new" incorrectly drops first-time entries
            // near the top of the chat instead of landing at the latest message.
          }
          return;
        }

        // Use the newest confirmed database row, not the newest local timestamp.
        let cursor: string | undefined = confirmedCached[confirmedCached.length - 1]?.created_at;
        let cursorId: string | undefined = confirmedCached[confirmedCached.length - 1]?.id;
        const incoming: any[] = [];

        while (cursor && cursorId) {
          const page = await listMsgs({
            data: { conversationId, afterCreatedAt: cursor, afterId: cursorId, limit: MESSAGE_PAGE_SIZE },
          });
          incoming.push(...page.messages);
          if (!page.hasMoreOlder || !page.nextAfterCreatedAt || !page.nextAfterId) break;
          // Advance by the raw server cursor even if enrichment/filtering returns
          // an empty visible page, otherwise a batch could prematurely stop.
          cursor = page.nextAfterCreatedAt;
          cursorId = page.nextAfterId;
        }

        if (!cancelled && incoming.length > 0) {
          if (pullRefreshRequestedRef.current) pullRefreshFoundMessagesRef.current = true;
          const incomingFromOther = incoming.filter((message: any) =>
            message.sender_id !== meId && message.message_type !== "system"
          );
          const merged = mergeMessages(cached, incoming);
          queryClient.setQueryData<any[]>(["messages", conversationId], merged);
          // Persist the reconciled cursor window so a later app restart starts
          // from the newest confirmed row instead of relying on stale local data.
          await writeCachedMessages(meId, conversationId, merged).catch(() => {});
          // Reveal every newly fetched row, including messages sent from another
          // device on this account. The separator is only for messages from others.
          setVisibleMessageLimit((limit) => Math.max(limit, merged.length));
          if (incomingFromOther.length > 0) showNewMessagesSeparator(incomingFromOther);

          if (pullRefreshRequestedRef.current) {
            requestAnimationFrame(() => {
              requestAnimationFrame(() => {
                const element = scrollRef.current;
                if (element) element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
              });
            });
          }
        }
      } catch (error) {
        // Do not silently hide a failed catch-up: that made stale local cache
        // look like a successful sync even after the user manually refreshed.
        console.error("[Gushu] Missed-message catch-up failed", { conversationId, error });
        try {
          // Recovery path: at least reconcile the latest server page if the
          // incremental cursor request fails. Existing messages are preserved.
          const fallbackPage = await listMsgs({
            data: { conversationId, limit: MESSAGE_PAGE_SIZE },
          });
          if (!cancelled) {
            const current = queryClient.getQueryData<any[]>(["messages", conversationId]) ?? [];
            const fallbackIncoming = fallbackPage.messages.filter(
              (message: any) => !current.some((cachedMessage: any) => cachedMessage.id === message.id),
            );
            if (pullRefreshRequestedRef.current && fallbackIncoming.length > 0) {
              pullRefreshFoundMessagesRef.current = true;
            }
            const merged = mergeMessages(current, fallbackPage.messages);
            queryClient.setQueryData<any[]>(["messages", conversationId], merged);
            await writeCachedMessages(meId, conversationId, merged).catch(() => {});
            setVisibleMessageLimit((limit) => Math.max(limit, merged.length));
            showNewMessagesSeparator(fallbackIncoming.filter(
              (message: any) => message.sender_id !== meId && message.message_type !== "system",
            ));
          }
        } catch (fallbackError) {
          console.error("[Gushu] Latest-page message recovery also failed", { conversationId, error: fallbackError });
          if (pullRefreshRequestedRef.current) pullRefreshFailedRef.current = true;
        }
      } finally {
        messageSyncInFlightRef.current = false;
        // If another sync was requested while this one was running, complete that
        // pass before publishing the result to the header.
        if (messageSyncRequestedRef.current) {
          messageSyncRequestedRef.current = false;
          syncNewMessagesRef.current?.();
        } else if (pullRefreshRequestedRef.current) {
          pullRefreshRequestedRef.current = false;
          setIsPullRefreshing(false);
          const resultText = pullRefreshFailedRef.current
            ? "Couldn't check for new messages. Try again."
            : pullRefreshFoundMessagesRef.current
              ? "New messages loaded."
              : "No new messages.";
          setPullRefreshStatus(resultText);
          pullRefreshFoundMessagesRef.current = false;
          pullRefreshFailedRef.current = false;
          if (pullRefreshStatusTimerRef.current) clearTimeout(pullRefreshStatusTimerRef.current);
          pullRefreshStatusTimerRef.current = setTimeout(() => setPullRefreshStatus(null), 4000);
        }
        if (!cancelled) setRefreshingOnEntry(false);
      }
    };

    const runSync = () => { void syncNewMessages(); };
    syncNewMessagesRef.current = runSync;
    runSync();
    return () => {
      cancelled = true;
      if (syncNewMessagesRef.current === runSync) syncNewMessagesRef.current = null;
    };
  }, [conversationId, hasSeenReceipt, isChatVisible, location.pathname, listMsgs, meId, queryClient, showNewMessagesSeparator]);

  // On bfcache restoration, reconcile through the same incremental cursor
  // path used by Realtime reconnects. Focus/online are already handled by the
  // dedicated visible-chat effect, so don't launch a second full query refetch.
  useEffect(() => {
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted && document.visibilityState === "visible") {
        syncNewMessagesRef.current?.();
      }
    };
    window.addEventListener("pageshow", handlePageShow);
    return () => window.removeEventListener("pageshow", handlePageShow);
  }, []);

  const pagination = useQuery({
    queryKey: ["messages-pagination", conversationId],
    queryFn: async () => ({
      hasMoreOlder: false,
      beforeCreatedAt: null as string | null,
      beforeId: null as string | null,
    }),
    enabled: false,
  });

  useEffect(() => {
    let cancelled = false;
    void readCachedMessages(meId, conversationId)
      .then((cachedMessages) => {
        if (cancelled || !cachedMessages?.length) return;
        queryClient.setQueryData<any[]>(["messages", conversationId], (current) =>
          current?.length ? current : cachedMessages,
        );
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [conversationId, meId, queryClient]);

  useEffect(() => {
    if (!Array.isArray(msgs.data)) return;
    const timeoutId = window.setTimeout(() => {
      void writeCachedMessages(meId, conversationId, msgs.data ?? []).catch(() => {});
    }, 250);
    return () => window.clearTimeout(timeoutId);
  }, [conversationId, meId, msgs.data]);

  // Keep filtering and expiry checks out of unrelated renders such as typing,
  // presence, and scroll updates. The browser skips painting offscreen rows.
  const allVisibleMessages = useMemo(() => {
    const now = Date.now();
    return (msgs.data ?? []).filter((message: any) => {
      if (message.is_saved) return true;
      if (!message.expires_at) return true;
      return new Date(message.expires_at).getTime() > now;
    });
  }, [msgs.data]);

  const previousLatestMessageRef = useRef<string | null>(null);
  useEffect(() => {
    const messages = msgs.data ?? [];
    const latest = messages[messages.length - 1];
    if (!latest) {
      previousLatestMessageRef.current = null;
      return;
    }

    const previousLatestId = previousLatestMessageRef.current;
    previousLatestMessageRef.current = latest.id;

    // Seed on initial load; only react to a later outgoing message append.
    if (!previousLatestId || previousLatestId === latest.id) return;
    if (latest.sender_id !== meId || !isNearBottomRef.current) return;

    requestAnimationFrame(() => {
      const element = scrollRef.current;
      if (element && isNearBottomRef.current) {
        element.scrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
      }
    });
  }, [meId, msgs.data]);

  const visibleMessages = useMemo(
    () => allVisibleMessages.slice(-visibleMessageLimit),
    [allVisibleMessages, visibleMessageLimit],
  );

  useLayoutEffect(() => {
    const previous = preserveScrollRef.current;
    const element = scrollRef.current;
    if (!previous || !element) return;
    element.scrollTop = previous.top + element.scrollHeight - previous.height;
    preserveScrollRef.current = null;
  }, [msgs.data, visibleMessages]);

  const loadEarlierMessages = useCallback(async () => {
    if (loadingOlderRef.current) return;
    const element = scrollRef.current;
    if (!element) return;

    loadingOlderRef.current = true;
    setLoadingOlder(true);
    setOlderLoadStatus("Checking for earlier messages…");
    preserveScrollRef.current = { height: element.scrollHeight, top: element.scrollTop };

    try {
      const current = queryClient.getQueryData<any[]>(["messages", conversationId]) ?? [];
      const beforeCreatedAt = pagination.data?.beforeCreatedAt ?? current[0]?.created_at;
      const beforeId = pagination.data?.beforeId ?? current[0]?.id;

      if (!beforeCreatedAt || pagination.data?.hasMoreOlder === false) {
        if (visibleMessageLimit < current.length) {
          setVisibleMessageLimit((limit) => Math.min(current.length, limit + OLDER_MESSAGES_PAGE_SIZE));
          setOlderLoadStatus(null);
        } else {
          preserveScrollRef.current = null;
          setOlderLoadStatus("No earlier messages found.");
          window.setTimeout(() => setOlderLoadStatus((status) => status === "No earlier messages found." ? null : status), 3500);
        }
        return;
      }

      // Retry network/server failures with capped backoff. Keep the loading status
      // visible instead of showing a dismissible error toast.
      let page: any;
      let delay = 1000;
      while (true) {
        try {
          if (!navigator.onLine) throw new Error("Network unavailable");
          page = await listMsgs({ data: { conversationId, beforeCreatedAt, ...(beforeId ? { beforeId } : {}), limit: OLDER_MESSAGES_PAGE_SIZE } });
          break;
        } catch (error) {
          console.warn("[Gushu] Earlier-message load failed; retrying", error);
          setOlderLoadStatus("Network issue. Retrying automatically…");
          await new Promise((resolve) => window.setTimeout(resolve, delay));
          delay = Math.min(Math.round(delay * 1.7), 10000);
        }
      }

      queryClient.setQueryData(["messages-pagination", conversationId], {
        hasMoreOlder: page.hasMoreOlder,
        beforeCreatedAt: page.nextBeforeCreatedAt,
        beforeId: page.nextBeforeId,
      });

      if (page.messages.length > 0) {
        queryClient.setQueryData<any[]>(["messages", conversationId], (old) => mergeMessages(old ?? [], page.messages));
        const merged = queryClient.getQueryData<any[]>(["messages", conversationId]) ?? [];
        setVisibleMessageLimit((limit) => Math.min(merged.length, limit + page.messages.length));
        setOlderLoadStatus(null);
      } else if (page.hasMoreOlder && page.nextBeforeCreatedAt) {
        // Skip pages containing only expired/filtered rows until visible history is found.
        let cursorCreatedAt = page.nextBeforeCreatedAt as string;
        let cursorId = page.nextBeforeId as string | null;
        let found: any[] = [];
        let hasMore = page.hasMoreOlder;
        let nextCreatedAt = cursorCreatedAt;
        let nextId = cursorId;
        while (hasMore && found.length === 0) {
          let nextPage: any;
          let retryDelay = 1000;
          while (true) {
            try {
              if (!navigator.onLine) throw new Error("Network unavailable");
              nextPage = await listMsgs({ data: { conversationId, beforeCreatedAt: cursorCreatedAt, ...(cursorId ? { beforeId: cursorId } : {}), limit: OLDER_MESSAGES_PAGE_SIZE } });
              break;
            } catch (error) {
              console.warn("[Gushu] Earlier-message cursor advance failed; retrying", error);
              setOlderLoadStatus("Network issue. Retrying automatically…");
              await new Promise((resolve) => window.setTimeout(resolve, retryDelay));
              retryDelay = Math.min(Math.round(retryDelay * 1.7), 10000);
            }
          }
          found = nextPage.messages ?? [];
          hasMore = nextPage.hasMoreOlder;
          nextCreatedAt = nextPage.nextBeforeCreatedAt;
          nextId = nextPage.nextBeforeId;
          cursorCreatedAt = nextCreatedAt;
          cursorId = nextId;
        }
        queryClient.setQueryData(["messages-pagination", conversationId], { hasMoreOlder: hasMore, beforeCreatedAt: nextCreatedAt, beforeId: nextId });
        if (found.length > 0) {
          queryClient.setQueryData<any[]>(["messages", conversationId], (old) => mergeMessages(old ?? [], found));
          const merged = queryClient.getQueryData<any[]>(["messages", conversationId]) ?? [];
          setVisibleMessageLimit((limit) => Math.min(merged.length, limit + found.length));
          setOlderLoadStatus(null);
        } else {
          preserveScrollRef.current = null;
          setOlderLoadStatus("No earlier messages found.");
          window.setTimeout(() => setOlderLoadStatus((status) => status === "No earlier messages found." ? null : status), 3500);
        }
      } else {
        preserveScrollRef.current = null;
        setOlderLoadStatus("No earlier messages found.");
        window.setTimeout(() => setOlderLoadStatus((status) => status === "No earlier messages found." ? null : status), 3500);
      }

      const merged = queryClient.getQueryData<any[]>(["messages", conversationId]) ?? [];
      void writeCachedMessages(meId, conversationId, merged).catch(() => {});
    } catch (error) {
      preserveScrollRef.current = null;
      console.error("[Gushu] Could not load an older message page", error);
      setOlderLoadStatus("Unable to load earlier messages. Try again.");
    } finally {
      loadingOlderRef.current = false;
      setLoadingOlder(false);
    }
  }, [conversationId, listMsgs, meId, pagination.data, queryClient, visibleMessageLimit]);

  useEffect(() => {
    setVisibleMessageLimit(MESSAGE_PAGE_SIZE);
    loadingOlderRef.current = false;
    preserveScrollRef.current = null;
    historyBackfilledRef.current = false;
    initialScrollDoneRef.current = false;
  }, [conversationId]);

  const loadMessagesBetweenDates = useCallback(async (startDate: string, endDate: string) => {
    if (loadingOlderRef.current) {
      toast.error("Wait for the current message load to finish.");
      return;
    }
    loadingOlderRef.current = true;
    setLoadingOlder(true);
    try {
      // Convert local calendar dates to UTC boundaries; the end date is inclusive.
      const fromCreatedAt = new Date(startDate + "T00:00:00").toISOString();
      const endExclusive = new Date(endDate + "T00:00:00");
      endExclusive.setDate(endExclusive.getDate() + 1);
      const toCreatedAt = endExclusive.toISOString();
      let cursor: { createdAt: string; id: string } | null = null;
      const loaded: any[] = [];
      let keepLoading = true;
      // Fetch bounded pages in chronological order so large ranges do not create one huge response.
      while (keepLoading) {
        const page = await listMsgs({ data: { conversationId, fromCreatedAt, toCreatedAt, limit: 100, ...(cursor ? { afterCreatedAt: cursor.createdAt, afterId: cursor.id } : {}) } });
        loaded.push(...page.messages);
        if (!page.hasMoreOlder || !page.nextAfterCreatedAt || !page.nextAfterId) keepLoading = false;
        else cursor = { createdAt: page.nextAfterCreatedAt, id: page.nextAfterId };
      }
      if (loaded.length === 0) { toast.info("No messages found in that date range."); return; }
      const merged = mergeMessages(queryClient.getQueryData<any[]>(["messages", conversationId]) ?? [], loaded);
      queryClient.setQueryData(["messages", conversationId], merged);
      setVisibleMessageLimit(merged.length);
      await writeCachedMessages(meId, conversationId, merged).catch(() => {});
      requestAnimationFrame(() => {
        const element = scrollRef.current;
        const first = loaded[0];
        const target = first ? element?.querySelector('[data-msg-id="' + first.id + '"]') as HTMLElement | null : null;
        if (element && target) element.scrollTo({ top: Math.max(0, target.offsetTop - 24), behavior: "auto" });
      });
      toast.success("Loaded " + loaded.length + " message" + (loaded.length === 1 ? "." : "s."));
    } catch (error) {
      console.error("[Gushu] Could not load messages for selected date range", error);
      toast.error("Could not load messages for that date range. Please try again.");
    } finally {
      loadingOlderRef.current = false;
      setLoadingOlder(false);
    }
  }, [conversationId, listMsgs, meId, queryClient]);
  const historyGestureAtTopRef = useRef(false);
  const historyGestureAtBottomRef = useRef(false);

  const handleHistoryTouchStart = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    const element = scrollRef.current;
    if (!isMobileDevice || loadingOlderRef.current || !element || isPullRefreshing) return;
    const distanceFromBottom = element.scrollHeight - element.scrollTop - element.clientHeight;
    historyGestureAtTopRef.current = element.scrollTop <= 4;
    historyGestureAtBottomRef.current = distanceFromBottom <= 72;
    if (!historyGestureAtTopRef.current && !historyGestureAtBottomRef.current) return;

    historyGestureStartYRef.current = event.touches[0]?.clientY ?? null;
    pullToLoadProgressRef.current = 0;
    pullToRefreshProgressRef.current = 0;
    setPullToLoadProgress(0);
    setPullToRefreshProgress(0);
    pullTriggeredRef.current = false;
    pullRefreshTriggeredRef.current = false;
  }, [isMobileDevice, isPullRefreshing]);

  const handleHistoryTouchMove = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    const startY = historyGestureStartYRef.current;
    if (!isMobileDevice || loadingOlderRef.current || startY === null) return;

    const currentY = event.touches[0]?.clientY ?? startY;
    const deltaY = currentY - startY;

    // Use the edge state captured at touch-start. Native WebView scrolling can
    // change scrollTop during the gesture and must not cancel the pull indicator.
    if (deltaY > 0 && historyGestureAtTopRef.current && !pullTriggeredRef.current) {
      const progress = Math.max(0, Math.min(110, deltaY * 1.25));
      pullToLoadProgressRef.current = progress;
      setPullToLoadProgress(progress);
      pullToRefreshProgressRef.current = 0;
      setPullToRefreshProgress(0);
      return;
    }

    if (deltaY < 0 && historyGestureAtBottomRef.current && !pullRefreshTriggeredRef.current) {
      const progress = Math.max(0, Math.min(110, -deltaY * 1.25));
      pullToRefreshProgressRef.current = progress;
      setPullToRefreshProgress(progress);
      pullToLoadProgressRef.current = 0;
      setPullToLoadProgress(0);
    }
  }, [isMobileDevice]);

  const handleHistoryTouchEnd = useCallback(() => {
    const shouldLoad = isMobileDevice && !loadingOlderRef.current && pullToLoadProgressRef.current >= 54 && !pullTriggeredRef.current;
    const shouldRefresh = isMobileDevice && !loadingOlderRef.current && pullToRefreshProgressRef.current >= 54 && !pullRefreshTriggeredRef.current;
    historyGestureStartYRef.current = null;
    historyGestureAtTopRef.current = false;
    historyGestureAtBottomRef.current = false;
    pullToLoadProgressRef.current = 0;
    pullToRefreshProgressRef.current = 0;
    setPullToLoadProgress(0);
    setPullToRefreshProgress(0);
    if (shouldLoad) {
      pullTriggeredRef.current = true;
      void loadEarlierMessages();
    } else if (shouldRefresh) {
      pullRefreshTriggeredRef.current = true;
      pullRefreshRequestedRef.current = true;
      pullRefreshFoundMessagesRef.current = false;
      pullRefreshFailedRef.current = false;
      setPullRefreshStatus(null);
      setIsPullRefreshing(true);
      if (syncNewMessagesRef.current) {
        syncNewMessagesRef.current();
      } else {
        pullRefreshRequestedRef.current = false;
        setIsPullRefreshing(false);
        setPullRefreshStatus("Couldn't check for new messages. Try again.");
      }
    }
  }, [isMobileDevice, loadEarlierMessages]);

  const handleHistoryTouchCancel = useCallback(() => {
    historyGestureStartYRef.current = null;
    historyGestureAtTopRef.current = false;
    historyGestureAtBottomRef.current = false;
    pullToLoadProgressRef.current = 0;
    pullToRefreshProgressRef.current = 0;
    setPullToLoadProgress(0);
    setPullToRefreshProgress(0);
  }, []);

  const unreadMessages = useMemo(
    () => (msgs.data ?? []).filter((message: any) => message.sender_id !== meId && !hasSeenReceipt(message)),
    [hasSeenReceipt, meId, msgs.data],
  );

  const unreadMessageCount = unreadMessages.length;
  const firstUnreadMessage = unreadMessages[0] ?? null;

  const isChatActuallyViewed = useCallback(() => {
    const el = scrollRef.current;
    if (!el || typeof document === "undefined" || document.visibilityState !== "visible" || !document.hasFocus()) {
      return false;
    }

    const paneRect = el.getBoundingClientRect();
    const paneIsVisible = paneRect.bottom > 0 && paneRect.top < window.innerHeight;
    if (!paneIsVisible) return false;

    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottomThreshold = isMobile ? 50 : 120;
    if (distanceFromBottom < nearBottomThreshold) return true;

    const firstUnread = msgs.data?.find(
      (message: any) => message.sender_id !== meId && !hasSeenReceipt(message),
    );
    if (!firstUnread) return false;

    const messageEl = el.querySelector(`[data-msg-id="${firstUnread.id}"]`);
    if (!messageEl) return false;
    const messageRect = messageEl.getBoundingClientRect();
    return messageRect.bottom > paneRect.top && messageRect.top < paneRect.bottom;
  }, [hasSeenReceipt, isMobile, meId, msgs.data]);

  useEffect(() => {
    if (!conversationId) return;

    const markActive = async () => {
      if (typeof document !== "undefined" && (document.visibilityState !== "visible" || !document.hasFocus())) {
        await supabase.rpc("mark_conversation_inactive", {
          p_conversation_id: conversationId,
        });
        return;
      }
      await supabase.rpc("mark_conversation_active", {
        p_conversation_id: conversationId,
      });
    };

    const handleVisibilityChange = () => {
      void markActive();
    };

    const handleFocusChange = () => {
      void markActive();
    };

    // Immediately mark active when the chat is visible, and keep presence alive
    // gradually without flooding the network on hidden tabs.
    void markActive();
    presenceTimerRef.current = setInterval(markActive, 60000);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("focus", handleFocusChange);
    window.addEventListener("blur", handleFocusChange);
    window.addEventListener("pageshow", handleFocusChange);
    window.addEventListener("pagehide", handleFocusChange);

    return async () => {
      if (presenceTimerRef.current) {
        clearInterval(presenceTimerRef.current);
        presenceTimerRef.current = null;
      }

      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("focus", handleFocusChange);
      window.removeEventListener("blur", handleFocusChange);
      window.removeEventListener("pageshow", handleFocusChange);
      window.removeEventListener("pagehide", handleFocusChange);
      await supabase.rpc("mark_conversation_inactive", {
        p_conversation_id: conversationId,
      });
    };
  }, [conversationId]);

  // Realtime subscription — handles messages, settings, deletions, reactions, saves, profiles
  useEffect(() => {
    if (!conversationId) return;
    const ch = supabase
      .channel(`chat:${conversationId}`, { config: { broadcast: { self: true } } })
      .on("broadcast", { event: "messages-seen" }, ({ payload }) => {
        const data = payload as { userId?: string; messageIds?: string[]; seenAt?: string };
        if (!data?.userId || data.userId === meId || !Array.isArray(data.messageIds) || !data.messageIds.length) return;
        const seenIds = new Set(data.messageIds);
        const seenAt = data.seenAt || new Date().toISOString();
        // Broadcast receipts make the sender's ticks update immediately; the
        // database UPDATE remains the durable source of truth and reconciles later.
        queryClient.setQueryData(["messages", conversationId], (old: any) => {
          if (!Array.isArray(old)) return old;
          return old.map((message: any) => {
            if (!seenIds.has(message.id) || message.sender_id !== meId) return message;
            return {
              ...message,
              seen_at: message.seen_at ?? seenAt,
              first_read_at: message.first_read_at ?? seenAt,
              read_at: message.read_at ?? seenAt,
              viewed_at: message.viewed_at ?? seenAt,
            };
          });
        });
      })
      .on("broadcast", { event: "upload-state" }, ({ payload }) => {
        const data = payload as PendingMediaUpload & { action: string };
        if (!data?.uploadId || data.senderId === meId) return;

        if (data.action === "cancelled" || data.action === "failed") {
          const timer = pendingUploadTimersRef.current.get(data.uploadId);
          if (timer) clearTimeout(timer);
          pendingUploadTimersRef.current.delete(data.uploadId);
          setPendingUploads((current) => ({
            ...current,
            [data.uploadId]: { ...current[data.uploadId], ...data, action: "failed", updatedAt: Date.now() },
          }));
          return;
        }

        if (data.action === "complete") {
          const existing = queryClient.getQueryData<any[]>(["messages", conversationId]) ?? [];
          if (data.path && existing.some((message) => message.media_path === data.path)) {
            setPendingUploads((current) => {
              const next = { ...current };
              delete next[data.uploadId];
              return next;
            });
            return;
          }
          setPendingUploads((current) => ({
            ...current,
            [data.uploadId]: { ...current[data.uploadId], ...data, progress: 100, action: "complete" },
          }));
          const previousTimer = pendingUploadTimersRef.current.get(data.uploadId);
          if (previousTimer) clearTimeout(previousTimer);
          const timer = setTimeout(() => {
            const latestMessages = queryClient.getQueryData<any[]>(["messages", conversationId]) ?? [];
            if (data.path && latestMessages.some((message) => message.media_path === data.path)) {
              setPendingUploads((current) => {
                const next = { ...current };
                delete next[data.uploadId];
                return next;
              });
            } else {
              setPendingUploads((current) => ({
                ...current,
                [data.uploadId]: { ...current[data.uploadId], ...data, action: "failed", updatedAt: Date.now() },
              }));
            }
            pendingUploadTimersRef.current.delete(data.uploadId);
          }, 12000);
          pendingUploadTimersRef.current.set(data.uploadId, timer);
          return;
        }

        const updatedAt = data.updatedAt || Date.now();
        setPendingUploads((current) => ({
          ...current,
          [data.uploadId]: { ...current[data.uploadId], ...data, updatedAt, action: data.action === "start" ? "start" : "progress" },
        }));
        const previousTimer = pendingUploadTimersRef.current.get(data.uploadId);
        if (previousTimer) clearTimeout(previousTimer);
        const staleTimer = setTimeout(() => {
          setPendingUploads((current) => {
            const upload = current[data.uploadId];
            if (!upload || upload.updatedAt !== updatedAt || upload.action === "complete" || upload.action === "failed") return current;
            return { ...current, [data.uploadId]: { ...upload, action: "failed", updatedAt: Date.now() } };
          });
          pendingUploadTimersRef.current.delete(data.uploadId);
        }, 25000);
        pendingUploadTimersRef.current.set(data.uploadId, staleTimer);
      })
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "messages", filter: `conversation_id=eq.${conversationId}` },
        async (payload) => {
          let msg = payload.new as any;
          if (!msg) return;

          // Live inserts are merged directly. Catch-up runs on initial subscribe
          // and reconnect; querying the server for every live message adds avoidable
          // network work and can make the message list feel sluggish.
          // Enrich replied_message from cache if present
          if (msg.reply_to) {
            const cached = queryClient.getQueryData<any>(["messages", conversationId]) ?? [];
            const ref = cached.find((r: any) => r.id === msg.reply_to);
            if (ref) {
              msg = {
                ...msg,
                replied_message: {
                  id: ref.id,
                  content: ref.content ?? null,
                  message_type: ref.message_type,
                  media_name: ref.media_name ?? null,
                  sender_id: ref.sender_id ?? null,
                  sender_name: ref.replied_message?.sender_name ?? null,
                },
              };
            }
          }

          // Apply the database INSERT to React Query immediately. Keep this
          // callback synchronous and lightweight so React can paint the row on
          // the next frame instead of waiting for any unrelated async work.
          queryClient.setQueryData<any[]>(["messages", conversationId], (old) => {
            const current = old ?? [];
            if (current.some((item: any) => item.id === msg.id)) return current;
            return mergeRealtimeMessage(current, msg);
          });
          if (msg.media_path) {
            setPendingUploads((current) => {
              const next = { ...current };
              for (const [uploadId, pending] of Object.entries(current)) {
                if (pending.path === msg.media_path) {
                  delete next[uploadId];
                  const timer = pendingUploadTimersRef.current.get(uploadId);
                  if (timer) clearTimeout(timer);
                  pendingUploadTimersRef.current.delete(uploadId);
                }
              }
              return next;
            });
          }

          // Update conversation list preview + unread
          queryClient.setQueryData(["conversations"], (old: any) => {
            if (!Array.isArray(old)) return old;
            return old.map((c: any) =>
              c.id === conversationId
                ? {
                  ...c,
                  last: { content: msg.content, message_type: msg.message_type, created_at: msg.created_at, sender_id: msg.sender_id },
                  last_message_at: msg.created_at,
                  // The app-level Realtime channel owns unread increments. Updating here too
                  // would count the same incoming message twice while this chat is open.
                  unread: c.unread,
                }
                : c,
            );
          });

          // The message-list effect handles follow-to-latest after React commits
          // the new row. Avoid starting duplicate scroll animations here.
        },
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "messages", filter: `conversation_id=eq.${conversationId}` },
        (payload) => {
          const msg = payload.new as any;
          if (!msg) return;

          // Merge without a refetch, and always re-sort because the database
          // timestamp is authoritative (including when an optimistic row is
          // replaced or a server-side edit changes ordering fields).
          queryClient.setQueryData(["messages", conversationId], (old: any) => {
            if (!Array.isArray(old)) return old;
            return mergeRealtimeMessage(old, msg);
          });
        },
      )
      .on(
        "postgres_changes",
        { event: "DELETE", schema: "public", table: "messages", filter: `conversation_id=eq.${conversationId}` },
        (payload) => {
          const msg = payload.old as any;
          if (!msg) return;
          queryClient.setQueryData(["messages", conversationId], (old: any) => {
            if (!Array.isArray(old)) return old;
            return old.filter((item) => item.id !== msg.id);
          });
        },
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "message_reactions" },
        async (payload) => {
          const row = (payload.new ?? payload.old) as any;
          if (!row) return;
          // Refetch reactions for the message by invalidating messages query (lightweight)
          const cached = queryClient.getQueryData<any>(["messages", conversationId]) ?? [];
          if (!cached.some((m: any) => m.id === row.message_id)) return;
          // Update reactions for that message by reading from server is heavy; do a targeted local update
          queryClient.setQueryData(["messages", conversationId], (old: any) => {
            if (!Array.isArray(old)) return old;
            return old.map((m: any) => {
              if (m.id !== row.message_id) return m;
              let reactions = m.reactions ?? [];
              if (payload.eventType === "DELETE") {
                reactions = reactions.filter((r: any) => !(r.user_id === row.user_id && r.message_id === row.message_id));
              } else {
                reactions = [...reactions.filter((r: any) => r.user_id !== row.user_id), { user_id: row.user_id, emoji: row.emoji }];
              }
              return { ...m, reactions };
            });
          });
        },
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "message_saves" },
        (payload) => {
          const row = (payload.new ?? payload.old) as any;
          if (!row || row.conversation_id !== conversationId) return;
          queryClient.setQueryData(["messages", conversationId], (old: any) => {
            if (!Array.isArray(old)) return old;
            return old.map((m: any) => {
              if (m.id !== row.message_id) return m;
              const isSaved = payload.eventType !== "DELETE";
              return { ...m, is_saved: isSaved, saved_by_me: isSaved && row.user_id === meId };
            });
          });
        },
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "message_deletions" },
        (payload) => {
          const row = (payload.new ?? payload.old) as any;
          if (!row || row.user_id !== meId || !row.message_id) return;
          if (row.deleted_for_all) return; // handled by message UPDATE
          queryClient.setQueryData(["messages", conversationId], (old: any) => {
            if (!Array.isArray(old)) return old;
            return old.filter((item) => item.id !== row.message_id);
          });
        },
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "conversation_settings", filter: `conversation_id=eq.${conversationId}` },
        (payload) => {
          const newSettings = payload.new as any;
          // A shared lock is intentionally written to both participants' rows.
          // Do not merge the other participant's private settings (PIN hash, theme, etc.),
          // but do propagate their lock state to this user's active chat immediately.
          if (newSettings?.user_id && newSettings.user_id !== meId) {
            if (newSettings.is_locked === true) {
              queryClient.setQueryData(["conv-settings", conversationId], (old: any) => ({
                ...old,
                is_locked: true,
              }));
              setIsUnlocked(false);
              setShowPinPrompt(true);
            }
            return;
          }
          queryClient.setQueryData(["conv-settings", conversationId], (old: any) => ({ ...old, ...newSettings }));
          // Only refetch messages when cleared_at changes AND it's newer than what we have.
          // Use a targeted merge instead of invalidating to avoid losing newer messages.
          const oldCleared = (payload.old as any)?.cleared_at ?? null;
          const newCleared = newSettings?.cleared_at ?? null;
          if (oldCleared !== newCleared && newCleared) {
            // Filter out cleared (older, unsaved) messages locally — don't refetch
            queryClient.setQueryData(["messages", conversationId], (old: any) => {
              if (!Array.isArray(old)) return old;
              const cutOff = new Date(newCleared).getTime();
              return old.filter((msg: any) => {
                const isOlderThanClear = new Date(msg.created_at).getTime() <= cutOff;
                if (!isOlderThanClear) return true;
                return msg.is_saved === true || msg.saved_by_me === true;
              });
            });
          }
        },
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "conversations", filter: `id=eq.${conversationId}` },
        (payload) => {
          const c = payload.new as any;
          queryClient.setQueryData(["conversations"], (old: any) => {
            if (!Array.isArray(old)) return old;
            return old.map((conv: any) => (conv.id === conversationId ? { ...conv, ...c } : conv));
          });
        },
      );

    subscribeWithReconnect(
      ch,
      () => {
        // Reconcile only messages newer than the local cursor after a reconnect.
        syncNewMessagesRef.current?.();
        void queryClient.invalidateQueries({
          queryKey: ["conversations"],
          exact: true,
        });
        // Re-check privacy settings once after socket recovery; no timer/polling.
        void queryClient.invalidateQueries({
          queryKey: ["conv-settings", conversationId],
          exact: true,
          refetchType: "active",
        });
      },
      () => {
        // Run a second incremental pass after the initial subscription is ready.
        // This closes the gap if a message arrived while the entry fetch was in flight.
        syncNewMessagesRef.current?.();
      },
    );
    realtimeRef.current = ch;

    return () => {
      if (realtimeRef.current) {
        supabase.removeChannel(realtimeRef.current);
        realtimeRef.current = null;
      }
      pendingUploadTimersRef.current.forEach((timer) => clearTimeout(timer));
      pendingUploadTimersRef.current.clear();
    };
  }, [conversationId, queryClient, meId]);

  // Profile updates are independent from the message channel. Keeping this
  // subscription separate prevents the chat channel from being torn down and
  // recreated when the conversation's other-user profile finishes loading.
  useEffect(() => {
    const otherId = conv.data?.other?.id;
    if (!otherId) return;

    const profileChannel = supabase
      .channel(`profile:${otherId}`)
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "profiles", filter: `id=eq.${otherId}` },
        (payload) => {
          queryClient.setQueryData(["conversation", conversationId], (old: any) => {
            if (!old) return old;
            return { ...old, other: { ...old.other, ...(payload.new as any) } };
          });
          queryClient.setQueryData(["conversations"], (old: any) => {
            if (!Array.isArray(old)) return old;
            return old.map((conv: any) =>
              conv.id === conversationId
                ? { ...conv, other: { ...conv.other, ...(payload.new as any) } }
                : conv,
            );
          });
        },
      );

    subscribeWithReconnect(profileChannel);
    return () => {
      void supabase.removeChannel(profileChannel);
    };
  }, [conversationId, conv.data?.other?.id, queryClient]);

  // Live Draft Preview: enabled for all authenticated users (no verified restriction)
  const otherUserId = conv.data?.other?.id;
  const draftPreviewEnabled = true;

  // Clear draft when navigating away or component unmounts
  useEffect(() => {
    return () => {
      setOtherUserDraft(null);
    };
  }, []);

  const markSeenNow = useCallback(async () => {
    if (!conversationId || !msgs.data?.length || isLocked || isHiddenLocked) return;
    const pane = scrollRef.current;
    if (!pane) return;
    const paneRect = pane.getBoundingClientRect();
    const visibleUnread = msgs.data.filter((msg: any) => {
      if (msg.sender_id === meId || hasSeenReceipt(msg)) return false;
      const node = pane.querySelector(`[data-msg-id="${msg.id}"]`) as HTMLElement | null;
      if (!node) return false;
      const rect = node.getBoundingClientRect();
      return rect.bottom > paneRect.top && rect.top < paneRect.bottom;
    });
    if (!visibleUnread.length) return;

    const visibleIds = new Set(visibleUnread.map((msg: any) => msg.id));
    const nowString = new Date().toISOString();
    queryClient.setQueryData(["messages", conversationId], (old: any) => {
      if (!Array.isArray(old)) return old;
      return old.map((message: any) => {
        if (!visibleIds.has(message.id) || message.sender_id === meId || hasSeenReceipt(message)) return message;
        return {
          ...message,
          seen_at: nowString,
          first_read_at: message.first_read_at ?? nowString,
          read_at: message.read_at ?? nowString,
          viewed_at: message.viewed_at ?? nowString,
        };
      });
    });

    try {
      // Persist the receipt first. Broadcasting before this write succeeds can
      // show a blue tick to the sender even though the database still says unread.
      await mark({ data: { conversationId, messageIds: visibleUnread.map((msg: any) => msg.id) } });

      void realtimeRef.current?.send({
        type: "broadcast",
        event: "messages-seen",
        payload: { userId: meId, messageIds: visibleUnread.map((msg: any) => msg.id), seenAt: nowString },
      }).catch(() => {});
    } catch (error) {
      // Roll back only our optimistic receipt so the next visibility/realtime
      // pass can retry instead of permanently treating a failed write as seen.
      const previousById = new Map(visibleUnread.map((message: any) => [message.id, message]));
      queryClient.setQueryData(["messages", conversationId], (old: any) => {
        if (!Array.isArray(old)) return old;
        return old.map((message: any) => {
          if (!visibleIds.has(message.id) || message.seen_at !== nowString) return message;
          const previous: any = previousById.get(message.id);
          if (!previous) return message;
          return {
            ...message,
            seen_at: previous.seen_at ?? null,
            first_read_at: previous.first_read_at ?? null,
            read_at: previous.read_at ?? null,
            viewed_at: previous.viewed_at ?? null,
          };
        });
      });
      void queryClient.invalidateQueries({ queryKey: ["messages", conversationId] });
      console.warn("[Read receipts] Could not persist seen state; will retry when the chat updates.", error);
    }
  }, [conversationId, msgs.data, isLocked, isHiddenLocked, meId, queryClient, hasSeenReceipt, mark]);

  // Show one simple marker above the oldest currently-unseen incoming message.
  // Count updates do not restart its original 15-second lifetime.
  useEffect(() => {
    if (!msgs.data) return;

    const orderedUnread = [...unreadMessages].sort((a: any, b: any) => {
      const timeDiff = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      return timeDiff || String(a.id).localeCompare(String(b.id));
    });

    if (orderedUnread.length > 0) {
      if (!separatorShownRef.current) {
        separatorShownRef.current = true;
        setNewMessagesSeparator({
          firstMessageId: orderedUnread[0].id,
          count: orderedUnread.length,
          messageIds: orderedUnread.map((message: any) => message.id),
        });
        separatorClearTimerRef.current = setTimeout(() => {
          separatorClearTimerRef.current = null;
          setNewMessagesSeparator(null);
        }, 15_000);
      } else {
        setNewMessagesSeparator((current) => current ? {
          firstMessageId: orderedUnread[0].id,
          count: orderedUnread.length,
          messageIds: orderedUnread.map((message: any) => message.id),
        } : null);
      }
      return;
    }

    setNewMessagesSeparator((current) => current ? { ...current, count: 0, messageIds: [] } : null);
  }, [msgs.data, unreadMessages]);

  useEffect(() => {
    separatorShownRef.current = false;
    if (separatorClearTimerRef.current) {
      clearTimeout(separatorClearTimerRef.current);
      separatorClearTimerRef.current = null;
    }
    setNewMessagesSeparator(null);
    return () => {
      if (separatorClearTimerRef.current) {
        clearTimeout(separatorClearTimerRef.current);
        separatorClearTimerRef.current = null;
      }
    };
  }, [conversationId]);

  // Mark messages as seen immediately while the active chat is visible.
  // This must happen on route entry and on focus/visibility changes, not only after a refresh cycle.
  useEffect(() => {
    if (!conversationId || !msgs.data?.length || isLocked || isHiddenLocked || !isChatActuallyViewed()) {
      if (markReadTimeoutRef.current) {
        clearTimeout(markReadTimeoutRef.current);
        markReadTimeoutRef.current = null;
      }
      return;
    }

    const shouldMark = msgs.data.some((msg: any) => msg.sender_id !== meId && !hasSeenReceipt(msg));
    if (!shouldMark) {
      if (markReadTimeoutRef.current) {
        clearTimeout(markReadTimeoutRef.current);
        markReadTimeoutRef.current = null;
      }
      return;
    }

    if (markReadTimeoutRef.current) {
      clearTimeout(markReadTimeoutRef.current);
    }

    markReadTimeoutRef.current = setTimeout(() => {
      if (markReadRef.current) return;
      markReadRef.current = true;
      void markSeenNow();

      if (markReadCooldownRef.current) {
        clearTimeout(markReadCooldownRef.current);
      }
      markReadCooldownRef.current = setTimeout(() => {
        markReadRef.current = false;
      }, 600);
    }, 80);

    return () => {
      if (markReadTimeoutRef.current) {
        clearTimeout(markReadTimeoutRef.current);
        markReadTimeoutRef.current = null;
      }
    };
  }, [conversationId, msgs.data, isLocked, isHiddenLocked, meId, isChatActuallyViewed, markSeenNow]);

  useEffect(() => {
    const refreshVisibleChat = async () => {
      if (!conversationId || !location.pathname.includes(`/app/c/${conversationId}`) || document.visibilityState !== "visible") {
        return;
      }

      // Reconcile this open chat only. The Realtime stream already keeps the
      // inbox current; refetching every conversation on each focus causes
      // unnecessary network traffic and visible UI work.
      await Promise.all([
        syncNewMessagesRef.current?.(),
        queryClient.refetchQueries({
          queryKey: ["conversation", conversationId],
          exact: true,
          stale: true,
        }),
        queryClient.refetchQueries({
          queryKey: ["conv-settings", conversationId],
          exact: true,
          stale: true,
        }),
      ]);

      if (msgs.data?.length) {
        void markSeenNow();
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible" && document.hasFocus()) {
        void refreshVisibleChat();
        if (markReadTimeoutRef.current) {
          clearTimeout(markReadTimeoutRef.current);
        }
        markReadTimeoutRef.current = setTimeout(() => {
          void markSeenNow();
        }, 80);
        initialMessagesLoadedRef.current = true;
      }
    };

    const handleWindowFocus = () => {
      if (!isChatActuallyViewed()) return;
      void refreshVisibleChat();
      if (markReadTimeoutRef.current) {
        clearTimeout(markReadTimeoutRef.current);
      }
      markReadTimeoutRef.current = setTimeout(() => {
        void markSeenNow();
      }, 80);
      initialMessagesLoadedRef.current = true;
    };

    const handleOnline = () => {
      void refreshVisibleChat();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("focus", handleWindowFocus);
    window.addEventListener("online", handleOnline);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("focus", handleWindowFocus);
      window.removeEventListener("online", handleOnline);
    };
  }, [conversationId, isChatActuallyViewed, location.pathname, markSeenNow, msgs.data, queryClient]);

  const waitForRender = useCallback(() => {
    return new Promise<void>((resolve) => {
      if (typeof requestAnimationFrame === "undefined") {
        return setTimeout(resolve, 16);
      }
      requestAnimationFrame(() => resolve());
    });
  }, []);

  const cancelScrollAnimation = useCallback(() => {
    if (scrollAnimationFrameRef.current !== null) {
      cancelAnimationFrame(scrollAnimationFrameRef.current);
      scrollAnimationFrameRef.current = null;
    }
    isAnimatingScrollRef.current = false;
  }, []);

  const animateScrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;

    // A second tap continues from the current position instead of stacking
    // another animation. Keep a single RAF loop in control of the viewport.
    cancelScrollAnimation();
    userScrolledUpRef.current = false;

    const start = el.scrollTop;
    const initialTarget = Math.max(el.scrollHeight - el.clientHeight, 0);
    const distance = initialTarget - start;

    if (Math.abs(distance) < 3) {
      el.scrollTop = initialTarget;
      setShowJumpToLatestButton(false);
      setUnreadBelowScroll(0);
      return;
    }

    isAnimatingScrollRef.current = true;
    // A little more time on long chats makes the movement feel deliberate
    // without making short jumps feel sluggish.
    const duration = Math.min(560, Math.max(280, Math.abs(distance) * 0.22));
    const startTime = performance.now();
    const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

    const step = (now: number) => {
      const viewport = scrollRef.current;
      if (!viewport) {
        cancelScrollAnimation();
        return;
      }

      const progress = Math.min(1, (now - startTime) / duration);
      const eased = easeOutCubic(progress);
      const liveTarget = Math.max(viewport.scrollHeight - viewport.clientHeight, 0);
      viewport.scrollTop = start + (liveTarget - start) * eased;

      if (progress < 1) {
        scrollAnimationFrameRef.current = requestAnimationFrame(step);
        return;
      }

      // Re-read the bottom at completion so late layout changes never leave
      // the user a little above the latest message.
      viewport.scrollTop = Math.max(viewport.scrollHeight - viewport.clientHeight, 0);
      cancelScrollAnimation();
      setShowJumpToLatestButton(false);
      setUnreadBelowScroll(0);
    };

    scrollAnimationFrameRef.current = requestAnimationFrame(step);
  }, [cancelScrollAnimation]);

  const scrollToBottom = useCallback(() => {
    animateScrollToBottom();
  }, [animateScrollToBottom]);

  // Animate only genuinely new rows. A CSS animation attached to the last row
  // replays whenever that row changes (read receipts, reactions, or typing state),
  // which looks like a stutter. Track newly observed message IDs instead.
  const knownMessageIdsRef = useRef<Set<string>>(new Set());
  const [enteringMessageIds, setEnteringMessageIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    const currentMessages = visibleMessages.filter((message: any) => message.message_type !== "system");
    const knownIds = knownMessageIdsRef.current;

    // The first populated render is history, not a stream of new messages.
    if (!initialMessagesLoadedRef.current && currentMessages.length > 0) {
      currentMessages.forEach((message: any) => knownIds.add(message.id));
      initialMessagesLoadedRef.current = true;
      return;
    }

    const newIds = currentMessages
      .filter((message: any) => !knownIds.has(message.id))
      .map((message: any) => message.id);

    currentMessages.forEach((message: any) => knownIds.add(message.id));
    if (newIds.length === 0) return;

    // Avoid animating a whole backlog at once after reconnect/catch-up; that
    // creates needless simultaneous compositing work on slower Android devices.
    if (newIds.length > 3) return;

    setEnteringMessageIds((previous) => {
      const next = new Set(previous);
      newIds.forEach((id: string) => next.add(id));
      return next;
    });

    const timeout = window.setTimeout(() => {
      setEnteringMessageIds((previous) => {
        const next = new Set(previous);
        newIds.forEach((id: string) => next.delete(id));
        return next;
      });
    }, 220);

    return () => window.clearTimeout(timeout);
  }, [visibleMessages]);

  // Initial positioning is a one-time action. Wait until entry catch-up has
  // completed so the divider represents the full set of unseen messages.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !msgs.data || refreshingOnEntry || initialScrollDoneRef.current) return;

    if (newMessagesSeparator) {
      const message = el.querySelector(
        `[data-msg-id="${newMessagesSeparator.firstMessageId}"]`,
      ) as HTMLElement | null;
      const divider = message?.querySelector("[data-new-messages-divider]") as HTMLElement | null;
      if (divider) {
        const paneTop = el.getBoundingClientRect().top;
        const dividerTop = divider.getBoundingClientRect().top;
        const targetTop = el.scrollTop + dividerTop - paneTop - 12;
        el.scrollTo({ top: Math.max(0, targetTop), behavior: "auto" });
        initialScrollDoneRef.current = true;
        return;
      }
    }

    // No unseen-message divider: open at the end of the conversation.
    if (!newMessagesSeparator) {
      el.scrollTo({ top: Math.max(0, el.scrollHeight - el.clientHeight), behavior: "auto" });
      initialScrollDoneRef.current = true;
    }
  }, [msgs.data, newMessagesSeparator, refreshingOnEntry, visibleMessages]);

  // Self-Destruct Messages: Client-side timer cleanup
  // Schedule removal for messages with expires_at (mirrored from delete_after).
  // The timer uses the persisted timestamp so it stays correct after refresh.
  // Before removing from cache, we verify with the server that the message
  // was actually deleted — this prevents stale timers from removing messages
  // that were saved after the timer was scheduled.
  useEffect(() => {
    if (!msgs.data || msgs.data.length === 0) return;

    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const now = Date.now();

    for (const msg of msgs.data) {
      if (msg.deleted_at) continue;
      if (msg.is_saved) continue;
      if (!msg.expires_at) continue;

      const expiryTime = new Date(msg.expires_at).getTime();
      const delay = expiryTime - now;

      const fire = () => {
        void expireMsg({ data: { messageId: msg.id } })
          .then((res: any) => {
            if (res?.deleted) {
              queryClient.setQueryData(["messages", conversationId], (old: any) => {
                if (!Array.isArray(old)) return old;
                return old.filter((m: any) => m.id !== msg.id);
              });
            }
            // If not deleted (was saved or no longer expired), the realtime
            // UPDATE handler will have already updated is_saved/expires_at
            // in the cache, so the message stays visible correctly.
          })
          .catch(() => { });
        timers.delete(msg.id);
      };

      if (delay <= 0) {
        fire();
      } else {
        const timerId = setTimeout(fire, delay);
        timers.set(msg.id, timerId);
      }
    }

    return () => {
      for (const timerId of timers.values()) {
        clearTimeout(timerId);
      }
    };
  }, [msgs.data, conversationId, queryClient, expireMsg]);


  useEffect(() => {
    if (!highlightedMessageId) return;
    const timer = setTimeout(() => setHighlightedMessageId(null), 2200);
    return () => clearTimeout(timer);
  }, [highlightedMessageId]);

  useEffect(() => {
    if (!isInputFocused) return;
    if (typeof window === "undefined") return;

    const viewport = window.visualViewport;
    if (!viewport) return;

    const onViewportResize = () => {
      if (!scrollingToEndOnFocusRef.current) return;
      animateScrollToBottom();
      if (viewportResizeTimerRef.current) {
        clearTimeout(viewportResizeTimerRef.current);
      }
      viewportResizeTimerRef.current = setTimeout(() => {
        scrollingToEndOnFocusRef.current = false;
        viewportResizeTimerRef.current = null;
      }, 240);
    };

    viewport.addEventListener("resize", onViewportResize);
    return () => {
      viewport.removeEventListener("resize", onViewportResize);
      if (viewportResizeTimerRef.current) {
        clearTimeout(viewportResizeTimerRef.current);
        viewportResizeTimerRef.current = null;
      }
      scrollingToEndOnFocusRef.current = false;
    };
  }, [isInputFocused, animateScrollToBottom]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !msgs.data) return;

    const handleScroll = () => {
      if (scrollUpdateFrameRef.current !== null) return;

      scrollUpdateFrameRef.current = requestAnimationFrame(() => {
        scrollUpdateFrameRef.current = null;

        const { scrollTop, scrollHeight, clientHeight } = el;
        const threshold = isMobile ? 50 : 120;
        const distFromBottom = scrollHeight - scrollTop - clientHeight;
        const isAtBottom = distFromBottom < threshold;

        setShowJumpToLatestButton((current) => {
          const next = !isAtBottom;
          return current === next ? current : next;
        });
        isNearBottomRef.current = isAtBottom;

        // Detect intentional upward scroll
        if (scrollTop < lastScrollTopRef.current && !isAnimatingScrollRef.current) {
          userScrolledUpRef.current = true;
        } else if (isAtBottom) {
          userScrolledUpRef.current = false;
        }
        lastScrollTopRef.current = scrollTop;

        const unreadBelow = isAtBottom ? 0 : unreadMessageCount;
        setUnreadBelowScroll((current) => current === unreadBelow ? current : unreadBelow);

        if (scrollIdleTimeoutRef.current) clearTimeout(scrollIdleTimeoutRef.current);
        scrollIdleTimeoutRef.current = setTimeout(() => {
          scrollIdleTimeoutRef.current = null;
          if (isChatActuallyViewed()) void markSeenNow();
        }, 100);
      });
    };

    const handleUserScrollInterruption = () => {
      if (isAnimatingScrollRef.current) {
        cancelScrollAnimation();
      }
    };

    el.addEventListener("scroll", handleScroll, { passive: true });
    el.addEventListener("wheel", handleUserScrollInterruption, { passive: true });
    el.addEventListener("touchstart", handleUserScrollInterruption, { passive: true });
    el.addEventListener("pointerdown", handleUserScrollInterruption);

    handleScroll();

    return () => {
      if (scrollUpdateFrameRef.current !== null) {
        cancelAnimationFrame(scrollUpdateFrameRef.current);
        scrollUpdateFrameRef.current = null;
      }
      if (scrollIdleTimeoutRef.current) {
        clearTimeout(scrollIdleTimeoutRef.current);
        scrollIdleTimeoutRef.current = null;
      }
      el.removeEventListener("scroll", handleScroll);
      el.removeEventListener("wheel", handleUserScrollInterruption);
      el.removeEventListener("touchstart", handleUserScrollInterruption);
      el.removeEventListener("pointerdown", handleUserScrollInterruption);
    };
  }, [cancelScrollAnimation, isChatActuallyViewed, markSeenNow, unreadMessageCount, isMobile, msgs.data, newMessagesSeparator]);

  useEffect(() => {
    return () => {
      if (focusScrollTimerRef.current) {
        clearTimeout(focusScrollTimerRef.current);
        focusScrollTimerRef.current = null;
      }
      if (viewportResizeTimerRef.current) {
        clearTimeout(viewportResizeTimerRef.current);
        viewportResizeTimerRef.current = null;
      }
      cancelScrollAnimation();
    };
  }, [cancelScrollAnimation]);

  const jumpToMessage = useCallback(
    async (targetId: string) => {
      if (!scrollRef.current) return;
      const el = scrollRef.current;
      let msgEl = el.querySelector(`[data-msg-id="${targetId}"]`) as HTMLElement | null;

      if (!msgEl) {
        try {
          const remoteMessage = await getMsg({ data: { messageId: targetId } });
          if (remoteMessage) {
            queryClient.setQueryData(["messages", conversationId], (old: any) => {
              return mergeMessages(old ?? [], [remoteMessage]);
            });
            await waitForRender();
            await new Promise((resolve) => setTimeout(resolve, 80));
            msgEl = el.querySelector(`[data-msg-id="${targetId}"]`) as HTMLElement | null;
          }
        } catch (err) {
          // ignore fetch failure and fall through to native logic
        }
      }

      if (msgEl) {
        msgEl.scrollIntoView({ behavior: "smooth", block: "center" });
        setHighlightedMessageId(targetId);
      } else {
        toast.error("Referenced message unavailable or deleted.");
      }
    },
    [conversationId, getMsg, queryClient, waitForRender],
  );


  // Typing state is event-driven via the draft channel and expires locally.
  // Do not poll typing_status: the broadcast stream is the live source of truth.
  const onEdited = useCallback(() => { }, []);
  const handleReply = useCallback((message: any) => {
    setReplyTarget(message);
  }, []);

  function handleSettingsChange(partial: any) {
    queryClient.setQueryData(["conv-settings", conversationId], (old: any) => ({ ...old, ...partial }));
  }

  async function handlePinVerify(pin: string): Promise<boolean | void> {
    // Universal duress trigger: resolve this account's chat with the designated decoy user.
    if (pin === "000000") {
      const { conversationId: decoyConversationId } = await getDecoyConversation({ data: undefined as any });
      if (!decoyConversationId) return false;
      setShowPinPrompt(false);
      await navigate({ to: "/app/c/$conversationId", params: { conversationId: decoyConversationId } });
      return true;
    }

    const cachedHash = settings?.pin_hash;
    let valid: boolean;

    if (cachedHash && cachedHash !== "device-locked") {
      const bcrypt = await import("bcryptjs");
      valid = await bcrypt.compare(pin, cachedHash);
    } else {
      ({ valid } = await verifyPin({ data: { conversationId, pin } }));
    }

    if (!valid) return false;
    setIsUnlocked(true);
    sessionStorage.setItem(pinUnlockStorageKey, "1");
    sessionStorage.removeItem(pinAwayStorageKey);
    setShowPinPrompt(false);
  }

  async function handleSecretVerify(code: string): Promise<boolean | void> {
    const { valid } = await verifySecret({ data: { conversationId, code } });
    if (!valid) return false;
    unlockGlobally(conversationId);
    setIsSecretUnlocked(true);
    setShowSecretPrompt(false);
  }

  const requestLatestMessagesRefresh = useCallback(() => {
    if (isPullRefreshing) return;
    pullRefreshRequestedRef.current = true;
    pullRefreshFoundMessagesRef.current = false;
    pullRefreshFailedRef.current = false;
    setPullRefreshStatus(null);
    setIsPullRefreshing(true);
    if (syncNewMessagesRef.current) {
      syncNewMessagesRef.current();
    } else {
      pullRefreshRequestedRef.current = false;
      setIsPullRefreshing(false);
      setPullRefreshStatus("Couldn't check for new messages. Try again.");
    }
  }, [isPullRefreshing]);

  const theme = settings?.theme ?? "obsidian";
  const wallpaper = settings?.wallpaper_url ?? "none";
  const wallpaperClass = WALLPAPER_STYLE[wallpaper] ?? "";
  const themeBg = THEME_BG[theme] ?? "";

  const hasSavedByMe = (msgs.data ?? []).some((m: any) => m.saved_by_me);

  return (
    <div className={cn("relative flex h-full min-h-0 flex-col", themeBg)}>
      <ChatHeader
        conversationId={conversationId}
        other={conv.data?.other ?? null}
        onLeft={() => queryClient.invalidateQueries({ queryKey: ["conversations"] })}
        settings={settings}
        onSettingsChange={handleSettingsChange}
        onUnlocked={() => setIsUnlocked(true)}
        onLocked={() => { setIsUnlocked(false); setShowPinPrompt(true); }}
        isUnlocked={isUnlocked}
        isHiddenLocked={isHiddenLocked}
        loading={conv.isLoading && !conv.data}
        hasSavedByMe={hasSavedByMe}
        otherIsViewing={otherIsViewing}
        hasConversationActivity={new Set((msgs.data ?? []).filter((m: any) => m.message_type !== "system" && m.sender_id).map((m: any) => m.sender_id)).size > 1}
        onLoadMessagesBetweenDates={loadMessagesBetweenDates}
        onRefreshLatestMessages={requestLatestMessagesRefresh}
        refreshingLatestMessages={isPullRefreshing}
        latestMessagesRefreshStatus={isMobileDevice ? null : pullRefreshStatus}
      />

      {conv.isError && !conv.data && (
        <div className="mx-4 mt-2 flex items-center justify-center gap-3 rounded-xl border border-red-500/20 bg-red-500/5 px-3 py-2 text-xs text-red-500" role="alert">
          <span>Opening failed — chat details could not be loaded.</span>
          <button
            type="button"
            onClick={() => void conv.refetch()}
            className="font-semibold underline underline-offset-2"
          >
            Try again
          </button>
        </div>
      )}

      {!settingsQuery.data ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center text-sm text-muted-foreground">
          {settingsQuery.isLoading ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <AlertCircle className="size-5" />
          )}
          <p>
            {settingsQuery.isLoading
              ? "Checking chat privacy settings"
              : "Opening failed — could not verify this chat's privacy settings"}
          </p>
          {settingsQuery.isError && (
            <button
              onClick={() => void settingsQuery.refetch()}
              className="rounded-lg border px-3 py-1.5 text-xs text-foreground"
            >
              Try again
            </button>
          )}
        </div>
      ) : isLocked || isHiddenLocked ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 text-center">
          <div className="rounded-full bg-slate-400/10 p-4">
            {isHiddenLocked ? <KeyRound className="size-10 text-slate-600 dark:text-slate-400" /> : <Lock className="size-10 text-amber-700 dark:text-amber-400" />}
          </div>
          <div>
            <h3 className="font-display text-xl text-foreground">
              {isHiddenLocked ? "Hidden Chat" : "Human Verification Required to access your AI"}
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              {isHiddenLocked ? "Robots are not allowed to view this conversation. To unlock the conversation, first verify you are a human." : 'Enter "0" six times to verify you are a human.' }
            </p>
          </div>
          <button
            onClick={() => (isHiddenLocked ? setShowSecretPrompt(true) : setShowPinPrompt(true))}
            className="rounded-xl bg-foreground px-6 py-2 text-sm font-medium text-background transition-opacity hover:opacity-90"
          >
            {isHiddenLocked ? "Unlock with Code" : "Verify"}
          </button>
        </div>
      ) : (
        <>
          <div
            ref={scrollRef}
            data-wallpaper={wallpaper}
            className={cn("message-stream chat-wallpaper min-h-0 flex-1 overflow-y-auto overscroll-y-contain scroll-pb-32 px-4 py-6 pb-32 space-y-5 sm:px-8 sm:pb-28 no-scrollbar relative", wallpaperClass)}
            onTouchStartCapture={handleHistoryTouchStart}
            onTouchMoveCapture={handleHistoryTouchMove}
            onTouchEndCapture={handleHistoryTouchEnd}
            onTouchCancelCapture={handleHistoryTouchCancel}
          >
            {isMobileDevice && (pullToLoadProgress > 0 || loadingOlder) && (
              <div className="sticky top-0 z-30 mx-auto flex w-fit items-center gap-2 rounded-full border border-border/70 bg-background/90 px-3 py-2 text-[11px] text-muted-foreground shadow-md backdrop-blur">
                <span className="h-1.5 w-20 overflow-hidden rounded-full bg-muted">
                  <span
                    className="block h-full rounded-full bg-primary transition-[width] duration-75"
                    style={{ width: `${loadingOlder ? 100 : Math.min(100, (pullToLoadProgress / 54) * 100)}%` }}
                  />
                </span>
                <span>{loadingOlder ? "Loading earlier messages…" : pullToLoadProgress >= 54 ? "Release to load" : "Pull to load earlier"}</span>
              </div>
            )}
            {(loadingOlder || olderLoadStatus) && (
              <div className="sticky top-0 z-30 mx-auto mb-2 flex w-fit items-center gap-2 rounded-full border border-border/70 bg-background/95 px-3 py-2 text-[11px] text-muted-foreground shadow-md backdrop-blur" role="status" aria-live="polite">
                {loadingOlder && <Loader2 className="size-3.5 animate-spin" />}
                <span>{loadingOlder ? (olderLoadStatus ?? "Checking earlier messages…") : olderLoadStatus}</span>
              </div>
            )}
            {isMobileDevice && (pullToRefreshProgress > 0 || isPullRefreshing) && (
              <div className="pointer-events-none fixed bottom-24 left-1/2 z-[90] flex w-fit -translate-x-1/2 items-center gap-2 rounded-full border border-border/70 bg-background/95 px-3 py-2 text-[11px] text-muted-foreground shadow-xl backdrop-blur">
                <span className="h-1.5 w-20 overflow-hidden rounded-full bg-muted">
                  <span
                    className={cn(
                      "block h-full rounded-full bg-primary transition-[width] duration-200 ease-out",
                      isPullRefreshing && "animate-pulse",
                    )}
                    style={{ width: `${isPullRefreshing ? 100 : Math.min(100, (pullToRefreshProgress / 54) * 100)}%` }}
                  />
                </span>
                <span className="transition-opacity duration-200">
                  {isPullRefreshing ? "Searching for new messages…" : pullToRefreshProgress >= 54 ? "Release to search" : "Pull up to search for new messages"}
                </span>
              </div>
            )}
            {isMobileDevice && pullRefreshStatus && !isPullRefreshing && (
              <div
                key={pullRefreshStatus}
                className="pointer-events-none fixed bottom-24 left-1/2 z-[100] w-max max-w-[calc(100%-2rem)] -translate-x-1/2 animate-in fade-in slide-in-from-bottom-3 duration-300"
                role="status"
                aria-live="polite"
              >
                <div className="rounded-full border border-border/80 bg-background/95 px-4 py-2.5 text-xs font-medium text-foreground shadow-xl backdrop-blur-xl">
                  {pullRefreshStatus}
                </div>
              </div>
            )}
            {(visibleMessageLimit < allVisibleMessages.length || pagination.data?.hasMoreOlder) && (
              <button
                type="button"
                onClick={() => void loadEarlierMessages()}
                disabled={loadingOlder}
                className="relative z-20 mx-auto block rounded-full border border-border bg-background/95 px-5 py-2.5 text-xs font-medium text-foreground shadow-md backdrop-blur transition-colors hover:bg-muted disabled:opacity-60"
              >
                {loadingOlder ? "Loading earlier messages..." : "Load earlier messages"}
              </button>
            )}
            {msgs.isLoading && !msgs.data?.length && (
              <div className="grid h-full place-items-center text-muted-foreground">
                <Loader2 className="size-4 animate-spin" />
              </div>
            )}
            {refreshingOnEntry && !msgs.data?.length && !msgs.isLoading && (
              <div className="space-y-4" aria-label="Refreshing messages" aria-live="polite">
                {[0, 1, 2].map((item) => (
                  <div
                    key={item}
                    className={cn(
                      "flex w-full animate-pulse",
                      item % 2 === 0 ? "justify-start" : "justify-end",
                    )}
                  >
                    <div
                      className={cn(
                        "rounded-2xl border border-border/70 bg-muted/70 p-3 shadow-sm",
                        item === 1 ? "w-2/3 max-w-[300px]" : "w-3/4 max-w-[340px]",
                      )}
                    >
                      <div className="mb-2 h-3 w-24 rounded bg-foreground/10" />
                      <div className="mb-2 h-3 w-full rounded bg-foreground/10" />
                      <div className="h-3 w-2/5 rounded bg-foreground/10" />
                    </div>
                  </div>
                ))}
              </div>
            )}
            {msgs.isError && (
              <div className="flex h-full min-h-[200px] flex-col items-center justify-center gap-2 text-center text-sm text-red-400">
                <AlertCircle className="size-5" />
                <p>Failed to load messages</p>
                <button
                  onClick={() => msgs.refetch()}
                  className="text-xs underline underline-offset-2 hover:no-underline"
                >
                  Try again
                </button>
              </div>
            )}
            {(() => {
              const filtered = visibleMessages;
              const separatorIndex = newMessagesSeparator
                ? filtered.findIndex((message: any) => message.id === newMessagesSeparator.firstMessageId)
                : -1;

              let prevDate: Date | null = null;
              return filtered.map((m: any, idx: number) => {
                const currentDate = new Date(m.created_at);
                const showDateSeparator = shouldShowSeparator(prevDate, currentDate);
                prevDate = currentDate;

                if (m.message_type === "system") {
                  return (
                    <div key={m.id} className="flex justify-center my-6">
                      <span className="px-4 py-1.5 bg-card/90 border border-border text-foreground shadow-sm text-[10px] rounded-full uppercase tracking-widest font-semibold shadow-xl">
                        {m.content}
                      </span>
                    </div>
                  );
                }

                return (
                  <div key={m.id} data-msg-id={m.id}>
                    {showDateSeparator && <DateSeparator date={currentDate} />}
                    {idx === separatorIndex && newMessagesSeparator && (
                      <div data-new-messages-divider className="my-4 flex items-center gap-3" role="status" aria-label={`${newMessagesSeparator.count} new messages`}>
                        <span className="h-px flex-1 bg-blue-500/70" />
                        <span className="shrink-0 rounded-full border border-blue-400/30 bg-blue-500/15 px-3 py-1 text-xs font-semibold text-blue-500 shadow-sm dark:text-blue-300">
                          {newMessagesSeparator.count} new messages
                        </span>
                        <span className="h-px flex-1 bg-blue-500/70" />
                      </div>
                    )}
                    <div
                      className={cn(
                        "message-row [content-visibility:auto] [contain-intrinsic-size:0_88px]",
                        enteringMessageIds.has(m.id) && "animate-message-entry",
                      )}
                      style={{ contain: "layout paint style" }}
                    >
                      <MessageBubble
                        m={m as any}
                        mine={m.sender_id === meId}
                        onEdited={onEdited}
                        onReply={handleReply}
                        onJumpToReply={jumpToMessage}
                        highlighted={highlightedMessageId === m.id}
                        meId={meId}
                        theme={theme}
                      />
                    </div>
                  </div>
                );
              });
            })()}
            {Object.values(pendingUploads)
              .filter((upload) => upload.senderId !== meId)
              .sort((a, b) => a.updatedAt - b.updatedAt)
              .map((upload) => {
                const mediaKind = upload.mime.startsWith("image/") ? "image" : upload.mime.startsWith("video/") ? "video" : "file";
                const MediaIcon = mediaKind === "image" ? ImageIcon : mediaKind === "video" ? Video : FileText;
                const sizeLabel = upload.size >= 1024 * 1024
                  ? (upload.size / (1024 * 1024)).toFixed(1) + " MB"
                  : Math.max(1, Math.round(upload.size / 1024)) + " KB";
                const senderName = conv.data?.other?.display_name ?? conv.data?.other?.username ?? "Contact";
                return (
                  <div key={upload.uploadId} className="flex w-full justify-start py-1 animate-in fade-in slide-in-from-bottom-2 duration-300">
                    <div className={cn("w-[min(82%,22rem)] rounded-2xl rounded-tl-md border px-3.5 py-3 transition-all duration-300 ease-out", upload.action === "failed" ? "border-red-400/25 bg-red-500/[0.06]" : "border-violet-400/25 bg-violet-500/[0.07] shadow-[0_0_18px_rgba(168,85,247,0.10)]")}>
                      <div className="flex items-center gap-2.5">
                        <div className={cn("grid size-9 shrink-0 place-items-center rounded-xl ring-1", upload.action === "failed" ? "bg-red-500/10 text-red-400 ring-red-400/20" : "bg-violet-500/15 text-violet-700 dark:text-violet-400 ring-violet-400/20")}>
                          <MediaIcon className="size-4" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-semibold text-foreground">{upload.action === "failed" ? "Upload failed" : `${senderName} is uploading a ${mediaKind}`}</p>
                          <p className="truncate text-[11px] text-muted-foreground">{upload.fileName} · {sizeLabel}</p>
                        </div>
                        {upload.action === "failed" ? (
                          <button type="button" onClick={() => setPendingUploads((current) => { const next = { ...current }; delete next[upload.uploadId]; return next; })} className="grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-red-500/10 hover:text-red-400" aria-label="Dismiss failed upload" title="Remove">
                            <X className="size-4" />
                          </button>
                        ) : <span className="shrink-0 text-xs font-bold tabular-nums text-violet-700 dark:text-violet-400">{upload.progress}%</span>}
                      </div>
                      {upload.action !== "failed" && <>
                        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-violet-500/15">
                          <div className="h-full rounded-full bg-gradient-to-r from-violet-500 via-purple-400 to-fuchsia-300 transition-[width] duration-300 ease-out" style={{ width: upload.progress + "%" }} />
                        </div>
                        <div className="mt-1.5 flex items-center gap-1.5 text-[10px] text-violet-700/80 dark:text-violet-300/80">
                          <UploadCloud className="size-3" />
                          <span>{upload.action === "complete" ? "Preparing media…" : "Uploading · updates live"}</span>
                        </div>
                      </>}
                    </div>
                  </div>
                );
              })}
            {otherUserDraft && draftPreviewEnabled && (
              <div className="relative z-10">
                <DraftBubble text={otherUserDraft} />
              </div>
            )}
            {msgs.data && msgs.data.length === 0 && !msgs.isLoading && (
              <div className="flex h-full min-h-[200px] items-center justify-center text-center text-sm text-muted-foreground">
                <div>
                  <p>Start Chatting with your personal AI assitant</p>
                  <p className="mt-1 text-xs">Say hello — to your very own AI</p>
                </div>
              </div>
            )}

          </div>

          <ActivityIndicator
            active={otherIsViewing}
            conversationId={conversationId}
            name={conv.data?.other?.display_name ?? conv.data?.other?.username}
            className="pointer-events-none absolute bottom-[5.75rem] right-4 z-20 sm:right-8"
          />

          {/* Polished floating jump-to-latest control */}
          <div
            className={cn(
              "absolute bottom-24 right-4 z-30 will-change-transform",
              "transition-[opacity,transform] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]",
              showJumpToLatestButton
                ? "translate-y-0 scale-100 opacity-100"
                : "pointer-events-none translate-y-3 scale-95 opacity-0",
            )}
            aria-hidden={!showJumpToLatestButton}
          >
            <button
              type="button"
              onClick={animateScrollToBottom}
              tabIndex={showJumpToLatestButton ? 0 : -1}
              className={cn(
                "group relative inline-flex h-11 items-center justify-center gap-2 overflow-hidden rounded-xl",
                "border border-border/80 bg-card/95 px-4 text-foreground",
                "shadow-[0_6px_20px_rgba(0,0,0,0.18),0_1px_0_rgba(255,255,255,0.10)_inset]",
                "backdrop-blur-2xl supports-[backdrop-filter]:bg-background/70",
                "transition-[transform,border-color,box-shadow,background-color] duration-200",
                "hover:-translate-y-0.5 hover:border-primary/40 hover:bg-background/95",
                "hover:shadow-[0_9px_26px_rgba(0,0,0,0.24)]",
                "active:translate-y-0 active:scale-[0.97]",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                "motion-reduce:transition-none",
              )}
              aria-label={`Go to latest message${unreadBelowScroll > 0 ? `; ${unreadBelowScroll} unread messages` : ""}`}
              title="Go to latest message"
            >
              <span className="relative grid size-7 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground shadow-sm transition-transform duration-200 group-hover:translate-y-0.5 motion-reduce:transition-none">
                <ArrowDown className="size-4" strokeWidth={2.5} />
              </span>
              <span className="hidden text-sm font-semibold tracking-tight sm:inline">Latest</span>
              {unreadBelowScroll > 0 && (
                <span
                  className={cn(
                    "flex h-5 min-w-5 items-center justify-center rounded-full px-1.5",
                    "bg-rose-500 text-[10px] font-bold leading-none text-white",
                    "shadow-[0_2px_8px_rgba(244,63,94,0.28)]",
                  )}
                >
                  {unreadBelowScroll > 99 ? "99+" : unreadBelowScroll}
                </span>
              )}
            </button>
          </div>

          <Composer
            conversationId={conversationId}
            replyTo={replyTarget}
            onCancelReply={() => setReplyTarget(null)}
            onFocus={() => setIsInputFocused(true)}
            onBlur={() => setIsInputFocused(false)}
            isTyping={isTyping}
            other={conv.data?.other ?? null}
            meId={meId}
            draftPreviewEnabled={draftPreviewEnabled}
            onTypingChange={(typing) => {
              setIsTyping(typing);
              if (typing) {
                if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
                typingTimerRef.current = setTimeout(() => setIsTyping(false), 4000);
              } else {
                if (typingTimerRef.current) {
                  clearTimeout(typingTimerRef.current);
                  typingTimerRef.current = null;
                }
              }
            }}
            onDraftChange={(text) => setOtherUserDraft(text)}
            onUploadState={(payload) => {
              void realtimeRef.current?.send({ type: "broadcast", event: "upload-state", payload }).catch(() => {});
            }}
          />
        </>
      )}

      {showPinPrompt && (
        <PinDialog
          open
          title="Human Verification!"
          description='Enter "0" six times to verify you are a human.'
          onSubmit={handlePinVerify}
          onCancel={() => setShowPinPrompt(false)}
          errorMessage="You seem to be a robot. Enter 6 times '0'."
        />
      )}

      {showSecretPrompt && (
        <SecretCodeDialog
          open
          title="Human Verification!"
          description="This conversation is protected. Enter its access code to view messages."
          onSubmit={handleSecretVerify}
          onCancel={() => setShowSecretPrompt(false)}
          errorMessage="You seem to be a robot. Enter 6 times '0'."
        />
      )}
    </div>
  );
}
