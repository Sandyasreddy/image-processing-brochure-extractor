import type { NextConfig } from "next"

const nextConfig: NextConfig = {
  /**
   * Native/WASM modules that must not be traced or bundled by Turbopack.
   * `mupdf` in particular is ESM with top-level await (WASM init) and breaks
   * if it is bundled rather than imported at runtime.
   */
  serverExternalPackages: ["mupdf", "onnxruntime-node", "sharp"],
}

export default nextConfig
