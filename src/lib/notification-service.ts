import { supabase } from "@/integrations/supabase/client";
import { subscribeWithReconnect } from "@/lib/realtime-utils";
import { PushNotifications, Token } from "@capacitor/push-notifications";
import { Capacitor } from "@capacitor/core";

// Play the same short Gushu alert tone used by the native notification channel.
// Browsers may block playback until the user has interacted with the page.
export function playNotificationSound() {
  try {
    const audio = new Audio("/sounds/gushu_notification.mp3");
    audio.preload = "auto";
    audio.volume = 0.9;
    void audio.play().catch(() => {
      // Autoplay can be blocked by browser policy; never interrupt messaging.
    });
  } catch {
    // Audio is optional; notification delivery must continue silently if unavailable.
  }
}

// Request notification permission
export async function requestNotificationPermission(): Promise<boolean> {
  if (!("Notification" in window)) {
    return false;
  }
  if (Notification.permission === "granted") return true;
  if (Notification.permission === "denied") {
    return false;
  }

  const permission = await Notification.requestPermission();
  return permission === "granted";
}

function shouldSuppressNotificationForConversation(conversationId?: string | null): boolean {
  if (!conversationId) return false;
  return isConversationActive(conversationId);
}

// Show privacy-safe notification
export async function showPrivacyNotification(
  conversationId: string,
  options?: {
    tag?: string;
    requireInteraction?: boolean;
    title?: string;
    body?: string;
  }
): Promise<Notification | null> {
  // Never show a push-style alert while Gushu is open in the foreground.
  // This applies globally, not just when the matching conversation is open.
  if (typeof document !== "undefined" && document.visibilityState === "visible") {
    return null;
  }

  // Suppress notifications whenever the user is on a chat route.
  if (shouldSuppressNotificationForConversation(conversationId)) {
    return null;
  }

  // Play sound only for notifications delivered while the app is in the background.
  playNotificationSound();

  // Android/iOS FCM is responsible for background and killed-app delivery.
  // Do not create a second browser notification from the realtime subscription.
  if (Capacitor.isNativePlatform()) {
    return null;
  }

  const hasPermission = await requestNotificationPermission();
  if (!hasPermission) return null;

  try {
    const notification = new Notification("Gushu", {
      body: options?.body ?? "Knock Knock! 👀",
      requireInteraction: options?.requireInteraction ?? false,
      silent: false, // We're playing our own sound too
      renotify: true,
    } as any);

    // Intentionally do not attach a click handler: tapping a notification
    // must not focus, navigate, or otherwise change the app state.

    return notification;
  } catch (err) {
    console.error("Failed to show notification:", err);
    return null;
  }
}

// Global notification subscription state
let globalChannel: ReturnType<typeof supabase.channel> | null = null;
let globalUserId: string | null = null;
let globalCleanupFn: (() => void) | null = null;
let activeConversationId: string | null = null;
let pushListenersRegistered = false;
let pushRegistrationUserId: string | null = null;
let pushRegistrationInFlightUserId: string | null = null;
let pushVisibilityCleanup: (() => void) | null = null;

// Force one fresh native FCM token on the next app launch after this fix.
// This removes stale device tokens that FCM has already marked UNREGISTERED.
const PUSH_TOKEN_REGISTRATION_VERSION = "2026-12-10-sound-v3";

export function setActiveConversationId(conversationId: string | null) {
  activeConversationId = conversationId;
}

