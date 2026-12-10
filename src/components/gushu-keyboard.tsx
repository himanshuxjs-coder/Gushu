import { useEffect, useMemo, useState } from "react";
import { Clipboard, Delete, CornerDownLeft, Smile, ChevronDown, Languages, Sparkles } from "lucide-react";

const WORDS_KEY = "gushu.keyboard.words.v1";
const CLIP_KEY = "gushu.keyboard.clips.v1";

type WordMap = Record<string, number>;

export function rememberKeyboardWords(message: string) {
  if (typeof window === "undefined") return;
  try {
    const words: WordMap = JSON.parse(localStorage.getItem(WORDS_KEY) || "{}");
    for (const raw of message.toLocaleLowerCase().match(/[\p{L}\p{N}']{2,}/gu) ?? []) {
      words[raw] = Math.min((words[raw] || 0) + 1, 100);
    }
    const trimmed = Object.entries(words).sort((a, b) => b[1] - a[1]).slice(0, 1200);
    localStorage.setItem(WORDS_KEY, JSON.stringify(Object.fromEntries(trimmed)));
  } catch { /* Local suggestions are optional; never block typing. */ }
}

export function GushuKeyboard({
  value,
  onKey,
  onClose,
}: {
  value: string;
  onKey: (key: string) => void;
  onClose: () => void;
}) {
  const [words, setWords] = useState<WordMap>({});
  const [typedValue, setTypedValue] = useState(value);
  const [tab, setTab] = useState<"abc" | "emoji" | "clipboard">("abc");
  const [clips, setClips] = useState<string[]>([]);
  const [shift, setShift] = useState(false);
  const [pasteBusy, setPasteBusy] = useState(false);

  useEffect(() => {
    const syncValue = (event: Event) => setTypedValue((event as CustomEvent<string>).detail ?? "");
    window.addEventListener("gushu:keyboard-input", syncValue);
    return () => window.removeEventListener("gushu:keyboard-input", syncValue);
  }, []);

  useEffect(() => {
    try {
      setWords(JSON.parse(localStorage.getItem(WORDS_KEY) || "{}"));
      setClips(JSON.parse(localStorage.getItem(CLIP_KEY) || "[]"));
    } catch { setWords({}); setClips([]); }
  }, []);

  const currentWord = typedValue.match(/[\p{L}\p{N}']+$/u)?.[0]?.toLocaleLowerCase() ?? "";
  const suggestions = useMemo(() => {
    if (!currentWord) return [];
    return Object.entries(words)
      .filter(([word]) => word.startsWith(currentWord) && word !== currentWord)
      .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)
      .slice(0, 3)
      .map(([word]) => word);
  }, [currentWord, words]);

  const paste = async () => {
    setPasteBusy(true);
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        onKey(text);
        const next = [text, ...clips.filter((item) => item !== text)].slice(0, 8);
        setClips(next);
        localStorage.setItem(CLIP_KEY, JSON.stringify(next));
        setTab("abc");
      }
    } catch {
      setTab("clipboard");
    } finally {
      setPasteBusy(false);
    }
  };

  const rows = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];
  const keyClass = "flex h-11 min-w-0 flex-1 touch-manipulation select-none items-center justify-center rounded-[10px] border border-white/10 bg-white/[0.10] text-[19px] font-medium text-foreground shadow-[0_2px_0_rgba(0,0,0,0.12)] transition-[transform,background] duration-75 active:scale-[0.94] active:bg-primary/25 dark:bg-white/[0.09]";

  return (
    <section
      onPointerDown={(event) => { if ((event.target as HTMLElement).closest("button")) event.preventDefault(); }}
      className="gushu-keyboard mx-auto mt-2 w-full max-w-4xl overflow-hidden rounded-[22px] border border-border/70 bg-card/95 p-2.5 shadow-[0_-12px_42px_rgba(0,0,0,0.16)] backdrop-blur-2xl animate-in slide-in-from-bottom-3 fade-in duration-150"
      aria-label="Gushu custom keyboard"
    >
      <div className="mb-2 flex items-center justify-between px-1">
        <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">
          <Sparkles className="size-3.5 text-primary" /> Gushu
        </div>
        <button type="button" onClick={onClose} className="rounded-full px-2.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted active:scale-95">
          Hide keyboard <ChevronDown className="ml-1 inline size-3.5" />
        </button>
      </div>

      <div className="mb-2 grid h-9 grid-cols-[42px_1fr_1fr_1fr_42px] gap-1">
        <button type="button" onClick={() => setTab("abc")} className={`rounded-lg text-xs ${tab === "abc" ? "bg-primary/15 text-primary" : "bg-muted/60 text-muted-foreground"}`}>ABC</button>
        {suggestions.length ? suggestions.map((word) => (
          <button key={word} type="button" onClick={() => onKey(word + " ")} className="truncate rounded-lg bg-muted/70 px-1 text-xs font-medium text-foreground active:bg-primary/15">{word}</button>
        )) : <span className="col-span-3 grid place-items-center text-[11px] text-muted-foreground">Your personal suggestions</span>}
        <button type="button" onClick={() => setTab("emoji")} className={`grid place-items-center rounded-lg ${tab === "emoji" ? "bg-primary/15 text-primary" : "bg-muted/60 text-muted-foreground"}`} aria-label="Emoji"><Smile className="size-4" /></button>
      </div>

      {tab === "abc" && (
        <div className="space-y-1.5">
          {rows.map((row, index) => (
            <div key={row} className="flex justify-center gap-1">
              {index === 2 && <button type="button" className={`${keyClass} max-w-12 bg-muted text-xs`} onClick={() => setShift((s) => !s)} aria-label="Shift"><Languages className="size-4" /></button>}
              {row.split("").map((letter) => (
                <button key={letter} type="button" className={keyClass} onPointerDown={(event) => event.preventDefault()} onClick={() => onKey(shift ? letter.toUpperCase() : letter)}>{shift ? letter.toUpperCase() : letter}</button>
              ))}
              {index === 2 && <button type="button" className={`${keyClass} max-w-12 bg-muted text-xs`} onClick={() => onKey("BACKSPACE")} aria-label="Backspace"><Delete className="size-4" /></button>}
            </div>
          ))}
          <div className="flex gap-1">
            <button type="button" className={`${keyClass} max-w-12 bg-muted text-xs`} onClick={() => onKey(",")}>,</button>
            <button type="button" className={`${keyClass} max-w-12 bg-muted text-xs`} onClick={() => void paste()} aria-label="Paste clipboard" disabled={pasteBusy}><Clipboard className="size-4" /></button>
            <button type="button" className={keyClass} onClick={() => onKey(" ")}>English · Space</button>
            <button type="button" className={`${keyClass} max-w-12 bg-muted text-xs`} onClick={() => onKey(".")}>.</button>
            <button type="button" className="flex h-11 min-w-[54px] items-center justify-center rounded-[10px] bg-primary text-primary-foreground shadow-sm transition-transform active:scale-95" onClick={() => onKey("ENTER")} aria-label="Enter"><CornerDownLeft className="size-5" /></button>
          </div>
          <div className="flex items-center justify-between px-1 pt-0.5">
            <button type="button" onClick={() => setTab("clipboard")} className="flex items-center gap-1.5 py-1 text-[11px] text-muted-foreground"><Clipboard className="size-3.5" /> Clipboard</button>
            <span className="text-[10px] text-muted-foreground">Suggestions learn on this device</span>
          </div>
        </div>
      )}

      {tab === "emoji" && (
        <div className="grid grid-cols-8 gap-1">
          {"😀 😃 😄 😁 😆 🥹 😂 🥰 😍 🤩 😊 🙂 😉 😎 🥳 😭 ❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💯 🔥 ✨ 🎉 🙌 👏 👍 👎 🙏 💪 🤝 💬 💖 💕 💗 😴 🤔 😅 🫡 🥲 😋 🤗 🤭 😇 😌".split(" ").map((emoji, index) => (
            <button key={index} type="button" onClick={() => onKey(emoji)} className="grid aspect-square place-items-center rounded-lg text-[23px] transition-colors hover:bg-muted active:scale-90">{emoji}</button>
          ))}
          <button type="button" onClick={() => setTab("abc")} className="col-span-8 mt-1 rounded-lg bg-muted py-2 text-xs font-medium text-foreground">Back to letters</button>
        </div>
      )}

      {tab === "clipboard" && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold text-foreground">Clipboard</p>
            <button type="button" onClick={() => void paste()} className="rounded-lg bg-primary/10 px-3 py-1.5 text-xs font-semibold text-primary">Paste current clipboard</button>
          </div>
          {clips.length ? clips.map((clip, index) => (
            <button key={index} type="button" onClick={() => { onKey(clip); setTab("abc"); }} className="block w-full truncate rounded-lg bg-muted/70 px-3 py-2 text-left text-xs text-foreground">{clip}</button>
          )) : <p className="py-4 text-center text-xs text-muted-foreground">Pasted items appear here on this device.</p>}
          <button type="button" onClick={() => setTab("abc")} className="w-full rounded-lg bg-muted py-2 text-xs font-medium">Back to letters</button>
        </div>
      )}
    </section>
  );
}
