/**
 * The layout model is the one thing that still lives on local disk rather than
 * in the storage root: it is a build artefact, identical on every machine, and
 * re-downloadable. Everything the app *produces* is addressed by a storage key
 * — see services/storage.
 */
import path from "node:path"

import { DATA_ROOT, DIR, YOLO } from "@/lib/constants"

export const modelsDir = () => path.join(DATA_ROOT, DIR.models)
export const modelPath = () => path.join(modelsDir(), YOLO.modelFile)
