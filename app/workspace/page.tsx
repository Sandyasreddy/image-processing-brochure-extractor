import { redirect } from "next/navigation"

import { getCurrentUser } from "@/app/_lib/auth/dal"
import { Workspace } from "@/app/workspace/_components/workspace"
import { ensureDefaultProject, listProjects } from "@/services/store/projects"

// Layouts are not a security boundary — the page checks for itself.
export default async function WorkspacePage() {
  const user = await getCurrentUser()
  if (!user) redirect("/login")

  /**
   * Resolve the project on the server.
   *
   * This used to be a client effect that picked projects[0] after the list
   * loaded, which raced the persisted store rehydrating — so the picker could
   * sit on "Select a project" while the panes underneath were already showing
   * that project's brochures. Resolving it here means there is always exactly
   * one answer by the time anything renders.
   */
  await ensureDefaultProject(user.id)
  const projects = await listProjects()

  return (
    <Workspace
      userName={user.name}
      isAdmin={user.role === "admin"}
      projects={projects.map((project) => ({
        id: project.id,
        name: project.name,
        slug: project.slug,
        brochures: project._count.brochures,
      }))}
      fallbackProjectId={projects[0]?.id ?? null}
    />
  )
}
