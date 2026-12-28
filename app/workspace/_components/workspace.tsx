"use client"

import { ClipboardCheck, Images, LogOut, Pencil, Plus, Settings2 } from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Suspense, useEffect, useState } from "react"
import { toast } from "sonner"

import { BrochureList } from "@/app/_components/brochure-list"
import { FigureDetail } from "@/app/_components/figure-detail"
import { StatusPanel } from "@/app/_components/status-panel"
import { ThemeToggle } from "@/app/_components/theme-toggle"
import { WorkArea } from "@/app/_components/work-area"
import { useCreateProject, useProjects, useRenameProject, useReviewCount } from "@/app/_hooks/use-data"
import { useUrlState } from "@/app/_hooks/use-url-state"
import { useWorkspace } from "@/app/_stores/workspace"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { signOut } from "@/services/auth/client"

export interface ProjectOption {
  id: string
  name: string
  slug: string
  brochures: number
}

export function Workspace({
  userName,
  isAdmin,
  projects: initialProjects,
  fallbackProjectId,
}: {
  userName: string
  isAdmin: boolean
  projects: ProjectOption[]
  fallbackProjectId: string | null
}) {
  const router = useRouter()
  const { data: live } = useProjects()
  const { projectId, selectProject } = useWorkspace()
  const createProject = useCreateProject()
  const reviewCount = useReviewCount(projectId)
  const keptCount = useReviewCount(projectId, "APPROVED")
  const renameProject = useRenameProject()
  const [renaming, setRenaming] = useState(false)
  const [renameTo, setRenameTo] = useState("")

  // Server-rendered list first, so the picker is never empty on the first paint.
  const projects: ProjectOption[] =
    live?.map((p) => ({
      id: p.id,
      name: p.name,
      slug: p.slug,
      brochures: p._count?.brochures ?? 0,
    })) ?? initialProjects

  /**
   * The project actually in use. The store only wins when it names a project
   * that still exists — a remembered id from a deleted project, or a store that
   * has not rehydrated yet, both fall back to the server's answer instead of
   * leaving the picker blank.
   */
  const activeId =
    projectId && projects.some((p) => p.id === projectId) ? projectId : fallbackProjectId

  useEffect(() => {
    if (activeId && activeId !== projectId) selectProject(activeId)
  }, [activeId, projectId, selectProject])

  const onNewProject = async () => {
    const name = window.prompt("Project name")
    if (!name?.trim()) return
    const project = await createProject.mutateAsync(name.trim())
    selectProject(project.id)
    toast.success(`Created ${project.name}`)
  }

  return (
    <div className="flex h-dvh flex-col">
      {/* useSearchParams suspends, so it is isolated here rather than holding
          up the whole workspace on first paint. */}
      <Suspense fallback={null}>
        <UrlState />
      </Suspense>
      <header className="flex h-11 shrink-0 items-center justify-between gap-3 border-b px-3">
        <div className="flex items-center gap-2">
          <h1 className="text-[13px] font-semibold tracking-tight">Brochure Extractor</h1>
          <Select value={activeId ?? undefined} onValueChange={selectProject}>
            <SelectTrigger className="h-7 w-52 text-xs">
              {/* Base UI renders the raw value here, which is a uuid. Radix
                  would show the item's label; this one needs telling. */}
              <SelectValue placeholder="Select a project">
                {(value) =>
                  projects.find((project) => project.id === value)?.name ?? "Select a project"
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {projects.map((project) => (
                <SelectItem key={project.id} value={project.id} className="text-xs">
                  {project.name}
                  <span className="ml-2 font-mono text-muted-foreground tabular-nums">
                    {project.brochures}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            size="icon"
            variant="ghost"
            className="size-7"
            title="Rename this project"
            disabled={!activeId}
            onClick={() => {
              setRenameTo(projects.find((project) => project.id === activeId)?.name ?? "")
              setRenaming(true)
            }}
          >
            <Pencil className="size-3.5" />
          </Button>
          <Button size="icon" variant="ghost" className="size-7" title="New project" onClick={() => void onNewProject()}>
            <Plus className="size-3.5" />
          </Button>
        </div>

        <div className="flex items-center gap-2">
          <Link
            href="/review"
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <ClipboardCheck className="size-3.5" />
            Review
            {(reviewCount.data?.count ?? 0) > 0 && (
              <span className="rounded bg-amber-500/15 px-1 font-mono text-[10px] text-amber-600 tabular-nums dark:text-amber-400">
                {reviewCount.data?.count}
              </span>
            )}
          </Link>
          <Link
            href="/curated"
            title="Everything kept across the project, in one grid"
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Images className="size-3.5" />
            Curated
            {(keptCount.data?.count ?? 0) > 0 && (
              <span className="rounded bg-emerald-500/15 px-1 font-mono text-[10px] text-emerald-600 tabular-nums dark:text-emerald-400">
                {keptCount.data?.count}
              </span>
            )}
          </Link>
          <span className="hidden text-xs text-muted-foreground sm:inline">{userName}</span>
          <ThemeToggle />
          {isAdmin && (
            <Link
              href="/settings"
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <Settings2 className="size-3.5" />
              Settings
            </Link>
          )}
          <Button
            size="icon"
            variant="ghost"
            className="size-7"
            title="Sign out"
            onClick={async () => {
              await signOut()
              router.push("/login")
            }}
          >
            <LogOut className="size-3.5" />
          </Button>
        </div>
      </header>

      <ResizablePanelGroup orientation="horizontal" className="min-h-0 flex-1">
        <ResizablePanel defaultSize="20" minSize="14" maxSize="32">
          <BrochureList />
        </ResizablePanel>
        <ResizableHandle withHandle />

        <ResizablePanel defaultSize="56" minSize="30">
          <WorkArea />
        </ResizablePanel>
        <ResizableHandle withHandle />

        <ResizablePanel defaultSize="24" minSize="16" maxSize="36">
          <StatusPanel />
        </ResizablePanel>
      </ResizablePanelGroup>

      <FigureDetail />

      <Dialog open={renaming} onOpenChange={setRenaming}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-sm">Rename project</DialogTitle>
          </DialogHeader>
          <form
            onSubmit={async (event) => {
              event.preventDefault()
              if (!activeId || !renameTo.trim()) return
              await renameProject.mutateAsync({ id: activeId, name: renameTo.trim() })
              setRenaming(false)
              toast.success("Renamed")
            }}
            className="space-y-3"
          >
            <Input
              autoFocus
              value={renameTo}
              onChange={(event) => setRenameTo(event.target.value)}
              placeholder="Project name"
              className="h-9"
            />
            <p className="text-[11px] text-muted-foreground">
              Exports already downloaded keep their folder names — only the label changes.
            </p>
            <div className="flex justify-end gap-2">
              <Button type="button" size="sm" variant="ghost" onClick={() => setRenaming(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={renameProject.isPending || !renameTo.trim()}>
                Save
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** Mirrors the workspace selection into the address bar, and back on load. */
function UrlState() {
  useUrlState()
  return null
}
