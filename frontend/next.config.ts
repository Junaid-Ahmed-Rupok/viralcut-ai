import type { NextConfig } from "next";

// Static export: FastAPI serves these files, so the finished app is one process on one port.
const config: NextConfig = {
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
  reactStrictMode: true,
  poweredByHeader: false,
};

export default config;
