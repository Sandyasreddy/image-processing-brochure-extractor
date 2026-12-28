import { redirect } from "next/navigation"

import { getCurrentUser } from "@/app/_lib/auth/dal"
import { ReviewView } from "@/app/review/_components/review-view"
import { ensureDefaultProject, listProjects } from "@/services/store/projects"

/**
 * Everything kept, across the whole project.
 *
 * The same view as the review queue with a different status: the decisions
 * available on a card are identical, so a second opinion on something already
 * approved costs one click rather than a trip back through its brochure.
 */
export default async function CuratedPage() {
  const user = await getCurrentUser()
  if (!user) redirect("/login")

  await ensureDefaultProject(user.id)
  const projects = await listProjects()

  return <ReviewView fallbackProjectId={projects[0]?.id ?? null} status="APPROVED" />
}
