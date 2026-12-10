import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const messageKind = z.enum(["text", "image", "video", "file", "audio", "system"]);

async function enrichMessages({
  supabase,
  userId,
  conversationId,
  rows,
}: {
  supabase: any;
  userId: string;
  conversationId: string;
  rows: any[];
}) {
  const visible = rows ?? [];
  const allIds = visible.map((r: any) => r.id as string);
  if (allIds.length === 0) return [];

  const replyIds = Array.from(new Set(visible.map((r: any) => r.reply_to as string).filter(Boolean)));
  const [savedRes, deletionRes, reactionRes, repliedRes] = await Promise.all([
    supabase
      .from("message_saves" as any)
      .select("message_id, user_id")
      .eq("conversation_id", conversationId)
      .in("message_id", allIds),
    supabase
      .from("message_deletions")
      .select("message_id")
      .eq("user_id", userId)
      .in("message_id", allIds),
    supabase
      .from("message_reactions")
      .select("message_id, user_id, emoji")
      .in("message_id", allIds),
    replyIds.length > 0
      ? supabase
          .from("messages")
          .select("id, content, message_type, media_name, sender_id")
          .in("id", replyIds)
      : Promise.resolve({ data: [] }),
  ]);

  const savedData = savedRes.data ?? [];
  const allSavedIds = new Set(savedData.map((s: any) => s.message_id as string));
  const mySavedIds = new Set(
    savedData.filter((s: any) => s.user_id === userId).map((s: any) => s.message_id as string),
  );

  const deletedForMe = new Set((deletionRes.data ?? []).map((d: any) => d.message_id as string));
  const finalVisible = visible.filter((r: any) => !deletedForMe.has(r.id));

  const reactionsByMsg = new Map<string, { user_id: string; emoji: string }[]>();
  for (const r of reactionRes.data ?? []) {
    const arr = reactionsByMsg.get(r.message_id) ?? [];
    arr.push({ user_id: r.user_id, emoji: r.emoji });
    reactionsByMsg.set(r.message_id, arr);
  }

  let repliedMap = new Map<string, any>();

  if (replyIds.length > 0 && repliedRes.data?.length) {
    const repliedList = repliedRes.data;
    const senderIds = Array.from(new Set(repliedList.map((r: any) => r.sender_id as string).filter(Boolean)));
    const { data: senders } = await supabase
      .from("profiles")
      .select("id, username, display_name")
      .in("id", senderIds);
    const senderMap = new Map((senders ?? []).map((s: any) => [s.id, s]));
    repliedMap = new Map(
      repliedList.map((m: any) => [
        m.id,
        {
          ...m,
          sender_name:
            senderMap.get(m.sender_id)?.display_name ??
            senderMap.get(m.sender_id)?.username ??
            null,
        },
      ]),
    );
  }

  return finalVisible.map((m: any) => ({
    ...m,
    is_saved: allSavedIds.has(m.id),
    saved_by_me: mySavedIds.has(m.id),
    reactions: reactionsByMsg.get(m.id) ?? [],
    replied_message: m.reply_to ? repliedMap.get(m.reply_to) ?? null : null,
    deleted_by_name: m.profiles?.display_name || m.profiles?.username || null,
  }));
}

