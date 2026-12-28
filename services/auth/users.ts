/**
 * Creating accounts.
 *
 * Public sign-up is disabled on the main auth instance, which is the point —
 * an open port on the LAN must not be an open door. Accounts are therefore made
 * here, by an admin or by the seed script.
 *
 * This uses a second Better Auth instance with sign-up enabled rather than
 * writing the user and account rows by hand, so the password is hashed by
 * exactly the code that will later verify it. Nothing in this module is exposed
 * over HTTP without an admin guard in front of it.
 */
import { betterAuth } from "better-auth"
import { prismaAdapter } from "better-auth/adapters/prisma"

import { prisma } from "@/lib/prisma"
import type { Result } from "@/types"
import { err } from "@/types"

const provisioner = betterAuth({
  database: prismaAdapter(prisma, { provider: "postgresql" }),
  secret: process.env.BETTER_AUTH_SECRET,
  baseURL: process.env.BETTER_AUTH_URL,
  // Must match services/auth/auth.ts — a password this instance accepts but
  // the main instance would reject is an account nobody can sign in with.
  emailAndPassword: { enabled: true, disableSignUp: false, minPasswordLength: 5 },
})

export async function createUser(input: {
  email: string
  password: string
  name?: string
  role?: "admin" | "user"
  mustChangePassword?: boolean
}): Promise<Result<{ user: { id: string; email: string; role: string } }>> {
  const email = input.email.trim().toLowerCase()
  if (!email.includes("@")) return err("INVALID_INPUT", "that is not an email address")
  if (input.password.length < 5) return err("INVALID_INPUT", "password must be at least 5 characters")

  const existing = await prisma.user.findUnique({ where: { email } })
  if (existing) return err("ALREADY_EXISTS", `${email} already has an account`)

  try {
    await provisioner.api.signUpEmail({
      body: { email, password: input.password, name: input.name ?? email.split("@")[0]! },
    })
  } catch (error) {
    return err("IO_ERROR", error instanceof Error ? error.message : String(error))
  }

  const user = await prisma.user.update({
    where: { email },
    data: {
      role: input.role ?? "user",
      emailVerified: true,
      mustChangePassword: input.mustChangePassword ?? false,
    },
  })
  return { ok: true, user }
}

/**
 * Set an existing account's password.
 *
 * Hashed by Better Auth's own hasher from the same configured instance, so the
 * stored hash is exactly what sign-in will verify — writing one by hand risks a
 * format the verifier rejects, which reads as "wrong password" forever. Existing
 * sessions are ended, so the old password cannot keep anyone signed in.
 */
export async function setPassword(input: {
  email: string
  password: string
}): Promise<Result<{ email: string }>> {
  const email = input.email.trim().toLowerCase()
  if (input.password.length < 5) return err("INVALID_INPUT", "password must be at least 5 characters")

  const user = await prisma.user.findUnique({ where: { email } })
  if (!user) return err("NOT_FOUND", `${email} has no account`)

  const ctx = await provisioner.$context
  const hash = await ctx.password.hash(input.password)
  const updated = await prisma.account.updateMany({
    where: { userId: user.id, providerId: "credential" },
    data: { password: hash },
  })
  if (updated.count === 0) return err("NOT_FOUND", `${email} has no password login`)

  await prisma.session.deleteMany({ where: { userId: user.id } })
  return { ok: true, email }
}

export const listUsers = () =>
  prisma.user.findMany({
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true, email: true, role: true, createdAt: true },
  })
