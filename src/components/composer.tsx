import { useRef, useState, useEffect, useCallback, lazy, Suspense } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { Paperclip, Send, Smile, Loader as Loader2, X, Mic, Camera, CalendarClock, ChevronUp, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Textarea } from "@/components/ui/textarea";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Drawer, DrawerContent, DrawerTrigger, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { VoiceRecorder } from "./voice-recorder";
import { CameraCapture } from "./camera-capture";
import { cancelMediaUpload, createMediaUpload, sendMessage } from "@/lib/messages.functions";
import { setTyping, clearTyping } from "@/lib/presence.functions";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/hooks/use-mobile";
import { useDraft } from "@/hooks/use-draft";
import { subscribeWithReconnect } from "@/lib/realtime-utils";
import { cancelScheduledMessage, createScheduledMessage, listScheduledMessages, updateScheduledMessage } from "@/lib/scheduling.functions";
import { enqueueTextMessage, removePendingTextMessage } from "@/lib/local-chat-cache";

const LazyEmojiPicker = lazy(async () => {
  const mod = await import("emoji-picker-react");
  return {
    default: (props: any) => <mod.default {...props} />,
  };
});

const MAX_MESSAGE_LENGTH = 4000;

type LiveUploadMeta = {
  uploadId: string;
  senderId: string;
  fileName: string;
  mime: string;
  size: number;
  path?: string;
  progress: number;
};

type ScheduledMessage = {
  id: string;
  content: string;
  scheduled_for: string;
  status: "pending" | "sent" | "cancelled";
};

function kindForMime(mime: string): "image" | "video" | "file" {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  return "file";
}

async function uploadSignedMediaWithProgress(
  path: string,
  token: string,
  body: Blob,
  onProgress: (percent: number) => void,
  onXhr: (xhr: XMLHttpRequest) => void,
  isCancelled: () => boolean,
): Promise<void> {
  const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL || "").replace(/\/$/, "");
  const publishableKey =
    import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    import.meta.env.VITE_SUPABASE_ANON_KEY ||
    "";
  if (!supabaseUrl || !publishableKey) throw new Error("Supabase upload configuration is missing");

  const { data: { session } } = await supabase.auth.getSession();
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    onXhr(xhr);
    const encodedPath = path.split("/").map((segment) => encodeURIComponent(segment)).join("/");
    xhr.open("PUT", `${supabaseUrl}/storage/v1/object/upload/sign/chat-media/${encodedPath}?token=${encodeURIComponent(token)}`);
    xhr.setRequestHeader("apikey", publishableKey);
    xhr.setRequestHeader("x-upsert", "false");
    if (session?.access_token) xhr.setRequestHeader("Authorization", `Bearer ${session.access_token}`);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.min(99, Math.round((event.loaded / event.total) * 100)));
    };
    xhr.onerror = () => reject(new Error("Network error while uploading media"));
    xhr.onabort = () => reject(new DOMException("Upload cancelled", "AbortError"));
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(100);
        resolve();
        return;
      }
      let message = "Upload failed";
      try {
        const response = JSON.parse(xhr.responseText);
        message = response.message || response.error || message;
      } catch {
        if (xhr.statusText) message = xhr.statusText;
      }
      reject(new Error(message));
    };
    if (isCancelled()) { reject(new DOMException("Upload cancelled", "AbortError")); return; }
    const formData = new FormData();
    formData.append("cacheControl", "3600");
    formData.append("", body);
    xhr.send(formData);
  });
}

async function createMediaThumbnail(file: Blob, kind: "image" | "video"): Promise<Blob | null> {
  const canvas = document.createElement("canvas");
  const maxSide = 480;
  const toWebp = () => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.72));
  if (kind === "image") {
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(file);
      const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return await toWebp();
    } catch { return null; } finally { bitmap?.close(); }
  }
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.preload = "metadata"; video.muted = true; video.playsInline = true;
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error("Video thumbnail timed out")), 10000);
      video.onloadedmetadata = () => {
        try { video.currentTime = Number.isFinite(video.duration) && video.duration > 0 ? Math.min(1, video.duration / 2) : 0; }
        catch { clearTimeout(timeout); reject(new Error("Unable to seek video")); }
      };
      video.onseeked = () => { clearTimeout(timeout); resolve(); };
      video.onerror = () => { clearTimeout(timeout); reject(new Error("Unable to decode video")); };
      video.src = objectUrl; video.load();
    });
    if (!video.videoWidth || !video.videoHeight) return null;
    const scale = Math.min(1, maxSide / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return await toWebp();
  } catch { return null; }
  finally { video.pause(); video.removeAttribute("src"); video.load(); URL.revokeObjectURL(objectUrl); }
}

type MediaProgress = (percent: number) => void;

async function compressImageForUpload(file: File, onProgress: MediaProgress): Promise<File> {
  // Keep animated GIFs intact and avoid re-encoding already-small images.
  if (file.type === "image/gif" || file.size < 350 * 1024) {
    onProgress(100);
    return file;
  }

  let bitmap: ImageBitmap | null = null;
  try {
    onProgress(8);
    bitmap = await createImageBitmap(file);
    onProgress(28);
    const maxSide = 2560;
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) {
      onProgress(100);
      return file;
    }
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    onProgress(72);
    const compressed = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.94));
    onProgress(100);
    if (!compressed || compressed.size >= file.size * 0.98) return file;
    const baseName = file.name.replace(/\.[^/.]+$/, "") || "image";
    return new File([compressed], `${baseName}.webp`, { type: "image/webp", lastModified: file.lastModified });
  } catch {
    onProgress(100);
    return file;
  } finally {
    bitmap?.close();
  }
}

