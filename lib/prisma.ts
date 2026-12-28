import { PrismaPg } from "@prisma/adapter-pg"

import { PrismaClient } from "@/lib/generated/prisma/client"

// One client per process. In dev, HMR re-evaluates modules — stash the client on
// globalThis so a reload does not open a new pool every time.
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient }

function createClient() {
  const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL })
  // A single extraction writes a brochure, its job, and up to a few hundred
  // figures. Prisma's 5 s interactive-transaction default is too tight for that
  // on a cold page cache; 60 s is "something is actually wrong" territory.
  return new PrismaClient({ adapter, transactionOptions: { timeout: 60_000, maxWait: 10_000 } })
}

export const prisma = globalForPrisma.prisma ?? createClient()

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma
