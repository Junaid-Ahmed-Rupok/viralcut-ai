"use client";

import { useEffect, useState } from "react";
import { Page } from "@/components/Shell";
import { Card } from "@/components/ui";
import { get } from "@/lib/api";

const LICENSES: [string, string, string][] = [
  ["FastAPI, Starlette, Pydantic, Uvicorn", "MIT or BSD", "Yes"],
  ["SQLAlchemy", "MIT", "Yes"],
  ["faster-whisper, CTranslate2", "MIT", "Yes"],
  ["Whisper models (base, small, medium)", "MIT", "Yes"],
  ["Ollama", "MIT", "Yes"],
  ["Qwen3 1.7B and 4B", "Apache 2.0", "Yes"],
  ["MediaPipe and its face models", "Apache 2.0", "Yes"],
  ["OpenCV, NumPy", "Apache 2.0 and BSD", "Yes"],
  ["Next.js, React, Motion, Lucide", "MIT and ISC", "Yes"],
  ["Tailwind CSS", "MIT", "Yes"],
  ["Inter and Noto Sans Bengali fonts", "SIL Open Font License 1.1", "Yes, fonts may be bundled"],
  ["FFmpeg (installed separately)", "LGPL or GPL, depending on the build", "Builds with x264 are GPL. ViralCut does not bundle FFmpeg."],
];

export default function AboutPage() {
  const [v, setV] = useState("");
  useEffect(() => {
    get<{ version: string }>("/api/health").then((r) => setV(r.version), () => undefined);
  }, []);
  return (
    <Page title="About ViralCut AI">
      <div className="space-y-5">
        <Card className="space-y-2 p-5 text-sm">
          <p className="text-base font-semibold">Version {v || "…"}</p>
          <p className="text-text-2">ViralCut finds strong moments in long videos and exports captioned vertical clips. Clip scores are estimates of how well a clip stands on its own. They do not predict views.</p>
        </Card>
        <Card className="space-y-2 p-5 text-sm">
          <h2 className="text-lg font-semibold">Privacy</h2>
          <p>Your videos never leave this computer. ViralCut listens only on this computer (127.0.0.1), sends no analytics or tracking, and needs no account.</p>
          <p className="text-text-2">The internet is used only when you choose it: to download a model you agreed to, and to show a YouTube link's title, channel and thumbnail from YouTube's public oEmbed address.</p>
        </Card>
        <Card className="p-5 text-sm">
          <h2 className="mb-3 text-lg font-semibold">Licenses</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead className="text-xs text-text-2">
                <tr>
                  <th className="py-2 pr-3 font-semibold">Part</th>
                  <th className="py-2 pr-3 font-semibold">License</th>
                  <th className="py-2 font-semibold">Commercial use</th>
                </tr>
              </thead>
              <tbody>
                {LICENSES.map(([a, b, c]) => (
                  <tr key={a} className="border-t border-line">
                    <td className="py-2 pr-3">{a}</td>
                    <td className="py-2 pr-3 text-text-2">{b}</td>
                    <td className="py-2 text-text-2">{c}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-text-2">H.264 video and AAC sound may involve patent licensing if you sell ViralCut or its output commercially. Get legal advice before selling. The full list is in LICENSES.md.</p>
        </Card>
      </div>
    </Page>
  );
}
