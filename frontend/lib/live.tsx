"use client";

// One WebSocket for the whole app. Job progress arrives as it happens, and the
// last state of each job is kept so a page can show it the moment it opens.

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { API_BASE, get, type Job } from "./api";

export interface LiveEvent {
  type: string;
  job_id?: string;
  project_id?: string | null;
  event?: string;
  [k: string]: unknown;
}

interface LiveState {
  jobs: Record<string, Job>;
  connected: boolean;
  subscribe: (fn: (e: LiveEvent) => void) => () => void;
  track: (job: Job) => void;
}

const Ctx = createContext<LiveState | null>(null);

function wsUrl(): string {
  if (API_BASE) return API_BASE.replace(/^http/, "ws") + "/api/ws";
  const { protocol, host } = window.location;
  return `${protocol === "https:" ? "wss" : "ws"}://${host}/api/ws`;
}

export function LiveProvider({ children }: { children: ReactNode }) {
  const [jobs, setJobs] = useState<Record<string, Job>>({});
  const [connected, setConnected] = useState(false);
  const listeners = useRef(new Set<(e: LiveEvent) => void>());

  const track = useCallback((job: Job) => setJobs((j) => ({ ...j, [job.id]: { ...j[job.id], ...job } })), []);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let stop = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const open = () => {
      ws = new WebSocket(wsUrl());
      ws.onopen = () => {
        setConnected(true);
        // Catch up on anything that changed while disconnected.
        get<{ jobs: Job[] }>("/api/jobs?active=true")
          .then((r) => r.jobs.forEach(track))
          .catch(() => undefined);
      };
      ws.onmessage = (m) => {
        const e = JSON.parse(m.data as string) as LiveEvent & { job?: Job };
        if (e.type === "job" && e.job) track(e.job);
        listeners.current.forEach((fn) => fn(e));
      };
      ws.onclose = () => {
        setConnected(false);
        if (!stop) retry = setTimeout(open, 1500);
      };
    };
    open();
    return () => {
      stop = true;
      clearTimeout(retry);
      ws?.close();
    };
  }, [track]);

  const subscribe = useCallback((fn: (e: LiveEvent) => void) => {
    listeners.current.add(fn);
    return () => {
      listeners.current.delete(fn);
    };
  }, []);

  return <Ctx.Provider value={{ jobs, connected, subscribe, track }}>{children}</Ctx.Provider>;
}

export function useLive(): LiveState {
  const c = useContext(Ctx);
  if (!c) throw new Error("LiveProvider missing");
  return c;
}

/** Follows one job: fetches it once, then updates from the socket. */
export function useJob(jobId: string | null | undefined): Job | null {
  const { jobs, track } = useLive();
  useEffect(() => {
    if (!jobId) return;
    get<Job>(`/api/jobs/${jobId}`).then(track).catch(() => undefined);
  }, [jobId, track]);
  return jobId ? (jobs[jobId] ?? null) : null;
}

export function useLiveEvents(fn: (e: LiveEvent) => void) {
  const { subscribe } = useLive();
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => subscribe((e) => ref.current(e)), [subscribe]);
}