function getActiveConversationIdFromPath() {
  if (typeof window === "undefined") return null;
  const match = window.location.pathname.match(/\/app\/c\/([^/?#]+)/);
  return match?.[1] ?? null;
}

export function isConversationActive(conversationId: string) {
  if (!conversationId) return false;
  if (typeof document !== "undefined" && (document.visibilityState !== "visible" || !document.hasFocus())) {
    return false;
  }
  if (activeConversationId === conversationId) return true;

  const activePathConversationId = getActiveConversationIdFromPath();
  return activePathConversationId === conversationId;
}

export function subscribeToMessageNotifications(
  userId: string,
  onNewMessage: (conversationId: string) => void,
  onUpdate?: (conversationId: string) => void
): () => void {
  if (globalChannel && globalUserId === userId) {
    const state = (globalChannel as any).state;
    if (state === "joined" || state === "joining") return () => {};
    try { void supabase.removeChannel(globalChannel); } catch {}
    globalChannel = null;
  }

  if (globalChannel) {
    void supabase.removeChannel(globalChannel);
    globalChannel = null;
    globalUserId = null;
  }

  globalUserId = userId;

  // Realtime can disconnect while messages are being inserted. Keep a
  // per-subscription cursor and reconcile the gap whenever the socket joins
  // or recovers. The overlap plus message-id dedupe covers equal timestamps
  // and the race between the catch-up query and live INSERT events.
  let cursorAt = new Date(Date.now() - 5000).toISOString();
  let cursorId = "00000000-0000-0000-0000-000000000000";
  const handledIds = new Set<string>();
  const inFlightIds = new Set<string>();
  let catchUpPromise: Promise<void> | null = null;

  const advanceCursor = (message: any) => {
    const createdAt = String(message.created_at ?? "");
    const id = String(message.id ?? "");
    if (!createdAt || !id) return;
    if (createdAt > cursorAt || (createdAt === cursorAt && id > cursorId)) {
      cursorAt = createdAt;
      cursorId = id;
    }
  };

  const rememberHandled = (id: string) => {
    handledIds.add(id);
    if (handledIds.size > 1200) {
      const oldest = handledIds.values().next().value;
      if (oldest) handledIds.delete(oldest);
    }
  };

  const processMessage = async (message: any) => {
    if (!message?.id || !message?.conversation_id) return true;
    const id = String(message.id);
    if (handledIds.has(id) || inFlightIds.has(id)) return true;
    inFlightIds.add(id);

    try {
      if (message.sender_id === userId || message.message_type === "system") {
        rememberHandled(id);
        advanceCursor(message);
        return true;
      }

      if (isConversationActive(message.conversation_id)) {
        rememberHandled(id);
        advanceCursor(message);
        return true;
      }

      const { data: settings, error } = await supabase
        .from("conversation_settings")
        .select("notification_enabled")
        .eq("conversation_id", message.conversation_id)
        .eq("user_id", userId)
        .maybeSingle();

      // Do not mark the row handled if settings could not be read. The next
      // recovery pass can retry it rather than silently losing the alert.
      if (error) {
        console.warn("[Push] Could not read notification settings; will retry during reconciliation", error);
        return false;
      }

      if (settings?.notification_enabled !== false) {
        await showPrivacyNotification(message.conversation_id);
        onNewMessage(message.conversation_id);
        onUpdate?.(message.conversation_id);
      }

      rememberHandled(id);
      advanceCursor(message);
      return true;
    } catch (error) {
      console.warn("[Push] Message notification processing failed; will retry during reconciliation", error);
      return false;
    } finally {
      inFlightIds.delete(id);
    }
  };

  const reconcileMissedMessages = () => {
    if (catchUpPromise) return catchUpPromise;
    catchUpPromise = (async () => {
      // Bound each recovery pass so a large backlog cannot monopolize the UI.
      // Additional rows are fetched in stable (created_at, id) pages.
      for (let pageNumber = 0; pageNumber < 8; pageNumber += 1) {
        const page = await supabase
          .from("messages")
          .select("id, conversation_id, sender_id, message_type, created_at")
          .or(`created_at.gt.${cursorAt},and(created_at.eq.${cursorAt},id.gt.${cursorId})`)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .limit(150);

        if (page.error) {
          console.warn("[Push] Missed-message notification reconciliation failed", page.error);
          break;
        }

        const rows = page.data ?? [];
        if (rows.length === 0) break;

        let stoppedOnFailure = false;
        for (const row of rows) {
          const ok = await processMessage(row);
          if (!ok) {
            stoppedOnFailure = true;
            break;
          }
        }

        if (stoppedOnFailure || rows.length < 150) break;
      }
    })().finally(() => {
      catchUpPromise = null;
    });
    return catchUpPromise;
  };

  const channel = supabase
    .channel(`notifications:${userId}`)
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "messages" },
      (payload) => {
        void processMessage(payload.new as any);
      },
    );

  globalChannel = channel;
  subscribeWithReconnect(channel, () => {
    void reconcileMissedMessages();
  }, () => {
    void reconcileMissedMessages();
  });

  return () => {
    if (globalChannel === channel) {
      void supabase.removeChannel(channel);
      globalChannel = null;
      globalUserId = null;
    }
  };
}

// Initialize notifications globally on app load
export function initializeGlobalNotifications(
  userId: string,
  onUpdate?: (conversationId: string) => void
): () => void {
  if (globalCleanupFn) {
    globalCleanupFn();
    globalCleanupFn = null;
  }

  // Handle Push Notifications for Mobile
  if (Capacitor.isNativePlatform()) {
    initializePushNotifications(userId);
  } else {
    // Request permission early for Web
    requestNotificationPermission().catch(() => { });
  }

  globalCleanupFn = subscribeToMessageNotifications(userId, (conversationId) => {
    console.log("New message notification for:", conversationId);
  }, onUpdate);

  return globalCleanupFn;
}

export function initializePushNotifications(userId: string) {
  if (
    !Capacitor.isNativePlatform()
    || pushRegistrationUserId === userId
    || pushRegistrationInFlightUserId === userId
  ) return;

  pushRegistrationInFlightUserId = userId;
  void registerPushNotifications(userId).finally(() => {
    if (pushRegistrationInFlightUserId === userId) {
      pushRegistrationInFlightUserId = null;
    }
  });
}

async function registerPushNotifications(userId: string) {
  try {
    const { data: authData, error: authError } = await supabase.auth.getUser();
    if (authError || authData.user?.id !== userId) {
      console.warn("[Push] FCM registration skipped: authenticated session is unavailable", authError);
      return;
    }

    console.log("[Push] Initializing Firebase Messaging through Capacitor");
    let permStatus = await PushNotifications.checkPermissions();
    console.log("[Push] Notification permission status:", permStatus.receive);

    if (permStatus.receive === "prompt") {
      console.log("[Push] Requesting Android notification permission");
      permStatus = await PushNotifications.requestPermissions();
      console.log("[Push] Notification permission result:", permStatus.receive);
    }

    if (permStatus.receive !== "granted") {
      console.warn("[Push] Notification permission denied; FCM registration skipped");
      return;
    }

    if (Capacitor.getPlatform() === "android") {
      await PushNotifications.createChannel({
        id: "gushu-message-v3",
        name: "Gushu Messages",
        description: "Incoming Gushu messages and alerts",
        importance: 5,
        visibility: 1,
        sound: "gushu_notification",
        vibration: true,
      });
    }

    // Rotate the native token once for this release. FCM reports a large
    // number of previously stored tokens as UNREGISTERED; remove the old
    // database row before asking Firebase for a fresh registration token.
    if (localStorage.getItem("push_token_registration_version") !== PUSH_TOKEN_REGISTRATION_VERSION) {
      const previousToken = localStorage.getItem("fcm_token");
      if (previousToken) {
        await removePushTokenFromServer(previousToken).catch((error) => {
          console.warn("[Push] Could not remove previous token before refresh:", error);
        });
      }
      localStorage.removeItem("fcm_token");
      try {
        await PushNotifications.unregister();
      } catch (error) {
        console.warn("[Push] Existing native token could not be cleared; continuing registration:", error);
      }
    }

    if (!pushListenersRegistered) {
      await PushNotifications.addListener("registration", (token: Token) => {
        const previousToken = localStorage.getItem("fcm_token");
        console.log(
          previousToken && previousToken !== token.value
            ? "[Push] FCM token refreshed"
            : "[Push] FCM registration token received",
        );
        void savePushToken(userId, token.value);
      });

      await PushNotifications.addListener("registrationError", (error: unknown) => {
        console.error("[Push] FCM registration error:", error);
      });

      await PushNotifications.addListener("pushNotificationReceived", (notification) => {
        console.log("Push notification received: ", notification);
        const conversationId =
          (notification.data as Record<string, string | undefined> | undefined)?.conversation_id ??
          (notification.notification?.data as Record<string, string | undefined> | undefined)?.conversation_id;

        if (shouldSuppressNotificationForConversation(conversationId)) {
          console.log("[Push] Suppressed native notification for active conversation:", conversationId);
          return;
        }

        // Realtime already shows the single in-app notification while visible.
        // The FCM notification is reserved for Android background/killed delivery.
        if (document.visibilityState === "visible") {
          console.log("[Push] Foreground message handled by realtime notification");
          return;
        }
      });

      // Notification taps must never navigate or change the current screen.
      await PushNotifications.addListener("pushNotificationActionPerformed", () => {
        console.log("[Push] Notification tap ignored by design");
      });

      pushListenersRegistered = true;
    }

    watchPushDeliveryVisibility(userId);
    console.log("[Push] Starting Firebase Messaging registration");
    await PushNotifications.register();
    pushRegistrationUserId = userId;
    console.log("[Push] Firebase Messaging registration started successfully");
  } catch (error) {
    console.error("[Push] FCM initialization or registration failed:", error);
  }
}

async function savePushToken(userId: string, token: string) {
  try {
    let session = null;
    let authError = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const result = await supabase.auth.getSession();
      session = result.data.session;
      authError = result.error;
      if (session?.user.id === userId && session.access_token) break;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 500));
    }

    console.log(
      "[Push] Supabase session before token registration:",
      JSON.stringify({
        hasSession: Boolean(session),
        hasAccessToken: Boolean(session?.access_token),
        sessionUserId: session?.user.id ?? null,
        expectedUserId: userId,
        authError,
      }),
    );

    if (!session || session.user.id !== userId || !session.access_token) {
      console.warn("[Push] Token registration skipped: authenticated session is unavailable");
      return;
    }

    const previousToken = localStorage.getItem("fcm_token");
    if (previousToken && previousToken !== token) {
      console.log("[Push] Removing previous FCM token before registering refreshed token");
      const { data, error } = await supabase.rpc("unregister_push_token", {
        p_token: previousToken,
      });
      console.log("[Push] unregister_push_token result:", JSON.stringify({ data, error }));
    }

    console.log("[Push] Registering FCM token with Supabase");
    const { data, error } = await supabase.rpc("register_push_token", {
      p_token: token,
      p_device_type: Capacitor.getPlatform() === "ios" ? "ios" : "android",
    });
    console.log("[Push] register_push_token result:", JSON.stringify({ data, error }));

    if (error || (Array.isArray(data) && data[0]?.success === false)) {
      console.warn("[Push] register_push_token failed; trying refreshed RPC endpoint", error ?? data);
      const fallback = await supabase.rpc("register_push_token_v2" as never, {
        p_token: token,
        p_device_type: Capacitor.getPlatform() === "ios" ? "ios" : "android",
      } as never);
      console.log("[Push] register_push_token_v2 result:", JSON.stringify(fallback));
      if (fallback.error || (Array.isArray(fallback.data) && fallback.data[0]?.success === false)) {
        console.warn("[Push] RPC fallback unavailable; trying authenticated token upsert");
        const directRegistration = await supabase.from("user_push_tokens").upsert(
          {
            user_id: userId,
            token,
            device_type: Capacitor.getPlatform() === "ios" ? "ios" : "android",
          },
          { onConflict: "token" },
        );
        console.log(
          "[Push] Direct user_push_tokens upsert result:",
          JSON.stringify(directRegistration),
        );
        if (directRegistration.error) {
          console.error("[Push] FCM token registration failed:", directRegistration.error);
          return;
        }
      }
    }

    localStorage.setItem("fcm_token", token);
    localStorage.setItem("push_token_registration_version", PUSH_TOKEN_REGISTRATION_VERSION);
  } catch (error) {
    console.error("[Push] FCM token registration error:", error);
  }
}

