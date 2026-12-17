import "@supabase/functions-js/edge-runtime.d.ts";

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "");
}

function getSupabaseAdminConfig() {
  const url = Deno.env.get("SUPABASE_URL");
  let secretKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

  // Prefer the current named secret-key environment variable when available.
  if (!secretKey) {
    try {
      const keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
      secretKey = keys.default ?? Object.values(keys)[0] as string | undefined;
    } catch {
      secretKey = undefined;
    }
  }

  if (!url || !secretKey) {
    throw new Error("Supabase admin credentials are not available to send-push");
  }

  return { url, secretKey };
}

async function removeUnregisteredToken(token: string) {
  const { url, secretKey } = getSupabaseAdminConfig();
  const endpoint = new URL("/rest/v1/user_push_tokens", url);
  endpoint.searchParams.set("token", `eq.${token}`);

  const headers: Record<string, string> = {
    apikey: secretKey,
    Prefer: "return=minimal",
  };
  if (secretKey.startsWith("eyJ")) headers.Authorization = `Bearer ${secretKey}`;

  const response = await fetch(endpoint, { method: "DELETE", headers });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Could not remove expired FCM token (HTTP ${response.status}): ${detail}`);
  }
}

async function getAccessToken() {
  const projectId = Deno.env.get("FIREBASE_PROJECT_ID");
  const clientEmail = Deno.env.get("FIREBASE_CLIENT_EMAIL");
  const configuredPrivateKey = Deno.env.get("FIREBASE_PRIVATE_KEY");

  if (!projectId || !clientEmail || !configuredPrivateKey) {
    throw new Error("Firebase service-account secrets are not configured");
  }

  // Supabase secrets may contain escaped newlines rather than real line breaks.
  const privateKey = configuredPrivateKey
    .trim()
    .replace(/\\r\\n/g, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r");
  const now = Math.floor(Date.now() / 1000);

  const header = { alg: "RS256", typ: "JWT" };
  const payload = {
    iss: clientEmail,
    sub: clientEmail,
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
  };

  const encodedHeader = btoa(JSON.stringify(header))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "");
  const encodedPayload = btoa(JSON.stringify(payload))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "");

  const unsignedJwt = `${encodedHeader}.${encodedPayload}`;
  const pemContents = privateKey
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s/g, "");

  if (
    !privateKey.includes("-----BEGIN PRIVATE KEY-----") ||
    !privateKey.includes("-----END PRIVATE KEY-----") ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(pemContents)
  ) {
    throw new Error("FIREBASE_PRIVATE_KEY is not a valid PKCS#8 PEM key; verify the full service-account private key is saved in Supabase Secrets.");
  }

  let binaryDer: Uint8Array;
  try {
    binaryDer = Uint8Array.from(atob(pemContents), (c) => c.charCodeAt(0));
  } catch {
    throw new Error("FIREBASE_PRIVATE_KEY contains invalid PEM base64; re-save the complete service-account private key in Supabase Secrets.");
  }
  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    binaryDer.buffer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    new TextEncoder().encode(unsignedJwt),
  );
  const signedJwt = `${unsignedJwt}.${base64url(new Uint8Array(signature))}`;

  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: signedJwt,
    }),
  });

  const tokenData = await tokenResponse.json();
  if (!tokenResponse.ok || !tokenData.access_token) {
    throw new Error(`Firebase access-token exchange failed: ${JSON.stringify(tokenData)}`);
  }

  return { accessToken: tokenData.access_token, projectId };
}

Deno.serve(async (req) => {
  try {
    if (req.method !== "POST") {
      return Response.json({ success: false, error: "Method not allowed" }, { status: 405 });
    }

    const payload = await req.json();
    const token = typeof payload?.token === "string" ? payload.token.trim() : "";
    if (!token) {
      return Response.json({ success: false, error: "A device token is required" }, { status: 400 });
    }

    // The database trigger already selects recipients from user_push_tokens.
    // Do not perform a second Supabase REST lookup here: a missing/misconfigured
    // admin key must not block every valid FCM delivery.

    const { accessToken, projectId } = await getAccessToken();
    const conversationId = payload.conversationId ?? payload.conversation_id;
    const messageId = payload.messageId ?? payload.message_id;
    const dataPayload = conversationId
      ? {
          conversation_id: String(conversationId),
          ...(messageId ? { message_id: String(messageId) } : {}),
        }
      : undefined;

    const response = await fetch(
      `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message: {
            token,
            notification: {
              title: typeof payload.title === "string" && payload.title.trim() ? payload.title : "Gushu",
              body: typeof payload.body === "string" && payload.body.trim() ? payload.body : "Knock Knock 👀",
            },
            ...(dataPayload ? { data: dataPayload } : {}),
            android: {
              priority: "HIGH",
              notification: {
                // Must match the channel created by Capacitor on Android.
                channel_id: "gushu-message-v3",
                // A stable unique tag prevents Android from replacing one
                // message alert with another in the same conversation.
                ...(messageId ? { tag: String(messageId) } : {}),
                sound: "gushu_notification",
                default_vibrate_timings: true,
              },
            },
            apns: {
              headers: { "apns-priority": "10" },
              payload: { aps: { sound: "default" } },
            },
          },
        }),
      },
    );

    const result = await response.json();
    const fcmErrorCode = result?.error?.details?.find(
      (detail: { "@type"?: string; errorCode?: string }) =>
        detail?.["@type"]?.includes("google.firebase.fcm.v1.FcmError"),
    )?.errorCode;

    if (fcmErrorCode === "UNREGISTERED") {
      await removeUnregisteredToken(token);
      // Return 200 so the async database HTTP queue treats this as handled.
      return Response.json({
        success: true,
        skipped: true,
        reason: "unregistered_token_removed",
      });
    }

    return Response.json(
      { success: response.ok, result },
      { status: response.ok ? 200 : response.status },
    );
  } catch (error) {
    console.error("[send-push] Delivery failed:", error);
    return Response.json({ success: false, error: String(error) }, { status: 500 });
  }
});