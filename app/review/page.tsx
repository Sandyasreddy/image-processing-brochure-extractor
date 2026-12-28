import { redirect } from "next/navigation"

import { getCurrentUser } from "@/app/_lib/auth/dal"
import { ReviewView } from "@/app/review/_components/review-view"
import { ensureDefaultProject, listProjects } from "@/services/store/projects"

export default async function ReviewPage() {
  const user = await getCurrentUser()
  if (!user) redirect("/login")

  await ensureDefaultProject(user.id)
  const projects = await listProjects()

  return <ReviewView fallbackProjectId={projects[0]?.id ?? null} />
}
