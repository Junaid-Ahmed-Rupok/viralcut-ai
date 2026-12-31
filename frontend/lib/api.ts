// Small typed client for the local ViralCut API. In development the Next.js dev
// server runs on another port, so NEXT_PUBLIC_API can point at the backend.

export const API_BASE = process.env.NEXT_PUBLIC_API ?? "";

export interface ApiErrorBody {
  title: string;
  why: string;
  next: string;
  details?: string | null;
  code?: string;
  actions?: { id: string; label: string }[];
}

export class ApiError extends Error {
  body: ApiErrorBody;
  status: number;
  constructor(body: ApiErrorBody, status: number) {
    super(body.title);
    this.body = body;
    this.status = status;
  }
}

const OFFLINE: ApiErrorBody = {
  title: "ViralCut is not running",
  why: "The page could not reach the ViralCut server on this computer.",
  next: "Start ViralCut again with start.bat (Windows) or start.sh, then reload this page.",
  code: "offline",
};

async function handle<T>(res: Response): Promise<T> {
  if (res.ok) {
    const type = res.headers.get("content-type") ?? "";
    return (type.includes("json") ? await res.json() : await res.blob()) as T;
  }
  let body: ApiErrorBody;
  try {
    const j = (await res.json()) as { error?: ApiErrorBody };
    body = j.error ?? { title: `Error ${res.status}`, why: "The server returned an error.", next: "Try again." };
  } catch {
    body = { title: `Error ${res.status}`, why: "The server returned an error.", next: "Try again." };
  }
  throw new ApiError(body, res.status);
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(API_BASE + path, {
      ...init,
      headers: { ...(init?.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}), ...init?.headers },
    });
  } catch {
    throw new ApiError(OFFLINE, 0);
  }
  return handle<T>(res);
}

export const get = <T,>(path: string) => api<T>(path);
export const post = <T,>(path: string, body?: unknown) =>
  api<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });
export const put = <T,>(path: string, body?: unknown) => api<T>(path, { method: "PUT", body: JSON.stringify(body ?? {}) });
export const patch = <T,>(path: string, body?: unknown) => api<T>(path, { method: "PATCH", body: JSON.stringify(body ?? {}) });
export const del = <T,>(path: string) => api<T>(path, { method: "DELETE" });

/** Streams a file to the server with real upload progress (bytes sent). */
export function uploadFile(
  path: string,
  file: File,
  onProgress: (sent: number, total: number) => void,
): { promise: Promise<unknown>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  const promise = new Promise((resolve, reject) => {
    xhr.open("POST", API_BASE + path);
    xhr.setRequestHeader("X-Filename", encodeURIComponent(file.name));
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (e) => onProgress(e.loaded, e.total || file.size);
    xhr.onload = () => {
      let data: unknown = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* ignore */
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else {
        const body = (data as { error?: ApiErrorBody } | null)?.error ?? {
          title: "Upload failed",
          why: `The server answered with error ${xhr.status}.`,
          next: "Try again.",
        };
        reject(new ApiError(body, xhr.status));
      }
    };
    xhr.onerror = () => reject(new ApiError(OFFLINE, 0));
    xhr.onabort = () => reject(new ApiError({ title: "Upload cancelled", why: "You cancelled the upload.", next: "Drop the video again when you are ready.", code: "aborted" }, 0));
    xhr.send(file);
  });
  return { promise, abort: () => xhr.abort() };
}

export const mediaUrl = (path: string) => API_BASE + path;

// ---- types -------------------------------------------------------------------------

export interface Job {
  id: string;
  kind: string;
  project_id: string | null;
  clip_id: string | null;
  status: "queued" | "running" | "done" | "error" | "cancelled";
  stage: string;
  stages?: string[];
  stages_done: string[];
  percent: number;
  message: string;
  eta_seconds: number | null;
  log?: { t: number; m: string }[];
  result?: Record<string, unknown> | null;
  error?: ApiErrorBody | null;
}

export interface Project {
  id: string;
  name: string;
  status: string;
  created_at: string;
  updated_at: string;
  source_name: string;
  size_bytes: number;
  duration: number;
  width: number;
  height: number;
  fps: number;
  has_audio: boolean;
  needs_preview: boolean;
  preview_ready: boolean;
  rights_confirmed: boolean;
  rights_confirmed_at: string | null;
  youtube: { title?: string; channel?: string; thumbnail?: string; url?: string } | null;
  options: Record<string, unknown>;
  language: string;
  analysis_mode: string;
  has_transcript: boolean;
  transcript_edited: boolean;
  notes: string[];
  error: string | null;
  clip_count: number | null;
}

export interface ScoreItem {
  key: string;
  label: string;
  weight: number;
  rating: number;
  points: number;
  reason: string;
}

export interface ClipExport {
  files: string[];
  check: { duration: number; width: number; height: number; video_codec: string; audio_codec: string; size_bytes: number };
  warnings: string[];
  scenes: { start: number; end: number; layout: string; why: string; confidence: number }[];
  at: string;
}

export interface Clip {
  id: string;
  project_id: string;
  project_name?: string;
  start: number;
  end: number;
  duration: number;
  orig_start: number;
  orig_end: number;
  text: string;
  title: string;
  title_options: string[];
  description: string;
  hashtags: string[];
  hooks: string[];
  hook: string;
  score: number;
  score_items: ScoreItem[];
  reason: string;
  category: string;
  mode: "ai" | "basic" | "action";
  status: string;
  edit: Record<string, unknown>;
  can_undo: boolean;
  can_redo: boolean;
  export: ClipExport | null;
  rank: number;
  updated_at?: string;
}

export interface Word {
  w: string;
  s: number;
  e: number;
  p?: number;
  approx?: boolean;
}

export interface CaptionSettings {
  style: "viral" | "karaoke" | "podcast" | "minimal" | "professional";
  font: "auto" | "inter" | "bengali";
  size: number;
  weight: number;
  color: string;
  highlight: string;
  bg_opacity: number;
  position: "auto" | "low" | "middle" | "high";
  anim_speed: number;
  words_per_line: number;
  enabled: boolean;
}

export interface Overlay {
  id: string;
  text: string;
  start: number;
  end: number;
  x: number;
  y: number;
  size: number;
  color: string;
}

export interface ClipEdit {
  captions: CaptionSettings;
  aspect: "9:16" | "1:1" | "16:9";
  crop: { overrides: Record<string, string>; offset_x: number };
  overlays: Overlay[];
  music: { file_id: string; volume: number; name?: string } | null;
  voice_volume: number;
  quality: "standard" | "high" | "maximum";
  fps: "source" | 24 | 30 | 60;
  srt: boolean;
}

export interface Sentence {
  i: number;
  s: number;
  e: number;
  text: string;
  low_confidence: boolean;
}
