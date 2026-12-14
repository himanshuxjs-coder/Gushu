import { createFileRoute, Link, Outlet, useLocation, useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useRef, useState, useCallback, useMemo } from "react";
import { App as CapacitorApp } from "@capacitor/app";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { LogOut, Settings as SettingsIcon, Shield, CircleAlert as AlertCircle, RefreshCw, Loader as Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Logo, Wordmark } from "@/components/logo";
import { ThemeToggle } from "@/components/theme-toggle";
import { Avatar } from "@/components/avatar";
import { UserSearch } from "@/components/user-search";
import { ConversationList } from "@/components/conversation-list";
import { MysteryCountdown } from "@/components/mystery-countdown";
import { ProfileView } from "@/components/profile-view";
import { Button } from "@/components/ui/button";
import { listMyConversations } from "@/lib/conversations.functions";
import { getIncognito } from "@/lib/privacy.functions";
import { getSearchDirectory } from "@/lib/profiles.functions";
import { amIAdmin } from "@/lib/admin.functions";
import { initializeGlobalNotifications, setActiveConversationId, unregisterPushNotifications } from "@/lib/notification-service";
import { toast } from "sonner";
import { cn, debounceInvalidation } from "@/lib/utils";
import { subscribeWithReconnect } from "@/lib/realtime-utils";
import {
  readCachedConversations,
  writeCachedConversations,
} from "@/lib/local-chat-cache";

export const Route = createFileRoute("/_authenticated/app")({
  component: AppShell,
});

