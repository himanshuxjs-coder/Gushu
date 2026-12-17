import { lazy } from "react";

// A deployment can replace a hashed lazy chunk while an already-open tab still
// holds the previous app bundle. Recover once by loading the current HTML/assets.
export const LazyEmojiPicker = lazy(async () => {
  try {
    const mod = await import("emoji-picker-react");
    try {
      sessionStorage.removeItem("gushu:emoji-chunk-recovery");
    } catch {
      // Storage may be unavailable in restricted browser contexts.
    }
    return { default: (props: any) => <mod.default {...props} /> };
  } catch (error) {
    let shouldReload = false;
    try {
      if (!sessionStorage.getItem("gushu:emoji-chunk-recovery")) {
        sessionStorage.setItem("gushu:emoji-chunk-recovery", "1");
        shouldReload = true;
      }
    } catch {
      // If storage is unavailable, surface the original error instead of looping.
    }
    if (shouldReload) {
      window.location.reload();
      return new Promise<never>(() => {});
    }
    throw error;
  }
});
