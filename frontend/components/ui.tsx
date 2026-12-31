"use client";

import { AlertTriangle, ChevronDown, ChevronUp, Loader2, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { ApiError, type ApiErrorBody } from "@/lib/api";
import { cx } from "@/lib/format";
import { t } from "@/lib/strings";

type Variant = "primary" | "secondary" | "ghost" | "danger";

export function Button({
  variant = "secondary",
  busy,
  icon,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; busy?: boolean; icon?: ReactNode }) {
  const styles: Record<Variant, string> = {
    primary: "bg-primary text-on-primary hover:bg-primary-hover",
    secondary: "bg-surface-2 text-text hover:brightness-110 border border-line",
    ghost: "text-text-2 hover:text-text hover:bg-surface-2",
    danger: "bg-danger-bg text-danger border border-danger/40 hover:brightness-110",
  };
  return (
    <button
      {...rest}
      disabled={rest.disabled || busy}
      className={cx(
        "inline-flex min-h-10 items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition-[filter,background-color,color] duration-150 disabled:cursor-not-allowed disabled:opacity-50",
        styles[variant],
        className,
      )}
    >
      {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}

export function Card({ className, children, ...rest }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...rest} className={cx("rounded-[var(--radius-card)] border border-line bg-surface", className)}>
      {children}
    </div>
  );
}

export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "primary" | "live" | "danger" | "success" }) {
  const tones = {
    neutral: "bg-surface-2 text-text-2",
    primary: "bg-primary/15 text-primary-text",
    live: "bg-live/15 text-live-text",
    danger: "bg-danger-bg text-danger",
    success: "bg-success/15 text-success",
  };
  return <span className={cx("inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold", tones[tone])}>{children}</span>;
}

export function Field({ label, hint, children, htmlFor }: { label: string; hint?: string; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={htmlFor} className="text-sm font-semibold text-text">
        {label}
      </label>
      {children}
      {hint && <p className="text-xs text-text-2">{hint}</p>}
    </div>
  );
}

export const inputCls =
  "min-h-10 w-full rounded-xl border border-line bg-surface-2 px-3 py-2 text-sm text-text placeholder:text-text-2 focus:border-primary-text";

export interface Choice<T extends string | number> {
  value: T;
  label: string;
  hint?: string;
  recommended?: boolean;
}

/** Shows about four choices; the rest sit behind "More" so the decision stays easy. */
export function Choices<T extends string | number>({
  label,
  value,
  onChange,
  options,
  visible = 4,
  name,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: Choice<T>[];
  visible?: number;
  name?: string;
}) {
  const id = useId();
  const selectedIndex = options.findIndex((o) => o.value === value);
  const [open, setOpen] = useState(selectedIndex >= visible);
  const shown = open ? options : options.slice(0, visible);
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1.5 text-sm font-semibold">{label}</legend>
      <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
        {shown.map((o) => {
          const on = o.value === value;
          return (
            <label
              key={String(o.value)}
              className={cx(
                "cursor-pointer rounded-xl border px-3 py-2 text-sm transition-colors duration-150 focus-within:outline focus-within:outline-2 focus-within:outline-[var(--focus)]",
                on ? "border-primary bg-primary/15 text-text" : "border-line bg-surface-2 text-text-2 hover:text-text",
              )}
            >
              <input
                type="radio"
                className="sr-only"
                name={name ?? id}
                checked={on}
                onChange={() => onChange(o.value)}
              />
              <span className="font-semibold">{o.label}</span>
              {o.recommended && <span className="ml-1.5 text-xs text-primary-text">{t.recommended}</span>}
              {o.hint && <span className="block text-xs text-text-2">{o.hint}</span>}
            </label>
          );
        })}
        {options.length > visible && (
          <button type="button" onClick={() => setOpen(!open)} className="rounded-xl px-3 py-2 text-sm text-text-2 hover:text-text">
            {open ? t.less : `${t.more} (${options.length - visible})`}
          </button>
        )}
      </div>
    </fieldset>
  );
}

