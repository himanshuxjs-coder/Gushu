"use client";
import { useCallback, useEffect, useRef, useState } from "react";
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
  const onSubmitRef = useRef(onSubmit);
  const errorMessageRef = useRef(errorMessage);

  // Keep callbacks current without rebuilding the keypad/keyboard handlers.
  onSubmitRef.current = onSubmit;
  errorMessageRef.current = errorMessage;

  const digits = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "⌫"];

  useEffect(() => {
    if (!open) return;
    pinRef.current = "";
    submittingRef.current = false;
    setPin("");
    setError(null);
    setLoading(false);
  }, [open]);

  const press = useCallback((digit: string) => {
    if (submittingRef.current) return;

    if (digit === "⌫") {
      const next = pinRef.current.slice(0, -1);
      pinRef.current = next;
      setPin(next);
      setError(null);
      return;
    }

    if (!digit || pinRef.current.length >= 6) return;

    const next = pinRef.current + digit;
    pinRef.current = next;
    setPin(next);
    setError(null);

    if (next.length !== 6) return;

    // Lock synchronously so rapid taps cannot submit the same PIN twice.
    submittingRef.current = true;
    setLoading(true);

    void (async () => {
      try {
        const ok = await onSubmitRef.current(next);
        if (ok === false) setError(errorMessageRef.current ?? "You seem to be a robot. Enter 6 times '0'.");
      } catch {
        setError("Something went wrong");
      } finally {
        pinRef.current = "";
        submittingRef.current = false;
        setLoading(false);
        setPin("");
      }
    })();
  }, []);

  // Attach the desktop keyboard listener once per open cycle. The stable press
  // callback avoids tearing down and recreating it after every digit entered.
  useEffect(() => {
    if (!open || typeof window === "undefined" || window.matchMedia("(max-width: 768px)").matches) {
      return;
    }

    const handleDesktopKeyDown = (event: KeyboardEvent) => {
      if (/^[0-9]$/.test(event.key)) {
        event.preventDefault();
        press(event.key);
      } else if (event.key === "Backspace" || event.key === "Delete") {
        event.preventDefault();
        press("⌫");
      }
    };

    window.addEventListener("keydown", handleDesktopKeyDown);
    return () => window.removeEventListener("keydown", handleDesktopKeyDown);
  }, [open, press]);

  return (
    <Dialog open={open} onOpenChange={() => {}}>
      <DialogContent
        className="w-80 rounded-2xl bg-card duration-150 will-change-transform"
        showClose={false}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="text-center font-display text-xl">{title}</DialogTitle>
          {description && (
            <DialogDescription className="text-center text-xs">{description}</DialogDescription>
          )}
        </DialogHeader>

        <div className="my-2 flex justify-center gap-3" aria-label={`${pin.length} of 6 verification digits entered`}>
          {Array.from({ length: 6 }).map((_, i) => (
            <div
              key={i}
              className={cn(
                "size-3 rounded-full border-2 transition-[background-color,border-color,transform] duration-100",
                i < pin.length
                  ? "border-primary bg-primary scale-110"
                  : "border-muted-foreground/40",
              )}
            />
          ))}
        </div>

        {error && <p role="alert" className="text-center text-xs text-destructive">{error}</p>}

        <div className="grid grid-cols-3 gap-2 px-2">
          {digits.map((digit, i) => (
            <button
              key={i}
              onClick={() => press(digit)}
              disabled={loading || !digit}
              aria-label={digit === "⌫" ? "Delete last digit" : digit ? `Enter digit ${digit}` : undefined}
              type="button"
              className={cn(
                "flex h-14 touch-manipulation select-none items-center justify-center rounded-xl text-lg font-medium transition-[transform,background-color] duration-75 active:scale-[0.96] disabled:cursor-default",
                digit === ""
                  ? "pointer-events-none opacity-0"
                  : digit === "⌫"
                    ? "text-muted-foreground hover:bg-muted"
                    : "bg-muted hover:bg-muted/70 text-foreground",
              )}
            >
              {loading && digit === "⌫" ? (
                <Loader2 className="size-4 animate-spin" />
              ) : digit === "⌫" ? (
                <Delete className="size-4" />
              ) : (
                digit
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
