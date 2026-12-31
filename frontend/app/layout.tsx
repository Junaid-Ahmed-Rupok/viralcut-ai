import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Shell } from "@/components/Shell";
import "./globals.css";

export const metadata: Metadata = {
  title: "ViralCut AI",
  description: "Turn long videos into captioned vertical clips, on your own computer.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#0e0f13" };

// Applies the saved theme before the first paint, so there is no flash.
const themeScript = `try{var t=localStorage.getItem('vc-theme')||'dark';if(t==='system'){t=matchMedia('(prefers-color-scheme: light)').matches?'light':'dark'}document.documentElement.dataset.theme=t}catch(e){}`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
