import { betterAuth } from "better-auth"
import { prismaAdapter } from "better-auth/adapters/prisma"
import { nextCookies } from "better-auth/next-js"

import { prisma } from "@/lib/prisma"

/**
 * Internal tool: email + password only. Accounts are created by an admin
 * through services/users — public sign-up is disabled deliberately, so an open
 * port on the LAN cannot become an open door.
 */
export const auth = betterAuth({
  database: prismaAdapter(prisma, { provider: "postgresql" }),
  secret: process.env.BETTER_AUTH_SECRET,
  baseURL: process.env.BETTER_AUTH_URL,
  // Other addresses the same app is reached at — a Tailscale IP beside the LAN
  // one, say. Better Auth refuses a sign-in from any origin it does not trust,
  // and that failure reads as "wrong password" to the person at the keyboard.
  trustedOrigins: (process.env.AUTH_TRUSTED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    // Deliberately short: this is a LAN-only internal tool and the owner asked
    // for a memorable shared admin login. Raise it if this is ever exposed.
    minPasswordLength: 5,
  },
  session: {
    expiresIn: 60 * 60 * 24 * 7,
    updateAge: 60 * 60 * 24,
  },
  user: {
    additionalFields: {
      role: { type: "string", input: false },
      mustChangePassword: { type: "boolean", input: false },
    },
  },
  // nextCookies must stay last so server actions can set the session cookie.
  plugins: [nextCookies()],
})
