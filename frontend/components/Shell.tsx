"use client";

import { Clapperboard, FolderOpen, Info, LayoutDashboard, Scissors, Settings } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { get } from "@/lib/api";
import { cx } from "@/lib/format";
import { LiveProvider, useLive } from "@/lib/live";
import { t } from "@/lib/strings";

type Theme = "dark" | "light" | "system";
const ThemeCtx = createContext<{ theme: Theme; setTheme: (t: Theme) => void }>({ theme: "dark", setTheme: () => undefined });
export const useTheme = () => useContext(ThemeCtx);

function apply(theme: Theme) {
  const resolved = theme === "system" ? (window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark") : theme;
  document.documentElement.dataset.theme = resolved;
  localStorage.setItem("vc-theme", theme);
}

const NAV = [
  { href: "/", label: t.nav.dashboard, icon: LayoutDashboard },
  { href: "/create/", label: t.nav.create, icon: Clapperboard },
  { href: "/projects/", label: t.nav.projects, icon: FolderOpen },
  { href: "/editor/", label: t.nav.editor, icon: Scissors },
  { href: "/settings/", label: t.nav.settings, icon: Settings },
  { href: "/about/", label: t.nav.about, icon: Info },
];

function Nav() {
  const path = usePathname() || "/";
  const { connected } = useLive();
  const norm = (p: string) => (p.endsWith("/") ? p : p + "/");
  return (
    <nav aria-label="Main" className="flex shrink-0 flex-row gap-1 overflow-x-auto border-b border-line bg-surface px-2 py-2 md:h-screen md:w-56 md:flex-col md:border-r md:border-b-0 md:px-3 md:py-4">
      <Link href="/" className="mb-0 mr-2 flex items-center gap-2 rounded-xl px-2 py-2 font-bold md:mb-4 md:mr-0">
        <span aria-hidden className="relative inline-block h-6 w-1 rounded-full bg-white shadow-[0_0_12px_var(--live)]" />
        <span className="whitespace-nowrap">{t.app}</span>
      </Link>
      {NAV.map(({ href, label, icon: Icon }) => {
        const on = href === "/" ? norm(path) === "/" : norm(path).startsWith(href) || (href === "/projects/" && norm(path).startsWith("/project/"));
        return (
          <Link
            key={href}
            href={href}
            aria-current={on ? "page" : undefined}
            className={cx(
              "flex min-h-10 items-center gap-3 whitespace-nowrap rounded-xl px-3 py-2 text-sm font-medium transition-colors duration-150",
              on ? "bg-surface-2 text-text" : "text-text-2 hover:bg-surface-2 hover:text-text",
            )}
          >
            <Icon className="size-4 shrink-0" aria-hidden />
            <span className="hidden sm:inline">{label}</span>
            <span className="sr-only sm:hidden">{label}</span>
          </Link>
        );
      })}
      <div className="mt-auto hidden px-3 pt-4 text-xs text-text-2 md:block">
        <span className={cx("mr-2 inline-block size-2 rounded-full", connected ? "bg-success" : "bg-danger")} aria-hidden />
        {connected ? "Running on this computer" : "Not connected to the ViralCut server"}
      </div>
    </nav>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>("dark");
  useEffect(() => {
    const stored = (localStorage.getItem("vc-theme") as Theme | null) ?? "dark";
    setThemeState(stored);
    apply(stored);
    get<{ settings: { theme: Theme } }>("/api/settings")
      .then((r) => {
        setThemeState(r.settings.theme);
        apply(r.settings.theme);
      })
      .catch(() => undefined);
  }, []);
  const setTheme = useCallback((th: Theme) => {
    setThemeState(th);
    apply(th);
  }, []);
  return (
    <ThemeCtx.Provider value={{ theme, setTheme }}>
      <LiveProvider>
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:rounded-lg focus:bg-surface focus:p-2">
          Skip to content
        </a>
        <div className="flex min-h-screen flex-col md:flex-row">
          <Nav />
          <main id="main" className="min-w-0 flex-1 md:h-screen md:overflow-y-auto">
            {children}
          </main>
        </div>
      </LiveProvider>
    </ThemeCtx.Provider>
  );
}

export function Page({ title, actions, children, wide }: { title: string; actions?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <div className={cx("mx-auto w-full px-4 py-6 md:px-8 md:py-8", wide ? "max-w-[1400px]" : "max-w-5xl")}>
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </header>
      {children}
    </div>
  );
}
