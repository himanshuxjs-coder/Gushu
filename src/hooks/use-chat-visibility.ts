import { useEffect, useState } from "react";

/**
 * Returns true when the user is actively viewing the given chat:
 *   1. A conversation is selected (conversationId is truthy)
 *   2. The browser document is visible
 *
 * Visibility is used instead of hasFocus() because mobile WebViews can
 * report focus inconsistently while the app is visibly active.
 */
export function useChatVisibility(conversationId: string | undefined): boolean {
  const [isChatActive, setIsChatActive] = useState(() => {
    if (typeof document === "undefined") return false;
    return Boolean(conversationId && document.visibilityState === "visible");
  });

  useEffect(() => {
    if (!conversationId || typeof document === "undefined") {
      setIsChatActive(false);
      return;
    }

    const update = () => {
      const visible = document.visibilityState === "visible";
      setIsChatActive(visible);
    };

    update();

    document.addEventListener("visibilitychange", update);
    window.addEventListener("pageshow", update);
    window.addEventListener("pagehide", update);
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);

    return () => {
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("pageshow", update);
      window.removeEventListener("pagehide", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
      setIsChatActive(false);
    };

  }, [conversationId]);

  return isChatActive;
}
