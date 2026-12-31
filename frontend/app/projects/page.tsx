"use client";

import { FolderOpen, Pencil, Search, Trash2 } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ProjectRow } from "@/components/ProjectRow";
import { Page } from "@/components/Shell";
import { Button, EmptyState, ErrorPanel, Modal, Skeleton, inputCls } from "@/components/ui";
import { del, get, patch, type Project } from "@/lib/api";
import { t } from "@/lib/strings";

export default function ProjectsPage() {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Project[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [renaming, setRenaming] = useState<Project | null>(null);
  const [newName, setNewName] = useState("");
  const [deleting, setDeleting] = useState<Project | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    get<{ projects: Project[] }>(`/api/projects?q=${encodeURIComponent(q)}`).then((r) => setRows(r.projects), setErr);
  }, [q]);
  useEffect(() => {
    const id = setTimeout(load, 200);
    return () => clearTimeout(id);
  }, [load]);

  return (
    <Page title={t.nav.projects} actions={<Link href="/create/" className="inline-flex min-h-10 items-center rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary hover:bg-primary-hover">New project</Link>}>
      <label className="relative mb-4 block">
        <span className="sr-only">Search projects</span>
        <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-2" aria-hidden />
        <input className={inputCls + " pl-9"} placeholder="Search by name" value={q} onChange={(e) => setQ(e.target.value)} />
      </label>
      {err ? <ErrorPanel error={err} onRetry={load} /> : null}
      {!rows ? (
        <div className="space-y-2">
          <Skeleton className="h-20" />
          <Skeleton className="h-20" />
        </div>
      ) : rows.length === 0 ? (
        <EmptyState icon={<FolderOpen className="size-6" />} title={q ? "No projects match that search." : t.dashboard.noProjects} />
      ) : (
        <div className="space-y-2">
          {rows.map((p) => (
            <ProjectRow
              key={p.id}
              project={p}
              actions={
                <div className="flex gap-1">
                  <Button variant="ghost" aria-label={`Rename ${p.name}`} icon={<Pencil className="size-4" />} onClick={() => { setRenaming(p); setNewName(p.name); }} />
                  <Button variant="ghost" aria-label={`Delete ${p.name}`} icon={<Trash2 className="size-4" />} onClick={() => setDeleting(p)} />
                </div>
              }
            />
          ))}
        </div>
      )}

      <Modal open={!!renaming} onClose={() => setRenaming(null)} title="Rename project">
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!renaming || !newName.trim()) return;
            setBusy(true);
            await patch(`/api/projects/${renaming.id}`, { name: newName.trim() }).catch(setErr);
            setBusy(false);
            setRenaming(null);
            load();
          }}
        >
          <input aria-label="Project name" className={inputCls} value={newName} maxLength={200} onChange={(e) => setNewName(e.target.value)} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setRenaming(null)}>{t.cancel}</Button>
            <Button type="submit" variant="primary" busy={busy}>{t.save}</Button>
          </div>
        </form>
      </Modal>

      <Modal open={!!deleting} onClose={() => setDeleting(null)} title="Delete this project?">
        <p className="text-sm">
          “{deleting?.name}” and everything ViralCut made from it (its copy of the video, transcript, clips and exports) will be deleted from this computer. Your original video file is not touched. This cannot be undone.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setDeleting(null)}>{t.cancel}</Button>
          <Button
            variant="danger"
            busy={busy}
            onClick={async () => {
              if (!deleting) return;
              setBusy(true);
              await del(`/api/projects/${deleting.id}`).catch(setErr);
              setBusy(false);
              setDeleting(null);
              load();
            }}
          >
            Delete project
          </Button>
        </div>
      </Modal>
    </Page>
  );
}
