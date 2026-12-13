import { useEffect, useRef, useState, useCallback } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Search, Loader as Loader2, Lock, Eye, KeyRound } from "lucide-react";
import { searchUsers } from "@/lib/profiles.functions";
import { getOrCreateConversation, checkConversationAccess, getConversation } from "@/lib/conversations.functions";
import { getConversationSettings } from "@/lib/conversation-settings.functions";
import { listMessages } from "@/lib/messages.functions";
import { findHiddenChatByCode, verifyConversationSecretCode } from "@/lib/conversation-settings.functions";
import { Avatar } from "@/components/avatar";
import { ProfileView } from "@/components/profile-view";
import { VerifiedBadge } from "@/components/verified-badge";
import { Input } from "@/components/ui/input";
import { useHiddenStore } from "@/lib/hidden-store";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

type R = {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  verified: boolean;
};

function withTimeout<T>(task: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out`)), timeoutMs);
  });
  return Promise.race([task, timeout]).finally(() => clearTimeout(timer!));
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function UserSearch({ directory }: { directory: R[] | null }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<R[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const [open, setOpen] = useState(false);
  const [codeMatch, setCodeMatch] = useState<{ conversationId: string; code: string; requiresRecheck: boolean } | null>(null);
  const [secretCodePrompt, setSecretCodePrompt] = useState<{ user: R; conversationId: string } | null>(null);
  const [secretCodeInput, setSecretCodeInput] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [openingUserId, setOpeningUserId] = useState<string | null>(null);
  const [openingFailedUserId, setOpeningFailedUserId] = useState<string | null>(null);
  const openingUserRef = useRef<string | null>(null);
  const retryConversationRef = useRef<{ userId: string; conversationId: string | null } | null>(null);
  const search = useServerFn(searchUsers);
  const create = useServerFn(getOrCreateConversation);
  const checkAccess = useServerFn(checkConversationAccess);
  const findHidden = useServerFn(findHiddenChatByCode);
  const verifySecret = useServerFn(verifyConversationSecretCode);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const getConversationFn = useServerFn(getConversation);
  const getSettingsFn = useServerFn(getConversationSettings);
  const listMessagesFn = useServerFn(listMessages);
  const unlockHidden = useHiddenStore((s: any) => s.unlock);
  const ref = useRef<HTMLDivElement>(null);
  const requestIdRef = useRef(0);
  const searchCacheRef = useRef(new Map<string, { results: R[]; savedAt: number }>());
  // Cache only successfully verified codes in memory (never localStorage/sessionStorage).
  const verifiedSecretCodeCacheRef = useRef(new Map<string, { conversationId: string; savedAt: number }>());
  const [profileOpen, setProfileOpen] = useState(false);
  const [fullProfile, setFullProfile] = useState<any>(null);

  // Warm the exact query keys used by the chat route while navigation starts.
  // Message history is never prefetched for a PIN-locked chat; hidden chats are
  // prefetched only after the secret code has been verified in this session.
  const warmChat = useCallback((conversationId: string, verifiedHidden = false, prefetchMessages = true) => {
    void Promise.all([
      queryClient.fetchQuery({
        queryKey: ["conversation", conversationId],
        queryFn: () => getConversationFn({ data: { id: conversationId } }),
        staleTime: 30_000,
      }),
      queryClient.fetchQuery({
        queryKey: ["conv-settings", conversationId],
        queryFn: () => getSettingsFn({ data: { conversationId } }),
        // Share the settings result with the route on the next navigation.
        // The active chat still revalidates frequently for shared-lock changes.
        staleTime: 10_000,
      }),
    ]).then(async ([, settings]) => {
      const pinLocked = !!settings?.is_locked && !!settings?.pin_hash;
      const secretLocked = !!settings?.is_hidden && !!settings?.secret_code_hash;
      if (!prefetchMessages || pinLocked || (secretLocked && !verifiedHidden)) return;

      await queryClient.prefetchQuery({
        queryKey: ["messages", conversationId],
        queryFn: async () => {
          const page = await listMessagesFn({ data: { conversationId, limit: 100 } });
          queryClient.setQueryData(["messages-pagination", conversationId], {
            hasMoreOlder: page.hasMoreOlder,
            beforeCreatedAt: page.nextBeforeCreatedAt,
            beforeId: page.nextBeforeId,
          });
          return page.messages;
        },
        staleTime: 15_000,
      });
    }).catch((error) => {
      // Navigation must never wait for speculative prefetching to succeed.
      console.debug("[Gushu] Chat prefetch skipped", { conversationId, error });
    });
  }, [getConversationFn, getSettingsFn, listMessagesFn, queryClient]);

  const openProfile = useCallback(async (user: R) => {
    setProfileOpen(true);
    try {
      const { data } = await supabase
        .from("profiles")
        .select("id, username, display_name, avatar_url, bio, verified")
        .eq("id", user.id)
        .maybeSingle();
      if (data) setFullProfile(data);
    } catch {}
  }, []);

  useEffect(() => {
    const rawTerm = q.trim();
    const term = rawTerm.toLowerCase().replace(/[^a-z0-9_]/g, "");
    const requestId = ++requestIdRef.current;

    setCodeMatch(null);
    setSearchError(false);
    if (!rawTerm) {
      setResults([]);
      setLoading(false);
      return;
    }

    // Render matches from the preloaded directory immediately on every keystroke.
    // Server search still runs below to cover users beyond the preloaded page.
    const localMatches = term && directory
      ? directory.filter((user) => user.username.toLowerCase().includes(term)).slice(0, 10)
      : [];
    if (directory) {
      setResults(localMatches);
      setLoading(localMatches.length === 0);
    } else {
      setResults([]);
      setLoading(true);
    }

    // Keep recent server results in memory so revisiting a query stays instant.
    // Secret-code matches are deliberately never cached.
    const cached = searchCacheRef.current.get(rawTerm);
    const cacheIsFresh = !!cached && Date.now() - cached.savedAt < 30_000;
    if (cacheIsFresh) {
      setResults((current) => {
        const merged = [...current, ...cached!.results];
        return Array.from(new Map(merged.map((user) => [user.id, user])).values()).slice(0, 10);
      });
      setLoading(false);
    }

    // Secret-code lookup runs independently from people search. Previously the
    // UI waited for BOTH requests, so a slow people-search response delayed a
    // successful hidden-chat match even when code verification had finished.
    let hiddenTimer: ReturnType<typeof setTimeout> | undefined;
    if (rawTerm.length >= 4) {
      const cachedCode = verifiedSecretCodeCacheRef.current.get(rawTerm);
      if (cachedCode && Date.now() - cachedCode.savedAt < 5 * 60_000) {
        setCodeMatch({ conversationId: cachedCode.conversationId, code: rawTerm, requiresRecheck: true });
      } else {
        hiddenTimer = setTimeout(() => {
          void findHidden({ data: { code: rawTerm } })
            .then((hidden) => {
              if (requestId !== requestIdRef.current) return;
              if (hidden?.found && hidden.conversationId) {
                verifiedSecretCodeCacheRef.current.set(rawTerm, {
                  conversationId: hidden.conversationId,
                  savedAt: Date.now(),
                });
                if (verifiedSecretCodeCacheRef.current.size > 10) {
                  const oldestKey = verifiedSecretCodeCacheRef.current.keys().next().value;
                  if (oldestKey) verifiedSecretCodeCacheRef.current.delete(oldestKey);
                }
                setCodeMatch({ conversationId: hidden.conversationId, code: rawTerm, requiresRecheck: false });
              } else {
                setCodeMatch(null);
              }
            })
            .catch(() => {
              // Keep normal people search usable if hidden-code lookup fails.
            });
        }, 70);
      }
    }

    const timer = setTimeout(async () => {
      if (!cacheIsFresh && localMatches.length === 0) setLoading(true);
      try {
        const found = cacheIsFresh
          ? cached!.results
          : await search({ data: { q: rawTerm } });
        if (requestId !== requestIdRef.current) return;
        setSearchError(false);
        const merged = [...found, ...localMatches];
        const unique = Array.from(new Map(merged.map((user) => [user.id, user])).values()).slice(0, 10);
        setResults(unique);
        searchCacheRef.current.set(rawTerm, { results: found, savedAt: Date.now() });
        if (searchCacheRef.current.size > 20) {
          const oldestKey = searchCacheRef.current.keys().next().value;
          if (oldestKey) searchCacheRef.current.delete(oldestKey);
        }
      } catch {
        if (requestId !== requestIdRef.current) return;
        if (localMatches.length === 0) setSearchError(true);
      } finally {
        if (requestId === requestIdRef.current) setLoading(false);
      }
    }, 160);

    return () => {
      clearTimeout(timer);
      if (hiddenTimer) clearTimeout(hiddenTimer);
    };
  }, [q, search, findHidden, directory]);

  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  async function start(user: R) {
    // A timed-out create request may still finish on the server. Reuse its
    // conversation ID on retries so we never intentionally create a second chat.
    if (openingUserRef.current) return;
    openingUserRef.current = user.id;
    setOpeningUserId(user.id);
    setOpeningFailedUserId(null);

    const cachedConversation = queryClient.getQueryData<any[]>(["conversations"])
      ?.find((item) => item.other?.id === user.id);
    let conversationId =
      retryConversationRef.current?.userId === user.id
        ? retryConversationRef.current.conversationId
        : cachedConversation?.id ?? null;
    let lastError: unknown = null;

    try {
      // One automatic retry, followed by a visible manual retry action.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          if (!conversationId) {
            const created = await withTimeout(
              create({ data: { otherUserId: user.id } }),
              12_000,
              "Conversation creation",
            );
            conversationId = created.id;
            retryConversationRef.current = { userId: user.id, conversationId };
          }

          // Warm non-sensitive chat metadata/settings while the access check
          // runs. Message history is still withheld until access is confirmed.
          warmChat(conversationId, false, false);

          const access = await withTimeout(
            checkAccess({ data: { conversationId } }),
            10_000,
            "Chat access check",
          );

          if (access.requiresSecretCode) {
            setSecretCodePrompt({ user, conversationId });
            setOpen(false);
            retryConversationRef.current = null;
            return;
          }

          // Start loading chat metadata and (when permitted) the latest messages
          // before the route mounts, so the first render can use warm cache data.
          warmChat(conversationId);

          const targetPath = `/app/c/${conversationId}`;
          try {
            await withTimeout(
              navigate({ to: "/app/c/$conversationId", params: { conversationId } }),
              12_000,
              "Chat navigation",
            );
          } catch (navigationError) {
            // Router navigation may have completed even if a transition promise
            // stalled. Do not navigate away from a route that is already active.
            if (!window.location.pathname.includes(targetPath)) throw navigationError;
          }

          setQ("");
          setOpen(false);
          retryConversationRef.current = null;
          return;
        } catch (error) {
          lastError = error;
          if (attempt === 0) await wait(500);
        }
      }

      console.error("[Gushu] Chat opening failed after retry", {
        userId: user.id,
        conversationId,
        error: lastError,
      });
      retryConversationRef.current = { userId: user.id, conversationId };
      setOpeningFailedUserId(user.id);
      setOpen(true);
      toast.error("Opening failed. Tap Try again to reopen the chat.");
    } finally {
      openingUserRef.current = null;
      setOpeningUserId(null);
    }
  }

  async function openHiddenChat(match: { conversationId: string; code: string; requiresRecheck: boolean }) {
    // A cached match is only a fast UI hint. Re-verify against the server
    // before granting access so changed/removed codes cannot use stale cache.
    if (match.requiresRecheck) {
      try {
        const { valid } = await verifySecret({
          data: { conversationId: match.conversationId, code: match.code },
        });
        if (!valid) {
          verifiedSecretCodeCacheRef.current.delete(match.code);
          setCodeMatch(null);
          toast.error("Secret code has changed. Enter the current code.");
          return;
        }
      } catch {
        toast.error("Couldn't verify the secret code. Check your connection.");
        return;
      }
    }
    setQ("");
    setOpen(false);
    setCodeMatch(null);
    unlockHidden(match.conversationId);
    warmChat(match.conversationId, true);
    navigate({ to: "/app/c/$conversationId", params: { conversationId: match.conversationId } });
    toast.success("Hidden chat unlocked");
  }

  async function handleSecretCodeSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!secretCodePrompt || !secretCodeInput.trim()) return;
    setVerifying(true);
    try {
      const { valid } = await verifySecret({
        data: { conversationId: secretCodePrompt.conversationId, code: secretCodeInput.trim() },
      });
      if (valid) {
        setSecretCodePrompt(null);
        setSecretCodeInput("");
        unlockHidden(secretCodePrompt.conversationId);
        warmChat(secretCodePrompt.conversationId, true);
        navigate({ to: "/app/c/$conversationId", params: { conversationId: secretCodePrompt.conversationId } });
        toast.success("Hidden chat unlocked");
      } else {
        toast.error("Incorrect secret code");
      }
    } catch (err: any) {
      toast.error(err?.message ?? "Verification failed");
    } finally {
      setVerifying(false);
    }
  }

  return (
    <>
      <style>{`
        @keyframes search-chat-progress {
          0% { transform: translateX(-110%); }
          100% { transform: translateX(260%); }
        }
        @media (prefers-reduced-motion: reduce) {
          .search-chat-progress-motion { animation: none !important; }
        }
      `}</style>
      <div ref={ref} className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpeningFailedUserId(null);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          placeholder="..........😁"
          className="h-9 rounded-full bg-muted/40 pl-9 text-xs ring-1 ring-border focus-visible:ring-foreground/30"
        />
        {open && q.trim() && (
          <div className="animate-in-scale absolute left-0 right-0 top-full z-[100] mt-2 max-h-80 overflow-y-auto rounded-2xl border border-border/80 bg-popover/95 p-2 text-popover-foreground shadow-[0_20px_50px_-20px_color-mix(in_srgb,var(--foreground),transparent_35%)] backdrop-blur-xl">
            {loading && (
              <div className="flex items-center justify-center gap-2 p-4 text-xs text-muted-foreground">
                <Loader2 className="size-3 animate-spin" />
                <span>Finding people</span>
              </div>
            )}
            {!loading && searchError && (
              <div className="p-5 text-center text-xs text-muted-foreground" role="status">
                <Search className="mx-auto mb-2 size-4 opacity-50" />
                Search is temporarily unavailable. Check your connection and try again.
              </div>
            )}
            {!loading && !searchError && results.length === 0 && !codeMatch && (
              <div className="p-5 text-center text-xs text-muted-foreground" role="status">
                <Search className="mx-auto mb-2 size-4 opacity-50" />
                No matching people found
              </div>
            )}
            {codeMatch && (
              <button
                onClick={() => void openHiddenChat(codeMatch)}
                className="interactive-row flex w-full items-center gap-3 rounded-xl bg-amber-500/10 p-2.5 text-left ring-1 ring-amber-500/30"
              >
                <div className="flex size-8 items-center justify-center rounded-full bg-amber-500/20">
                  <Lock className="size-4 text-amber-500" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <Eye className="size-3 text-amber-500" />
                    <span className="truncate text-sm font-medium text-amber-600 dark:text-amber-400">
                      Unlock Hidden Chat
                    </span>
                  </div>
                  <div className="truncate text-[11px] text-muted-foreground">
                    Secret code matched
                  </div>
                </div>
              </button>
            )}
            {results.map((u, idx) => (
              <div
                key={u.id}
                role="button"
                tabIndex={openingUserId ? -1 : 0}
                aria-disabled={!!openingUserId}
                aria-label={`Open chat with ${u.display_name ?? u.username}`}
                onClick={() => void start(u)}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    void start(u);
                  }
                }}
                className={cn(
                  "interactive-row group relative flex w-full cursor-pointer items-center gap-3 overflow-hidden rounded-xl p-2.5 text-left animate-in-fade transition-[background-color,transform,box-shadow] duration-200 ease-out hover:bg-muted/70 active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
                  idx < 5 && `stagger-${idx + 1}`,
                  openingUserId === u.id && "bg-primary/10 shadow-sm scale-[0.995]",
                  openingUserId && openingUserId !== u.id && "pointer-events-none opacity-55",
                )}
              >
                <button
                  type="button"
                  className="relative z-10 shrink-0 rounded-full transition-transform duration-200 hover:scale-[1.04] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                  onClick={(event) => { event.stopPropagation(); openProfile(u); }}
                  aria-label={`View ${u.display_name ?? u.username}'s profile`}
                >
                  <Avatar name={u.display_name ?? u.username} url={u.avatar_url} size={32} />
                </button>
                <div className="min-w-0 flex-1 px-1 py-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-medium">
                      {u.display_name ?? u.username}
                    </span>
                    {u.verified && <VerifiedBadge size={12} />}
                  </div>
                  <div className="truncate text-[11px] text-muted-foreground transition-colors group-hover:text-primary">@{u.username}</div>
                  {openingFailedUserId === u.id && (
                    <div className="mt-1 flex items-center gap-2 text-[11px] text-red-500" role="alert">
                      <span>Opening failed</span>
                      <button
                        type="button"
                        className="font-semibold underline underline-offset-2 hover:no-underline"
                        onClick={(event) => {
                          event.stopPropagation();
                          void start(u);
                        }}
                      >
                        Try again
                      </button>
                    </div>
                  )}
                </div>
                {openingUserId === u.id && (
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] overflow-hidden bg-primary/15" aria-label="Opening chat" role="progressbar">
                    <div className="h-full w-2/5 rounded-full bg-gradient-to-r from-primary/60 via-primary to-primary/60 animate-[search-chat-progress_1.05s_ease-in-out_infinite]" />
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {fullProfile && (
        <ProfileView
          user={fullProfile}
          open={profileOpen}
          onOpenChange={setProfileOpen}
        />
      )}

      {/* Secret Code Prompt Modal */}
      {secretCodePrompt && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-background/60 backdrop-blur-sm p-4">
          <div className="w-full max-w-sm rounded-2xl border border-border bg-card p-6 shadow-2xl">
            <div className="mb-4 flex items-center gap-2">
              <KeyRound className="size-5 text-amber-400" />
              <h3 className="font-display text-lg text-foreground">Secret Code Required</h3>
            </div>
            <p className="mb-4 text-sm text-muted-foreground">
              This chat is protected with a secret code. Enter it to access the conversation.
            </p>
            <form onSubmit={handleSecretCodeSubmit} className="space-y-3">
              <Input
                type="text"
                value={secretCodeInput}
                onChange={(e) => setSecretCodeInput(e.target.value)}
                placeholder="Enter secret code"
                className="h-10 bg-muted/40 border-border text-foreground"
                autoFocus
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => { setSecretCodePrompt(null); setSecretCodeInput(""); }}
                  className="flex-1 rounded-xl bg-muted py-2.5 text-sm text-muted-foreground hover:bg-muted/80 transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={verifying || !secretCodeInput.trim()}
                  className="flex-1 rounded-xl bg-foreground py-2.5 text-sm font-medium text-background hover:opacity-90 transition-opacity disabled:opacity-50"
                >
                  {verifying ? <Loader2 className="mx-auto size-4 animate-spin" /> : "Unlock"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
