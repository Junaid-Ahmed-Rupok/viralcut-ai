"use client";

import { Upload } from "lucide-react";
import { useRef, useState } from "react";
import { cx } from "@/lib/format";
import { t } from "@/lib/strings";

export const ACCEPT = ".mp4,.mov,.mkv,.avi,.webm,video/mp4,video/quicktime,video/x-matroska,video/x-msvideo,video/webm";

// A file dropped on the dashboard is handed to the Create page in memory.
let pending: File | null = null;
export const setPendingFile = (f: File | null) => {
  pending = f;
};
export const takePendingFile = (): File | null => {
  const f = pending;
  pending = null;
  return f;
};

export function Dropzone({ onFile, big, disabled }: { onFile: (f: File) => void; big?: boolean; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const f = e.dataTransfer.files[0];
        if (f && !disabled) onFile(f);
      }}
      className={cx(
        "relative flex flex-col items-center justify-center gap-4 rounded-[24px] border-2 border-dashed text-center transition-colors duration-200",
        big ? "min-h-[300px] px-6 py-12" : "min-h-[180px] px-6 py-8",
        over ? "border-primary bg-primary/10" : "border-line bg-surface",
        disabled && "opacity-60",
      )}
    >
      <div className={cx("flex items-center justify-center rounded-full bg-primary/15 text-primary-text", big ? "size-16" : "size-12")}>
        <Upload className={big ? "size-7" : "size-5"} aria-hidden />
      </div>
      <div>
        <p className={cx("font-bold", big ? "text-2xl" : "text-lg")}>{t.dashboard.drop}</p>
        <p className="mt-1 text-sm text-text-2">{t.dashboard.dropHint}</p>
      </div>
      <button
        type="button"
        disabled={disabled}
        onClick={() => input.current?.click()}
        className="min-h-11 rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-on-primary hover:bg-primary-hover disabled:opacity-50"
      >
        {t.dashboard.choose}
      </button>
      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onFile(f);
          e.target.value = "";
        }}
      />
    </div>
  );
}