export const listMessages = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z.object({
      conversationId: z.string().uuid(),
      beforeCreatedAt: z.string().datetime({ offset: true }).optional(),
      beforeId: z.string().uuid().optional(),
      afterCreatedAt: z.string().datetime({ offset: true }).optional(),
      afterId: z.string().uuid().optional(),
      fromCreatedAt: z.string().datetime({ offset: true }).optional(),
      toCreatedAt: z.string().datetime({ offset: true }).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { userId, supabase } = context;
    const pageSize = data.limit ?? 100;
    const nowIso = new Date().toISOString();
    let messagesQuery = supabase
      .from("messages")
      .select("*, profiles!deleted_by_id(username, display_name)")
      .eq("conversation_id", data.conversationId)
      .is("deleted_at", null)
      .order("created_at", { ascending: !!(data.afterCreatedAt || data.fromCreatedAt) })
      .order("id", { ascending: !!data.afterCreatedAt })
      .limit(pageSize + 1);

    if (data.fromCreatedAt) messagesQuery = messagesQuery.gte("created_at", data.fromCreatedAt);
    if (data.toCreatedAt) messagesQuery = messagesQuery.lt("created_at", data.toCreatedAt);

    if (data.beforeCreatedAt) {
      // Use a stable (created_at, id) cursor so messages sharing a timestamp
      // are not skipped between pages. Expiry is filtered after pagination so
      // the cursor can still advance across expired rows.
      messagesQuery = messagesQuery.or(
        data.beforeId
          ? `created_at.lt.${data.beforeCreatedAt},and(created_at.eq.${data.beforeCreatedAt},id.lt.${data.beforeId})`
          : `created_at.lt.${data.beforeCreatedAt}`,
      );
    } else if (data.afterCreatedAt) {
      // Keep the incremental cursor as the only PostgREST OR expression.
      // Expiry is filtered in memory below; nesting the expiry OR inside the
      // cursor OR can produce a query the API rejects.
      const cursorFilter = data.afterId
        ? `created_at.gt.${data.afterCreatedAt},and(created_at.eq.${data.afterCreatedAt},id.gt.${data.afterId})`
        : `created_at.gt.${data.afterCreatedAt}`;
      // Supabase .or() accepts the comma-separated filter expression directly.
      // Wrapping this string in another or(...) produces an invalid PostgREST filter
      // and breaks multi-page history backfills as soon as the second batch is requested.
      messagesQuery = messagesQuery.or(cursorFilter);
    } else {
      messagesQuery = messagesQuery.or(`delete_after.is.null,delete_after.gt.${nowIso}`);
    }

    const messageResult = await messagesQuery;
    if (messageResult.error) throw new Error(messageResult.error.message);

    const descRows = messageResult.data ?? [];
    const hasMoreOlder = descRows.length > pageSize;
    const rawPageRows = descRows.slice(0, pageSize);
    // Every request returns only the requested chronological page. Saved status
    // is added by enrichMessages; saved messages outside this page must not be
    // injected into the timeline because that breaks cursor-based pagination.
    const pageRows = rawPageRows.filter(
      (row: any) => !row.delete_after || new Date(row.delete_after).getTime() > Date.now(),
    );
    const nextBeforeCreatedAt = rawPageRows.at(-1)?.created_at ?? null;

    const merged = pageRows;
    const enriched = await enrichMessages({
      supabase,
      userId,
      conversationId: data.conversationId,
      rows: merged,
    });
    return {
      messages: enriched,
      hasMoreOlder,
      nextBeforeCreatedAt,
      nextBeforeId: rawPageRows.at(-1)?.id ?? null,
      // Return the raw page cursor even when every row was expired and filtered out.
      nextAfterCreatedAt: rawPageRows.at(-1)?.created_at ?? null,
      nextAfterId: rawPageRows.at(-1)?.id ?? null,
    };
  });

export const sendMessage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        conversationId: z.string().uuid(),
        replyTo: z.string().uuid().optional(),
        content: z.string().max(4000, "Message cannot exceed 4000 characters").optional(),
        media: z
          .object({
            path: z.string(),
            mime: z.string(),
            name: z.string(),
            size: z.number().int().nonnegative(),
            kind: messageKind,
          })
          .optional(),
      })
      .refine((v) => (v.content && v.content.trim().length > 0) || v.media, {
        message: "Empty message",
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    const { data: row, error } = await supabase
      .from("messages")
      .insert({
        conversation_id: data.conversationId,
        sender_id: userId,
        content: data.content?.trim() || null,
        reply_to: data.replyTo ?? null,
        media_path: data.media?.path ?? null,
        media_mime: data.media?.mime ?? null,
        media_name: data.media?.name ?? null,
        media_size: data.media?.size ?? null,
        message_type: data.media?.kind ?? "text",
      })
      .select()
      .single();
    if (error) throw new Error(error.message);

    // Enrich with replied_message so the sender sees the reply preview immediately
    let repliedMessage: any = null;
    if (row.reply_to) {
      const { data: refMsg } = await supabase
        .from("messages")
        .select("id, content, message_type, media_name, sender_id")
        .eq("id", row.reply_to)
        .maybeSingle();
      if (refMsg) {
        const { data: senderProf } = await supabase
          .from("profiles")
          .select("username, display_name")
          .eq("id", refMsg.sender_id)
          .maybeSingle();
        repliedMessage = {
          ...refMsg,
          sender_name: senderProf?.display_name ?? senderProf?.username ?? null,
        };
      }
    }

    return { ...row, replied_message: repliedMessage };
  });

