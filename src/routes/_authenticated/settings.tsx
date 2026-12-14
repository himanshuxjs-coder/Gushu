import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Loader as Loader2, Upload, Trash2, Shield, EyeOff, Lock, LogOut, Smartphone, MonitorCheck, MapPin, Clock3, ChevronDown, ExternalLink } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";
import { Logo } from "@/components/logo";
import { Avatar } from "@/components/avatar";
import { ThemeToggle } from "@/components/theme-toggle";
import { PinDialog } from "@/components/pin-dialog";
import { updateMyProfile } from "@/lib/profiles.functions";
import { setIncognito, getIncognito, setAppPin, hasAppPin, removeAppPin, verifyAppPin, setPanicLocked } from "@/lib/privacy.functions";
import { unregisterPushNotifications } from "@/lib/notification-service";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/settings")({
  component: SettingsPage,
});

function SettingsPage() {
  const queryClient = useQueryClient();
  const update = useServerFn(updateMyProfile);
  const getIncognitoFn = useServerFn(getIncognito);
  const setIncognitoFn = useServerFn(setIncognito);
  const hasAppPinFn = useServerFn(hasAppPin);
  const setAppPinFn = useServerFn(setAppPin);
  const removeAppPinFn = useServerFn(removeAppPin);
  const verifyAppPinFn = useServerFn(verifyAppPin);
  const setPanicFn = useServerFn(setPanicLocked);

  const [me, setMe] = useState<{
    id: string;
    username: string;
    display_name: string | null;
    bio: string | null;
    avatar_url: string | null;
    verified: boolean;
    created_at: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  // Privacy state
  const [incognito, setIncognitoState] = useState(false);
  const [appHasPin, setAppHasPin] = useState(false);
  const [sessions, setSessions] = useState<any[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [gpsBusy, setGpsBusy] = useState(false);
  const [sessionActionBusy, setSessionActionBusy] = useState<string | null>(null);
  const [expandedDevice, setExpandedDevice] = useState<string | null>(null);
  const [pinMode, setPinMode] = useState<"none" | "set" | "remove" | "panic">("none");

  async function refresh() {
    const { data } = await supabase.auth.getUser();
    if (!data.user) return;
    const { data: prof } = await supabase
      .from("profiles")
      .select("id, username, display_name, bio, avatar_url, verified, created_at")
      .eq("id", data.user.id)
      .maybeSingle();
    if (prof) setMe(prof);
  }

  useEffect(() => {
    refresh();
    getIncognitoFn({ data: undefined as any }).then((r) => setIncognitoState(r.incognito)).catch(() => {});
    hasAppPinFn({ data: undefined as any }).then((r) => setAppHasPin(r.hasPin)).catch(() => {});
    void registerCurrentDevice().finally(() => loadSessions());
  }, []);

  async function registerCurrentDevice() {
    try {
      let deviceKey = localStorage.getItem("gushu:device-install-id");
      if (!deviceKey) {
        if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
          deviceKey = crypto.randomUUID();
        } else {
          const bytes = new Uint8Array(16);
          crypto.getRandomValues(bytes);
          bytes[6] = (bytes[6] & 0x0f) | 0x40;
          bytes[8] = (bytes[8] & 0x3f) | 0x80;
          deviceKey = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"))
            .join("").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
        }
        localStorage.setItem("gushu:device-install-id", deviceKey);
      }
      const { error } = await supabase.rpc(
        "register_my_device_fingerprint" as any,
        { p_device_key: deviceKey } as any,
      );
      if (error) throw error;
    } catch (error) {
      // Session history remains usable with its browser/user-agent fallback.
      console.warn("[Gushu] Could not register this device identity:", error);
    }
  }

  async function loadSessions() {
    setSessionsLoading(true);
    try {
      const { data, error } = await supabase.rpc("get_my_session_activity" as any);
      if (error) throw error;
      setSessions((data ?? []).map((row: any) => {
        const ua = row.user_agent ?? "";
        return {
          id: row.session_id,
          device: /android|iphone|ipad|mobile/i.test(ua) ? "Mobile" : "Desktop",
          browser: getBrowser(ua),
          os: getOS(ua),
          loginDate: row.login_at,
          lastSeen: row.last_seen_at,
          ipAddress: row.ip_address,
          userAgent: ua,
          deviceKey: row.device_key ?? null,
          latitude: row.latitude,
          longitude: row.longitude,
          accuracy: row.accuracy_m,
          locationCapturedAt: row.location_captured_at,
          active: row.is_active,
          current: row.is_current,
          online: row.is_online === true,
        };
      }));
    } catch (error: any) {
      toast.error(error?.message ?? "Couldn't load session activity");
    } finally {
      setSessionsLoading(false);
    }
  }

  // Collapse repeated sign-ins from the same browser/device into one device card.
  // Keep each underlying session so its individual login time and sign-out action remain available.
  const deviceGroups = Array.from(
    sessions.reduce((groups: Map<string, any>, session: any) => {
      const key = session.deviceKey
        ? `device:${session.deviceKey}`
        : `ua:${session.userAgent || `${session.browser}|${session.os}|${session.device}`}`;
      const existing = groups.get(key);
      if (existing) {
        existing.sessions.push(session);
        existing.active = existing.active || session.active;
        existing.current = existing.current || session.current;
        existing.online = existing.online || session.online;
        if (session.current) existing.primary = session;
      } else {
        groups.set(key, {
          key,
          primary: session,
          sessions: [session],
          active: session.active,
          current: session.current,
          online: session.online,
        });
      }
      return groups;
    }, new Map()).values(),
  ).map((group: any) => ({
    ...group,
    sessions: group.sessions.sort((a: any, b: any) =>
      new Date(b.loginDate).getTime() - new Date(a.loginDate).getTime()
    ),
  }));

  async function updateGpsLocation() {
    if (typeof window === "undefined" || !window.isSecureContext) {
      toast.error("Location needs a secure HTTPS connection. Open Gushu using its HTTPS address.");
      return;
    }
    if (!navigator.geolocation) {
      toast.error("This browser or in-app webview doesn't provide location access.");
      return;
    }

    const requestPosition = (options: PositionOptions) =>
      new Promise<GeolocationPosition>((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, options);
      });

    setGpsBusy(true);
    try {
      let position: GeolocationPosition;
      try {
        position = await requestPosition({
          enableHighAccuracy: true,
          timeout: 22000,
          maximumAge: 0,
        });
      } catch (firstError: any) {
        // If satellite-level accuracy is unavailable, allow the device/browser's
        // network-assisted location provider to return a usable position.
        if (firstError?.code === 1) throw firstError;
        position = await requestPosition({
          enableHighAccuracy: false,
          timeout: 18000,
          maximumAge: 0,
        });
      }

      const { data, error } = await supabase.rpc(
        "save_my_session_location" as any,
        {
          p_latitude: position.coords.latitude,
          p_longitude: position.coords.longitude,
          p_accuracy_m: position.coords.accuracy,
        } as any,
      );
      if (error) throw error;
      if (data !== true) {
        throw new Error("Location was detected, but Gushu couldn't save the latest account location. Retry in a moment.");
      }

      toast.success("Latest account location updated");
      await loadSessions();
    } catch (error: any) {
      if (error?.code === 1) {
        toast.error("Location permission is blocked. Allow location for Gushu in your browser or device settings, then retry.");
      } else if (error?.code === 2) {
        toast.error("Your device couldn't determine a location. Turn on Location Services and try again.");
      } else if (error?.code === 3) {
        toast.error("Location request timed out. Move near a window or retry with Location Services enabled.");
      } else {
        toast.error(error?.message ?? "Couldn't get or save your location.");
      }
    } finally {
      setGpsBusy(false);
    }
  }

  async function logoutDevice(device: any) {
    if (!device?.active || sessionActionBusy) return;
    setSessionActionBusy(device.key);
    try {
      const otherSessions = device.sessions.filter((entry: any) => entry.active && !entry.current);
      for (const entry of otherSessions) {
        const { data, error } = await supabase.rpc(
          "revoke_my_session" as any,
          { p_session_id: entry.id } as any,
        );
        if (error) throw error;
        if (!data) throw new Error("One of this device's sessions could not be revoked");
      }

      if (device.current) {
        await unregisterPushNotifications();
        const { error } = await supabase.auth.signOut({ scope: "local" });
        if (error) throw error;
        toast.success("This device has been logged out");
        return;
      }

      toast.success("Device logged out");
      await loadSessions();
    } catch (error: any) {
      toast.error(error?.message ?? "Couldn't log out this device");
      await loadSessions();
    } finally {
      setSessionActionBusy(null);
    }
  }

  async function toggleIncognito(v: boolean) {
    try {
      await setIncognitoFn({ data: { incognito: v } });
      setIncognitoState(v);
      toast.success(v ? "Incognito mode enabled" : "Incognito mode disabled");
    } catch (e: any) {
      toast.error(e?.message ?? "Failed");
    }
  }

  async function handleSetPin(pin: string) {
    try {
      await setAppPinFn({ data: { pin } });
      setAppHasPin(true);
      toast.success("App PIN set");
      setPinMode("none");
    } catch (e: any) {
      toast.error(e?.message ?? "Failed to set PIN");
    }
  }

  async function handleRemovePin(pin: string): Promise<boolean | void> {
    const { valid } = await verifyAppPinFn({ data: { pin } });
    if (!valid) return false;
    await removeAppPinFn({ data: undefined as any });
    setAppHasPin(false);
    toast.success("App PIN removed");
    setPinMode("none");
  }

  async function handlePanicLock(pin: string): Promise<boolean | void> {
    const { valid } = await verifyAppPinFn({ data: { pin } });
    if (!valid) return false;
    await setPanicFn({ data: { locked: true } });

    // Cleanup push notifications before signing out this device only.
    await unregisterPushNotifications();

    await supabase.auth.signOut({ scope: "local" });
    toast.success("Gushu locked. Sign in to unlock.");
    setPinMode("none");
  }

  async function signOutEverywhere() {
    if (sessionActionBusy) return;
    setSessionActionBusy("all");
    try {
      await unregisterPushNotifications();
      const { error: tokenError } = await supabase.rpc("unregister_all_my_push_tokens" as any);
      if (tokenError) console.warn("[Gushu] Could not clear every push token before global logout:", tokenError);
      const { error } = await supabase.auth.signOut({ scope: "global" });
      if (error) throw error;
      toast.success("Signed out on every device");
    } catch (error: any) {
      toast.error(error?.message ?? "Couldn't sign out everywhere");
    } finally {
      setSessionActionBusy(null);
    }
  }

  async function save() {
    if (!me) return;
    setBusy(true);
    try {
      await update({ data: { display_name: me.display_name ?? "", bio: me.bio ?? "" } });
      toast.success("Profile saved");
      queryClient.invalidateQueries();
    } catch (e: any) {
      toast.error(e?.message ?? "Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function uploadAvatar(file: File) {
    if (!me) return;
    if (file.size > 2 * 1024 * 1024) return toast.error("Max 2 MB");
    setBusy(true);
    try {
      const ext = file.name.split(".").pop() || "png";
      const path = `${me.id}/avatar-${Date.now()}.${ext}`;
      const { error } = await supabase.storage
        .from("avatars")
        .upload(path, file, { upsert: true, contentType: file.type });
      if (error) throw error;
      await update({ data: { avatar_url: path } });
      toast.success("Avatar updated");
      await refresh();
      queryClient.invalidateQueries();
    } catch (e: any) {
      toast.error(e?.message ?? "Upload failed");
    } finally {
      setBusy(false);
    }
  }

  async function removeAvatar() {
    if (!me) return;
    setBusy(true);
    try {
      if (me.avatar_url) await supabase.storage.from("avatars").remove([me.avatar_url]);
      await update({ data: { avatar_url: null } });
      await refresh();
      queryClient.invalidateQueries();
    } catch (e: any) {
      toast.error(e?.message ?? "Remove failed");
    } finally {
      setBusy(false);
    }
  }

  if (!me) {
    return (
      <div className="grid min-h-screen place-items-center">
        <Loader2 className="size-4 animate-spin" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-50 border-b border-border/70 bg-background/90 backdrop-blur-2xl supports-[backdrop-filter]:bg-background/75">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center justify-between gap-2 px-3 sm:h-[68px] sm:gap-3 sm:px-6">
          <Link to="/app" className="group inline-flex size-10 shrink-0 items-center justify-center gap-2 rounded-xl border border-border/80 bg-card text-sm font-medium text-muted-foreground shadow-sm transition-all duration-200 hover:border-primary/30 hover:bg-accent hover:text-foreground active:scale-[0.97] sm:w-auto sm:px-3" aria-label="Back to chats">
            <ArrowLeft className="size-4 transition-transform duration-200 group-hover:-translate-x-0.5" />
            <span className="hidden sm:inline">Back to chats</span>
          </Link>
          <div className="flex min-w-0 flex-1 items-center justify-center gap-2.5 sm:flex-none">
            <div className="grid size-9 shrink-0 place-items-center rounded-xl border border-primary/15 bg-primary/[0.06] shadow-sm"><Logo size={23} /></div>
            <div className="min-w-0">
              <p className="font-display text-base font-semibold leading-tight tracking-tight sm:text-lg">Settings</p>
              <p className="hidden text-[10px] font-medium uppercase tracking-[0.18em] text-muted-foreground sm:block">Account & privacy</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center"><ThemeToggle /></div>
        </div>
      </header>

      <main className="relative mx-auto w-full max-w-5xl space-y-5 px-3 pb-10 pt-4 sm:space-y-9 sm:px-6 sm:py-9">
        {/* Settings overview */}
        <section className="relative isolate overflow-hidden rounded-2xl border border-border/80 bg-card shadow-sm sm:rounded-[26px]">
          <div className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_top_right,oklch(0.72_0.16_295/0.12),transparent_48%),linear-gradient(125deg,oklch(0.98_0.008_270),oklch(1_0_0)_58%)] dark:bg-[radial-gradient(ellipse_at_top_right,oklch(0.48_0.16_295/0.16),transparent_48%),linear-gradient(125deg,oklch(0.19_0.008_270),oklch(0.16_0.005_270)_58%)]" />
          <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6 sm:p-8">
            <div className="min-w-0">
              <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-primary/15 bg-primary/[0.06] px-3 py-1.5 text-[10px] font-semibold uppercase tracking-[0.17em] text-primary"><Shield className="size-3.5" />Account center</div>
              <h1 className="font-display text-[1.7rem] font-semibold tracking-tight sm:text-[2.6rem]">Make Gushu yours<span className="text-primary">.</span></h1>
              <p className="mt-2 max-w-xl text-sm leading-6 text-muted-foreground">Manage your profile, privacy and account security from one place.</p>
              <div className="mt-5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span className="rounded-lg border border-border/80 bg-background/70 px-2.5 py-1.5 font-medium text-foreground">@{me.username}</span>
                <span>Member since {new Date(me.created_at).toLocaleDateString()}</span>
                {me.verified && <span className="rounded-full border border-primary/15 bg-primary/[0.07] px-2.5 py-1 font-semibold text-primary">Verified account</span>}
              </div>
            </div>
            <div className="hidden size-[76px] shrink-0 place-items-center rounded-[22px] border border-primary/15 bg-background/70 text-primary shadow-sm sm:grid"><Shield className="size-8 stroke-[1.6]" /></div>
          </div>
        </section>

        {/* Profile section */}
        <div className="flex items-end justify-between gap-3 px-1 pt-1">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.22em] text-primary">01 · Account</p>
            <h2 className="mt-1 font-display text-xl font-semibold tracking-tight sm:text-2xl">Your profile</h2>
            <p className="mt-1 text-sm text-muted-foreground">How people see you on Gushu.</p>
          </div>
        </div>

        <section className="group rounded-2xl border border-border/80 bg-card p-4 shadow-sm transition-all duration-200 hover:border-primary/25 hover:shadow-md sm:rounded-[22px] sm:p-7">
          <div className="flex flex-col items-center gap-5 sm:flex-row">
            <Avatar name={me.display_name ?? me.username} url={me.avatar_url} size={72} />
            <div className="flex flex-1 flex-col gap-2 sm:flex-row">
              <label className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-primary/15 bg-primary px-4 py-2.5 text-xs font-semibold text-primary-foreground shadow-sm transition-all duration-200 hover:brightness-110 active:scale-[0.98]">
                <Upload className="size-3.5" /> Upload avatar
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  hidden
                  onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadAvatar(f); }}
                />
              </label>
              {me.avatar_url && (
                <Button variant="outline" size="sm" onClick={removeAvatar} className="gap-1.5">
                  <Trash2 className="size-3.5" /> Remove
                </Button>
              )}
            </div>
          </div>
        </section>

        <section className="space-y-4 rounded-2xl border border-border/80 bg-card p-4 shadow-sm transition-all duration-200 hover:border-primary/25 sm:space-y-5 sm:rounded-[22px] sm:p-7">
          <div className="space-y-1.5">
            <Label className="text-xs uppercase tracking-widest text-muted-foreground">Username</Label>
            <Input value={me.username} disabled />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs uppercase tracking-widest text-muted-foreground">Display name</Label>
            <Input value={me.display_name ?? ""} onChange={(e) => setMe({ ...me, display_name: e.target.value })} maxLength={40} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs uppercase tracking-widest text-muted-foreground">Bio</Label>
            <Textarea value={me.bio ?? ""} onChange={(e) => setMe({ ...me, bio: e.target.value })} rows={3} maxLength={280} />
          </div>
          <Button onClick={save} disabled={busy} className="h-10 min-w-32 gap-2 rounded-xl px-5 shadow-sm transition-all duration-200 active:scale-[0.98]">
            {busy ? <Loader2 className="size-4 animate-spin" /> : "Save changes"}
          </Button>
        </section>

        <div className="flex items-end justify-between gap-3 px-1 pt-2"><div><p className="text-[10px] font-bold uppercase tracking-[0.22em] text-primary">02 · Protection</p><h2 className="mt-1 font-display text-2xl font-semibold tracking-tight">Security & Privacy</h2><p className="mt-1 text-sm text-muted-foreground">Control your visibility and keep your account secure.</p></div><div className="hidden size-11 place-items-center rounded-2xl bg-primary/10 text-primary sm:grid"><Lock className="size-5" /></div></div>

        {/* Security & Privacy settings */}

        {/* Incognito Mode */}
        <section className="rounded-2xl border border-border/80 bg-card p-4 shadow-sm transition-all duration-200 hover:border-primary/25 hover:shadow-md sm:rounded-[22px] sm:p-6">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="mt-0.5 grid size-8 place-items-center rounded-full bg-muted">
                <EyeOff className="size-4 text-muted-foreground" />
              </div>
              <div>
                <p className="text-sm font-medium">Incognito Mode</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Hides your online status, last seen, typing indicator, and read receipts from everyone.
                </p>
              </div>
            </div>
            <Switch
              checked={incognito}
              onCheckedChange={toggleIncognito}
              className="mt-0.5 shrink-0"
            />
          </div>
        </section>

        {/* Panic Lock */}
        <section className="rounded-2xl border border-border/80 bg-card p-4 shadow-sm transition-all duration-200 hover:border-primary/25 hover:shadow-md sm:rounded-[22px] sm:p-6">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 grid size-8 place-items-center rounded-full bg-muted">
              <Lock className="size-4 text-muted-foreground" />
            </div>
            <div className="flex-1">
              <p className="text-sm font-medium">App PIN & Panic Lock</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Set a 6-digit PIN to lock the entire app instantly. Use "Lock Gushu" for privacy emergencies.
              </p>
              <div className="mt-4 flex flex-wrap gap-2.5">
                {!appHasPin ? (
                  <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setPinMode("set")}>
                    <Lock className="size-3.5" /> Set App PIN
                  </Button>
                ) : (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      className="gap-1.5 text-destructive hover:text-destructive"
                      onClick={() => setPinMode("remove")}
                    >
                      <Lock className="size-3.5" /> Remove PIN
                    </Button>
                    <Button
                      size="sm"
                      className="gap-1.5 bg-destructive text-destructive-foreground hover:bg-destructive/90"
                      onClick={() => setPinMode("panic")}
                    >
                      <Lock className="size-3.5" /> Lock Gushu Now
                    </Button>
                  </>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Hidden Chats shortcut */}
        <section className="rounded-2xl border border-border/80 bg-card p-4 shadow-sm transition-all duration-200 hover:border-primary/25 hover:shadow-md sm:rounded-[22px] sm:p-6">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 grid size-8 place-items-center rounded-full bg-muted">
              <EyeOff className="size-4 text-muted-foreground" />
            </div>
            <div className="flex-1">
              <p className="text-sm font-medium">Hidden Conversations</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Conversations you've hidden won't appear in your main inbox. Access them from here.
              </p>
              <Link
                to="/hidden-chats"
                className="mt-4 inline-flex h-10 items-center gap-2 rounded-xl border border-border bg-background px-4 text-xs font-semibold text-foreground shadow-sm transition-all duration-200 hover:border-primary/30 hover:bg-accent active:scale-[0.98]"
              >
                <EyeOff className="size-3.5" /> View Hidden Chats
              </Link>
            </div>
          </div>
        </section>

        {/* Active sessions and recent sign-ins */}
        <section className="rounded-2xl border border-border/80 bg-card p-4 shadow-sm transition-all duration-200 hover:border-primary/25 hover:shadow-md sm:rounded-[22px] sm:p-6">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 grid size-9 place-items-center rounded-xl bg-primary/10 text-primary">
              <MonitorCheck className="size-[18px]" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-col items-start justify-between gap-2 sm:flex-row sm:items-center">
                <div>
                  <p className="text-sm font-semibold sm:text-base">Sessions & sign-in history</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Devices currently signed in and sign-ins from the last 7 days.
                  </p>
                </div>
                <span className="rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2.5 py-1 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                  {deviceGroups.filter((device: any) => device.active).length} devices active
                </span>
              </div>

              <div className="mt-4 space-y-2.5">
                {sessionsLoading ? (
                  <div className="flex items-center gap-2 rounded-xl border border-border/70 bg-muted/20 p-4 text-xs text-muted-foreground">
                    <Loader2 className="size-4 animate-spin" /> Loading account sessions…
                  </div>
                ) : sessions.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border p-4 text-xs text-muted-foreground">
                    No session activity is available yet.
                  </div>
                ) : deviceGroups.map((device: any) => {
                  const session = device.primary;
                  const isExpanded = expandedDevice === device.key;
                  return (
                  <div
                    key={device.key}
                    className={cn(
                      "overflow-hidden rounded-2xl border border-border/80 bg-background/70 p-3 shadow-sm sm:p-4",
                      session.current && "border-primary/30 ring-1 ring-primary/15",
                    )}
                  >
                    <button
                      type="button"
                      className="flex w-full min-w-0 items-center gap-2.5 rounded-xl px-1 py-1 text-left sm:hidden"
                      aria-expanded={isExpanded}
                      onClick={() => setExpandedDevice(isExpanded ? null : device.key)}
                    >
                      <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/8 text-primary">
                        {session.device === "Mobile" ? <Smartphone className="size-[18px]" /> : <MonitorCheck className="size-[18px]" />}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="flex min-w-0 items-center gap-1.5 truncate text-xs font-semibold">
                          <span className={cn("size-2 shrink-0 rounded-full", device.online ? "bg-emerald-500" : "bg-red-500")} aria-label={device.online ? "Online now" : "Offline"} />
                          <span className="truncate">{session.browser} · {session.os}{session.current ? " · This device" : ""}</span>
                        </p>
                        <p className="mt-0.5 truncate text-[10px] text-muted-foreground">Last login: {new Date(session.loginDate).toLocaleString()}</p>
                        <p className="truncate text-[10px] text-muted-foreground">IP: {session.ipAddress || "Not available"}</p>
                      </div>
                      <ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition-transform", isExpanded && "rotate-180")} />
                    </button>
                    <div className={cn("hidden sm:block", isExpanded && "block")}>
                    <div className="flex min-w-0 items-start gap-2.5 sm:gap-3">
                      <div className="hidden size-9 shrink-0 place-items-center rounded-xl bg-primary/8 text-primary sm:grid sm:size-10">
                        {session.device === "Mobile"
                          ? <Smartphone className="size-[18px]" />
                          : <MonitorCheck className="size-[18px]" />}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="hidden flex-wrap items-center gap-1.5 sm:flex">
                          <span className={cn("size-2 shrink-0 rounded-full", device.online ? "bg-emerald-500" : "bg-red-500")} aria-label={device.online ? "Online now" : "Offline"} />
                          <p className="text-xs font-semibold leading-5 sm:text-sm">{session.browser} · {session.os}</p>
                          {session.current && <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[9px] font-bold text-primary">THIS DEVICE</span>}
                          <span className={cn(
                            "rounded-full px-2 py-0.5 text-[9px] font-bold",
                            session.active
                              ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                              : "bg-muted text-muted-foreground",
                          )}>{session.active ? "ACTIVE" : "SIGNED OUT"}</span>
                        </div>
                        <p className="mt-1 hidden items-center gap-1.5 text-[10px] leading-4 text-muted-foreground sm:flex">
                          <Clock3 className="size-3 shrink-0" />
                          <span className="min-w-0 break-words">Signed in {new Date(session.loginDate).toLocaleString()}</span>
                        </p>
                        <p className="mt-1 hidden items-start gap-1.5 text-[10px] leading-4 text-muted-foreground sm:flex">
                          <MapPin className="mt-0.5 size-3 shrink-0" />
                          <span className="min-w-0 break-all">IP: {session.ipAddress || "Not available"}</span>
                        </p>
                        {session.current && (
                        <div className="mt-2.5 rounded-xl border border-border/70 bg-muted/25 p-2.5 sm:p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="flex items-center gap-1.5 text-[10px] font-semibold">
                              <MapPin className="size-3.5 text-primary" /> Latest account location
                            </p>
                            {session.latitude != null && session.longitude != null ? (
                              <a
                                href={`https://www.google.com/maps?q=${session.latitude},${session.longitude}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-[10px] font-semibold text-primary hover:bg-primary/10"
                              >
                                Open in Maps <ExternalLink className="size-3" />
                              </a>
                            ) : (
                              <span className="text-[10px] text-muted-foreground">Not shared</span>
                            )}
                          </div>
                          {session.latitude != null && session.longitude != null ? (
                            <>
                              <p className="mt-1 break-all text-[10px] leading-4 text-muted-foreground">
                                {Number(session.latitude).toFixed(6)}, {Number(session.longitude).toFixed(6)}
                                {session.accuracy != null && <> · accuracy ±{Math.round(session.accuracy)} m</>}
                              </p>
                              {session.locationCapturedAt && <p className="mt-1 text-[9px] text-muted-foreground">Captured {new Date(session.locationCapturedAt).toLocaleString()}</p>}
                            </>
                          ) : (
                            <p className="mt-1 text-[10px] leading-4 text-muted-foreground">
                              No location has been saved yet. Gushu requests it when you sign in, if permission is allowed.
                            </p>
                          )}
                        </div>
                        )}
                      </div>
                    </div>
                    </div>

                    <div className={cn("mt-2 grid grid-cols-2 gap-2 border-t border-border/60 pt-2 sm:mt-3 sm:flex sm:flex-wrap sm:items-center", isExpanded ? "grid" : "hidden sm:flex")}>
                      {session.current && session.active && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-10 w-full gap-1.5 rounded-xl text-[10px] sm:h-9 sm:w-auto sm:flex-none"
                          onClick={updateGpsLocation}
                          disabled={gpsBusy}
                        >
                          {gpsBusy ? <Loader2 className="size-3.5 animate-spin" /> : <MapPin className="size-3.5" />}
                          {gpsBusy ? "Getting location…" : session.latitude != null ? "Update latest location" : "Retry location"}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-10 w-full gap-1.5 rounded-xl px-3 text-[10px] sm:h-9 sm:w-auto sm:flex-none"
                        onClick={() => setExpandedDevice(isExpanded ? null : device.key)}
                      >
                        {device.sessions.length} sign-ins
                        <ChevronDown className={cn("size-3 transition-transform", isExpanded && "rotate-180")} />
                      </Button>
                      {device.active && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-10 w-full gap-1.5 rounded-xl border-destructive/25 px-3 text-[10px] text-destructive hover:border-destructive/40 hover:bg-destructive/5 hover:text-destructive sm:h-9 sm:w-auto sm:flex-none"
                          onClick={() => logoutDevice(device)}
                          disabled={sessionActionBusy !== null}
                        >
                          {sessionActionBusy === device.key
                            ? <Loader2 className="size-3.5 animate-spin" />
                            : <LogOut className="size-3.5" />}
                          Log out
                        </Button>
                      )}
                    </div>

                    {isExpanded && (
                      <div className="mt-3 space-y-2 border-t border-border/70 pt-3">
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Sign-in history</p>
                          <span className="text-[9px] text-muted-foreground">{device.sessions.length} records</span>
                        </div>
                        {device.sessions.map((entry: any) => (
                          <div key={entry.id} className="rounded-xl border border-border/60 bg-muted/20 p-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="text-[11px] font-semibold">{new Date(entry.loginDate).toLocaleString()}</p>
                              <span className={cn(
                                "rounded-full px-2 py-1 text-[9px] font-bold",
                                entry.active ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" : "bg-muted text-muted-foreground",
                              )}>{entry.current ? "THIS DEVICE" : entry.active ? "ACTIVE" : "SIGNED OUT"}</span>
                            </div>
                            <p className="mt-1 break-all text-[10px] leading-4 text-muted-foreground">IP: {entry.ipAddress || "Not available"}</p>
                            {entry.latitude != null && entry.longitude != null ? (
                              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                                <p className="break-all text-[10px] leading-4 text-muted-foreground">
                                  {Number(entry.latitude).toFixed(6)}, {Number(entry.longitude).toFixed(6)}
                                  {entry.accuracy != null ? ` · ±${Math.round(entry.accuracy)} m` : ""}
                                </p>
                                <a
                                  href={`https://www.google.com/maps?q=${entry.latitude},${entry.longitude}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-[10px] font-semibold text-primary hover:bg-primary/10"
                                >
                                  Maps <ExternalLink className="size-3" />
                                </a>
                              </div>
                            ) : (
                              <p className="mt-1 text-[10px] text-muted-foreground">No location saved for this sign-in.</p>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
                })}
              </div>

              <p className="mt-3 text-[10px] leading-5 text-muted-foreground">
                Network IP is not GPS. VPNs, mobile carriers and shared networks can make the apparent location inaccurate.
                Device grouping now uses a persistent ID for this browser/app installation. Sessions created before this update may still be grouped by browser details until that device opens Settings again.
              </p>
              <p className="mt-3 rounded-xl bg-muted/35 px-3 py-2.5 text-[10px] leading-5 text-muted-foreground">
                Gushu requests location automatically after each new sign-in. Your browser or device must grant location permission; denying it never blocks chats. Only the newest successfully captured location is retained for the account, replacing the previous one. Gushu does not track location in the background. Accuracy depends on the device's available GPS, Wi-Fi and network signals.
              </p>
              <Button
                size="sm"
                variant="outline"
                className="mt-3 h-10 w-full justify-center gap-1.5 rounded-xl text-destructive hover:text-destructive sm:w-auto"
                onClick={signOutEverywhere}
                disabled={sessionActionBusy !== null}
              >
                {sessionActionBusy === "all" ? <Loader2 className="size-3.5 animate-spin" /> : <LogOut className="size-3.5" />} Log out everywhere
              </Button>
            </div>
          </div>
        </section>
      </main>

      {/* PIN Dialogs */}
      {pinMode === "set" && (
        <PinDialog
          open
          title="Set App PIN"
          description="Choose a 6-digit PIN to lock Gushu"
          onSubmit={async (pin) => { await handleSetPin(pin); }}
          onCancel={() => setPinMode("none")}
        />
      )}
      {pinMode === "remove" && (
        <PinDialog
          open
          title="Verify PIN"
          description="Enter your current PIN to remove it"
          onSubmit={handleRemovePin}
          onCancel={() => setPinMode("none")}
          errorMessage="Incorrect PIN"
        />
      )}
      {pinMode === "panic" && (
        <PinDialog
          open
          title="Lock Gushu"
          description="Enter your PIN to lock the entire app instantly"
          onSubmit={handlePanicLock}
          onCancel={() => setPinMode("none")}
          errorMessage="Incorrect PIN"
        />
      )}
    </div>
  );
}

function getBrowser(ua: string) {
  if (ua.includes("Chrome") && !ua.includes("Edg")) return "Chrome";
  if (ua.includes("Firefox")) return "Firefox";
  if (ua.includes("Safari") && !ua.includes("Chrome")) return "Safari";
  if (ua.includes("Edg")) return "Edge";
  return "Browser";
}

function getOS(ua: string) {
  if (ua.includes("Android")) return "Android";
  if (ua.includes("iPhone") || ua.includes("iPad")) return "iOS";
  if (ua.includes("Windows")) return "Windows";
  if (ua.includes("Mac")) return "macOS";
  if (ua.includes("Linux")) return "Linux";
  return "Unknown OS";
}
