import "server-only"

import { NextResponse } from "next/server"

import { getCurrentUser, type CurrentUser } from "@/app/_lib/auth/dal"
import type { ErrorCode } from "@/types"

export type ApiError = { success: false; error: string; code?: string }
export type ApiSuccess<T> = { success: true; data: T; message?: string }

type Guarded = { user: CurrentUser; error?: never } | { user?: never; error: NextResponse<ApiError> }

export function apiError(status: number, error: string, code?: string) {
  return NextResponse.json<ApiError>({ success: false, error, code }, { status })
}

export function apiOk<T>(data: T, init?: { status?: number; message?: string }) {
  return NextResponse.json<ApiSuccess<T>>(
    { success: true, data, message: init?.message },
    { status: init?.status ?? 200 },
  )
}

/** HTTP status for a service-layer error code. */
const STATUS: Record<ErrorCode, number> = {
  INVALID_INPUT: 400,
  NOT_FOUND: 404,
  ALREADY_EXISTS: 409,
  PDF_UNREADABLE: 422,
  MODEL_UNAVAILABLE: 503,
  VISION_UNREACHABLE: 503,
  VISION_BAD_RESPONSE: 502,
  IO_ERROR: 500,
  CANCELLED: 409,
  WRONG_STATE: 409,
  VERSION_CONFLICT: 409,
  FORBIDDEN: 403,
}

export const apiFail = (error: { code: ErrorCode; message: string }) =>
  apiError(STATUS[error.code] ?? 500, error.message, error.code)

/** Route-handler auth: returns a response to hand back, never a redirect. */
export async function requireSession(): Promise<Guarded> {
  const user = await getCurrentUser()
  if (!user) return { error: apiError(401, "Not signed in", "UNAUTHORIZED") }
  if (user.mustChangePassword) {
    return { error: apiError(403, "Password change required", "PASSWORD_CHANGE_REQUIRED") }
  }
  return { user }
}

export async function requireAdmin(): Promise<Guarded> {
  const result = await requireSession()
  if (result.error) return result
  if (result.user.role !== "admin") return { error: apiError(403, "Admins only", "FORBIDDEN") }
  return result
}