export const getMessage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z.object({ messageId: z.string().uuid() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { userId, supabase } = context;
    const nowIso = new Date().toISOString();

    const { data: row, error } = await supabase
      .from("messages")
      .select("*, profiles!deleted_by_id(username, display_name)")
      .eq("id", data.messageId)
      .is("deleted_at", null)
      .or(`delete_after.is.null,delete_after.gt.${nowIso}`)
      .maybeSingle();

    if (error) throw new Error(error.message);
    // If the message wasn't returned due to expiry, allow it if the user saved it.
    if (!row) {
      const { data: saved } = await supabase
        .from("message_saves")
        .select("message_id")
        .eq("message_id", data.messageId)
        .eq("user_id", userId)
        .maybeSingle();
      if (!saved) return null;

      const { data: row2, error: err2 } = await supabase
        .from("messages")
        .select("*, profiles!deleted_by_id(username, display_name)")
        .eq("id", data.messageId)
        .maybeSingle();
      if (err2) throw new Error(err2.message);
      if (!row2) return null;
      const enriched2 = await enrichMessages({
        supabase,
        userId,
        conversationId: row2.conversation_id,
        rows: [row2],
      });
      return enriched2[0] ?? null;
    }

    const enriched = await enrichMessages({
      supabase,
      userId,
      conversationId: row.conversation_id,
      rows: [row],
    });

    return enriched[0] ?? null;
  });

export const editMessage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z.object({ id: z.string().uuid(), content: z.string().trim().min(1).max(4000, "Message cannot exceed 4000 characters") }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("messages")
      .update({ content: data.content, edited: true })
      .eq("id", data.id)
      .eq("sender_id", context.userId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const markRead = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => z.object({ conversationId: z.string().uuid(), messageIds: z.array(z.string().uuid()).optional() }).parse(input))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    // When the client supplies message IDs, mark only the messages that were
    // actually visible in the chat viewport. This prevents opening a chat at
    // the oldest new message from marking the entire backlog as seen.
    if (data.messageIds?.length) {
      const now = new Date().toISOString();
      const { error } = await supabase
        .from("messages")
        .update({
          seen_at: now,
          first_read_at: now,
          read_at: now,
          viewed_at: now,
        })
        .eq("conversation_id", data.conversationId)
        .neq("sender_id", userId)
        .in("id", data.messageIds);
      if (error) throw new Error(error.message);
      return { ok: true };
    }

    const { error } = await supabase.rpc("mark_conversation_read", {
      _conv_id: data.conversationId,
      _viewer_id: userId,
    } as any);
    if (error) throw new Error(error.message);

    return { ok: true };
  });

export function canMarkMessagesSeen() {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return false;
  }

  // Mark messages as seen whenever the chat is not hidden. This keeps the
  // read receipt reliable in the app shell and browser environments where
  // focus may not be reported consistently.
  return document.visibilityState !== "hidden";
}

export async function markConversationSeenIfVisible({
  conversationId,
  messages,
  meId,
  queryClient,
  markRead,
  isConversationActive = true,
}: {
  conversationId: string;
  messages: Array<{ id: string; sender_id: string; seen_at?: string | null }>;
  meId: string;
  queryClient: { setQueryData: (queryKey: unknown, updater: any) => unknown };
  markRead: (args: { data: { conversationId: string; messageIds?: string[] } }) => Promise<any>;
  isConversationActive?: boolean;
}) {
  if (!conversationId || !isConversationActive || !canMarkMessagesSeen()) {
    return false;
  }

  const unreadMessages = (messages ?? []).filter((message) => {
    const hasReadReceipt = Boolean(message.seen_at || message.read_at || message.first_read_at || message.viewed_at);
    return message.sender_id !== meId && !hasReadReceipt;
  });
  if (unreadMessages.length === 0) {
    return false;
  }

  // The chat must already be rendered in the active conversation for this to count as a genuine view.
  const nowString = new Date().toISOString();
  queryClient.setQueryData(["messages", conversationId], (old: any) => {
    if (!Array.isArray(old)) return old;
    return old.map((message: any) => {
      if (message.sender_id === meId) return message;
      const hasReadReceipt = Boolean(message.seen_at || message.read_at || message.first_read_at || message.viewed_at);
      if (hasReadReceipt) return message;
      return {
        ...message,
        seen_at: nowString,
        first_read_at: message.first_read_at ?? nowString,
        read_at: message.read_at ?? nowString,
        viewed_at: message.viewed_at ?? nowString,
      };
    });
  });

  await markRead({ data: { conversationId, messageIds: unreadMessages.map((message) => message.id) } });
  return true;
}

