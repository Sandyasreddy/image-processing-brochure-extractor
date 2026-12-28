// Seeds the first admin so a fresh deployment has someone who can sign in.
// Re-runnable: an existing user is left alone.
import "dotenv/config"

import { prisma } from "@/lib/prisma"
import { createUser } from "@/services/auth/users"

async function main() {
  const email = process.env.SEED_ADMIN_EMAIL
  const password = process.env.SEED_ADMIN_PASSWORD
  if (!email || !password) {
    console.log("[seed] SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD not set — skipping admin")
    return
  }

  const existing = await prisma.user.findUnique({ where: { email } })
  if (existing) {
    console.log(`[seed] admin ${email} already exists`)
  } else {
    const created = await createUser({ email, password, role: "admin" })
    if (!created.ok) {
      console.error(`[seed] could not create admin: ${created.message}`)
      process.exit(1)
    }
    console.log(`[seed] created admin ${email}`)
  }

  const settings = await prisma.setting.findUnique({ where: { id: "singleton" } })
  if (!settings) {
    const { DEFAULT_SETTINGS } = await import("@/services/settings/defaults")
    await prisma.setting.create({
      data: { id: "singleton", value: DEFAULT_SETTINGS as unknown as object },
    })
    console.log("[seed] wrote default settings")
  }
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (error) => {
    console.error("[seed]", error)
    await prisma.$disconnect()
    process.exit(1)
  })
