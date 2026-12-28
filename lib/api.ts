/** Typed fetch wrapper. Unwraps the {success, data} envelope and toasts errors. */
import { toast } from "sonner"

interface Envelope<T> {
  success: boolean
  data?: T
  error?: string
  code?: string
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message)
    this.name = "ApiError"
  }
}

async function request<T>(
  path: string,
  init: RequestInit & { silent?: boolean } = {},
): Promise<T> {
  const { silent, ...rest } = init
  const response = await fetch(path, rest)

  let body: Envelope<T> | null = null
  try {
    body = (await response.json()) as Envelope<T>
  } catch {
    // A non-JSON body from an unexpected failure.
  }

  if (!response.ok || !body?.success) {
    const message = body?.error ?? `request failed (${response.status})`
    if (!silent) toast.error(message)
    throw new ApiError(message, response.status, body?.code)
  }
  return body.data as T
}

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
})

export const api = {
  get: <T>(path: string, opts?: { silent?: boolean }) => request<T>(path, { ...opts }),
  post: <T>(path: string, body?: unknown, opts?: { silent?: boolean }) =>
    request<T>(path, { ...json(body), ...opts }),
  put: <T>(path: string, body?: unknown, opts?: { silent?: boolean }) =>
    request<T>(path, { ...json(body), method: "PUT", ...opts }),
  patch: <T>(path: string, body?: unknown, opts?: { silent?: boolean }) =>
    request<T>(path, { ...json(body), method: "PATCH", ...opts }),
  delete: <T>(path: string, opts?: { silent?: boolean }) =>
    request<T>(path, { method: "DELETE", ...opts }),
  upload: <T>(path: string, form: FormData, opts?: { silent?: boolean }) =>
    request<T>(path, { method: "POST", body: form, ...opts }),
  /** POST a file as the raw body — used for archives, which must not be buffered. */
  raw: <T>(path: string, body: Blob, opts?: { silent?: boolean }) =>
    request<T>(path, {
      method: "POST",
      body,
      headers: { "Content-Type": "application/zip" },
      // Required by fetch whenever the body is a stream.
      duplex: "half",
      ...opts,
    } as RequestInit & { silent?: boolean }),
}

/** URL for a file stored under DATA_ROOT. */
export const fileUrl = (relativePath: string): string =>
  `/api/files/${relativePath.split("/").map(encodeURIComponent).join("/")}`