async function removePushTokenFromServer(token: string) {
  const { data, error } = await supabase.rpc("unregister_push_token", {
    p_token: token,
  });
  console.log("[Push] unregister_push_token result:", JSON.stringify({ data, error }));
  if (error) console.error("[Push] Error unregistering push token:", error);
}

function watchPushDeliveryVisibility(userId: string) {
  pushVisibilityCleanup?.();

  const syncPushDelivery = () => {
    const token = localStorage.getItem("fcm_token");
    if (!token) return;
    void savePushToken(userId, token);
  };

  document.addEventListener("visibilitychange", syncPushDelivery);
  window.addEventListener("pageshow", syncPushDelivery);
  window.addEventListener("pagehide", syncPushDelivery);
  pushVisibilityCleanup = () => {
    document.removeEventListener("visibilitychange", syncPushDelivery);
    window.removeEventListener("pageshow", syncPushDelivery);
    window.removeEventListener("pagehide", syncPushDelivery);
    pushVisibilityCleanup = null;
  };

  syncPushDelivery();
}

// Cleanup push notifications for this device on logout via RPC
export async function unregisterPushNotifications() {
  if (!Capacitor.isNativePlatform()) return;

  try {
    pushVisibilityCleanup?.();
    const token = localStorage.getItem("fcm_token");
    if (token) {
      console.log("[Push] Unregistering FCM token before logout");
      const { data, error } = await supabase.rpc("unregister_push_token", {
        p_token: token,
      });
      console.log("[Push] unregister_push_token result:", { data, error });
      if (error) console.error("[Push] Error unregistering push token:", error);
      localStorage.removeItem("fcm_token");
    }

    await PushNotifications.removeAllListeners();
    pushListenersRegistered = false;
    pushRegistrationUserId = null;
    pushRegistrationInFlightUserId = null;
    console.log("[Push] Firebase Messaging listeners removed");
  } catch (error) {
    console.error("[Push] Logout token cleanup failed:", error);
  }
}
