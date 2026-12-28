import "server-only"

import { headers } from "next/headers"
import { cache } from "react"

import { auth } from "@/services/auth/auth"

export interface CurrentUser {
  id: string
  name: string
  email: string
  role: "admin" | "user"
  mustChangePassword: boolean
}

/**
 * The single place a session is read. Cached per request so a layout, a page and
 * a route handler in the same render do not each hit the database.
 *
 * Layouts are not a security boundary — every page, action and route handler
 * calls this (or the guard built on it) for itself.
 */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const session = await auth.api.getSession({ headers: await headers() })
  if (!session?.user) return null
  const user = session.user as typeof session.user & {
    role?: "admin" | "user"
    mustChangePassword?: boolean
  }
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role ?? "user",
    mustChangePassword: user.mustChangePassword ?? false,
  }
})
