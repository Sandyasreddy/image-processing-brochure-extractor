/**
 * Set an existing account's password.
 *
 *   pnpm exec tsx --env-file-if-exists=.env scripts/set-password.mts <email> <password>
 */
import { prisma } from "@/lib/prisma"
import { setPassword } from "@/services/auth/users"

const [email, password] = process.argv.slice(2)
if (!email || !password) {
  console.error("usage: set-password.mts <email> <password>")
  process.exit(1)
}

const result = await setPassword({ email, password })
await prisma.$disconnect()
if (!result.ok) {
  console.error(`${result.code}: ${result.message}`)
  process.exit(1)
}
console.log(`password set for ${result.email}; existing sessions ended`)
