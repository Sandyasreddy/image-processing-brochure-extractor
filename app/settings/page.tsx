"use client"

import { ArrowLeft, CheckCircle2, Loader2, PlugZap, RotateCcw, Save, XCircle } from "lucide-react"
import Link from "next/link"
import { useEffect, useState } from "react"
import { toast } from "sonner"

import { CATEGORY_LABEL } from "@/app/_components/category-badge"
import { useSaveSettings, useSettings } from "@/app/_hooks/use-data"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Separator } from "@/components/ui/separator"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { api } from "@/lib/api"
import { KEEP_CATEGORIES, PROMPT_SIZE_TOKEN } from "@/lib/constants"
import { cn } from "@/lib/utils"
import type { Category, Settings } from "@/types"

interface ProbeResult {
  primary: { url: string; ok: boolean; models: string[]; error?: string }
  fallback: { url: string; ok: boolean; models: string[]; error?: string } | null
}

export default function SettingsPage() {
  const { data, isLoading } = useSettings()
  const save = useSaveSettings()
  const [draft, setDraft] = useState<Settings | null>(null)
  const [probe, setProbe] = useState<ProbeResult | null>(null)
  const [probing, setProbing] = useState(false)

  useEffect(() => {
    if (data && !draft) setDraft(data)
  }, [data, draft])

  if (isLoading || !draft) {
    return (
      <div className="flex h-dvh items-center justify-center">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    )
  }

  const set = <K extends keyof Settings>(key: K, value: Settings[K]) =>
    setDraft((current) => (current ? { ...current, [key]: value } : current))

  const promptValid = draft.prompt.includes(PROMPT_SIZE_TOKEN)

  const onSave = async () => {
    if (!promptValid) {
      toast.error(`The prompt must contain ${PROMPT_SIZE_TOKEN}`)
      return
    }
    await save.mutateAsync(draft)
    toast.success("Settings saved")
  }

  const testConnection = async () => {
    setProbing(true)
    try {
      const result = await api.post<ProbeResult>("/api/settings/test", {
        url: draft.visionUrl,
        fallbackUrl: draft.visionFallbackUrl,
      })
      setProbe(result)
      if (result.primary.ok) toast.success(`Reachable — ${result.primary.models.length} models`)
      else if (result.fallback?.ok) toast.warning("Primary is down; the fallback answered")
      else toast.error("Neither address answered")
    } finally {
      setProbing(false)
    }
  }

  return (
    <div className="mx-auto max-w-3xl px-6 py-8">
      <div className="mb-6 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Link
            href="/workspace"
            className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <ArrowLeft className="size-4" />
          </Link>
          <div>
            <h1 className="text-lg font-semibold">Settings</h1>
            <p className="text-xs text-muted-foreground">
              Applied to every job started from now on. Running jobs keep the settings they began with.
            </p>
          </div>
        </div>
        <Button size="sm" onClick={() => void onSave()} disabled={save.isPending || !promptValid}>
          {save.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
          Save
        </Button>
      </div>

      <Section title="Vision service" hint="The model that classifies each crop.">
        <Field label="Primary URL">
          <Input value={draft.visionUrl} onChange={(e) => set("visionUrl", e.target.value)} className="h-8 font-mono text-xs" />
        </Field>
        <Field label="Fallback URL" hint="Tried automatically when the primary is unreachable.">
          <Input
            value={draft.visionFallbackUrl}
            onChange={(e) => set("visionFallbackUrl", e.target.value)}
            className="h-8 font-mono text-xs"
          />
        </Field>
        <Field label="Model">
          <Input value={draft.model} onChange={(e) => set("model", e.target.value)} className="h-8 font-mono text-xs" />
        </Field>

        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => void testConnection()} disabled={probing}>
            {probing ? <Loader2 className="size-3.5 animate-spin" /> : <PlugZap className="size-3.5" />}
            Test connection
          </Button>
          {probe && (
            <div className="flex flex-wrap items-center gap-1.5">
              <Endpoint label="primary" result={probe.primary} />
              {probe.fallback && <Endpoint label="fallback" result={probe.fallback} />}
            </div>
          )}
        </div>

        {probe?.primary.ok && probe.primary.models.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {probe.primary.models.map((model) => (
              <button
                key={model}
                type="button"
                onClick={() => set("model", model)}
                className={cn(
                  "rounded border px-1.5 py-0.5 font-mono text-[10px] transition-colors hover:bg-accent",
                  draft.model === model && "border-primary/50 bg-accent",
                )}
              >
                {model}
              </button>
            ))}
          </div>
        )}
      </Section>

      <Section
        title="Classification prompt"
        hint={`Must contain ${PROMPT_SIZE_TOKEN} — the resized dimensions are substituted in before each request.`}
      >
        <Textarea
          value={draft.prompt}
          onChange={(e) => set("prompt", e.target.value)}
          spellCheck={false}
          className={cn("min-h-72 font-mono text-[11px] leading-relaxed", !promptValid && "border-destructive")}
        />
        {!promptValid && (
          <p className="text-xs text-destructive">The {PROMPT_SIZE_TOKEN} token is missing.</p>
        )}
      </Section>

      <Section title="Thresholds" hint="What gets auto-approved versus sent to review.">
        <SliderField
          label="Review threshold"
          hint="A figure below this confidence goes to the review queue. Confidence is measured from the model's token distribution, not self-reported."
          value={draft.confidenceThreshold}
          min={0}
          max={1}
          step={0.01}
          format={(v) => v.toFixed(2)}
          onChange={(v) => set("confidenceThreshold", v)}
        />
        <SliderField
          label="Detector confidence"
          hint="Lower finds more figures and more false positives. Below the Python pipeline's 0.25 on purpose — a spurious crop is cheap, a missed master plan is not."
          value={draft.yoloConf}
          min={0.05}
          max={0.6}
          step={0.01}
          format={(v) => v.toFixed(2)}
          onChange={(v) => set("yoloConf", v)}
        />
      </Section>

      <Section title="Rendering" hint="How pages are rasterised before figures are cut out.">
        <div className="flex items-center justify-between gap-4">
          <div>
            <Label className="text-xs">Match each page's native resolution</Label>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Renders at the resolution the page's own images were authored at, so a crop is 1:1 with
              the source rather than an upscale.
            </p>
          </div>
          <Switch
            checked={draft.renderDpi === "auto"}
            onCheckedChange={(checked) => set("renderDpi", checked ? "auto" : 200)}
          />
        </div>
        {draft.renderDpi !== "auto" && (
          <SliderField
            label="Fixed DPI"
            value={typeof draft.renderDpi === "number" ? draft.renderDpi : 200}
            min={120}
            max={400}
            step={10}
            format={(v) => `${v} DPI`}
            onChange={(v) => set("renderDpi", Math.round(v))}
          />
        )}
        <SliderField
          label="Image width sent to the model"
          hint="Exact, not a maximum: a constant request size keeps the service's GPU buffer flat."
          value={draft.vlmTargetWidth}
          min={512}
          max={1600}
          step={32}
          format={(v) => `${v} px`}
          onChange={(v) => set("vlmTargetWidth", Math.round(v))}
        />
      </Section>

      <Section
        title="Categories to save"
        hint="Only these three are ever written to the output folder. Everything else the model recognises — logos, people, stray graphics — is recorded in the manifest and dropped."
      >
        <div className="space-y-2">
          {KEEP_CATEGORIES.map((category) => {
            const saved = !draft.discardCategories.includes(category)
            return (
              <div key={category} className="flex items-center justify-between gap-4 rounded-md border p-2.5">
                <Label className="text-xs font-normal">{CATEGORY_LABEL[category]}</Label>
                <Switch
                  checked={saved}
                  onCheckedChange={(checked) =>
                    set(
                      "discardCategories",
                      checked
                        ? draft.discardCategories.filter((entry) => entry !== category)
                        : [...draft.discardCategories, category as Category],
                    )
                  }
                />
              </div>
            )
          })}
        </div>
      </Section>

      <Section title="Advanced">
        <div className="flex items-center justify-between gap-4">
          <div>
            <Label className="text-xs">Keep the image the model saw</Label>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Shown beside the full-resolution crop during review. The first question about a wrong
              classification is always what the model actually looked at.
            </p>
          </div>
          <Switch checked={draft.keepVlmImages} onCheckedChange={(v) => set("keepVlmImages", v)} />
        </div>
        <SliderField
          label="Concurrent vision requests"
          hint="One GPU running one model instance: parallel requests queue rather than go faster."
          value={draft.vlmConcurrency}
          min={1}
          max={3}
          step={1}
          format={(v) => String(v)}
          onChange={(v) => set("vlmConcurrency", Math.round(v))}
        />
      </Section>

      <div className="mt-8 flex justify-end">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setDraft(data ?? null)
            toast.info("Reverted unsaved changes")
          }}
        >
          <RotateCcw className="size-3.5" />
          Revert
        </Button>
      </div>
    </div>
  )
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <>
      <div className="py-5">
        <h2 className="text-sm font-semibold">{title}</h2>
        {hint && <p className="mt-0.5 mb-3 text-xs text-muted-foreground">{hint}</p>}
        <div className="mt-3 space-y-3">{children}</div>
      </div>
      <Separator />
    </>
  )
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs">{label}</Label>
      {children}
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  )
}

function SliderField({
  label,
  hint,
  value,
  min,
  max,
  step,
  format,
  onChange,
}: {
  label: string
  hint?: string
  value: number
  min: number
  max: number
  step: number
  format: (value: number) => string
  onChange: (value: number) => void
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <Label className="text-xs">{label}</Label>
        <span className="font-mono text-xs tabular-nums text-muted-foreground">{format(value)}</span>
      </div>
      <Slider value={[value]} min={min} max={max} step={step} onValueChange={(next) => onChange(Array.isArray(next) ? next[0] : next)} />
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  )
}

function Endpoint({ label, result }: { label: string; result: { ok: boolean; error?: string } }) {
  return (
    <Badge
      variant="outline"
      className={cn("h-5 gap-1 text-[10px]", result.ok ? "text-emerald-400" : "text-destructive")}
      title={result.error}
    >
      {result.ok ? <CheckCircle2 className="size-2.5" /> : <XCircle className="size-2.5" />}
      {label}
    </Badge>
  )
}
