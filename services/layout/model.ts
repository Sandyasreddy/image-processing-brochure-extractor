/**
 * ONNX model lifecycle: fetch once, then one InferenceSession per process
 * (each worker thread owns its own).
 */
import fs from "node:fs/promises"
import path from "node:path"

// CJS namespace with no default export: `import ort from` resolves undefined
// when this module is compiled as CJS. The namespace form works in both.
import * as ort from "onnxruntime-node"

import { YOLO } from "@/lib/constants"
import { modelPath, modelsDir } from "@/lib/paths"
import { parseClassNames, readOnnxMetadata } from "@/services/layout/onnx-metadata"

export interface LoadedModel {
  session: ort.InferenceSession
  /** Read from the model's own metadata_props — never hardcoded. */
  classNames: Record<number, string>
  inputName: string
  outputName: string
}

let cached: Promise<LoadedModel> | null = null

/** Download the weights if absent. Safe to call concurrently. */
export async function ensureModel(
  onProgress?: (received: number, total: number) => void,
): Promise<string> {
  const target = modelPath()
  if (await fileExists(target)) {
    const { size } = await fs.stat(target)
    if (size === YOLO.modelBytes) return target
    // A partial or superseded download: replace it.
    await fs.rm(target, { force: true })
  }

  await fs.mkdir(modelsDir(), { recursive: true })
  const response = await fetch(YOLO.modelUrl)
  if (!response.ok || !response.body) {
    throw new Error(`layout model download failed: HTTP ${response.status}`)
  }

  const total = Number(response.headers.get("content-length") ?? YOLO.modelBytes)
  const tmp = path.join(modelsDir(), `${YOLO.modelFile}.partial`)
  const chunks: Uint8Array[] = []
  let received = 0
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    chunks.push(chunk)
    received += chunk.byteLength
    onProgress?.(received, total)
  }
  await fs.writeFile(tmp, Buffer.concat(chunks))
  await fs.rename(tmp, target)
  return target
}

export function loadModel(): Promise<LoadedModel> {
  cached ??= (async (): Promise<LoadedModel> => {
    const file = await ensureModel()
    const metadata = await readOnnxMetadata(file)
    const classNames = parseClassNames(metadata.names ?? "")
    if (Object.keys(classNames).length === 0) {
      throw new Error("layout model has no class names in metadata_props")
    }

    const session = await ort.InferenceSession.create(file, {
      executionProviders: ["cpu"],
      graphOptimizationLevel: "all",
    })

    return {
      session,
      classNames,
      inputName: session.inputNames[0] ?? YOLO.inputName,
      outputName: session.outputNames[0],
    }
  })()
  return cached
}

async function fileExists(target: string): Promise<boolean> {
  try {
    await fs.access(target)
    return true
  } catch {
    return false
  }
}