async function compressVideoForUpload(
  file: File,
  onProgress: MediaProgress,
  isCancelled: () => boolean,
): Promise<File> {
  if (file.size < 2 * 1024 * 1024 || typeof MediaRecorder === "undefined") {
    onProgress(100);
    return file;
  }

  const video = document.createElement("video");
  const objectUrl = URL.createObjectURL(file);
  let audioContext: AudioContext | null = null;
  let sourceNode: MediaElementAudioSourceNode | null = null;
  let canvasStream: MediaStream | null = null;
  let audioStream: MediaStream | null = null;
  let recordingStream: MediaStream | null = null;

  try {
    video.preload = "auto";
    video.playsInline = true;
    video.muted = false;
    video.src = objectUrl;
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error("Video decoding timed out")), 20000);
      video.onloadedmetadata = () => {
        window.clearTimeout(timeout);
        resolve();
      };
      video.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error("Video could not be decoded"));
      };
      video.load();
    });

    if (!Number.isFinite(video.duration) || video.duration <= 0 || video.duration > 600 || !video.videoWidth || !video.videoHeight) {
      onProgress(100);
      return file;
    }
    if (isCancelled()) throw new DOMException("Upload cancelled", "AbortError");

    const AudioContextConstructor = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioContextConstructor || typeof HTMLCanvasElement.prototype.captureStream !== "function") {
      onProgress(100);
      return file;
    }

    const candidates = [
      "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
      "video/mp4",
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm",
    ];
    const outputMime = candidates.find((type) => MediaRecorder.isTypeSupported(type));
    if (!outputMime) {
      onProgress(100);
      return file;
    }

    const maxSide = 1920;
    const scale = Math.min(1, maxSide / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(2, Math.round(video.videoWidth * scale / 2) * 2);
    canvas.height = Math.max(2, Math.round(video.videoHeight * scale / 2) * 2);
    const context = canvas.getContext("2d");
    if (!context) {
      onProgress(100);
      return file;
    }
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";

    audioContext = new AudioContextConstructor();
    sourceNode = audioContext.createMediaElementSource(video);
    const audioDestination = audioContext.createMediaStreamDestination();
    // Route audio into the recording stream, not the device speakers.
    sourceNode.connect(audioDestination);
    await audioContext.resume();
    audioStream = audioDestination.stream;
    canvasStream = canvas.captureStream(24);
    recordingStream = new MediaStream([
      ...canvasStream.getVideoTracks(),
      ...audioStream.getAudioTracks(),
    ]);

    const recorder = new MediaRecorder(recordingStream, {
      mimeType: outputMime,
      videoBitsPerSecond: canvas.width > 1280 ? 3_800_000 : 2_600_000,
      audioBitsPerSecond: 128_000,
    });
    const chunks: Blob[] = [];
    const resultBlob = await new Promise<Blob>((resolve, reject) => {
      let animationFrame = 0;
      let timeoutId: number | null = null;
      let failure: Error | null = null;
      const cleanupRecording = () => {
        cancelAnimationFrame(animationFrame);
        if (timeoutId !== null) window.clearTimeout(timeoutId);
      };
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };
      recorder.onerror = () => {
        failure = new Error("Video compression failed");
        if (recorder.state !== "inactive") recorder.stop();
      };
      recorder.onstop = () => {
        cleanupRecording();        if (failure) {
          reject(failure);
          return;
        }
        resolve(new Blob(chunks, { type: recorder.mimeType || outputMime }));
      };
      const drawFrame = () => {
        if (isCancelled()) {
          failure = new DOMException("Upload cancelled", "AbortError");
          if (recorder.state !== "inactive") recorder.stop();
          return;
        }
        if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
          context.drawImage(video, 0, 0, canvas.width, canvas.height);
        }
        onProgress(Math.min(99, Math.round((video.currentTime / video.duration) * 100)));
        animationFrame = requestAnimationFrame(drawFrame);
      };
      video.onended = () => {
        if (recorder.state !== "inactive") recorder.stop();
      };
      timeoutId = window.setTimeout(() => {
        failure = new Error("Video compression timed out");
        if (recorder.state !== "inactive") recorder.stop();
      }, Math.ceil(video.duration * 1000) + 30000);
      recorder.start(250);
      animationFrame = requestAnimationFrame(drawFrame);
      video.play().catch(() => {
        failure = new Error("This browser cannot safely re-encode this video");
        if (recorder.state !== "inactive") recorder.stop();
      });
    });

    onProgress(100);
    if (isCancelled()) throw new DOMException("Upload cancelled", "AbortError");
    if (resultBlob.size >= file.size * 0.97) return file;
    const extension = resultBlob.type.includes("mp4") ? "mp4" : "webm";
    const baseName = file.name.replace(/\.[^/.]+$/, "") || "video";
    return new File([resultBlob], `${baseName}.${extension}`, {
      type: resultBlob.type || outputMime,
      lastModified: file.lastModified,
    });
  } catch (error) {
    if (isCancelled() || (error instanceof DOMException && error.name === "AbortError")) {
      throw new DOMException("Upload cancelled", "AbortError");
    }
    console.warn("Video compression unavailable; sending the original video.", error);
    onProgress(100);
    return file;
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(objectUrl);
    recordingStream?.getTracks().forEach((track) => track.stop());
    canvasStream?.getTracks().forEach((track) => track.stop());
    audioStream?.getTracks().forEach((track) => track.stop());
    sourceNode?.disconnect();
    if (audioContext && audioContext.state !== "closed") await audioContext.close().catch(() => {});
  }
}

async function prepareMediaForUpload(
  file: File,
  onProgress: MediaProgress,
  isCancelled: () => boolean,
): Promise<File> {
  if (file.type.startsWith("image/")) return compressImageForUpload(file, onProgress);
  if (file.type.startsWith("video/")) return compressVideoForUpload(file, onProgress, isCancelled);
  onProgress(100);
  return file;
}


