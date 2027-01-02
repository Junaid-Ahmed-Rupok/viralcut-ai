// Projects are kept in this browser (IndexedDB), never on a server. The video file itself is not stored:
// pick the same file again and the work carries on.
import type { Clip } from "../core/analyze.ts";
import type { CaptionSettings } from "../core/ass.ts";
import type { Layout } from "../core/reframe.ts";
import type { Word } from "../core/transcript.ts";

export interface ClipEdit { captions: CaptionSettings; layout: Layout | null; nudge: number; aspect: "9:16" | "1:1" | "16:9"; quality: "standard" | "high" | "maximum" }
export interface Project {
  id: string; name: string; size: number; lastModified: number; created: number; updated: number;
  duration: number; width: number; height: number; fps: number; hasAudio: boolean;
  rights: { owned: boolean; at: string };
  options: { length: "auto" | number; model: string; language: string; audience: string };
  chunks: [number, number][]; chunkWords: Word[][]; language: string;
  words: Word[]; stage: "new" | "transcribing" | "analysed"; mode: "basic" | "action" | null; notes: string[];
  peaks: number[]; clips: Clip[]; edits: Record<string, ClipEdit>; history: Record<string, Clip[]>;
  exported: number;
}

const DB = "viralcut", STORE = "projects";
function db(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "id" });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}
export const fingerprint = (f: File) => `${f.name}|${f.size}|${f.lastModified}`;
export const saveProject = (p: Project) => tx("readwrite", (s) => s.put({ ...p, updated: Date.now() }));
export const getProject = (id: string) => tx<Project | undefined>("readonly", (s) => s.get(id));
export const deleteProject = (id: string) => tx("readwrite", (s) => s.delete(id));
export async function listProjects(): Promise<Project[]> {
  const all = await tx<Project[]>("readonly", (s) => s.getAll());
  return all.sort((a, b) => b.updated - a.updated);
}