function AppShell() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const listFn = useServerFn(listMyConversations);
  const isAdminFn = useServerFn(amIAdmin);
  const getIncognitoFn = useServerFn(getIncognito);
  const searchDirectoryFn = useServerFn(getSearchDirectory);
  const channelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  const profileChannelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  const notifCleanupRef = useRef<(() => void) | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [fullProfile, setFullProfile] = useState<any>(null);
  const [refreshing, setRefreshing] = useState(false);

  const meQuery = useQuery({
    queryKey: ["me"],
    queryFn: async () => {
      const { data } = await supabase.auth.getSession();
      const u = data.session?.user;
      if (!u) return null;
      if (!navigator.onLine) {
        return {
          id: u.id,
          email: u.email ?? null,
          username: u.email?.split("@")[0] ?? "you",
          avatar_url: null,
          verified: false,
        };
      }
      const { data: prof } = await supabase
        .from("profiles")
        .select("username, avatar_url, verified")
        .eq("id", u.id)
        .maybeSingle();
      return {
        id: u.id,
        email: u.email ?? null,
        username: prof?.username ?? u.email?.split("@")[0] ?? "you",
        avatar_url: prof?.avatar_url ?? null,
        verified: prof?.verified ?? false,
      };
    },
    staleTime: 60000,
  });

  const openProfile = useCallback(async () => {
    if (!meQuery.data) return;
    setProfileOpen(true);
    try {
      const { data } = await supabase
        .from("profiles")
        .select("id, username, display_name, avatar_url, bio, verified, last_seen_at, created_at")
        .eq("id", meQuery.data.id)
        .maybeSingle();
      if (data) setFullProfile(data);
    } catch {}
  }, [meQuery.data]);

  const incognitoQuery = useQuery({
    queryKey: ["incognito"],
    queryFn: () => getIncognitoFn({ data: undefined as any }),
  });

  const me = meQuery.data;
  const meId = me?.id;
  const location = useLocation();
  const params = useParams({ strict: false }) as { conversationId?: string };
  const hasActiveConversation = !!params.conversationId;

  useEffect(() => {
    const listener = CapacitorApp.addListener("backButton", ({ canGoBack }) => {
      const isInboxRoot = location.pathname === "/app" || location.pathname === "/app/";

      if (!isInboxRoot && canGoBack) {
        window.history.back();
        return;
      }

      if (!isInboxRoot) {
        void navigate({ to: "/app", replace: true });
        return;
      }

      void CapacitorApp.exitApp();
    });

    return () => {
      void listener.then((handle) => handle.remove());
    };
  }, [location.pathname, navigate]);

  const invalidateConversations = useCallback(() => {
    debounceInvalidation(queryClient, [["conversations"]]);
  }, [queryClient]);

  useEffect(() => {
    const isChatRoute = /^\/app\/c\//.test(location.pathname);
    const match = location.pathname.match(/\/app\/c\/([^/?#]+)/);
    const conversationId = match?.[1] ?? null;
    (window as Window & { __GUSHU_CHAT_OPEN__?: boolean }).__GUSHU_CHAT_OPEN__ = isChatRoute;
    setActiveConversationId(conversationId);

    if (!meId || !conversationId) {
      return () => {
        (window as Window & { __GUSHU_CHAT_OPEN__?: boolean }).__GUSHU_CHAT_OPEN__ = false;
        setActiveConversationId(null);
      };
    }

    // Keep the server-side push trigger aware of the exact chat being viewed.
    // A heartbeat is required because push delivery happens in Postgres, not in
    // this browser tab; the trigger suppresses FCM while this row is fresh.
    let disposed = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

    const syncActiveConversation = async () => {
      if (disposed) return;
      if (document.visibilityState !== "visible" || !document.hasFocus()) {
        await supabase.rpc("clear_active_conversation", { p_conversation_id: conversationId });
        return;
      }
      const { error } = await supabase.rpc("set_active_conversation", {
        p_conversation_id: conversationId,
      });
      if (error) console.warn("[Notifications] Could not sync active chat:", error);
    };

    void syncActiveConversation();
    heartbeatTimer = setInterval(() => void syncActiveConversation(), 15000);
    const handleVisibility = () => void syncActiveConversation();
    const handleWindowFocus = () => void syncActiveConversation();
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("focus", handleWindowFocus);
    window.addEventListener("blur", handleWindowFocus);

    return () => {
      disposed = true;
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("focus", handleWindowFocus);
      window.removeEventListener("blur", handleWindowFocus);
      void supabase.rpc("clear_active_conversation", { p_conversation_id: conversationId });
      (window as Window & { __GUSHU_CHAT_OPEN__?: boolean }).__GUSHU_CHAT_OPEN__ = false;
      setActiveConversationId(null);
    };
  }, [location.pathname, meId]);

  useEffect(() => {
    if (!meId) return;
    notifCleanupRef.current = initializeGlobalNotifications(meId, () => {
      invalidateConversations();
    });
    return () => {
      if (notifCleanupRef.current) {
        notifCleanupRef.current();
        notifCleanupRef.current = null;
      }
    };
  }, [invalidateConversations, meId]);

  const conversations = useQuery({
    queryKey: ["conversations"],
    queryFn: async () => {
      // On a cold launch, paint the last inbox immediately from IndexedDB and
      // reconcile it in the background. Once React Query has data, normal
      // invalidations fetch fresh server data directly.
      if (meId && queryClient.getQueryData(["conversations"]) === undefined) {
        const cached = await readCachedConversations(meId).catch(() => null);
        if (cached !== null) {
          if (navigator.onLine) {
            window.setTimeout(() => {
              void queryClient.invalidateQueries({
                queryKey: ["conversations"],
                exact: true,
                refetchType: "active",
              });
            }, 50);
          }
          return cached;
        }
      }

      try {
        if (!navigator.onLine && meId) {
          const cached = await readCachedConversations(meId);
          if (cached !== null) return cached;
        }
        return await listFn({ data: undefined as any });
      } catch (error) {
        if (meId) {
          const cached = await readCachedConversations(meId);
          if (cached !== null) return cached;
        }
        throw error;
      }
    },
    enabled: meQuery.isSuccess && !!me,
    retry: 2,
    staleTime: 60000,
    gcTime: 30 * 60_000,
    // The inbox is updated by Realtime and reconciled only on resume/reconnect.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  // One inbox sync when the app resumes or connectivity returns; never poll.
  useEffect(() => {
    let syncTimer: ReturnType<typeof setTimeout> | null = null;
    const syncInboxOnReturn = () => {
      if (document.visibilityState !== "visible") return;
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = setTimeout(() => {
        // Reconcile the active chat as well as the inbox when returning from
        // offline/background. Realtime may not report a disconnect if the OS
        // suspended the WebSocket while the app was asleep.
        void queryClient.invalidateQueries({
          queryKey: ["conversations"],
          exact: true,
          refetchType: "active",
        });
        void queryClient.invalidateQueries({
          queryKey: ["messages"],
          refetchType: "active",
        });
      }, 150);
    };
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) syncInboxOnReturn();
    };

    document.addEventListener("visibilitychange", syncInboxOnReturn);
    window.addEventListener("pageshow", handlePageShow);
    window.addEventListener("online", syncInboxOnReturn);
    return () => {
      if (syncTimer) clearTimeout(syncTimer);
      document.removeEventListener("visibilitychange", syncInboxOnReturn);
      window.removeEventListener("pageshow", handlePageShow);
      window.removeEventListener("online", syncInboxOnReturn);
    };
  }, [queryClient]);

  useEffect(() => {
    if (!meId) return;
    let cancelled = false;
    void readCachedConversations(meId)
      .then((cached) => {
        if (cancelled || !cached) return;
        queryClient.setQueryData(["conversations"], (current: any) =>
          Array.isArray(current) ? current : cached,
        );
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [meId, queryClient]);

  useEffect(() => {
    if (!meId || !Array.isArray(conversations.data)) return;
    void writeCachedConversations(meId, conversations.data).catch(() => {});
  }, [conversations.data, meId]);

  // Load searchable usernames alongside the inbox. Results are filtered locally while typing,
  // with the authenticated server search retained as a fallback for the full user base.
  const searchDirectory = useQuery({
    queryKey: ["search-directory", meId],
    queryFn: () => searchDirectoryFn({ data: undefined as any }),
    enabled: !!meId,
    staleTime: 5 * 60_000,
    gcTime: 30 * 60_000,
    retry: 1,
    refetchOnWindowFocus: false,
  });

  const conversationList = useMemo(() => conversations.data ?? [], [conversations.data]);

  const isAdminQ = useQuery({
    queryKey: ["amIAdmin"],
    queryFn: () => isAdminFn({ data: undefined as any }),
    enabled: !!me,
  });


  // Single realtime channel for app-level updates
  useEffect(() => {
    if (channelRef.current) {
      supabase.removeChannel(channelRef.current);
      channelRef.current = null;
    }

    const ch = supabase
      .channel("app-feed", { config: { broadcast: { self: true } } })
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, (payload) => {
        const message = payload.new as any;
        if (!message) return;
        queryClient.setQueryData(["conversations"], (old: any) => {
          if (!Array.isArray(old)) return old;
          return old.map((conv: any) => {
            if (conv.id !== message.conversation_id) return conv;
            const incomingIsNewest = !conv.last?.created_at
              || new Date(message.created_at).getTime() >= new Date(conv.last.created_at).getTime();
            return {
              ...conv,
              ...(incomingIsNewest ? {
                last: {
                  content: message.content,
                  message_type: message.message_type,
                  created_at: message.created_at,
                  sender_id: message.sender_id,
                },
                last_message_at: message.created_at,
              } : {}),
            };
          });
        });
        // Never derive an unread total by blindly adding one: Realtime can
        // redeliver events, and read receipts may race with INSERT delivery.
        // Reconcile against the server's authoritative per-conversation count.
        debounceInvalidation(queryClient, [["conversations"]], 250);
      })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "messages" }, (payload) => {
        const message = payload.new as any;
        if (!message) return;
        queryClient.setQueryData(["conversations"], (old: any) => {
          if (!Array.isArray(old)) return old;
          return old.map((conv: any) => {
            if (conv.id !== message.conversation_id) return conv;
            if (!conv.last) return conv;
            if (new Date(conv.last.created_at).getTime() < new Date(message.created_at).getTime()) return conv;
            return {
              ...conv,
              last: {
                content: message.content,
                message_type: message.message_type,
                created_at: message.created_at,
                sender_id: message.sender_id,
              },
            };
          });
        });
        // UPDATE includes read-receipt changes. Re-fetching recalculates the
        // unread badge after messages are marked as seen/read.
        debounceInvalidation(queryClient, [["conversations"]], 250);
      })
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "messages" }, () => {
        // Refresh conversation previews when messages are deleted (e.g. expiry purge)
        debounceInvalidation(queryClient, [["conversations"]], 1000);
      })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "conversations" }, (payload) => {
        const convUpdate = payload.new as any;
        queryClient.setQueryData(["conversations"], (old: any) => {
          if (!Array.isArray(old)) return old;
          return old.map((conv: any) => (conv.id === convUpdate.id ? { ...conv, last_message_at: convUpdate.last_message_at } : conv));
        });
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "conversation_settings" }, () => {
        debounceInvalidation(queryClient, [["conversations"]], 500);
      });

    subscribeWithReconnect(ch, () => {
      invalidateConversations();
      // The app-feed socket can recover before/without the chat socket.
      // Sync the active chat so messages sent during the gap are recovered.
      void queryClient.invalidateQueries({
        queryKey: ["messages"],
        refetchType: "active",
      });
    });
    channelRef.current = ch;

    return () => {
      if (channelRef.current) {
        supabase.removeChannel(channelRef.current);
        channelRef.current = null;
      }
    };
  }, [queryClient, meId]);

  // Realtime profile updates for conversation list (online/offline/last-seen, display_name, avatar)
  useEffect(() => {
    if (profileChannelRef.current) {
      supabase.removeChannel(profileChannelRef.current);
      profileChannelRef.current = null;
    }
    const ch = supabase
      .channel("profiles-feed")
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "profiles" }, (payload) => {
        const prof = payload.new as any;
        queryClient.setQueryData(["conversations"], (old: any) => {
          if (!Array.isArray(old)) return old;
          return old.map((conv: any) =>
            conv.other?.id === prof.id
              ? { ...conv, other: { ...conv.other, ...prof } }
              : conv,
          );
        });
      });

    subscribeWithReconnect(ch);
    profileChannelRef.current = ch;
    return () => {
      if (profileChannelRef.current) {
        supabase.removeChannel(profileChannelRef.current);
        profileChannelRef.current = null;
      }
    };
  }, [queryClient]);

  useEffect(() => {
    const totalUnread = (conversations.data ?? [])
      .filter((c: any) => !c.hidden)
      .reduce((n: number, c: any) => n + c.unread, 0);
    document.title = totalUnread > 0 ? `(${totalUnread}) Gushu` : "Gushu";
  }, [conversations.data]);

  async function refreshConversations() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await queryClient.invalidateQueries({ queryKey: ["conversations"], exact: true });
      await queryClient.invalidateQueries({ queryKey: ["me"], exact: true });
      await queryClient.refetchQueries({ queryKey: ["conversations"], exact: true, type: "active" });
      await queryClient.refetchQueries({ queryKey: ["me"], exact: true, type: "active" });
      toast.success("Conversations refreshed");
    } catch {
      toast.error("Failed to refresh conversations");
    } finally {
      setRefreshing(false);
    }
  }

  async function signOut() {
    await queryClient.cancelQueries();
    queryClient.clear();
    await unregisterPushNotifications();
    await supabase.auth.signOut({ scope: "local" });
    toast.success("Signed out");
    navigate({ to: "/auth", replace: true });
  }

  return (
    <div className="app-shell flex h-dvh min-h-0 w-full min-w-0 max-w-full overflow-hidden text-foreground">
      <aside
        className={cn(
          "app-sidebar flex shrink-0 flex-col border-r border-border transition-all duration-300 ease-in-out",
          "fixed inset-y-0 left-0 z-20 w-full md:relative md:w-80",
          hasActiveConversation ? "-translate-x-full md:translate-x-0" : "translate-x-0",
        )}
      >
        <div className="app-sidebar-header section-reveal relative z-50 border-b border-border/70 p-5">
          <div className="mb-5 flex items-center justify-between">
            <Link to="/app" className="flex items-center gap-2">
              <Logo size={28} />
              <Wordmark className="text-xl text-foreground" />
            </Link>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={refreshing ? "Refreshing chats" : "Refresh chats"}
                onClick={() => {
                  void refreshConversations();
                }}
                disabled={refreshing}
                className={cn(
                  "relative overflow-hidden rounded-xl border border-white/10 bg-white/5 text-muted-foreground transition-all duration-300 hover:border-white/20 hover:bg-white/10 hover:text-foreground active:scale-95",
                  refreshing && "cursor-wait border-amber-400/30 bg-amber-400/10 text-amber-300"
                )}
              >
                <span className={cn("flex items-center justify-center transition-all duration-300", refreshing && "animate-[spin_1s_linear_infinite]")}>
                  {refreshing ? <Loader2 className="size-4" /> : <RefreshCw className="size-4" />}
                </span>
              </Button>
              <ThemeToggle />
              <Link to="/settings">
                <Button variant="ghost" size="icon" aria-label="Settings" className="tactile-control text-muted-foreground hover:text-foreground hover:bg-muted">
                  <SettingsIcon className="size-4" />
                </Button>
              </Link>
              {isAdminQ.data?.admin && (
                <Link to="/admin">
                  <Button variant="ghost" size="icon" aria-label="Admin" className="text-amber-400 hover:bg-amber-400/10">
                    <Shield className="size-4" />
                  </Button>
                </Link>
              )}
              <Button
                variant="ghost"
                size="icon"
                aria-label="Sign out"
                onClick={signOut}
                className="text-red-400 hover:text-red-500 hover:bg-red-500/10 transition-all duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)] hover:scale-110 active:scale-90"
              >
                <LogOut className="size-4" />
              </Button>
            </div>
          </div>
          <UserSearch directory={searchDirectory.data ?? null} />
        </div>

        <nav className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden no-scrollbar">
          {conversations.isError && (
            <div className="flex flex-col items-center justify-center gap-2 p-6 text-center text-sm text-red-400">
              <AlertCircle className="size-5" />
              <p>
                Failed to load conversations{conversations.error?.message ? `: ${conversations.error.message}` : ""}
              </p>
              <button
                onClick={() => conversations.refetch()}
                className="text-xs underline underline-offset-2 hover:no-underline"
              >
                Try again
              </button>
            </div>
          )}
          {!conversations.isError && (
            <ConversationList
              items={conversations.data ?? []}
              loading={conversations.isLoading}
              showHidden={false}
            />
          )}
        </nav>

        <div className="mystery-countdown-placement">
          <MysteryCountdown />
        </div>

        <div className="section-reveal border-t border-border/70 bg-card/45 p-4 backdrop-blur-xl">
          <div className="flex items-center gap-3 cursor-pointer group" onClick={openProfile}>
            <div className="relative">
              <Avatar
                name={me?.username ?? "you"}
                url={me?.avatar_url}
                size={34}
                className="transition-all duration-300 group-hover:ring-2 group-hover:ring-primary/20"
              />
              {incognitoQuery.data?.incognito && (
                <span className="absolute -top-0.5 -right-0.5 grid size-3.5 place-items-center rounded-full bg-background">
                  <span className="text-[9px]">🥷</span>
                </span>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium text-foreground group-hover:text-primary transition-colors">
                @{me?.username ?? "you"}
              </div>
              <div className="truncate text-[10px] uppercase tracking-widest text-muted-foreground">
                {incognitoQuery.data?.incognito ? "Incognito" : "Online"}
              </div>
            </div>
          </div>
        </div>
      </aside>

      <main
        className={cn(
          "app-main-surface relative flex min-h-0 flex-col transition-all duration-300 ease-in-out",
          "fixed inset-0 z-10 w-full min-w-0 md:relative md:w-auto md:flex-1",
          hasActiveConversation ? "translate-x-0" : "translate-x-full md:translate-x-0",
        )}
      >
        <Outlet />
      </main>

      {fullProfile && (
        <ProfileView user={fullProfile} open={profileOpen} onOpenChange={setProfileOpen} meId={me?.id} />
      )}
    </div>
  );
}