export function Composer({
  conversationId,
  replyTo,
  onCancelReply,
  onFocus,
  onBlur,
  isTyping,
  other,
  meId,
  draftPreviewEnabled,
  onTypingChange,
  onDraftChange,
}: {
  conversationId: string;
  replyTo?: any | null;
  onCancelReply?: () => void;
  onFocus?: () => void;
  onBlur?: () => void;
  isTyping?: boolean;
  other?: any | null;
  meId: string;
  draftPreviewEnabled?: boolean;
  onTypingChange?: (isTyping: boolean) => void;
  onDraftChange?: (text: string | null) => void;
}) {
  const { setTextWithoutRender, clear: clearDraft, loaded: draftLoaded, textRef } = useDraft(conversationId);
  const [hasText, setHasText] = useState(false);
  const hasTextRef = useRef(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [cancelUploadDialogOpen, setCancelUploadDialogOpen] = useState(false);
  const uploadInProgressRef = useRef(false);
  const activeUploadRef = useRef<{ xhr: XMLHttpRequest | null; path: string | null; cancelled: boolean } | null>(null);
  const uploadChannelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  const liveUploadRef = useRef<LiveUploadMeta | null>(null);
  const lastUploadBroadcastRef = useRef({ at: 0, percent: -1 });
  const [emoji, setEmoji] = useState(false);
  const [drag, setDrag] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const [showVoice, setShowVoice] = useState(false);
  const [showCamera, setShowCamera] = useState(false);
  const [scheduledMessages, setScheduledMessages] = useState<ScheduledMessage[]>([]);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleListOpen, setScheduleListOpen] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState<ScheduledMessage | null>(null);
  const [scheduleContent, setScheduleContent] = useState("");
  const [scheduleTime, setScheduleTime] = useState("");
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const sendHoldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressTriggeredRef = useRef(false);
  const isMobile = useIsMobile();
  const fileRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const submittingRef = useRef(0);
  const typingTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const lastTypingSentRef = useRef<number>(0);
  const draftChannelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  const draftSequenceRef = useRef(0);
  const draftSessionIdRef = useRef(`${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const lastDraftSequenceRef = useRef(new Map<string, { sessionId: string; seq: number }>());
  const draftDebounceRef = useRef<NodeJS.Timeout | null>(null);
  const draftAnimationFrameRef = useRef<number | null>(null);
  const textareaResizeFrameRef = useRef<number | null>(null);
  const lastDraftTextRef = useRef<string>("");
  const onTypingChangeRef = useRef(onTypingChange);
  const onDraftChangeRef = useRef(onDraftChange);
  useEffect(() => {
    onTypingChangeRef.current = onTypingChange;
    onDraftChangeRef.current = onDraftChange;
  });
  const send = useServerFn(sendMessage);
  const createUpload = useServerFn(createMediaUpload);
  const cancelUpload = useServerFn(cancelMediaUpload);
  const setTypingStatus = useServerFn(setTyping);
  const clearTypingStatus = useServerFn(clearTyping);
  const listScheduled = useServerFn(listScheduledMessages);
  const createScheduled = useServerFn(createScheduledMessage);
  const updateScheduled = useServerFn(updateScheduledMessage);
  const cancelScheduled = useServerFn(cancelScheduledMessage);
  const queryClient = useQueryClient();

  const emitUploadState = useCallback((action: "start" | "progress" | "complete" | "cancelled" | "failed", progress?: number) => {
    const meta = liveUploadRef.current;
    const channel = uploadChannelRef.current;
    if (!meta || !channel) return;
    const nextProgress = typeof progress === "number" ? progress : meta.progress;
    meta.progress = nextProgress;
    void channel.send({
      type: "broadcast",
      event: "upload-state",
      payload: { ...meta, action, progress: nextProgress, updatedAt: Date.now() },
    }).catch(() => {});
  }, []);

  const updateUploadProgress = useCallback((percent: number) => {
    setUploadProgress(percent);
    const now = Date.now();
    const last = lastUploadBroadcastRef.current;
    if (percent === 100 || percent - last.percent >= 2 || now - last.at >= 350) {
      lastUploadBroadcastRef.current = { at: now, percent };
      emitUploadState("progress", percent);
    }
  }, [emitUploadState]);

  useEffect(() => {
    const channel = supabase.channel("chat:" + conversationId, { config: { broadcast: { self: false } } });
    uploadChannelRef.current = channel;
    subscribeWithReconnect(channel);
    return () => {
      uploadChannelRef.current = null;
      void supabase.removeChannel(channel);
    };
  }, [conversationId]);

  const refreshScheduledMessages = useCallback(async () => {
    try {
      const rows = await listScheduled({ data: { conversationId } });
      const pending = rows as ScheduledMessage[];
      setScheduledMessages(pending);
      if (pending.length === 0) setScheduleListOpen(false);
    } catch {
      setScheduledMessages([]);
      setScheduleListOpen(false);
    }
  }, [conversationId, listScheduled]);

  const defaultScheduleTime = useCallback(() => {
    const date = new Date();
    date.setSeconds(0, 0);
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }, []);

  const formatScheduleTimeForInput = useCallback((scheduledFor: string) => {
    const date = new Date(scheduledFor);
    if (Number.isNaN(date.getTime())) return defaultScheduleTime();
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }, [defaultScheduleTime]);

  const formatScheduledLabel = useCallback((scheduledFor: string) => {
    const date = new Date(scheduledFor);
    if (Number.isNaN(date.getTime())) return "Invalid date";
    const pad = (value: number) => String(value).padStart(2, "0");
    const hours = date.getHours();
    const meridiem = hours >= 12 ? "PM" : "AM";
    const hour12 = hours % 12 || 12;
    return `${pad(date.getMonth() + 1)}/${pad(date.getDate())}/${String(date.getFullYear()).slice(-2)} ${hour12}:${pad(date.getMinutes())} ${meridiem}`;
  }, []);

  const minimumScheduleTime = useCallback(() => {
    const date = new Date(Date.now() + 60_000);    const pad = (value: number) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }, []);

  const openSchedule = useCallback((message = textRef.current, item: ScheduledMessage | null = null) => {
    setEditingSchedule(item);
    setScheduleContent(item?.content ?? message);
    setScheduleTime(item ? formatScheduleTimeForInput(item.scheduled_for) : defaultScheduleTime());
    setScheduleOpen(true);
    setScheduleListOpen(true);
  }, [defaultScheduleTime, formatScheduleTimeForInput, textRef]);

  const closeSchedule = useCallback(() => {
    setScheduleOpen(false);
    setEditingSchedule(null);
  }, []);

  const submitSchedule = async () => {
    if (!scheduleContent.trim() || !scheduleTime || scheduleBusy) return;
    setScheduleBusy(true);
    try {
      const scheduledFor = new Date(scheduleTime).toISOString();
      if (editingSchedule) {
        await updateScheduled({ data: { id: editingSchedule.id, content: scheduleContent, scheduledFor } });
        toast.success("Scheduled message updated");
      } else {
        await createScheduled({ data: { conversationId, content: scheduleContent, scheduledFor } });
        setComposerText("");
        clearDraftBroadcast();
        toast.success("Message scheduled");
      }
      await refreshScheduledMessages();
      closeSchedule();
    } catch (error: any) {
      toast.error(error?.message ?? "Could not schedule message");
    } finally {
      setScheduleBusy(false);
    }
  };

  const handleCancelScheduled = async (id: string) => {
    try {
      await cancelScheduled({ data: { id } });
      setScheduledMessages((current) => current.filter((item) => item.id !== id));
      toast.success("Scheduled message cancelled");
    } catch (error: any) {
      toast.error(error?.message ?? "Could not cancel scheduled message");
    }
  };

  const clearSendHold = () => {
    if (sendHoldTimerRef.current) {
      clearTimeout(sendHoldTimerRef.current);
      sendHoldTimerRef.current = null;
    }
  };

  const handleSendPointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    longPressTriggeredRef.current = false;
    clearSendHold();
    sendHoldTimerRef.current = setTimeout(() => {
      longPressTriggeredRef.current = true;
      openSchedule();
    }, 550);
    refocusInput();
  };

  useEffect(() => {
    void refreshScheduledMessages();
    const scheduleChannel = supabase
      .channel(`scheduled:${conversationId}:${meId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "scheduled_messages", filter: `sender_id=eq.${meId}` }, () => {
        void refreshScheduledMessages();
      });
    subscribeWithReconnect(scheduleChannel);    return () => {
      void supabase.removeChannel(scheduleChannel);
    };
  }, [conversationId, meId, refreshScheduledMessages]);

  useEffect(() => {
    return () => {
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      clearTypingStatus({ data: { conversationId } }).catch(() => {});
    };
  }, [conversationId, clearTypingStatus]);

  // Set up draft broadcast channel when draft preview is enabled
  useEffect(() => {
    if (!draftPreviewEnabled) {
      if (draftChannelRef.current) {
        supabase.removeChannel(draftChannelRef.current);
        draftChannelRef.current = null;
      }
      return;
    }

    // Clean up any existing channel
    if (draftChannelRef.current) {
      supabase.removeChannel(draftChannelRef.current);
    }

    const draftChannel = supabase.channel(`draft:${conversationId}`, {
      config: { broadcast: { self: false } },
    });
    draftChannel
      .on("broadcast", { event: "draft" }, (payload) => {
        const data = payload.payload as { userId: string; text: string; seq?: number; sessionId?: string } | null;
        if (!data || data.userId === meId) return;
        const sessionId = data.sessionId ?? "legacy";
        const previous = lastDraftSequenceRef.current.get(data.userId);
        if (previous?.sessionId === sessionId && typeof data.seq === "number" && data.seq <= previous.seq) return;
        if (typeof data.seq === "number") lastDraftSequenceRef.current.set(data.userId, { sessionId, seq: data.seq });
        onDraftChangeRef.current?.(data.text ?? null);
      })
      .on("broadcast", { event: "draft-clear" }, (payload) => {
        const data = payload.payload as { userId: string; seq?: number; sessionId?: string } | null;
        if (!data || data.userId === meId) return;
        const sessionId = data.sessionId ?? "legacy";
        const previous = lastDraftSequenceRef.current.get(data.userId);
        if (previous?.sessionId === sessionId && typeof data.seq === "number" && data.seq <= previous.seq) return;
        if (typeof data.seq === "number") lastDraftSequenceRef.current.set(data.userId, { sessionId, seq: data.seq });
        onDraftChangeRef.current?.(null);
      })
      .on("broadcast", { event: "typing" }, (payload) => {
        const data = payload.payload as { userId: string } | null;
        if (!data || data.userId === meId) return;
        onTypingChangeRef.current?.(true);
      })
      .on("broadcast", { event: "typing-clear" }, (payload) => {
        const data = payload.payload as { userId: string } | null;
        if (!data || data.userId === meId) return;
        onTypingChangeRef.current?.(false);
      });

    subscribeWithReconnect(draftChannel);
    draftChannelRef.current = draftChannel;

    return () => {
      if (draftChannelRef.current) {
        // Broadcast final clear when unmounting
        draftChannelRef.current.send({
          type: "broadcast",
          event: "draft-clear",
          payload: {
            userId: meId,
            seq: ++draftSequenceRef.current,
            sessionId: draftSessionIdRef.current,
          },
        }).catch(() => {});
        supabase.removeChannel(draftChannelRef.current);
        draftChannelRef.current = null;
      }
      if (draftDebounceRef.current) {
        clearTimeout(draftDebounceRef.current);
        draftDebounceRef.current = null;
      }
      if (draftAnimationFrameRef.current !== null) {
        cancelAnimationFrame(draftAnimationFrameRef.current);
        draftAnimationFrameRef.current = null;
      }
      if (textareaResizeFrameRef.current !== null) {
        cancelAnimationFrame(textareaResizeFrameRef.current);
        textareaResizeFrameRef.current = null;
      }
    };
  }, [conversationId, draftPreviewEnabled, meId]);

  const handleTyping = useCallback(
    (currentText: string) => {
      if (!currentText.trim()) {
        if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
        clearTypingStatus({ data: { conversationId } }).catch(() => {});
        // Also broadcast typing-clear via realtime
        if (draftChannelRef.current) {
          draftChannelRef.current
            .send({
              type: "broadcast",
              event: "typing-clear",
              payload: { userId: meId },
            })
            .catch(() => {});
        }
        return;
      }
      const now = Date.now();
      if (now - lastTypingSentRef.current > 1000) {
        setTypingStatus({ data: { conversationId } }).catch(() => {});
        // Also broadcast typing via realtime for faster indicator
        if (draftChannelRef.current) {
          draftChannelRef.current
            .send({
              type: "broadcast",
              event: "typing",
              payload: { userId: meId },
            })
            .catch(() => {});
        }
        lastTypingSentRef.current = now;
      }
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = setTimeout(() => {
        clearTypingStatus({ data: { conversationId } }).catch(() => {});
        if (draftChannelRef.current) {
          draftChannelRef.current
            .send({
              type: "broadcast",
              event: "typing-clear",
              payload: { userId: meId },
            })
            .catch(() => {});
        }
      }, 3000);
    },
    [conversationId, setTypingStatus, clearTypingStatus, meId],
  );

  // Broadcast every input change immediately. Sequence numbers let the receiver
  // discard delayed/out-of-order packets, so a stale partial draft cannot replace
  // a newer full draft when the connection is busy.
  const latestDraftTextRef = useRef("");
  const broadcastDraft = useCallback(
    (currentText: string) => {
      if (!draftPreviewEnabled || !draftChannelRef.current) return;
      if (currentText === latestDraftTextRef.current) return;

      latestDraftTextRef.current = currentText;
      lastDraftTextRef.current = currentText;
      const seq = ++draftSequenceRef.current;
      const hasText = currentText.length > 0;
      void draftChannelRef.current.send({
        type: "broadcast",
        event: hasText ? "draft" : "draft-clear",
        payload: hasText
          ? { userId: meId, text: currentText, seq, sessionId: draftSessionIdRef.current }
          : { userId: meId, seq, sessionId: draftSessionIdRef.current },
      }).catch(() => {});

      // Repeat the newest complete value after a short quiet period. This
      // repairs a dropped/throttled keystroke packet without delaying live input.
      if (draftDebounceRef.current) clearTimeout(draftDebounceRef.current);
      draftDebounceRef.current = setTimeout(() => {
        draftDebounceRef.current = null;
        const channel = draftChannelRef.current;
        if (!channel) return;
        const latestText = latestDraftTextRef.current;
        const latestHasText = latestText.length > 0;
        const latestSeq = ++draftSequenceRef.current;
        void channel.send({
          type: "broadcast",
          event: latestHasText ? "draft" : "draft-clear",
          payload: latestHasText
            ? { userId: meId, text: latestText, seq: latestSeq, sessionId: draftSessionIdRef.current }
            : { userId: meId, seq: latestSeq, sessionId: draftSessionIdRef.current },
        }).catch(() => {});
      }, 120);
    },
    [draftPreviewEnabled, meId],
  );

  // Clear draft broadcast when message is sent
  const clearDraftBroadcast = useCallback(() => {
    if (!draftChannelRef.current) return;
    if (draftDebounceRef.current) {
      clearTimeout(draftDebounceRef.current);
      draftDebounceRef.current = null;
    }
    if (draftAnimationFrameRef.current !== null) {
      cancelAnimationFrame(draftAnimationFrameRef.current);
      draftAnimationFrameRef.current = null;
    }
    lastDraftTextRef.current = "";
    latestDraftTextRef.current = "";
    const seq = ++draftSequenceRef.current;
    draftChannelRef.current
      .send({
        type: "broadcast",
        event: "draft-clear",
        payload: { userId: meId, seq, sessionId: draftSessionIdRef.current },
      })
      .catch(() => {});
  }, [meId]);

  async function uploadAndSend(file: File) {
    if (uploadInProgressRef.current) return;
    if (file.size > 100 * 1024 * 1024) {
      toast.error("File too large to prepare (max 100 MB)");
      return;
    }

    uploadInProgressRef.current = true;
    activeUploadRef.current = { xhr: null, path: null, cancelled: false };
    setUploadProgress(0);
    liveUploadRef.current = { uploadId: crypto.randomUUID(), senderId: meId, fileName: file.name || "Attachment", mime: file.type || "application/octet-stream", size: file.size, progress: 0 };
    lastUploadBroadcastRef.current = { at: 0, percent: -1 };
    let attachmentFile = file;
    const mime = file.type || "application/octet-stream";
    emitUploadState("start", 0);

    try {
      attachmentFile = await prepareMediaForUpload(
        file,
        (percent) => updateUploadProgress(Math.round(percent * 0.35)),
        () => Boolean(activeUploadRef.current?.cancelled),
      );
      if (activeUploadRef.current?.cancelled) throw new DOMException("Upload cancelled", "AbortError");
      if (attachmentFile.size > 100 * 1024 * 1024) {
        throw new Error("File is still larger than 100 MB after compression");
      }
      const normalizedMime = attachmentFile.type || mime;
      const mediaKind = kindForMime(normalizedMime);
      const thumbnail = mediaKind === "image" || mediaKind === "video" ? await createMediaThumbnail(attachmentFile, mediaKind) : null;
      const { path, token, thumbnailPath, thumbnailToken } = await createUpload({
        data: { conversationId, name: attachmentFile.name || `attachment-${Date.now()}`, mime: normalizedMime, size: attachmentFile.size, thumbnail: Boolean(thumbnail) },
      });
      activeUploadRef.current!.path = path;
      if (liveUploadRef.current) {
        liveUploadRef.current.path = path;
        liveUploadRef.current.fileName = attachmentFile.name || "Attachment";
        liveUploadRef.current.mime = normalizedMime;
        liveUploadRef.current.size = attachmentFile.size;
      }
      if (activeUploadRef.current!.cancelled) throw new DOMException("Upload cancelled", "AbortError");
      if (thumbnail && thumbnailPath && thumbnailToken) {
        updateUploadProgress(38);
        try { await uploadSignedMediaWithProgress(thumbnailPath, thumbnailToken, thumbnail, () => {}, (xhr) => { if (activeUploadRef.current) activeUploadRef.current.xhr = xhr; }, () => Boolean(activeUploadRef.current?.cancelled)); }
        catch (thumbnailError) { if (activeUploadRef.current?.cancelled) throw thumbnailError; console.warn("Thumbnail upload failed; sending original media.", thumbnailError); }
      }
      if (activeUploadRef.current!.cancelled) throw new DOMException("Upload cancelled", "AbortError");
      updateUploadProgress(40);
      await uploadSignedMediaWithProgress(path, token, attachmentFile, (percent) => updateUploadProgress(Math.min(99, 40 + Math.round(percent * 0.59))), (xhr) => { if (activeUploadRef.current) activeUploadRef.current.xhr = xhr; }, () => Boolean(activeUploadRef.current?.cancelled));
      setUploadProgress(null);
      setCancelUploadDialogOpen(false);
      await send({
        data: {
          conversationId,
          media: {
            path,
            mime: normalizedMime,
            name: attachmentFile.name || `attachment-${Date.now()}`,
            size: attachmentFile.size,
            kind: kindForMime(normalizedMime),
          },
        },
      });
      emitUploadState("complete", 100);
    } catch (e: any) {
      const cancelled = Boolean(activeUploadRef.current?.cancelled);
      emitUploadState(cancelled ? "cancelled" : "failed");
      if (cancelled && activeUploadRef.current?.path) {
        try {
          await cancelUpload({ data: { conversationId, path: activeUploadRef.current.path } });
        } catch {
          toast.error("Upload cancelled, but temporary media cleanup failed. Please contact support if the file remains.");
        }
      } else if (!cancelled) {
        toast.error(e?.message ?? "Upload failed");
      }
    } finally {
      activeUploadRef.current = null;
      liveUploadRef.current = null;
      uploadInProgressRef.current = false;
      setUploadProgress(null);
      setCancelUploadDialogOpen(false);
    }
  }

  const uploadAndSendMedia = useCallback(
    async (blob: Blob, kind: "image" | "audio" | "video", name: string) => {
      if (uploadInProgressRef.current) return;
      uploadInProgressRef.current = true;
      activeUploadRef.current = { xhr: null, path: null, cancelled: false };
      setUploadProgress(0);
      liveUploadRef.current = { uploadId: crypto.randomUUID(), senderId: meId, fileName: name || "Attachment", mime: blob.type || "application/octet-stream", size: blob.size, progress: 0 };
      lastUploadBroadcastRef.current = { at: 0, percent: -1 };      try {
        let attachmentFile = new File([blob], name || `attachment-${Date.now()}`, { type: blob.type || "application/octet-stream" });
        attachmentFile = await prepareMediaForUpload(
          attachmentFile,
          (percent) => updateUploadProgress(Math.round(percent * 0.35)),
          () => Boolean(activeUploadRef.current?.cancelled),
        );
        if (activeUploadRef.current?.cancelled) throw new DOMException("Upload cancelled", "AbortError");
        if (attachmentFile.size > 100 * 1024 * 1024) {
          throw new Error("File is still larger than 100 MB after compression");
        }
        const normalizedMime = attachmentFile.type || blob.type;
        const mediaKind = kind === "audio" ? "audio" : kindForMime(normalizedMime);
        const mediaName = attachmentFile.name || name;
        if (liveUploadRef.current) {
          liveUploadRef.current.fileName = mediaName;
          liveUploadRef.current.mime = normalizedMime;
          liveUploadRef.current.size = attachmentFile.size;
        }
        const mediaThumbnail = mediaKind === "image" || mediaKind === "video" ? await createMediaThumbnail(attachmentFile, mediaKind) : null;
        const { path, token, thumbnailPath, thumbnailToken } = await createUpload({
          data: { conversationId, name: mediaName, mime: normalizedMime, size: attachmentFile.size, thumbnail: Boolean(mediaThumbnail) },
        });
        activeUploadRef.current!.path = path;
        if (liveUploadRef.current) liveUploadRef.current.path = path;
        emitUploadState("start", 0);
        if (activeUploadRef.current!.cancelled) throw new DOMException("Upload cancelled", "AbortError");
        if (mediaThumbnail && thumbnailPath && thumbnailToken) {
          updateUploadProgress(38);
          try { await uploadSignedMediaWithProgress(thumbnailPath, thumbnailToken, mediaThumbnail, () => {}, (xhr) => { if (activeUploadRef.current) activeUploadRef.current.xhr = xhr; }, () => Boolean(activeUploadRef.current?.cancelled)); }
          catch (thumbnailError) { if (activeUploadRef.current?.cancelled) throw thumbnailError; console.warn("Thumbnail upload failed; sending original media.", thumbnailError); }
        }
        if (activeUploadRef.current!.cancelled) throw new DOMException("Upload cancelled", "AbortError");
        updateUploadProgress(40);
        await uploadSignedMediaWithProgress(path, token, attachmentFile, (percent) => updateUploadProgress(Math.min(99, 40 + Math.round(percent * 0.59))), (xhr) => { if (activeUploadRef.current) activeUploadRef.current.xhr = xhr; }, () => Boolean(activeUploadRef.current?.cancelled));
        setUploadProgress(null);
        setCancelUploadDialogOpen(false);
        await send({ data: { conversationId, media: { path, mime: normalizedMime, name: mediaName, size: attachmentFile.size, kind: mediaKind } } });
        emitUploadState("complete", 100);
        if (kind === "audio") setShowVoice(false);
        if (kind === "image" || kind === "video") setShowCamera(false);
      } catch (e: any) {
        const cancelled = Boolean(activeUploadRef.current?.cancelled);
        emitUploadState(cancelled ? "cancelled" : "failed");
        if (cancelled && activeUploadRef.current?.path) {
          try {
            await cancelUpload({ data: { conversationId, path: activeUploadRef.current.path } });
          } catch {
            toast.error("Upload cancelled, but temporary media cleanup failed. Please contact support if the file remains.");
          }
        } else if (!cancelled) {
          toast.error(e?.message ?? "Upload failed");
        }
      } finally {
        activeUploadRef.current = null;
        liveUploadRef.current = null;
        uploadInProgressRef.current = false;
        setUploadProgress(null);
        setCancelUploadDialogOpen(false);
      }
    },
    [conversationId, createUpload, send, cancelUpload, emitUploadState, updateUploadProgress, meId],
  );

  const refocusInput = useCallback(() => {
    requestAnimationFrame(() => {
      textareaRef.current?.focus({ preventScroll: true });
    });
  }, []);

  async function submit() {
    const content = textRef.current.trim();
    if (!content) return;

    if (content.length > MAX_MESSAGE_LENGTH) {
      toast.error("Message cannot exceed 4000 characters.");
      setComposerText(content.slice(0, MAX_MESSAGE_LENGTH));
      return;
    }

    submittingRef.current += 1;

    const queryKey = ["messages", conversationId];
    const optimisticId = crypto.randomUUID();
    const createdAt = new Date().toISOString();

    // Build replied_message optimistically so the sender sees the reply preview immediately
    const repliedMessage = replyTo
      ? {
          id: replyTo.id,
          content: replyTo.content,
          message_type: replyTo.message_type,
          media_name: replyTo.media_name,
          sender_id: replyTo.sender_id,
          sender_name:
            replyTo.sender_id === meId
              ? "You"
              : other?.display_name || other?.username || "Other",
        }
      : null;

    const newMessage = {
      id: optimisticId,
      conversation_id: conversationId,
      sender_id: meId,
      content,
      reply_to: replyTo?.id ?? null,
      replied_message: repliedMessage,
      created_at: createdAt,
      message_type: "text" as const,
      is_optimistic: true,
      read_at: null,
      edited: false,
      reactions: [],
      is_saved: false,
      saved_by_me: false,
    };
    const pendingPayload = {
      id: optimisticId,
      conversation_id: conversationId,
      sender_id: meId,
      content,
      reply_to: replyTo?.id ?? null,
      message_type: "text" as const,
    };

    clearDraft();
    if (textareaRef.current) textareaRef.current.value = "";
    if (hasTextRef.current) {
      hasTextRef.current = false;
      setHasText(false);
    }
    scheduleTextareaResize();
    clearDraftBroadcast();
    queryClient.setQueryData(queryKey, (old: any) => {
      const current = old ?? [];
      if (current.some((message: any) => message.id === optimisticId)) return current;
      const next = [...current, newMessage];
      next.sort((a: any, b: any) => {
        const timeDiff = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
        return timeDiff || String(a.id).localeCompare(String(b.id));
      });
      return next;
    });
    queryClient.setQueryData(["conversations"], (old: any) => {
      if (!Array.isArray(old)) return old;
      return old.map((conv: any) => {
        if (conv.id !== conversationId) return conv;
        return {
          ...conv,
          last: { content, message_type: "text", created_at: createdAt, sender_id: meId },
          last_message_at: createdAt,
          unread: 0,
        };
      });
    });

    onCancelReply?.();
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);

    let queuedLocally = false;
    try {
      // Persist to the outbox and send to Supabase concurrently. The optimistic
      // row is already in React Query, so IndexedDB latency must never delay the
      // network send or the visible message.
      const queuePromise = enqueueTextMessage({
        id: optimisticId,
        userId: meId,
        conversationId,
        payload: pendingPayload,
        localMessage: newMessage,
        queuedAt: Date.now(),
      }).then(() => true, () => false);

      clearTypingStatus({ data: { conversationId } }).catch(() => {});

      let sendResult: any;
      try {
        sendResult = await supabase
          .from("messages")
          .insert({
            id: optimisticId,
            conversation_id: conversationId,
            sender_id: meId,
            content,
            reply_to: replyTo?.id ?? null,
            message_type: "text",
          })
          .select()
          .single();
      } finally {
        // Wait for the local write before cleanup, even if the network request
        // throws, so a late IndexedDB write cannot resurrect an already-sent row.
        queuedLocally = await queuePromise;
      }

      const { data: confirmedMessage, error: sendError } = sendResult;
      if (sendError) throw sendError;
      await removePendingTextMessage(optimisticId).catch(() => {});

      if (confirmedMessage) {
        queryClient.setQueryData(queryKey, (old: any) => {
          const list = (old || []).slice();
          const alreadyHasConfirmed = list.some((item: any) => item.id === confirmedMessage.id);
          if (alreadyHasConfirmed) {
            return list.filter((item: any) => item.id !== optimisticId);
          }

          let replaced = false;
          for (let i = 0; i < list.length; i++) {
            if (list[i].id === optimisticId) {
              list[i] = {
                ...confirmedMessage,
                is_optimistic: false,
                reactions: list[i].reactions ?? confirmedMessage.reactions ?? [],
                is_saved: list[i].is_saved ?? confirmedMessage.is_saved,
                saved_by_me: list[i].saved_by_me ?? confirmedMessage.saved_by_me,
                // Preserve the optimistic replied_message (confirmedMessage also carries it now)
                replied_message: confirmedMessage.replied_message ?? list[i].replied_message ?? null,
              };
              replaced = true;
              break;
            }
          }

          if (!replaced) {
            const confirmedTs = new Date(confirmedMessage.created_at).getTime();
            for (let i = 0; i < list.length; i++) {
              const msg = list[i];
              if (!msg.is_optimistic) continue;
              if (
                msg.sender_id === confirmedMessage.sender_id &&                msg.content === confirmedMessage.content &&
                (msg.reply_to ?? null) === (confirmedMessage.reply_to ?? null)
              ) {
                const optTs = new Date(msg.created_at).getTime();
                if (Math.abs(optTs - confirmedTs) < 5000) {
                  list[i] = {
                    ...confirmedMessage,
                    is_optimistic: false,
                    reactions: msg.reactions ?? confirmedMessage.reactions ?? [],
                    is_saved: msg.is_saved ?? confirmedMessage.is_saved,
                    saved_by_me: msg.saved_by_me ?? confirmedMessage.saved_by_me,
                    replied_message: confirmedMessage.replied_message ?? msg.replied_message ?? null,
                  };
                  replaced = true;
                  break;
                }
              }
            }
          }

          if (!replaced) {
            list.push(confirmedMessage);
          }
          list.sort((a: any, b: any) => {
            const timeDiff = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
            return timeDiff || String(a.id).localeCompare(String(b.id));
          });
          return list;
        });
      }

    } catch (e: any) {
      const networkFailure =
        (typeof navigator !== "undefined" && !navigator.onLine) ||
        e instanceof TypeError ||
        /network|fetch|connection|timeout/i.test(String(e?.message ?? ""));

      if (queuedLocally && networkFailure) {
        toast.message("Saved on this device. It will send when you are online.");
      } else {
        if (queuedLocally) await removePendingTextMessage(optimisticId).catch(() => {});
        toast.error(e?.message ?? "Send failed");
        if (!textRef.current) setComposerText(content);
        queryClient.setQueryData(queryKey, (old: any) => {
          return (old || []).map((msg: any) => {
            if (msg.id === optimisticId) {
              return { ...msg, is_optimistic: false, send_failed: true };
            }
            return msg;
          });
        });
      }
    } finally {
      submittingRef.current = Math.max(0, submittingRef.current - 1);
      if (isMobile) refocusInput();
    }
  }

  const scheduleTextareaResize = useCallback(() => {
    if (textareaResizeFrameRef.current !== null) {
      cancelAnimationFrame(textareaResizeFrameRef.current);
    }
    textareaResizeFrameRef.current = requestAnimationFrame(() => {
      textareaResizeFrameRef.current = null;
      const element = textareaRef.current;
      if (!element) return;
      element.style.height = "auto";
      const maxHeight = 144;
      element.style.height = `${Math.min(Math.max(element.scrollHeight, 40), maxHeight)}px`;      element.style.overflowY = element.scrollHeight > maxHeight ? "auto" : "hidden";
    });
  }, []);

  useEffect(() => {
    if (!draftLoaded) {
      // Do not flash the previous conversation's draft while the next draft loads.
      if (textareaRef.current) textareaRef.current.value = "";
      hasTextRef.current = false;
      setHasText(false);
      return;
    }
    // Draft restoration is the only time the uncontrolled textarea needs its
    // value synchronized from React state; ordinary keystrokes stay DOM-local.
    if (textareaRef.current) textareaRef.current.value = textRef.current;
    const restoredHasText = Boolean(textRef.current.trim());
    hasTextRef.current = restoredHasText;
    setHasText(restoredHasText);
    scheduleTextareaResize();
    return () => {
      if (textareaResizeFrameRef.current !== null) {
        cancelAnimationFrame(textareaResizeFrameRef.current);
        textareaResizeFrameRef.current = null;
      }
    };
  }, [draftLoaded, scheduleTextareaResize, textRef]);

  const setComposerText = useCallback(
    (valueOrUpdater: string | ((previous: string) => string)) => {
      const previous = textRef.current;
      const nextValue = typeof valueOrUpdater === "function"
        ? valueOrUpdater(previous)
        : valueOrUpdater;
      const boundedValue = nextValue.slice(0, MAX_MESSAGE_LENGTH);
      setTextWithoutRender(boundedValue);
      if (textareaRef.current && textareaRef.current.value !== boundedValue) {
        textareaRef.current.value = boundedValue;
      }
      const nextHasText = Boolean(boundedValue.trim());
      if (nextHasText !== hasTextRef.current) {
        hasTextRef.current = nextHasText;
        setHasText(nextHasText);
      }
      scheduleTextareaResize();
      handleTyping(boundedValue);
      broadcastDraft(boundedValue);
    },
    [textRef, setTextWithoutRender, scheduleTextareaResize, handleTyping, broadcastDraft],
  );

  const handleTextChange = useCallback(
    (value: string) => {
      setComposerText(value);
      if (value.length > MAX_MESSAGE_LENGTH) {
        toast.error("Message cannot exceed 4000 characters.");
      }
    },
    [setComposerText],
  );


  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== "Enter") return;
    if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.nativeEvent.isComposing || !textRef.current.trim()) return;

    e.preventDefault();
    void submit();
  }

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        const f = e.dataTransfer.files?.[0];
        if (f) uploadAndSend(f);
      }}
      className="relative p-2 sm:p-6"
      style={{ paddingBottom: "calc(0.5rem + env(safe-area-inset-bottom))" }}
    >
      {drag && (
        <div className="pointer-events-none absolute inset-4 grid place-items-center rounded-2xl border-2 border-dashed border-foreground/30 bg-foreground/5 text-xs uppercase tracking-widest text-foreground/70">
          Drop to send
        </div>
      )}

      {replyTo && (
        <div className="mx-auto mb-2 max-w-4xl px-2 md:px-0">
          <div className="flex items-center justify-between rounded-lg border border-border bg-muted/50 p-2 text-sm shadow-sm backdrop-blur-sm">
            <div className="flex min-w-0 flex-1 items-start gap-2">
              <div className="mt-1 size-1 shrink-0 rounded-full bg-primary" />
              <div className="min-w-0 flex-1 break-all whitespace-normal text-muted-foreground" style={{ overflowWrap: "anywhere" }}>
                <span className="font-semibold text-foreground">
                  {replyTo.sender_name ? `${replyTo.sender_name}: ` : ""}
                </span>
                {replyTo.content ?? replyTo.media_name ?? "message"}
              </div>
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="size-6 shrink-0 text-muted-foreground hover:text-destructive"
              onClick={() => onCancelReply?.()}
            >
              <X className="size-3" />
            </Button>
          </div>
        </div>
      )}

      {scheduledMessages.length > 0 && (
        <div className="mx-auto mb-2 w-full max-w-4xl px-2 md:px-0">
          <button
            type="button"
            onClick={() => {
              // Never open an empty scheduled-message list.
              if (scheduledMessages.length === 0) {
                setScheduleListOpen(false);
                return;
              }
              setScheduleListOpen((open) => !open);
            }}
            className="group flex w-full items-center justify-between rounded-xl border border-primary/20 bg-card/80 px-3 py-2 text-left shadow-sm backdrop-blur transition-all duration-300 hover:border-primary/45 hover:shadow-[0_0_24px_rgba(99,102,241,0.12)]"
            aria-expanded={scheduleListOpen}
          >
            <span className="flex items-center gap-2 text-xs font-medium text-foreground">
              <CalendarClock className="size-4 text-primary transition-transform duration-300 group-hover:-rotate-12" />
              {scheduledMessages.length} scheduled {scheduledMessages.length === 1 ? "message" : "messages"}
            </span>
            <ChevronUp className={cn("size-4 text-muted-foreground transition-transform duration-300", !scheduleListOpen && "rotate-180")} />
          </button>
          <div className={cn("grid transition-[grid-template-rows,opacity] duration-300", scheduleListOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0")}>
            <div className="min-h-0 overflow-hidden">
              <div className="mt-2 space-y-2 rounded-xl border border-border/70 bg-card/90 p-2 shadow-lg backdrop-blur-xl">
                {scheduledMessages.map((item) => (
                  <div key={item.id} className="flex items-center gap-3 rounded-lg border border-border/50 bg-muted/30 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs text-foreground">{item.content}</p>
                      <p className="mt-0.5 text-[10px] text-primary">{formatScheduledLabel(item.scheduled_for)}</p>
                    </div>
                    <button type="button" onClick={() => openSchedule(item.content, item)} className="rounded-md bg-muted/60 p-1.5 text-foreground/75 transition-colors hover:bg-primary/15 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40" aria-label="Edit scheduled message">
                      <Pencil className="size-3.5" />
                    </button>
                    <button type="button" onClick={() => void handleCancelScheduled(item.id)} className="rounded-md bg-muted/60 p-1.5 text-foreground/75 transition-colors hover:bg-destructive/15 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive/40" aria-label="Cancel scheduled message">
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="composer-shell tactile-control relative mx-auto flex max-w-4xl items-end gap-1.5 rounded-2xl border border-border/80 p-1.5 backdrop-blur-xl sm:gap-2 sm:p-2">
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-8 sm:size-10"
          onClick={(event) => {
            event.preventDefault();
            fileRef.current?.click();
          }}
          aria-label="Attach"
        >
          <Paperclip className="size-4" />
        </Button>
        <input
          id={`attachment-${conversationId}`}
          ref={fileRef}
          type="file"
          accept="image/*,video/*,audio/*,.pdf,.zip"
          className="absolute h-px w-px opacity-0"
          tabIndex={-1}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) uploadAndSend(f);
            e.currentTarget.value = "";
          }}
        />
        {uploadProgress !== null && (
          <button
            type="button"
            onClick={() => setCancelUploadDialogOpen(true)}
            className="group relative grid size-10 shrink-0 animate-in place-items-center rounded-full bg-violet-500/10 p-[2px] shadow-[0_0_10px_rgba(168,85,247,0.45),0_0_22px_rgba(168,85,247,0.22)] ring-1 ring-violet-400/70 transition-all duration-200 hover:scale-105 hover:shadow-[0_0_14px_rgba(192,132,252,0.8),0_0_28px_rgba(168,85,247,0.4)] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/70 fade-in zoom-in-90"
            aria-label={`Upload in progress, ${uploadProgress} percent. Click to cancel.`}
            title="Click to cancel upload"
          >
            <span className="absolute inset-0 rounded-full" style={{ background: `conic-gradient(#c084fc 0%, #a855f7 ${uploadProgress}%, rgba(168,85,247,0.12) ${uploadProgress}% 100%)`, filter: "drop-shadow(0 0 4px rgba(192,132,252,0.95)) drop-shadow(0 0 8px rgba(168,85,247,0.65))" }} />
            <span className="relative grid size-full place-items-center rounded-full bg-background/95 backdrop-blur-sm">
              <span className="text-[10px] font-bold tabular-nums tracking-tight text-foreground">{uploadProgress}%</span>
              <span className="absolute -right-0.5 -top-0.5 grid size-3.5 place-items-center rounded-full border border-background bg-violet-500 text-white shadow-[0_0_8px_rgba(168,85,247,0.9)] transition-transform group-hover:scale-110">
                <X className="size-2.5" />
              </span>
            </span>
          </button>
        )}
        <Textarea
          ref={textareaRef}
          defaultValue=""
          onChange={(e) => handleTextChange(e.target.value)}
          onFocus={() => {
            setIsFocused(true);
            onFocus?.();
          }}
          onBlur={() => {
            if (submittingRef.current > 0) return;
            setIsFocused(false);
            onBlur?.();
            if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
            clearTypingStatus({ data: { conversationId } }).catch(() => {});
            clearDraftBroadcast();
          }}
          onKeyDown={onKeyDown}
          rows={1}
          placeholder="Type a message…"
          maxLength={MAX_MESSAGE_LENGTH}
          className="min-h-[40px] flex-1 resize-none border-0 bg-transparent px-2 py-2.5 text-sm focus-visible:ring-0 sm:py-2"
        />

        <EmojiPickerWrapper setText={setComposerText} />

        {!hasText && (
          <div className="flex items-center gap-1 sm:gap-2">            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-8 sm:size-10 text-muted-foreground hover:text-primary"
              onClick={() => setShowCamera(true)}
              aria-label="Camera"
            >
              <Camera className="size-4" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-8 sm:size-10 text-muted-foreground hover:text-primary"
              onClick={() => setShowVoice(true)}
              aria-label="Voice Note"
            >
              <Mic className="size-4" />
            </Button>
          </div>
        )}

        {hasText && (
          <Button
            type="button"
            onPointerDown={handleSendPointerDown}
            onPointerUp={clearSendHold}
            onPointerLeave={clearSendHold}
            onContextMenu={(event) => {
              event.preventDefault();
              clearSendHold();
              openSchedule();
            }}
            onClick={() => {
              if (longPressTriggeredRef.current) {
                longPressTriggeredRef.current = false;
                return;
              }
              void submit();
            }}
            disabled={!hasText}
            className={cn("h-8 rounded-xl px-3 sm:h-10 sm:px-4 sm:gap-1.5")}
          >
            <Send className="size-4" />
            <span className="hidden text-[11px] font-bold uppercase tracking-wider sm:inline-block">Send</span>
          </Button>
        )}
      </div>

      <AlertDialog open={cancelUploadDialogOpen} onOpenChange={setCancelUploadDialogOpen}>
        <AlertDialogContent className="max-w-[calc(100%-2rem)] rounded-2xl sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel media upload?</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to cancel this upload? The uploaded media will be removed and won't be sent.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep uploading</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                const upload = activeUploadRef.current;
                if (upload) {
                  upload.cancelled = true;
                  upload.xhr?.abort();
                }
                setCancelUploadDialogOpen(false);
              }}            >
              Yes, cancel upload
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {scheduleOpen && (
        <div className="absolute inset-x-2 bottom-full z-50 mb-2 origin-bottom animate-in fade-in zoom-in-95 duration-200 sm:inset-x-6">
          <div className="mx-auto w-full max-w-md rounded-2xl border border-border bg-background/95 p-3 text-foreground shadow-xl backdrop-blur-xl sm:p-4">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <p className="flex items-center gap-2 text-sm font-semibold text-foreground"><CalendarClock className="size-4 text-primary" /> {editingSchedule ? "Edit schedule" : "Schedule message"}</p>
              <p className="mt-1 text-[11px] text-muted-foreground">Only you can see pending scheduled messages.</p>
            </div>
            <button type="button" onClick={closeSchedule} className="rounded-md bg-muted/60 p-1.5 text-foreground/75 transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40" aria-label="Close scheduling">
              <X className="size-4" />
            </button>
          </div>
          <textarea
            value={scheduleContent}
            onChange={(event) => setScheduleContent(event.target.value.slice(0, MAX_MESSAGE_LENGTH))}
            rows={2}
            className="w-full resize-none rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none placeholder:text-muted-foreground transition focus:border-primary focus:ring-2 focus:ring-primary/20"
            placeholder="Message to schedule"
          />
          <div className="mt-3 flex items-center gap-2">
            <input
              type="datetime-local"
              value={scheduleTime}
              min={minimumScheduleTime()}
              onChange={(event) => setScheduleTime(event.target.value)}
              className="min-w-0 flex-1 rounded-xl border border-border bg-background px-3 py-2 text-xs text-foreground outline-none [color-scheme:light] focus:border-primary focus:ring-2 focus:ring-primary/20 dark:[color-scheme:dark]"
              aria-label="Schedule time"
            />
            <button type="button" onClick={() => void submitSchedule()} disabled={scheduleBusy || !scheduleContent.trim() || !scheduleTime} className="rounded-xl bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground shadow-sm transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:cursor-not-allowed disabled:opacity-50">
              {scheduleBusy ? <Loader2 className="size-4 animate-spin" /> : editingSchedule ? "Update" : "Schedule"}
            </button>
          </div>
        </div>
      </div>
      )}

      {showVoice && (
        <div className="absolute inset-x-2 bottom-2 z-40 sm:inset-x-6 sm:bottom-6">
          <VoiceRecorder
            onCancel={() => setShowVoice(false)}
            onSend={(blob) => uploadAndSendMedia(blob, "audio", `voice-${Date.now()}.webm`)}
          />
        </div>
      )}

      {showCamera && (
        <CameraCapture
          onClose={() => setShowCamera(false)}
          onCapture={(blob, kind) => uploadAndSendMedia(blob, kind, `capture-${Date.now()}.jpg`)}
        />
      )}
    </div>
  );
}

