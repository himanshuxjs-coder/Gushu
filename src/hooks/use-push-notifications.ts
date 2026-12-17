import { useEffect } from 'react';
import { PushNotifications, type Token } from '@capacitor/push-notifications';
import { Capacitor } from '@capacitor/core';
import { Device } from '@capacitor/device';
import { supabase } from "@/integrations/supabase/client";

// Bump this when an installed build must obtain a new FCM registration token.
// The previous production token was rejected by FCM as UNREGISTERED.
const PUSH_TOKEN_REGISTRATION_VERSION = "2026-12-10-sound-v3";

export const usePushNotifications = (userId: string | undefined) => {
  useEffect(() => {
    if (!userId || !Capacitor.isNativePlatform()) return;

    const registerPush = async () => {
      try {
        let permStatus = await PushNotifications.checkPermissions();

        if (permStatus.receive === 'prompt') {
          permStatus = await PushNotifications.requestPermissions();
        }

        if (permStatus.receive !== 'granted') {
          console.warn('Push notification permission denied');
          return;
        }

        if (Capacitor.getPlatform() === 'android') {
          await PushNotifications.createChannel({
            id: 'gushu-message-v3',
            name: 'Gushu Messages',
            description: 'Incoming Gushu messages and alerts',
            importance: 5,
            visibility: 1,
            sound: 'gushu_notification',
            vibration: true,
          });
        }

        // Recover once from revoked/stale FCM tokens. unregister() removes the
        // native Firebase token; the following register() emits a fresh one.
        if (localStorage.getItem("push_token_registration_version") !== PUSH_TOKEN_REGISTRATION_VERSION) {
          await PushNotifications.unregister();
          localStorage.removeItem("fcm_token");
        }

        await PushNotifications.register();
      } catch (error) {
        console.error('Error registering push notifications:', error);
      }
    };

    const saveToken = async (token: string) => {
  try {
    const { data: authData, error: authError } = await supabase.auth.getUser();

    if (!authData.user) {
      console.error("No authenticated user. Token registration aborted.");
      return;
    }

    const info = await Device.getInfo();

    const { data, error } = await supabase.rpc("register_push_token", {
      p_token: token,
      p_device_type:
        info.platform === "android"
          ? "android"
          : info.platform === "ios"
          ? "ios"
          : "web",
    });

    if (data && Array.isArray(data) && !data[0]?.success) {
      console.error("RPC returned failure:", data[0].message);
      return;
    }

    if (error) return;

    localStorage.setItem("fcm_token", token);
    localStorage.setItem("push_token_registration_version", PUSH_TOKEN_REGISTRATION_VERSION);
  } catch (error) {
    console.error("saveToken failed:", error);
  }
};

    // const saveToken = async (token: string) => {
    //   try {
    //     // Store token locally for cleanup on logout
    //     localStorage.setItem("fcm_token", token);

    //     const info = await Device.getInfo();
    //     const { error } = await supabase.rpc('register_push_token' as any, {
    //       p_token: token,
    //       p_device_type: info.platform === 'android' ? 'android' : info.platform === 'ios' ? 'ios' : 'web'
    //     });

    //     if (error) {
    //       console.error('Error registering push token via RPC:', error);
    //     }
    //   } catch (error) {
    //     console.error('Error in saveToken:', error);
    //   }
    // };

    // Listeners
    const addListeners = async () => {
      await PushNotifications.addListener('registration', (token: Token) => {
        console.log('Push registration success, token:', token.value);
        saveToken(token.value);
      });

      await PushNotifications.addListener('registrationError', (error: any) => {
        console.error('Push registration error:', error);
      });

      await PushNotifications.addListener('pushNotificationReceived', (notification) => {
        console.log('Push notification received:', notification);
      });

      // Notification taps are intentionally inert; do not redirect anywhere.
      await PushNotifications.addListener('pushNotificationActionPerformed', () => {
        console.log('Push notification tap ignored by design');
      });
    };

    // Register listeners before requesting the FCM token. The plugin can emit
    // the registration event immediately; starting both operations concurrently
    // can lose that event and leave this device without a saved push token.
    void (async () => {
      await addListeners();
      await registerPush();
    })().catch((error) => {
      console.error("Push initialization failed:", error);
    });

    return () => {
      PushNotifications.removeAllListeners();
    };
  }, [userId]);
};
