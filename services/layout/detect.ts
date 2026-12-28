/**
 * The public layout-detection entry point: a page image in, normalised figure
 * boxes out. Callers never see tensors, letterboxing or class indices.
 */
// CJS namespace with no default export: `import ort from` resolves undefined
// when this module is compiled as CJS. The namespace form works in both.
import * as ort from "onnxruntime-node"

import { YOLO } from "@/lib/constants"
import type { Detection } from "@/types"

import { loadModel } from "@/services/layout/model"
import { postprocess } from "@/services/layout/postprocess"
import { letterbox } from "@/services/layout/preprocess"

export interface DetectOptions {
  confThreshold?: number
  /** Defaults to the figure classes; pass [] to keep every class. */
  keepLabels?: string[]
}

export async function detect(
  image: Buffer | string,
  { confThreshold = YOLO.defaultConf, keepLabels = YOLO.figureClasses }: DetectOptions = {},
): Promise<Detection[]> {
  const { session, classNames, inputName, outputName } = await loadModel()
  const box = await letterbox(image)

  const tensor = new ort.Tensor("float32", box.tensor, [1, 3, box.boxHeight, box.boxWidth])
  const outputs = await session.run({ [inputName]: tensor })
  const output = outputs[outputName]

  return postprocess(output.data as Float32Array, output.dims, box, {
    confThreshold,
    classNames,
    keepLabels: keepLabels.length > 0 ? keepLabels : undefined,
  })
}