function EmojiPickerWrapper({ setText }: { setText: (t: string | ((prev: string) => string)) => void }) {
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);

  const onEmoji = (d: any) => {
    setText((t) => t + d.emoji);
    if (!isMobile) setOpen(false);
  };

  const picker = (
    <Suspense fallback={<div className="grid h-[350px] w-full place-items-center text-xs text-muted-foreground">Loading emoji…</div>}>
      <LazyEmojiPicker
        className="!border-none !shadow-none"
        width="100%"
        height={isMobile ? 350 : 400}
        theme={
          typeof document !== "undefined" &&
          document.documentElement.classList.contains("dark")
            ? "dark"
            : "light"
        }
        onEmojiClick={onEmoji}
      />
    </Suspense>
  );

  if (isMobile) {
    return (
      <Drawer open={open} onOpenChange={setOpen}>
        <DrawerTrigger asChild>
          <Button type="button" size="icon" variant="ghost" className="size-8">
            <Smile className="size-4" />
          </Button>
        </DrawerTrigger>
        <DrawerContent className="p-0">
          <DrawerHeader className="sr-only">
            <DrawerTitle>Emoji Picker</DrawerTitle>
          </DrawerHeader>
          <div className="p-1 pb-4">
            {picker}
          </div>
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" size="icon" variant="ghost" className="size-10">
          <Smile className="size-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="end" className="w-auto border-none p-0 shadow-2xl">
        {picker}
      </PopoverContent>
    </Popover>
  );
}