export function Toggle({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="flex items-start gap-3">
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx("relative mt-0.5 h-6 w-11 shrink-0 rounded-full border border-line transition-colors disabled:opacity-50", checked ? "bg-primary" : "bg-surface-2")}
      >
        <span className={cx("absolute left-0 top-0.5 size-[18px] rounded-full bg-white transition-transform duration-150", checked ? "translate-x-5" : "translate-x-0.5")} />
      </button>
      <label htmlFor={id} className="text-sm">
        <span className="font-semibold">{label}</span>
        {hint && <span className="block text-xs text-text-2">{hint}</span>}
      </label>
    </div>
  );
}

export function ErrorPanel({ error, onRetry, actions }: { error: unknown; onRetry?: () => void; actions?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const body: ApiErrorBody =
    error instanceof ApiError
      ? error.body
      : (error as { title?: string })?.title
        ? (error as ApiErrorBody)
        : { title: t.errors.generic, why: String((error as Error)?.message ?? error), next: "Try again." };
  return (
    <div role="alert" className="rounded-2xl border border-danger/40 bg-danger-bg p-4 text-sm">
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 size-5 shrink-0 text-danger" aria-hidden />
        <div className="flex-1 space-y-1">
          <p className="font-semibold text-text">{body.title}</p>
          {body.why && <p className="text-text">{body.why}</p>}
          {body.next && <p className="text-text-2">{body.next}</p>}
          <div className="flex flex-wrap gap-2 pt-2">
            {onRetry && (
              <Button onClick={onRetry} variant="secondary">
                {t.retry}
              </Button>
            )}
            {actions}
            {body.details && (
              <Button variant="ghost" onClick={() => setOpen(!open)} aria-expanded={open} icon={open ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}>
                {open ? t.hideDetails : t.details}
              </Button>
            )}
          </div>
          {open && body.details && <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap rounded-lg bg-bg p-3 text-xs text-text-2">{body.details}</pre>}
        </div>
      </div>
    </div>
  );
}

export function EmptyState({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-line px-6 py-12 text-center">
      <div className="text-text-2">{icon}</div>
      <p className="font-semibold">{title}</p>
      {children && <div className="max-w-md text-sm text-text-2">{children}</div>}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cx("animate-pulse rounded-xl bg-surface-2", className)} aria-hidden />;
}

export function Modal({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>("button, input, select, textarea")?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      prev?.focus();
    };
  }, [open, onClose]);
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }} onClick={onClose}>
          <motion.div
            ref={ref}
            role="dialog"
            aria-modal="true"
            aria-label={title}
            className="w-full max-w-md rounded-2xl border border-line bg-surface p-5 shadow-2xl"
            initial={{ scale: 0.97, y: 8 }}
            animate={{ scale: 1, y: 0 }}
            exit={{ scale: 0.97, y: 8 }}
            transition={{ duration: 0.18 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-lg font-semibold">{title}</h2>
              <button onClick={onClose} aria-label={t.close} className="rounded-lg p-1 text-text-2 hover:text-text">
                <X className="size-5" />
              </button>
            </div>
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function Toast({ message, action, onAction, onClose }: { message: string | null; action?: string; onAction?: () => void; onClose: () => void }) {
  useEffect(() => {
    if (!message) return;
    const id = setTimeout(onClose, 7000);
    return () => clearTimeout(id);
  }, [message, onClose]);
  return (
    <div aria-live="polite" className="pointer-events-none fixed bottom-4 left-1/2 z-50 -translate-x-1/2">
      <AnimatePresence>
        {message && (
          <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 12 }} transition={{ duration: 0.2 }} className="pointer-events-auto flex items-center gap-3 rounded-2xl border border-line bg-surface px-4 py-3 text-sm shadow-xl">
            <span>{message}</span>
            {action && onAction && (
              <button onClick={onAction} className="font-semibold text-primary-text hover:underline">
                {action}
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function Meter({ value, label, tone = "live" }: { value: number; label: string; tone?: "live" | "primary" }) {
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value)}>
      <div className={cx("h-full rounded-full transition-[width] duration-300", tone === "live" ? "bg-live" : "bg-primary")} style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}
