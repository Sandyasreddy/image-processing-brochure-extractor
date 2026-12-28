/**
 * Create an account. Public sign-up is disabled, so this is how users are made.
 *
 *   pnpm exec tsx scripts/create-user.mts <email> <password> [admin|user]
 */
import "dotenv/config"

import { prisma } from "@/lib/prisma"
import { createUser } from "@/services/auth/users"

const [email, password, role = "user"] = process.argv.slice(2)
if (!email || !password) {
  console.error("usage: create-user.mts <email> <password> [admin|user]")
  process.exit(1)
}
if (role !== "admin" && role !== "user") {
  console.error(`role must be "admin" or "user", got "${role}"`)
  process.exit(1)
}

const result = await createUser({ email, password, role })
if (!result.ok) {
  console.error(`${result.code}: ${result.message}`)
  process.exit(1)
}
console.log(`created ${result.user.email} (${result.user.role})`)
await prisma.$disconnect()
