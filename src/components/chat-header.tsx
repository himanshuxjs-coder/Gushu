import { useState, useEffect, useRef, useCallback } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Trash2, MoreVertical, EyeOff, Eye, Lock, StickyNote, Settings as SettingsIcon, Loader as Loader2, RefreshCw, CalendarDays } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Avatar } from "@/components/avatar";
import { ProfileView } from "@/components/profile-view";
import { Skeleton } from "@/components/ui/skeleton";
import { VerifiedBadge } from "@/components/verified-badge";
import { TypingIndicator } from "@/components/typing-indicator";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { ChatSettingsPanel } from "@/components/chat-settings-panel";
import { PrivateNotesDrawer } from "@/components/private-notes-drawer";
import { PinDialog } from "@/components/pin-dialog";
import { PremiumDropdownMenu, PremiumMenuItem, PremiumMenuSeparator } from "@/components/premium-dropdown-menu";
import { leaveConversation } from "@/lib/conversations.functions";
import { toggleConversationHidden, clearConversation, removeFromInbox, lockConversationForBoth } from "@/lib/conversation-settings.functions";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { verifyConversationPin } from "@/lib/conversation-settings.functions";
import { getUniversalDecoyConversation } from "@/lib/privacy.functions";
import { isOnline } from "@/lib/format";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

type Other = {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  verified: boolean;
  last_seen_at: string;
};

type Settings = {
  is_locked?: boolean;
  is_hidden?: boolean;
  expiry_seconds?: number | null;
  theme?: string;
  wallpaper_url?: string | null;
  pin_hash?: string | null;
  notification_enabled?: boolean;
  secret_code_hash?: string | null;
  cleared_at?: string | null;
};

interface ChatHeaderProps {
  conversationId: string;
  other: Other | null;
  onLeft: () => void;
  settings: Settings | null;
  onSettingsChange: (s: Partial<Settings>) => void;
  onUnlocked: () => void;
  onLocked: () => void;
  isUnlocked: boolean;
  isHiddenLocked?: boolean;
  loading?: boolean;
  hasSavedByMe?: boolean;
  otherIsViewing?: boolean;
  hasConversationActivity?: boolean;
  onLoadMessagesBetweenDates: (startDate: string, endDate: string) => Promise<void>;
  onRefreshLatestMessages: () => void;
  refreshingLatestMessages?: boolean;
  latestMessagesRefreshStatus?: string | null;
}

