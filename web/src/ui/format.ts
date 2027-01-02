export const mmss = (t: number) => `${Math.floor(Math.max(0, t) / 60)}:${String(Math.floor(Math.max(0, t) % 60)).padStart(2, "0")}`;
export const secs = (t: number) => `${t.toFixed(1)} s`;
export const mb = (b: number) => `${(b / 1048576).toFixed(1)} MB`;
export function download(blob: Blob, name: string): string {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  return url;
}
