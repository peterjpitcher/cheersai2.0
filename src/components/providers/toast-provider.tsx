"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { X } from "lucide-react";

export type ToastTone = "success" | "error" | "info";

interface ToastAction {
  label: string;
  onClick: () => void | Promise<void>;
}

interface ToastRecord {
  id: string;
  title: string;
  tone: ToastTone;
  description?: string;
  action?: ToastAction;
}

interface ToastOptions {
  tone?: ToastTone;
  description?: string;
  /** How long a success or information message stays. Never less than six seconds. Errors stay until dismissed. */
  durationMs?: number;
  action?: ToastAction;
}

interface ToastContextValue {
  push: (title: string, options?: ToastOptions) => string;
  dismiss: (id: string) => void;
  success: (title: string, options?: Omit<ToastOptions, "tone">) => string;
  error: (title: string, options?: Omit<ToastOptions, "tone">) => string;
  info: (title: string, options?: Omit<ToastOptions, "tone">) => string;
}

/** Long enough to read. */
const MIN_DURATION = 6000;

const ToastContext = createContext<ToastContextValue | undefined>(undefined);

/** The mounted provider, so that code outside React can raise a message. */
let mounted: ToastContextValue | null = null;

export const appToast = {
  error(title: string, options?: Omit<ToastOptions, "tone">): void {
    mounted?.error(title, options);
  },
};

function generateId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return Math.random().toString(36).slice(2);
}

interface Countdown {
  timer: ReturnType<typeof setTimeout> | null;
  remaining: number;
  startedAt: number;
  /** Pointer over it and focus inside it each hold the countdown. */
  holds: Set<"hover" | "focus">;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastRecord[]>([]);
  const countdowns = useRef(new Map<string, Countdown>());
  const shown = useRef<ToastRecord[]>([]);
  useEffect(() => {
    shown.current = toasts;
  }, [toasts]);

