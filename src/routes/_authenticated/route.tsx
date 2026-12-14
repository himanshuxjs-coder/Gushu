import { useEffect } from "react";
import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { initializePushNotifications } from "@/lib/notification-service";
import { flushPendingTextMessages } from "@/lib/message-outbox";
import { writeCachedMessages, type LocalChatMessage } from "@/lib/local-chat-cache";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async () => {
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    if (sessionError || !sessionData.session?.user) {
      throw redirect({ to: "/auth", replace: true });
    }

    const user = sessionData.session.user;

    // Session validation is local and fast. Profile hydration happens in the
    // app shell; a second blocking database round-trip delayed every login.

    return { user };
  },
  component: AuthenticatedLayout,
});

function AuthenticatedLayout() {
  const { user } = Route.useRouteContext();
  const queryClient = useQueryClient();

  useEffect(() => {
    let flushing = false;
    const flush = async () => {
      if (flushing || !navigator.onLine) return;
      flushing = true;
      try {
        const { sent, failedIds } = await flushPendingTextMessages(user.id);
        for (const message of sent) {
          const queryKey = ["messages", message.conversation_id];
          const updated = queryClient.setQueryData<LocalChatMessage[]>(queryKey, (current) => {
            const list = current ?? [];
            const index = list.findIndex((item) => item.id === message.id);
            const merged = index < 0
              ? [...list, { ...message, is_optimistic: false }]
              : list.map((item) => item.id === message.id
                ? { ...item, ...message, is_optimistic: false, send_failed: false }
                : item);

            // Offline messages receive their authoritative database timestamp
            // only when they flush. Re-sort after replacing the local timestamp,
            // otherwise a delayed outbox message can remain above newer messages.
            return merged.sort((a, b) => {
              const timeDiff = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
              return timeDiff || String(a.id).localeCompare(String(b.id));
            });
          });
          if (Array.isArray(updated)) {
            void writeCachedMessages(user.id, message.conversation_id, updated).catch(() => {});
          }
        }
        for (const id of failedIds) {
          for (const [queryKey, current] of queryClient.getQueriesData<LocalChatMessage[]>({
            queryKey: ["messages"],
          })) {
            if (!current?.some((message) => message.id === id)) continue;
            queryClient.setQueryData(
              queryKey,
              current.map((message) => message.id === id
                ? { ...message, is_optimistic: false, send_failed: true }
                : message),
            );
          }
        }
      } finally {
        flushing = false;
      }
    };

    const handleOnline = () => {
      void flush();
      // The active chat reconciles its own message stream on reconnect.
      // Only refresh the inbox summary here; broad message/settings refetches
      // duplicate that work and can interrupt the open conversation.
      void queryClient.invalidateQueries({ queryKey: ["conversations"], exact: true });
    };

    void flush();
    window.addEventListener("online", handleOnline);
    return () => window.removeEventListener("online", handleOnline);
  }, [queryClient, user.id]);

  useEffect(() => {
    initializePushNotifications(user.id);
  }, [user.id]);

  // Capture one location after each new authenticated sign-in. The browser or
  // Android WebView displays its normal permission prompt; denial never blocks
  // the app. A session marker prevents repeated prompts on reload.
  useEffect(() => {
    let cancelled = false;

    const captureLocationForLogin = async () => {
      if (!window.isSecureContext || !navigator.geolocation) return;

      try {
        const { data, error } = await supabase.auth.getSession();
        if (error || !data.session?.access_token) return;

        let sessionId: string | null = null;
        try {
          const payloadPart = data.session.access_token.split(".")[1];
          if (!payloadPart) return;
          const base64 = payloadPart.replace(/-/g, "+").replace(/_/g, "/");
          const payload = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")));
          sessionId = typeof payload.session_id === "string" ? payload.session_id : null;
        } catch {
          return;
        }
        if (!sessionId || cancelled) return;

        const attemptKey = `gushu:gps-login-attempt:${sessionId}`;
        try {
          if (localStorage.getItem(attemptKey)) return;
          // Mark before requesting so reloads don't repeatedly trigger the prompt.
          localStorage.setItem(attemptKey, "1");
        } catch {
          // Continue for this mount if local storage is unavailable.
        }

        const requestPosition = (options: PositionOptions) =>
          new Promise<GeolocationPosition>((resolve, reject) => {
            navigator.geolocation.getCurrentPosition(resolve, reject, options);
          });

        let position: GeolocationPosition;
        try {
          position = await requestPosition({
            enableHighAccuracy: true,
            timeout: 16000,
            maximumAge: 0,
          });
        } catch (firstError: any) {
          if (firstError?.code === 1) throw firstError;
          position = await requestPosition({
            enableHighAccuracy: false,
            timeout: 12000,
            maximumAge: 0,
          });
        }

        if (cancelled) return;
        const { data: saved, error: saveError } = await supabase.rpc(
          "save_my_session_location" as any,
          {
            p_latitude: position.coords.latitude,
            p_longitude: position.coords.longitude,
            p_accuracy_m: position.coords.accuracy,
          } as any,
        );
        if (saveError || saved !== true) {
          console.warn("[Gushu] Could not save latest sign-in location:", saveError);
        }
      } catch (error: any) {
        if (error?.code === 1) {
          console.info("[Gushu] Location permission was not granted; sign-in continues normally.");
        } else {
          console.warn("[Gushu] Automatic sign-in location capture failed:", error);
        }
      }
    };

    void captureLocationForLogin();
    return () => {
      cancelled = true;
    };
  }, [user.id]);

  // The existing 30s presence heartbeat now updates this exact Auth session too.
  // It runs only while visible; device presence adds no separate timer or request.
  useEffect(() => {
    if (!user?.id) return;

    const beat = () => {
      if (document.visibilityState !== "visible" || !navigator.onLine) return;
      void supabase.rpc("heartbeat_my_session" as any).then(({ error }) => {
        if (error) console.warn("[Presence] Session heartbeat failed:", error);
      });
    };

    const markOffline = () => {
      if (!navigator.onLine) return;
      void supabase.rpc("mark_my_session_offline" as any).then(({ error }) => {
        if (error) console.warn("[Presence] Could not mark session offline:", error);
      });
    };

    beat();
    const intervalId = setInterval(beat, 30_000);

    const onVisible = () => {
      if (document.visibilityState === "visible") beat();
      else markOffline();
    };
    const onFocus = () => beat();
    const onPageHide = () => markOffline();

    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocus);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("offline", markOffline);
    window.addEventListener("online", beat);

    return () => {
      clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("offline", markOffline);
      window.removeEventListener("online", beat);
    };
  }, [user?.id]);

  // Individual screens own their resume reconciliation. Invalidating every
  // active query here caused unrelated screens and chat lists to refetch on
  // every focus/visibility event, producing avoidable network and render work.

  return <Outlet />;
}
