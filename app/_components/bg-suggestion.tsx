"use client"

import { Check, Eraser, Loader2, X } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"

import { useDecideBackground, useSuggestBackground } from "@/app/_hooks/use-data"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import type { FigureDto } from "@/services/store/figures"
import { cn } from "@/lib/utils"

/**
 * A background-removal suggestion, shown beside the original.
 *
 * Side by side and on a checkerboard, because on a white page the two look
 * identical — the difference only shows against something that is not white,
 * and the failure modes (a lake removed, a legend panel gutted) are invisible
 * without it. The suggestion is never applied on its own: the figure keeps its
 * current file until someone accepts, and accepting leaves the original in
 * place so it stays reversible.
 */
export function BgSuggestion({
  figure,
  open,
  onOpenChange,
}: {
  figure: FigureDto
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const suggest = useSuggestBackground(figure.brochureId)
  const decide = useDecideBackground(figure.brochureId)
  const [dark, setDark] = useState(false)

  const meta = figure.bgMeta
  const hasSuggestion = Boolean(figure.bgUrl) && figure.bgStatus === "suggested"

  const run = async () => {
    const result = await suggest.mutateAsync(figure.id)
    if (!result.applied) {
      // Not a failure. The gate decided there is no background here, and saying
      // so plainly beats a button that appears to do nothing.
      toast("Nothing to remove", {
        description:
          result.reason === "no_background"
            ? "This image runs to the edges — there is no background behind it."
            : result.reason,
      })
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl">
        <DialogHeader>
          <DialogTitle className="text-[13px]">
            Background removal · page {figure.page}, figure {figure.index}
          </DialogTitle>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-3">
          <Pane label="Original" checker={false} dark={dark}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={figure.imageUrl} alt="" className="max-h-[52vh] w-full object-contain" />
          </Pane>
          <Pane label="Background removed" checker dark={dark}>
            {figure.bgUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={figure.bgUrl} alt="" className="max-h-[52vh] w-full object-contain" />
            ) : (
              <div className="flex h-full min-h-[200px] items-center justify-center">
                <p className="max-w-[26ch] text-center text-xs text-muted-foreground">
                  No suggestion yet.
                </p>
              </div>
            )}
          </Pane>
        </div>

        <div className="flex items-center gap-2 border-t pt-3">
          {meta && (
            <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
              {meta.method ? `${meta.method} · ` : ""}
              {meta.removed !== undefined ? `${Math.round(meta.removed * 100)}% removed · ` : ""}
              border {Math.round((meta.borderMatch ?? 0) * 100)}%
              {meta.satMedian !== undefined && ` · sat ${meta.satMedian}`}
            </span>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-[11px]"
            onClick={() => setDark((d) => !d)}
          >
            {dark ? "Light" : "Dark"} backdrop
          </Button>

          <div className="ml-auto flex items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              className="h-7 text-[11px]"
              disabled={suggest.isPending}
              onClick={run}
            >
              {suggest.isPending ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Eraser className="size-3.5" />
              )}
              {figure.bgUrl ? "Try again" : "Generate"}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-[11px] hover:bg-destructive/10 hover:text-destructive"
              disabled={!hasSuggestion || decide.isPending}
              onClick={async () => {
                await decide.mutateAsync({
                  figureId: figure.id,
                  action: "reject",
                  expectedVersion: figure.version,
                })
                toast("Suggestion rejected")
                onOpenChange(false)
              }}
            >
              <X className="size-3.5" />
              Reject
            </Button>
            <Button
              size="sm"
              className="h-7 text-[11px]"
              disabled={!hasSuggestion || decide.isPending}
              onClick={async () => {
                await decide.mutateAsync({
                  figureId: figure.id,
                  action: "accept",
                  expectedVersion: figure.version,
                })
                toast.success("Using the background-removed version", {
                  description: "The original is kept and can be restored.",
                })
                onOpenChange(false)
              }}
            >
              <Check className="size-3.5" />
              Use this
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function Pane({
  label,
  checker,
  dark,
  children,
}: {
  label: string
  checker: boolean
  dark: boolean
  children: React.ReactNode
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="font-mono text-[10px] text-muted-foreground">{label}</span>
      <div
        className={cn(
          "flex items-center justify-center overflow-hidden rounded-md border",
          dark ? "bg-neutral-900" : "bg-white",
        )}
        style={
          // A checkerboard is the only honest way to show transparency: against
          // white, a removed white background looks exactly like a kept one.
          checker
            ? {
                backgroundImage:
                  "linear-gradient(45deg,rgba(128,128,128,.22) 25%,transparent 25%),linear-gradient(-45deg,rgba(128,128,128,.22) 25%,transparent 25%),linear-gradient(45deg,transparent 75%,rgba(128,128,128,.22) 75%),linear-gradient(-45deg,transparent 75%,rgba(128,128,128,.22) 75%)",
                backgroundSize: "16px 16px",
                backgroundPosition: "0 0,0 8px,8px -8px,-8px 0",
              }
            : undefined
        }
      >
        {children}
      </div>
    </div>
  )
}