  const dismiss = useCallback((id: string) => {
    const countdown = countdowns.current.get(id);
    if (countdown?.timer) globalThis.clearTimeout(countdown.timer);
    countdowns.current.delete(id);
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const start = useCallback(
    (id: string) => {
      const countdown = countdowns.current.get(id);
      if (!countdown) return;
      countdown.startedAt = Date.now();
      countdown.timer = globalThis.setTimeout(() => dismiss(id), countdown.remaining);
    },
    [dismiss],
  );

  const hold = useCallback((id: string, reason: "hover" | "focus") => {
    const countdown = countdowns.current.get(id);
    if (!countdown) return;
    countdown.holds.add(reason);
    if (!countdown.timer) return;
    globalThis.clearTimeout(countdown.timer);
    countdown.timer = null;
    countdown.remaining = Math.max(0, countdown.remaining - (Date.now() - countdown.startedAt));
  }, []);

  const release = useCallback(
    (id: string, reason: "hover" | "focus") => {
      const countdown = countdowns.current.get(id);
      if (!countdown) return;
      countdown.holds.delete(reason);
      if (countdown.holds.size === 0 && !countdown.timer) start(id);
    },
    [start],
  );

  const push = useCallback(
    (title: string, options?: ToastOptions) => {
      const id = generateId();
      const tone: ToastTone = options?.tone ?? "info";
      const description = options?.description;
      // The same message again replaces the one on screen, so errors do not pile up.
      const same = shown.current.find(
        (toast) => toast.tone === tone && toast.title === title && toast.description === description,
      );
      if (same) dismiss(same.id);
      const record = { id, title, tone, description, action: options?.action };
      shown.current = [...shown.current.filter((toast) => toast.id !== same?.id), record];
      setToasts((current) => [...current, record]);
      if (tone !== "error") {
        countdowns.current.set(id, {
          timer: null,
          remaining: Math.max(MIN_DURATION, options?.durationMs ?? MIN_DURATION),
          startedAt: 0,
          holds: new Set(),
        });
        start(id);
      }
      return id;
    },
    [dismiss, start],
  );

  const success = useCallback((title: string, options?: Omit<ToastOptions, "tone">) => push(title, { ...options, tone: "success" }), [push]);
  const error = useCallback((title: string, options?: Omit<ToastOptions, "tone">) => push(title, { ...options, tone: "error" }), [push]);
  const info = useCallback((title: string, options?: Omit<ToastOptions, "tone">) => push(title, { ...options, tone: "info" }), [push]);

  const value = useMemo<ToastContextValue>(
    () => ({ push, dismiss, success, error, info }),
    [push, dismiss, success, error, info],
  );

  useEffect(() => {
    mounted = value;
    return () => {
      if (mounted === value) mounted = null;
    };
  }, [value]);

  useEffect(() => {
    const running = countdowns.current;
    return () => {
      running.forEach((countdown) => countdown.timer && globalThis.clearTimeout(countdown.timer));
      running.clear();
    };
  }, []);

  const renderToast = (toast: ToastRecord) => {
    const handleAction = () => {
      if (!toast.action) return;
      try {
        const result = toast.action.onClick();
        if (result && typeof (result as Promise<unknown>).then === "function") {
          (result as Promise<unknown>)
            .catch((error) => {
              console.error("[toast] action failed", error);
            })
            .finally(() => dismiss(toast.id));
        } else {
          dismiss(toast.id);
        }
      } catch (error) {
        console.error("[toast] action failed", error);
        dismiss(toast.id);
      }
    };

    const background =
      toast.tone === "success"
        ? "var(--c-status-posted-fg)"
        : toast.tone === "error"
          ? "var(--c-claret)"
          : "var(--c-ink)";

    return (
      <div
        key={toast.id}
        // Marked on each message too: a dismissed one has left the page by the time a dialog asks what was pressed.
        data-toast-region
        className="pointer-events-auto rounded-2xl px-4 py-3 text-sm shadow-lg"
        style={{ background, color: "#fff", animation: "toast-enter var(--m-base) var(--m-ease) both" }}
        onPointerEnter={() => hold(toast.id, "hover")}
        onPointerLeave={() => release(toast.id, "hover")}
        onFocus={() => hold(toast.id, "focus")}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) release(toast.id, "focus");
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-2 break-words">
            <p className="font-semibold">{toast.title}</p>
            {toast.description ? <p className="mt-1 text-xs">{toast.description}</p> : null}
            {toast.action ? (
              <button
                type="button"
                onClick={handleAction}
                className="inline-flex min-h-11 items-center justify-center rounded-full border border-white/60 px-4 text-xs font-semibold text-white transition hover:bg-white/10"
              >
                {toast.action.label}
              </button>
            ) : null}
          </div>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => dismiss(toast.id)}
            className="-mr-2 -mt-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white transition hover:bg-white/10"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  };

  return (
    <ToastContext.Provider value={value}>
      {children}
      <style dangerouslySetInnerHTML={{ __html: `@keyframes toast-enter{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:translateY(0)}}` }} />
      {/* Sits above the phone navigation. Both live regions are always present, so a new message is read out. */}
      <div
        data-toast-region
        className="pointer-events-none fixed inset-x-4 bottom-[calc(var(--bottom-nav-h,44px)+env(safe-area-inset-bottom,0px)+20px)] z-[130] mx-auto flex max-h-[60vh] max-w-sm flex-col gap-2 overflow-y-auto sm:bottom-6"
      >
        <div aria-live="assertive" className="flex flex-col gap-2">
          {toasts.filter((toast) => toast.tone === "error").map(renderToast)}
        </div>
        <div aria-live="polite" className="flex flex-col gap-2">
          {toasts.filter((toast) => toast.tone !== "error").map(renderToast)}
        </div>
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error("useToast must be used within a ToastProvider");
  }
  return context;
}