export function ChatHeader({
  conversationId,
  other,
  onLeft,
  settings,
  onSettingsChange,
  onUnlocked,
  onLocked,
  isUnlocked,
  isHiddenLocked,
  loading,
  hasSavedByMe,
  otherIsViewing = false,
  hasConversationActivity = false,
  onLoadMessagesBetweenDates,
  onRefreshLatestMessages,
  refreshingLatestMessages = false,
  latestMessagesRefreshStatus = null,
}: ChatHeaderProps) {
  const leave = useServerFn(leaveConversation);
  const hideFn = useServerFn(toggleConversationHidden);
  const clearFn = useServerFn(clearConversation);
  const removeFn = useServerFn(removeFromInbox);
  const lockBothFn = useServerFn(lockConversationForBoth);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [isTyping, setIsTyping] = useState(false);
  const typingClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [pinOpen, setPinOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [chatRefreshing, setChatRefreshing] = useState(false);
  const [dateRangeOpen, setDateRangeOpen] = useState(false);
  const [dateRangeStart, setDateRangeStart] = useState("");
  const [dateRangeEnd, setDateRangeEnd] = useState("");
  const [dateRangeLoading, setDateRangeLoading] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const verifyPin = useServerFn(verifyConversationPin);
  const getDecoyConversation = useServerFn(getUniversalDecoyConversation);
  const [profileOpen, setProfileOpen] = useState(false);
  const [fullProfile, setFullProfile] = useState<any>(null);
  const [alsoClearSaved, setAlsoClearSaved] = useState(false);
  const [, refreshPresenceClock] = useState(0);
  const isOtherOnline = otherIsViewing;
  const presenceStateRef = useRef<{ userId: string | null; viewing: boolean }>({
    userId: null,
    viewing: isOtherOnline,
  });
  const [awaySince, setAwaySince] = useState<number | null>(() =>
    other?.last_seen_at ? new Date(other.last_seen_at).getTime() : Date.now(),
  );
  const [awayMinutes, setAwayMinutes] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => refreshPresenceClock((value) => value + 1), 15_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!other) return;

    const previous = presenceStateRef.current;
    if (previous.userId !== other.id) {
      presenceStateRef.current = { userId: other.id, viewing: isOtherOnline };
      setAwaySince(
        isOtherOnline
          ? null
          : other.last_seen_at
            ? new Date(other.last_seen_at).getTime()
            : Date.now(),
      );
      return;
    }

    if (previous.viewing !== isOtherOnline) {
      presenceStateRef.current = { userId: other.id, viewing: isOtherOnline };
      setAwaySince(isOtherOnline ? null : Date.now());
    }
  }, [other, isOtherOnline]);

  useEffect(() => {
    if (isOtherOnline || awaySince === null) {
      setAwayMinutes(0);
      return;
    }

    const updateAwayMinutes = () => {
      setAwayMinutes(Math.max(0, Math.floor((Date.now() - awaySince) / 60000)));
    };

    updateAwayMinutes();
    const timer = setInterval(updateAwayMinutes, 30_000);
    return () => clearInterval(timer);
  }, [awaySince, isOtherOnline]);

  const formatAwayUnit = (value: number, unit: string) => `${value} ${unit}${value === 1 ? "" : "s"}`;
  const awayHours = Math.floor(awayMinutes / 60);
  const awayDays = Math.floor(awayMinutes / 1440);
  const remainingHours = Math.floor((awayMinutes % 1440) / 60);
  const remainingMinutes = awayMinutes % 60;
  const awayLabel = awayMinutes < 1
    ? "slept😴 just now"
    : awayMinutes < 60
      ? formatAwayUnit(awayMinutes, "min")
      : awayMinutes < 1440
        ? `${formatAwayUnit(awayHours, "hr")} ${formatAwayUnit(remainingMinutes, "min")}`
        : `${formatAwayUnit(awayDays, "day")} ${formatAwayUnit(remainingHours, "hr")} ${formatAwayUnit(remainingMinutes, "min")}`;

  const openProfile = useCallback(async () => {
    if (!other) return;
    setProfileOpen(true);
    try {
      const { data } = await supabase
        .from("profiles")
        .select("id, username, display_name, avatar_url, bio, verified")
        .eq("id", other.id)
        .maybeSingle();
      if (data) setFullProfile(data);
    } catch {}
  }, [other]);

  // Typing indicator: subscribe to realtime broadcast events
  // Fallback polling every 5s in case realtime events are missed
  useEffect(() => {
    const otherId = other?.id;
    if (!otherId) return;

    // Subscribe to the shared draft/typing broadcast channel
    const ch = supabase.channel(`draft:${conversationId}`, {
      config: { broadcast: { self: false } },
    });

    ch
      .on("broadcast", { event: "typing" }, (payload) => {
        const data = payload.payload as { userId: string } | null;
        if (!data || data.userId !== otherId) return;
        setIsTyping(true);
        if (typingClearTimerRef.current) clearTimeout(typingClearTimerRef.current);
        typingClearTimerRef.current = setTimeout(() => setIsTyping(false), 4000);
      })
      .on("broadcast", { event: "typing-clear" }, (payload) => {
        const data = payload.payload as { userId: string } | null;
        if (!data || data.userId !== otherId) return;
        setIsTyping(false);
        if (typingClearTimerRef.current) {
          clearTimeout(typingClearTimerRef.current);
          typingClearTimerRef.current = null;
        }
      })
      .subscribe();

    // Fallback: poll DB every 5s
    let intervalId: ReturnType<typeof setInterval> | null = null;
    const poll = async () => {
      try {
        const { data } = await supabase
          .from("typing_status")
          .select("user_id, typing_at")
          .eq("conversation_id", conversationId)
          .eq("user_id", otherId)
          .maybeSingle();
        const now = Date.now();
        const isActive = data ? now - new Date(data.typing_at).getTime() < 4000 : false;
        if (!isActive) setIsTyping(false);
      } catch {}
    };
    intervalId = setInterval(poll, 5000);

    return () => {
      supabase.removeChannel(ch);
      if (intervalId) clearInterval(intervalId);
      if (typingClearTimerRef.current) {
        clearTimeout(typingClearTimerRef.current);
        typingClearTimerRef.current = null;
      }
    };
  }, [conversationId, other?.id]);

  async function handleClearChat() {
    setBusy(true);
    try {
      await clearFn({ data: { conversationId, clearSaved: alsoClearSaved } });
      const clearedAt = new Date().toISOString();
      toast.success(alsoClearSaved ? "All messages cleared" : "Chat history cleared (saved kept)");
      queryClient.setQueryData(["conv-settings", conversationId], (old: any) => ({ ...old, cleared_at: clearedAt }));
      queryClient.setQueryData(["messages", conversationId], (old: any) => {
        if (!Array.isArray(old)) return old;
        const cutOff = new Date(clearedAt).getTime();
        return old.filter((msg: any) => {
          const isOlderThanClear = new Date(msg.created_at).getTime() <= cutOff;
          if (!isOlderThanClear) return true;
          if (alsoClearSaved) return false;
          return msg.is_saved === true || msg.saved_by_me === true;
        });
      });
      onSettingsChange({ cleared_at: clearedAt });
      setClearOpen(false);
    } catch (e: any) {
      toast.error(e?.message ?? "Clear failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveFromInbox() {
    setBusy(true);
    try {
      await removeFn({ data: { conversationId } });
      toast.success("Removed from inbox");
      navigate({ to: "/app" });
    } catch (e: any) {
      toast.error(e?.message ?? "Remove failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleHide() {
    const hidden = !settings?.is_hidden;
    try {
      await hideFn({ data: { conversationId, hidden } });
      queryClient.setQueryData(["conv-settings", conversationId], (old: any) => ({ ...old, is_hidden: hidden }));
      queryClient.setQueryData(["conversations"], (old: any) => {
        if (!Array.isArray(old)) return old;
        return old.map((conv: any) => (conv.id === conversationId ? { ...conv, hidden } : conv));
      });
      onSettingsChange({ is_hidden: hidden });
      toast.success(hidden ? "Conversation hidden" : "Conversation visible again");
    } catch (e: any) {
      toast.error(e?.message ?? "Failed");
    }
  }

  async function handleLockForBoth() {
    if (!settings?.pin_hash) {
      toast.error("Set your chat PIN before locking this conversation");
      return;
    }
    setBusy(true);
    try {
      await lockBothFn({ data: { conversationId } });
      onSettingsChange({ is_locked: true });
      onLocked();
      await queryClient.invalidateQueries({ queryKey: ["conv-settings", conversationId] });
      await queryClient.invalidateQueries({ queryKey: ["conversations"] });
      toast.success("Chat locked for both participants");
    } catch (e: any) {
      toast.error(e?.message ?? "Could not lock chat for both participants");
    } finally {
      setBusy(false);
    }
  }

  async function handlePinVerify(pin: string): Promise<boolean | void> {
    // Universal duress trigger: resolve this account's chat with the designated decoy user.
    if (pin === "000000") {
      const { conversationId: decoyConversationId } = await getDecoyConversation({ data: undefined as any });
      if (!decoyConversationId) return false;
      setPinOpen(false);
      await navigate({ to: "/app/c/$conversationId", params: { conversationId: decoyConversationId } });
      return true;
    }

    const { valid } = await verifyPin({ data: { conversationId, pin } });
    if (!valid) return false;
    onUnlocked();
    setPinOpen(false);
  }

  const toggleMenu = useCallback(() => {
    setMenuOpen((prev) => !prev);
  }, []);

  const isHidden = !!settings?.is_hidden;
  // Keep the other participant's name and username private until this chat's PIN is verified.
  const shouldMaskOther = !!isHiddenLocked || (!!settings?.is_locked && !!settings?.pin_hash && !isUnlocked);

  return (
    <>
      <header className="chat-header-shell relative z-10 flex h-16 shrink-0 items-center justify-between border-b border-border/70 px-4 backdrop-blur-xl sm:h-20 sm:px-6">
        {/* Aesthetic Brand Gradient Border (Bottom) */}
        <div
          className={cn(
            "absolute bottom-0 left-0 h-[2px] w-full origin-center brand-gradient transition-[transform,opacity,box-shadow] duration-700 ease-[cubic-bezier(0.22,1,0.36,1)]",
            otherIsViewing
              ? "scale-x-100 opacity-100 shadow-[0_0_25px_rgba(139,92,246,0.8)] animate-pulse"
              : "scale-x-0 opacity-0 shadow-none",
          )}
        />
        {loading || !other ? (
          <div className="flex min-w-0 items-center gap-3">
             <Button
              variant="ghost"
              size="icon"
              className="shrink-0 md:hidden"
              onClick={() => navigate({ to: "/app" })}
            >
              <ArrowLeft className="size-4" />
            </Button>
            <Skeleton className="size-9 shrink-0 rounded-full" />
            <div className="space-y-1.5">
              <Skeleton className="h-4 w-32" />
              <Skeleton className="h-3 w-20" />
            </div>
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex items-center gap-3">
              <Button
                variant="ghost"
                size="icon"
                className="shrink-0 md:hidden"
                onClick={() => navigate({ to: "/app" })}
                aria-label="Back to chats"
              >
                <ArrowLeft className="size-4" />
              </Button>
            </div>

            <div className="flex shrink-0 items-center">
              <button
                onClick={openProfile}
                className="shrink-0 cursor-pointer transition-all duration-300 hover:scale-105"
                aria-label="View profile"
              >
                <Avatar
                  name={other.display_name ?? other.username}
                  url={other.avatar_url}
                  size={36}
                  className={cn(
                    "size-9 shrink-0 transition-all duration-500",
                    isTyping
                      ? "ring-2 ring-primary shadow-[0_0_25px_rgba(139,92,246,0.8)] animate-pulse"
                      : isOnline(other.last_seen_at)
                        ? "ring-2 ring-primary/40 shadow-[0_0_15px_rgba(139,92,246,0.4)]"
                        : "ring-1 ring-white/10 shadow-[0_0_10px_rgba(255,255,255,0.05)]"
                  )}
                />
              </button>
            </div>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h2 className="truncate font-display text-base tracking-tight text-foreground sm:text-xl group-hover:text-primary transition-colors">
                  {shouldMaskOther ? "My AI" : other.display_name ?? other.username}
                </h2>
                {!shouldMaskOther && other.verified && <VerifiedBadge size={14} />}
                {settings?.pin_hash && (
                  <Lock className={`size-3 ${isUnlocked ? "text-emerald-400" : "text-amber-400"}`} />
                )}
                {isHidden && <EyeOff className="size-3 text-muted-foreground" />}
                {!shouldMaskOther && (
                  <span className="hidden rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground sm:inline">
                    @{other.username}
                  </span>
                )}
              </div>
              {hasConversationActivity && <p className="text-[11px] text-muted-foreground transition-all duration-300 opacity-100 h-auto">
                {isTyping ? (
                  <TypingIndicator className="inline-flex" />
                ) : isOtherOnline ? (
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-1.5 rounded-full bg-emerald-400" /> Online
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-1.5 rounded-full bg-muted-foreground/60" />
                    <span>Sleeping from😴 </span>
                    <span key={awayLabel} className="animate-in-fade transition-all duration-300">
                      {awayLabel === "just now" ? awayLabel : `${awayLabel} `}
                    </span>
                  </span>
                )}
              </p>}
            </div>
          </div>
        )}

        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="hidden md:inline-flex h-9 gap-2 px-3 text-xs text-muted-foreground hover:text-foreground"
            onClick={onRefreshLatestMessages}
            disabled={refreshingLatestMessages}
            aria-label="Check for new messages"
          >
            <RefreshCw className={cn("size-3.5", refreshingLatestMessages && "animate-spin")} />
            {refreshingLatestMessages ? "Checking…" : "Check new"}
          </Button>
          {latestMessagesRefreshStatus && !refreshingLatestMessages && (
            <span
              className="hidden max-w-[28vw] truncate text-[10px] text-muted-foreground md:inline sm:max-w-44 sm:text-[11px]"
              role="status"
              aria-live="polite"
              title={latestMessagesRefreshStatus}
            >
              {latestMessagesRefreshStatus}
            </span>
          )}
          {settings?.pin_hash && isUnlocked && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="shrink-0 text-amber-400 hover:bg-amber-400/10 hover:text-amber-300"
              onClick={handleLockForBoth}
              disabled={busy}
              aria-label="Lock chat for both participants"
              title="Lock chat for both participants"
            >
              <Lock className="size-4" />
            </Button>
          )}
          {/* Leave button */}
          <AlertDialog open={clearOpen} onOpenChange={setClearOpen}>
            <AlertDialogTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="shrink-0 gap-1.5 text-xs uppercase tracking-widest text-red-400 hover:bg-red-400/10 hover:text-red-400"
              >
                <Trash2 className="size-3.5" />
                <span className="hidden sm:inline">Clear</span>
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent className="border-border bg-card">
              <AlertDialogHeader>
                <AlertDialogTitle className="text-foreground">Clear chat history?</AlertDialogTitle>
                <AlertDialogDescription className="text-muted-foreground">
                  This will clear all messages and media in this conversation for YOU. The other person will still see the history. This action cannot be undone.
                </AlertDialogDescription>
                
                <div className="flex items-center space-x-2 py-4">
                  <Checkbox 
                    id="clearSaved" 
                    checked={alsoClearSaved} 
                    onCheckedChange={(v) => setAlsoClearSaved(!!v)}
                    disabled={!hasSavedByMe}
                    className="border-primary"
                  />
                  <Label 
                    htmlFor="clearSaved"
                    className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70 text-foreground cursor-pointer"
                  >
                    Also clear saved chats
                  </Label>
                  {!hasSavedByMe && (
                    <span className="text-xs text-muted-foreground">Only enabled when you have saved chats.</span>
                  )}
                </div>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel className="border-border bg-muted text-muted-foreground hover:bg-muted/80">Cancel</AlertDialogCancel>
                <AlertDialogAction
                  type="button"
                  onClick={handleClearChat}
                  disabled={busy}
                  className="bg-red-500 text-white hover:bg-red-500/90 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Clear Chat
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>


          {/* 3-dot menu button */}
          <Button
            ref={menuButtonRef}
            variant="ghost"
            size="icon"
            className="premium-button size-8 text-muted-foreground hover:text-foreground sm:size-9"
            onClick={toggleMenu}
            aria-label="More options"
            aria-expanded={menuOpen}
          >
            <MoreVertical className="size-4" />
          </Button>

          <PremiumDropdownMenu
            open={menuOpen}
            onClose={() => setMenuOpen(false)}
            triggerRef={menuButtonRef}
          >
            <PremiumMenuItem
              icon={<CalendarDays />}
              label="Load messages by date"
              description="Choose a date range to view"
              onClick={() => { setMenuOpen(false); setDateRangeOpen(true); }}
            />
            <PremiumMenuItem
              icon={<StickyNote />}
              label="Private Notes"
              onClick={() => { setMenuOpen(false); setNotesOpen(true); }}
            />
            <PremiumMenuItem
              icon={
                <span className={cn("flex items-center justify-center transition-all duration-300", chatRefreshing && "animate-[spin_1s_linear_infinite]")}>
                  {chatRefreshing ? <Loader2 className="size-4" /> : <RefreshCw className="size-4" />}
                </span>
              }
              label={chatRefreshing ? "Refreshing..." : "Refresh Chat"}
              description={chatRefreshing ? "Syncing latest messages" : "Reload conversation state"}
              disabled={chatRefreshing}
              variant={chatRefreshing ? "accent" : "default"}
              onClick={async () => {
                setMenuOpen(false);
                setChatRefreshing(true);
                try {
                  queryClient.invalidateQueries({ queryKey: ["messages", conversationId] });
                  queryClient.invalidateQueries({ queryKey: ["conversation", conversationId] });
                  queryClient.invalidateQueries({ queryKey: ["conv-settings", conversationId] });
                  queryClient.invalidateQueries({ queryKey: ["conversations"] });
                  await queryClient.refetchQueries({ queryKey: ["messages", conversationId] });
                  await queryClient.refetchQueries({ queryKey: ["conversation", conversationId] });
                  await queryClient.refetchQueries({ queryKey: ["conv-settings", conversationId] });
                  await queryClient.refetchQueries({ queryKey: ["conversations"] });
                } finally {
                  setChatRefreshing(false);
                }
              }}
            />
            <PremiumMenuItem
              icon={isHidden ? <Eye /> : <EyeOff />}
              label={isHidden ? "Unhide Conversation" : "Hide Conversation"}
              onClick={() => { setMenuOpen(false); handleToggleHide(); }}
            />
            <PremiumMenuItem
              icon={<Trash2 className="size-4" />}
              label="Remove from inbox"
              variant="destructive"
              onClick={() => { setMenuOpen(false); handleRemoveFromInbox(); }}
            />
            {settings?.pin_hash && !isUnlocked && (
              <PremiumMenuItem
                icon={<Lock />}
                label="Unlock Conversation"
                variant="accent"
                onClick={() => { setMenuOpen(false); setPinOpen(true); }}
              />
            )}
            <PremiumMenuSeparator />
            <PremiumMenuItem
              icon={<SettingsIcon />}
              label="Chat Settings"
              onClick={() => { setMenuOpen(false); setSettingsOpen(true); }}
            />
          </PremiumDropdownMenu>
        </div>
      </header>

      {dateRangeOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !dateRangeLoading) setDateRangeOpen(false); }}>
          <section role="dialog" aria-modal="true" aria-labelledby="load-date-title" className="w-full max-w-sm rounded-2xl border border-border bg-card p-5 shadow-2xl">
            <div className="mb-4 flex items-center gap-2"><CalendarDays className="size-5 text-primary" /><h2 id="load-date-title" className="text-base font-semibold">Load messages by date</h2></div>
            <p className="mb-4 text-sm text-muted-foreground">Select the start and end dates. Messages within this range will be loaded into the chat.</p>
            <div className="space-y-3">
              <label className="block text-xs font-medium text-muted-foreground">From date<input type="date" value={dateRangeStart} max={dateRangeEnd || undefined} onChange={(event) => setDateRangeStart(event.target.value)} className="mt-1.5 h-11 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground" /></label>
              <label className="block text-xs font-medium text-muted-foreground">To date<input type="date" value={dateRangeEnd} min={dateRangeStart || undefined} max={new Date().toISOString().slice(0, 10)} onChange={(event) => setDateRangeEnd(event.target.value)} className="mt-1.5 h-11 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground" /></label>
            </div>
            <div className="mt-5 flex gap-2">
              <Button variant="outline" className="flex-1" disabled={dateRangeLoading} onClick={() => setDateRangeOpen(false)}>Cancel</Button>
              <Button className="flex-1" disabled={!dateRangeStart || !dateRangeEnd || dateRangeStart > dateRangeEnd || dateRangeLoading} onClick={async () => { setDateRangeLoading(true); try { await onLoadMessagesBetweenDates(dateRangeStart, dateRangeEnd); setDateRangeOpen(false); } finally { setDateRangeLoading(false); } }}>
                {dateRangeLoading ? <><Loader2 className="mr-2 size-4 animate-spin" />Loading…</> : "Load messages"}
              </Button>
            </div>
          </section>
        </div>
      )}

      <ChatSettingsPanel
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        conversationId={conversationId}
        settings={settings}
        onSettingsChange={onSettingsChange}
      />

      <PrivateNotesDrawer
        open={notesOpen}
        onClose={() => setNotesOpen(false)}
        conversationId={conversationId}
      />

      {pinOpen && (
        <PinDialog
          open
          title="Human Verification!"
          description="This conversation is protected. Enter your 6-digit access code to continue."
          onSubmit={handlePinVerify}
          onCancel={() => setPinOpen(false)}
          errorMessage="You seems to be a robot. Enter '0' 6 times to prove you are a human."
        />
      )}

      {fullProfile && (
        <ProfileView
          user={fullProfile}
          open={profileOpen}
          onOpenChange={setProfileOpen}
        />
      )}
    </>
  );
}
