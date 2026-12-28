/**
 * Minimal ONNX protobuf reader for `metadata_props`.
 *
 * The DocStructBench export stores its class names and stride as metadata on
 * the model, which is where the reference `inference.py` reads them from
 * (`onnx.load(...).metadata_props`). onnxruntime-node exposes no metadata API
 * and we do not want a full protobuf dependency for two strings, so this walks
 * just the top-level ModelProto fields it needs and skips everything else.
 *
 * ModelProto.metadata_props = field 14, repeated StringStringEntryProto
 * StringStringEntryProto.key = field 1, .value = field 2 (both strings)
 */
import fs from "node:fs/promises"

const WIRE_VARINT = 0
const WIRE_64BIT = 1
const WIRE_LEN = 2
const WIRE_32BIT = 5

const FIELD_METADATA_PROPS = 14
const FIELD_ENTRY_KEY = 1
const FIELD_ENTRY_VALUE = 2

class Reader {
  constructor(
    private readonly buf: Buffer,
    private pos = 0,
    private readonly end = buf.length,
  ) {}

  get done() {
    return this.pos >= this.end
  }

  varint(): number {
    let result = 0
    let shift = 0
    while (this.pos < this.end) {
      const byte = this.buf[this.pos++]
      result += (byte & 0x7f) * 2 ** shift
      if ((byte & 0x80) === 0) return result
      shift += 7
      // Guard against a corrupt stream producing an unbounded loop.
      if (shift > 63) throw new Error("varint overflow in ONNX metadata")
    }
    throw new Error("truncated varint in ONNX metadata")
  }

  /** Advance past a field whose contents we do not care about. */
  skip(wireType: number): void {
    switch (wireType) {
      case WIRE_VARINT:
        this.varint()
        return
      case WIRE_64BIT:
        this.pos += 8
        return
      case WIRE_LEN: {
        // Read the length first: `this.pos += this.varint()` would capture
        // this.pos before varint() advanced it past the length bytes.
        const length = this.varint()
        this.pos += length
        return
      }
      case WIRE_32BIT:
        this.pos += 4
        return
      default:
        throw new Error(`unsupported ONNX wire type ${wireType}`)
    }
  }

  lengthDelimited(): Buffer {
    const length = this.varint()
    const slice = this.buf.subarray(this.pos, this.pos + length)
    this.pos += length
    return slice
  }
}

function parseEntry(buf: Buffer): [string, string] | null {
  const reader = new Reader(buf)
  let key: string | null = null
  let value: string | null = null
  while (!reader.done) {
    const tag = reader.varint()
    const field = tag >>> 3
    const wireType = tag & 7
    if (wireType === WIRE_LEN && field === FIELD_ENTRY_KEY) {
      key = reader.lengthDelimited().toString("utf8")
    } else if (wireType === WIRE_LEN && field === FIELD_ENTRY_VALUE) {
      value = reader.lengthDelimited().toString("utf8")
    } else {
      reader.skip(wireType)
    }
  }
  return key === null || value === null ? null : [key, value]
}

/** Read every metadata_props key/value pair from an ONNX file. */
export async function readOnnxMetadata(file: string): Promise<Record<string, string>> {
  const buf = await fs.readFile(file)
  const reader = new Reader(buf)
  const out: Record<string, string> = {}
  while (!reader.done) {
    const tag = reader.varint()
    const field = tag >>> 3
    const wireType = tag & 7
    if (wireType === WIRE_LEN && field === FIELD_METADATA_PROPS) {
      const entry = parseEntry(reader.lengthDelimited())
      if (entry) out[entry[0]] = entry[1]
    } else {
      reader.skip(wireType)
    }
  }
  return out
}

/**
 * The `names` metadata value is a Python dict literal, e.g.
 * `{0: 'title', 1: 'plain text', ...}` — not JSON. Parse it into an index map.
 */
export function parseClassNames(pythonDictLiteral: string): Record<number, string> {
  const names: Record<number, string> = {}
  const pattern = /(\d+)\s*:\s*(['"])(.*?)\2/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(pythonDictLiteral)) !== null) {
    names[Number(match[1])] = match[3]
  }
  return names
}
