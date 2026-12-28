/**
 * Projects are rows now, not folders. They organise brochures; they no longer
 * swap a data root at runtime, so there is nothing process-global to keep in
 * sync and no first-request race to lose.
 */
import { prisma } from "@/lib/prisma"
import type { Result } from "@/types"
import { err } from "@/types"

const slugify = (name: string): string =>
  name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "project"

export function listProjects() {
  return prisma.project.findMany({
    where: { isDeleted: false },
    orderBy: { createdAt: "asc" },
    include: { _count: { select: { brochures: true } } },
  })
}

export const getProject = (id: string) =>
  prisma.project.findFirst({ where: { id, isDeleted: false } })

export async function createProject(input: {
  name: string
  userId: string
}): Promise<Result<{ project: { id: string; name: string; slug: string } }>> {
  const name = input.name.trim()
  if (!name) return err("INVALID_INPUT", "a project needs a name")

  const base = slugify(name)
  let slug = base
  for (let n = 2; await prisma.project.findUnique({ where: { slug } }); n++) slug = `${base}-${n}`

  const project = await prisma.project.create({
    data: { name, slug, createdById: input.userId },
  })
  return { ok: true, project }
}

/** Soft delete — a project's brochures and their figures are never destroyed. */
export async function removeProject(id: string): Promise<Result<{ id: string }>> {
  const project = await getProject(id)
  if (!project) return err("NOT_FOUND", "no such project")
  await prisma.project.update({
    where: { id },
    data: { isDeleted: true, deletedAt: new Date() },
  })
  return { ok: true, id }
}

/** The project a fresh deployment lands in, created on demand. */
export async function ensureDefaultProject(userId?: string) {
  const existing = await prisma.project.findFirst({
    where: { isDeleted: false },
    orderBy: { createdAt: "asc" },
  })
  if (existing) return existing
  return prisma.project.create({
    data: { name: "Default", slug: "default", createdById: userId ?? null },
  })
}

export async function renameProject(input: {
  id: string
  name: string
}): Promise<Result<{ project: { id: string; name: string; slug: string } }>> {
  const name = input.name.trim()
  if (!name) return err("INVALID_INPUT", "a project needs a name")
  if (name.length > 120) return err("INVALID_INPUT", "that name is too long")

  const project = await getProject(input.id)
  if (!project) return err("NOT_FOUND", "no such project")

  // The slug is deliberately left alone: it names the folders inside every
  // export already handed out, and renaming a project should not silently
  // change what those archives are called.
  const updated = await prisma.project.update({
    where: { id: input.id },
    data: { name },
  })
  return { ok: true, project: updated }
}
