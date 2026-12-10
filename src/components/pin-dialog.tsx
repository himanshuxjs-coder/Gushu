"use client";
import { useEffect, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Loader as Loader2, Delete } from "lucide-react";

interface PinDialogProps {
  open: boolean;
  title: string;
  description?: string;
  onSubmit: (pin: string) => Promise<boolean | void>;
  onCancel?: () => void;
  errorMessage?: string;
}

export function PinDialog({ open, title, description, onSubmit, onCancel, errorMessage }: PinDialogProps) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const pinRef = useRef("");
  const submittingRef = useRef(false);

  const digits = ["1","2","3","4","5","6","7","8","9","","0","⌫"];

  useEffect(() => {
    if (open) {
      pinRef.current = "";
      submittingRef.current = false;
      setPin("");
      setError(null);
      setLoading(false);
    }
  }, [open]);

  const press = (d: string) => {
    if (submittingRef.current) return;

    if (d === "⌫") {
      const next = pinRef.current.slice(0, -1);
      pinRef.current = next;
      setPin(next);
      setError(null);
      return;
    }
    if (!d || pinRef.current.length >= 6) return;

    const next = pinRef.current + d;
    pinRef.current = next;
    setPin(next);
    setError(null);

    if (next.length !== 6) return;

    // Prevent duplicate submissions from rapid taps.
    submittingRef.current = true;
    setLoading(true);
    void (async () => {
      try {
        const ok = await onSubmit(next);
        if (ok === false) setError(errorMessage ?? "Incorrect PIN");
      } catch {
        setError("Something went wrong");
      } finally {
        pinRef.current = "";
        submittingRef.current = false;
        setLoading(false);
        setPin("");
      }
    })();
  };

  useEffect(() => {
    if (!open || typeof window === "undefined" || window.matchMedia("(max-width: 768px)").matches) {
      return;
    }

    const handleDesktopKeyDown = (event: KeyboardEvent) => {
      if (/^[0-9]$/.test(event.key)) {
        event.preventDefault();
        void press(event.key);
      } else if (event.key === "Backspace" || event.key === "Delete") {
        event.preventDefault();
        void press("⌫");
      }
    };

    window.addEventListener("keydown", handleDesktopKeyDown);
    return () => window.removeEventListener("keydown", handleDesktopKeyDown);
  }, [open, loading, pin]);

  return (
    <Dialog open={open} onOpenChange={() => {}}>
      <DialogContent
        className="w-80 rounded-2xl bg-card"
        showClose={false}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="text-center font-display text-xl">{title}</DialogTitle>
          {description && (
            <DialogDescription className="text-center text-xs">{description}</DialogDescription>
          )}
        </DialogHeader>

        {/* Dots */}
        <div className="my-2 flex justify-center gap-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div
              key={i}
              className={cn(
                "size-3 rounded-full border-2 transition-all duration-150",
                i < pin.length
                  ? "border-primary bg-primary scale-110"
                  : "border-muted-foreground/40",
              )}
            />
          ))}
        </div>

        {error && <p className="text-center text-xs text-destructive">{error}</p>}

        {/* Numpad */}
        <div className="grid grid-cols-3 gap-2 px-2">
          {digits.map((d, i) => (
            <button
              key={i}
              onClick={() => press(d)}
              disabled={loading || !d}
              aria-label={d === "⌫" ? "Delete last digit" : d ? `Enter digit ${d}` : undefined}
              type="button"
              className={cn(
                "flex h-14 touch-manipulation select-none items-center justify-center rounded-xl text-lg font-medium transition-[transform,background-color,opacity] duration-100 active:scale-[0.94]",
                d === ""
                  ? "pointer-events-none opacity-0"
                  : d === "⌫"
                    ? "text-muted-foreground hover:bg-muted"
                    : "bg-muted hover:bg-muted/70 text-foreground",
              )}
            >
              {loading && d === "⌫" ? (
                <Loader2 className="size-4 animate-spin" />
              ) : d === "⌫" ? (
                <Delete className="size-4" />
              ) : (
                d
              )}
            </button>
          ))}
        </div>

        {onCancel && (
          <Button variant="ghost" size="sm" className="w-full text-muted-foreground" onClick={onCancel} disabled={loading}>
            Cancel
          </Button>
        )}
      </DialogContent>
    </Dialog>
  );
}