const ALLOWED_MIME =
  /^(image\/(png|jpeg|jpg|webp|gif|heic|heif|avif)|video\/(mp4|webm|quicktime)|audio\/(webm|ogg|mpeg|mp4|aac|m4a)|application\/pdf|application\/zip|text\/.*|application\/(msword|vnd\.openxmlformats-officedocument.*))$/;

export const createMediaUpload = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        conversationId: z.string().uuid(),
        name: z.string().min(1).max(200),
        mime: z.string().min(1).max(120).regex(ALLOWED_MIME, "Unsupported file type"),
        size: z
          .number()
          .int()
          .positive()
          .max(25 * 1024 * 1024),
        thumbnail: z.boolean().optional(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const ext = data.name.includes(".") ? data.name.split(".").pop() : "bin";
    const path = `${data.conversationId}/${crypto.randomUUID()}.${ext}`;
    const { data: signed, error } = await context.supabase.storage
      .from("chat-media")
      .createSignedUploadUrl(path);
    if (error) throw new Error(error.message);
    if (data.thumbnail) {
      const thumbnailPath = `${path}.thumb.webp`;
      const { data: thumbnailSigned, error: thumbnailError } = await context.supabase.storage
        .from("chat-media")
        .createSignedUploadUrl(thumbnailPath);
      if (thumbnailError) throw new Error(thumbnailError.message);
      return { path, token: signed.token, thumbnailPath, thumbnailToken: thumbnailSigned.token };
    }
    return { path, token: signed.token };
  });

export const cancelMediaUpload = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z.object({
      conversationId: z.string().uuid(),
      path: z.string().min(1).max(300),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    if (!data.path.startsWith(`${data.conversationId}/`)) {
      throw new Error("Invalid upload path");
    }

    const { data: conversation, error: conversationError } = await context.supabase
      .from("conversations")
      .select("user1_id, user2_id")
      .eq("id", data.conversationId)
      .maybeSingle();
    if (conversationError) throw conversationError;
    if (!conversation || ![conversation.user1_id, conversation.user2_id].includes(context.userId)) {
      throw new Error("Forbidden");
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const objectPaths = [data.path, `${data.path}.thumb.webp`];
    const { data: storedObjects, error: lookupError } = await (supabaseAdmin as any)
      .schema("storage")
      .from("objects")
      .select("name, owner_id")
      .eq("bucket_id", "chat-media")
      .in("name", objectPaths);
    if (lookupError) throw lookupError;

    // Both the original and its preview must belong to the requesting user.
    const ownedObjects = (storedObjects ?? []).filter((item: any) => objectPaths.includes(item.name));
    if (ownedObjects.some((item: any) => item.owner_id !== context.userId)) throw new Error("Forbidden");
    if (ownedObjects.length === 0) return { ok: true };

    const { error: removeError } = await supabaseAdmin.storage
      .from("chat-media")
      .remove(ownedObjects.map((item: any) => item.name));
    if (removeError) throw removeError;
    return { ok: true };
  });

export const signedMediaUrl = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => z.object({ path: z.string().min(1).max(300) }).parse(input))
  .handler(async ({ data, context }) => {
    const { data: signed, error } = await context.supabase.storage
      .from("chat-media")
      .createSignedUrl(data.path, 60 * 60);
    if (error) throw new Error(error.message);
    return { url: signed.signedUrl };
  });

export const saveMessage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => z.object({ messageId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc("save_message", { _msg_id: data.messageId });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const unsaveMessage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => z.object({ messageId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc("unsave_message", { _msg_id: data.messageId });
    if (error) throw new Error(error.message);
    return { ok: true };
  });
