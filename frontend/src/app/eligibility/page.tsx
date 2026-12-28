'use client'

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { AnimatePresence, MotionConfig, motion } from 'motion/react'
import { Dialog as DialogPrimitive } from '@base-ui/react/dialog'
import {
  AlertCircle,
  BadgeAlert,
  CheckCircle2,
  Clock,
  Eye,
  FileDown,
  RefreshCw,
  Search,
  ShieldAlert,
  Upload,
  Users,
  X,
} from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useToast } from '@/components/ui/use-toast'
import { apiFetch, getApiErrorMessage, openAuthenticatedFile } from '@/lib/api'
import { useAuth } from '@/lib/auth/context'
import { can } from '@/lib/permissions'
import { cn } from '@/lib/utils'
import {
  AnimatedNumber,
  DASHBOARD_EASE,
  MeterBar,
  RevealItem,
} from '@/components/dashboard/motion-primitives'

type Exam = {
  id: number
  label: string
  exam_date?: string | null
  display_name?: string | null
}

type EligibilityRecord = {
  id: number
  student_id: number
  roll_number: string
  name: string
  mst_exam_id: number
  overall_pct: number | string | null | undefined
  lowest_subject_pct: number | string | null | undefined
  status: string
  override: boolean
  override_reason: string | null
}

type StatusFilter = 'all' | 'eligible' | 'borderline' | 'ineligible' | 'unassessed'

function classifyStatus(status: string): Exclude<StatusFilter, 'all'> {
  if (status === 'Eligible') return 'eligible'
  if (status === 'Borderline') return 'borderline'
  if (status === 'Not eligible') return 'ineligible'
  return 'unassessed'
}

function parsePct(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function formatPct(value: number | string | null | undefined): string {
  const num = parsePct(value)
  if (num === null) return '—'
  return `${num.toFixed(1)}%`
}

function getAttendanceTone(value: number | string | null | undefined, thresholdPct: number = 50): { bar: string; text: string; dot: string } {
  const pct = parsePct(value)
  const borderlineMin = Math.max(0, thresholdPct - 5)
  if (pct === null) {
    return {
      bar: 'bg-muted-foreground/35',
      text: 'text-muted-foreground',
      dot: 'bg-muted-foreground/45',
    }
  }
  if (pct >= thresholdPct) {
    return {
      bar: 'bg-emerald-600 dark:bg-emerald-400',
      text: 'text-emerald-700 dark:text-emerald-400',
      dot: 'bg-emerald-600 dark:bg-emerald-400',
    }
  }
  if (pct >= borderlineMin) {
    return {
      bar: 'bg-amber-500 dark:bg-amber-400',
      text: 'text-amber-800 dark:text-amber-400',
      dot: 'bg-amber-500 dark:bg-amber-400',
    }
  }
  return {
    bar: 'bg-rose-600 dark:bg-rose-400',
    text: 'text-rose-700 dark:text-rose-400',
    dot: 'bg-rose-600 dark:bg-rose-400',
  }
}

function StatusBadge({ status, override }: { status: string; override: boolean }) {
  if (override) {
    return (
      <Badge
        variant="outline"
        className="border-primary/40 bg-primary/10 text-primary font-medium text-[11px] px-2 py-0.5"
      >
        Overridden
      </Badge>
    )
  }
  if (status === 'Eligible') {
    return (
      <Badge
        variant="outline"
        className="border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 font-medium text-[11px] px-2 py-0.5"
      >
        Eligible
      </Badge>
    )
  }
  if (status === 'Borderline') {
    return (
      <Badge
        variant="outline"
        className="border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-400 font-medium text-[11px] px-2 py-0.5"
      >
        Borderline
      </Badge>
    )
  }
  if (status === 'Not eligible') {
    return (
      <Badge
        variant="outline"
        className="border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-400 font-medium text-[11px] px-2 py-0.5"
      >
        Not eligible
      </Badge>
    )
  }
  return (
    <Badge
      variant="secondary"
      className="text-muted-foreground font-medium text-[11px] px-2 py-0.5"
    >
      Unassessed
    </Badge>
  )
}

function SummaryKpiCard({
  label,
  value,
  sub,
  icon: Icon,
  dotClass,
  barPct,
  barColorClass,
  delay,
}: {
  label: string
  value: number
  sub: string
  icon: React.ElementType
  dotClass: string
  barPct?: number
  barColorClass?: string
  delay: number
}) {
  return (
    <RevealItem delay={delay}>
      <Card className="border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:shadow-none ring-0 transition-colors duration-200 hover:border-foreground/20">
        <CardContent className="p-4 sm:p-5 flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className={cn('h-2 w-2 rounded-full shrink-0', dotClass)} aria-hidden="true" />
              <span className="text-[13px] font-medium text-muted-foreground truncate">{label}</span>
            </div>
            <Icon className="h-4 w-4 text-muted-foreground/75 shrink-0" />
          </div>
          <AnimatedNumber
            value={value}
            className="text-2xl sm:text-3xl font-semibold tracking-tight text-foreground leading-none"
          />
          {typeof barPct === 'number' && barColorClass && (
            <MeterBar pct={barPct} colorClass={barColorClass} />
          )}
          <p className="text-xs text-muted-foreground leading-snug truncate">{sub}</p>
        </CardContent>
      </Card>
    </RevealItem>
  )
}

export default function EligibilityPage() {
  const { session, loading: authLoading, role } = useAuth()
  const canOverride = can(role, 'eligibility.override')
  const canImport = can(role, 'attendance.import')
  const [exams, setExams] = useState<Exam[]>([])
  const [examId, setExamId] = useState<number | null>(null)
  const [examRecordCounts, setExamRecordCounts] = useState<Record<number, number>>({})
  const [records, setRecords] = useState<EligibilityRecord[]>([])
  const [thresholdPct, setThresholdPct] = useState<50 | 75>(50)
  const [updatingThreshold, setUpdatingThreshold] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [overrideModalOpen, setOverrideModalOpen] = useState(false)
  const [selectedRecord, setSelectedRecord] = useState<EligibilityRecord | null>(null)
  const [overrideReason, setOverrideReason] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  const userSelectedExamRef = useRef(false)
  const skipNextFetchForExamRef = useRef<number | null>(null)
  const filterLayoutId = useId()
  const { toast } = useToast()

  const borderlineMin = Math.max(0, thresholdPct - 5)

  const bootstrapExams = useCallback(async (isManualRefresh = false) => {
    if (authLoading || !session) return
    if (isManualRefresh) setIsRefreshing(true)
    else setIsLoading(true)
    setLoadError(null)
    try {
      const [examRes, settingsRes] = await Promise.all([
        apiFetch('/mst/exams', { bypassCache: true }),
        apiFetch('/eligibility/settings', { bypassCache: true }).catch(() => null),
      ])
      if (settingsRes && settingsRes.ok) {
        const cfg = await settingsRes.json().catch(() => null)
        if (cfg && (cfg.threshold_pct === 50 || cfg.threshold_pct === 75)) {
          setThresholdPct(cfg.threshold_pct)
        }
      }
      if (!examRes.ok) {
        const msg = await getApiErrorMessage(examRes, 'Could not load examinations.')
        throw new Error(msg)
      }
      const examList: Exam[] = await examRes.json()
      setExams(examList)

      if (examList.length === 0) {
        setExamId(null)
        setRecords([])
        setExamRecordCounts({})
        return
      }

      const results = await Promise.all(
        examList.map(async (exam) => {
          try {
            const r = await apiFetch(`/eligibility/${exam.id}`, { bypassCache: true })
            if (!r.ok) return { id: exam.id, records: [] as EligibilityRecord[], ok: false }
            const data: EligibilityRecord[] = await r.json()
            return { id: exam.id, records: Array.isArray(data) ? data : [], ok: true }
          } catch {
            return { id: exam.id, records: [] as EligibilityRecord[], ok: false }
          }
        })
      )

      const counts: Record<number, number> = {}
      for (const item of results) {
        counts[item.id] = item.records.length
      }
      setExamRecordCounts(counts)

      if (!userSelectedExamRef.current) {
        const firstWithRecords = results.find((item) => item.records.length > 0)
        const chosen = firstWithRecords ?? results[0]
        skipNextFetchForExamRef.current = chosen.id
        setExamId(chosen.id)
        setRecords(chosen.records)
      } else if (examId !== null) {
        const cur = results.find((item) => item.id === examId)
        if (cur) setRecords(cur.records)
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to reach the backend API.')
    } finally {
      setIsLoading(false)
      setIsRefreshing(false)
    }
  }, [authLoading, session, examId])

  useEffect(() => {
    if (authLoading || !session) return
    bootstrapExams(false)
  }, [authLoading, session, bootstrapExams])

  const fetchRecords = useCallback(
    async (targetExamId: number, options?: { isManualRefresh?: boolean }) => {
      if (authLoading || !session) {
        return
      }
      if (options?.isManualRefresh) {
        setIsRefreshing(true)
      } else {
        setIsLoading(true)
      }
      setLoadError(null)
      try {
        const res = await apiFetch(`/eligibility/${targetExamId}`, { bypassCache: true })
        if (!res.ok) {
          const msg = await getApiErrorMessage(res, 'Could not load eligibility records.')
          throw new Error(msg)
        }
        const data: EligibilityRecord[] = await res.json()
        const list = Array.isArray(data) ? data : []
        setRecords(list)
        setExamRecordCounts((prev) => ({ ...prev, [targetExamId]: list.length }))
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Unable to load eligibility records.')
      } finally {
        setIsLoading(false)
        setIsRefreshing(false)
      }
    },
    [authLoading, session]
  )

  useEffect(() => {
    if (authLoading || !session || examId === null) {
      return
    }
    if (skipNextFetchForExamRef.current === examId) {
      skipNextFetchForExamRef.current = null
      return
    }
    fetchRecords(examId)
  }, [authLoading, session, examId, fetchRecords])

  const handleExamChange = (nextId: number) => {
    userSelectedExamRef.current = true
    setStatusFilter('all')
    setSearchQuery('')
    setExamId(nextId)
  }

  const handleOverrideClick = (record: EligibilityRecord) => {
    setSelectedRecord(record)
    setOverrideReason(record.override_reason || '')
    setOverrideModalOpen(true)
  }

  const submitOverride = async (explicitOverride: boolean) => {
    if (!selectedRecord || !session || examId === null) return
    const reason = overrideReason.trim()
    if (!reason) {
      toast({
        title: 'Reason required',
        description: 'Enter a clear reason before saving this override.',
        variant: 'destructive',
      })
      return
    }

    setIsSubmitting(true)
    try {
      const res = await apiFetch(`/eligibility/override/${selectedRecord.id}`, {
        method: 'POST',
        body: JSON.stringify({
          override: explicitOverride,
          reason,
        }),
      })

      if (res.ok) {
        toast({
          title: explicitOverride ? 'Override saved' : 'Override removed',
          description: `${selectedRecord.name} (${selectedRecord.roll_number}) updated.`,
        })
        setOverrideModalOpen(false)
        await fetchRecords(examId, { isManualRefresh: true })
      } else {
        const msg = await getApiErrorMessage(res, 'Failed to update override.')
        throw new Error(msg)
      }
    } catch (err: unknown) {
      toast({
        title: 'Could not update override',
        description: err instanceof Error ? err.message : 'Please try again.',
        variant: 'destructive',
      })
    } finally {
      setIsSubmitting(false)
    }
  }

  const counts = useMemo(() => {
    const next = {
      all: records.length,
      eligible: 0,
      borderline: 0,
      ineligible: 0,
      unassessed: 0,
      overrides: 0,
    }
    for (const r of records) {
      next[classifyStatus(r.status)] += 1
      if (r.override) next.overrides += 1
    }
    return next
  }, [records])

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return records.filter((r) => {
      if (statusFilter !== 'all' && classifyStatus(r.status) !== statusFilter) {
        return false
      }
      if (!q) return true
      return (
        r.name.toLowerCase().includes(q) ||
        r.roll_number.toLowerCase().includes(q)
      )
    })
  }, [records, statusFilter, searchQuery])

  const selectedExam = exams.find((e) => e.id === examId) ?? null
  const alternativeExamWithRecords = exams.find(
    (e) => e.id !== examId && (examRecordCounts[e.id] ?? 0) > 0
  ) ?? null

  const totalCount = counts.all
  const eligiblePct = totalCount > 0 ? Math.round((counts.eligible / totalCount) * 100) : 0
  const borderlinePct = totalCount > 0 ? Math.round((counts.borderline / totalCount) * 100) : 0
  const ineligiblePct = totalCount > 0 ? Math.round((counts.ineligible / totalCount) * 100) : 0

  const filterTabs: { id: StatusFilter; label: string; count: number; dot?: string }[] = [
    { id: 'all', label: 'All', count: counts.all },
    { id: 'eligible', label: 'Eligible', count: counts.eligible, dot: 'bg-emerald-600 dark:bg-emerald-400' },
    { id: 'borderline', label: 'Borderline', count: counts.borderline, dot: 'bg-amber-500 dark:bg-amber-400' },
    { id: 'ineligible', label: 'Not eligible', count: counts.ineligible, dot: 'bg-rose-600 dark:bg-rose-400' },
    { id: 'unassessed', label: 'Unassessed', count: counts.unassessed, dot: 'bg-muted-foreground/50' },
  ]

  const hasActiveFilters = statusFilter !== 'all' || searchQuery.trim().length > 0

  const handleThresholdSwitch = async (nextThreshold: 50 | 75) => {
    if (!canOverride || nextThreshold === thresholdPct || updatingThreshold) return
    setUpdatingThreshold(true)
    try {
      const res = await apiFetch('/eligibility/settings', {
        method: 'PUT',
        body: JSON.stringify({ threshold_pct: nextThreshold }),
      })
      if (!res.ok) {
        const msg = await getApiErrorMessage(res, 'Could not update eligibility threshold.')
        throw new Error(msg)
      }
      setThresholdPct(nextThreshold)
      toast({
        title: `Eligibility threshold set to ${nextThreshold}%`,
        description: `Borderline band updated to ${nextThreshold - 5}–${nextThreshold - 0.1}%. Eligibility recalculated.`,
      })
      await bootstrapExams(true)
    } catch (err) {
      toast({
        title: 'Threshold update failed',
        description: err instanceof Error ? err.message : 'Please try again.',
        variant: 'destructive',
      })
    } finally {
      setUpdatingThreshold(false)
    }
  }

  const downloadEligibilityPdf = async (filter: 'eligible' | 'not_eligible') => {
    if (examId === null) return
    try {
      await openAuthenticatedFile(`/pdf/eligibility/${examId}?filter=${filter}`)
    } catch (err) {
      toast({
        title: 'PDF export failed',
        description: err instanceof Error ? err.message : 'Could not download eligibility PDF.',
        variant: 'destructive',
      })
    }
  }

  return (
    <MotionConfig reducedMotion="user">
      <div className="max-w-7xl mx-auto space-y-6 pb-10">

        {/* ── Page Header ──────────────────────────────────────────────────── */}
        <RevealItem delay={0}>
          <header className="flex flex-col gap-4 pb-5 border-b border-border lg:flex-row lg:items-end lg:justify-between">
            <div className="space-y-1.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-display text-2xl sm:text-[28px] font-semibold tracking-[-0.025em] text-foreground leading-tight">
                  MST Eligibility
                </h1>
                {!canOverride && (
                  <Badge variant="outline" className="gap-1.5 text-xs">
                    <Eye className="h-3.5 w-3.5" />
                    Read-only view
                  </Badge>
                )}
              </div>
              <p className="text-sm text-muted-foreground max-w-2xl leading-relaxed">
                Audit student attendance eligibility against the {thresholdPct}% threshold ({borderlineMin}–{thresholdPct - 0.1}% borderline){canOverride ? ' and manage HOD overrides.' : '.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {/* Persisted Threshold 50% / 75% Switch */}
              <div
                className="inline-flex items-center rounded-md border border-border bg-card p-0.5 h-9"
                role="group"
                aria-label="Attendance threshold percentage"
              >
                <span className="px-2 text-[11px] font-medium text-muted-foreground hidden sm:inline">
                  Min %
                </span>
                {([50, 75] as const).map((pctOption) => {
                  const active = thresholdPct === pctOption
                  return (
                    <button
                      key={pctOption}
                      type="button"
                      disabled={!canOverride || updatingThreshold}
                      onClick={() => handleThresholdSwitch(pctOption)}
                      className={cn(
                        'px-2.5 h-7 rounded text-xs font-mono font-medium transition-colors',
                        active
                          ? 'bg-primary text-primary-foreground shadow-sm'
                          : 'text-muted-foreground hover:text-foreground',
                        !canOverride && 'cursor-default opacity-80'
                      )}
                    >
                      {pctOption}%
                    </button>
                  )
                })}
              </div>

              {exams.length > 0 && (
                <Select
                  value={examId !== null ? String(examId) : ''}
                  onValueChange={(v) => {
                    if (v) handleExamChange(Number(v))
                  }}
                >
                  <SelectTrigger
                    className="min-w-[230px] sm:w-[270px] h-9 text-xs font-medium bg-card border-border"
                    aria-label="Select examination"
                  >
                    <SelectValue placeholder="Select examination">
                      {selectedExam ? (
                        <span className="flex items-center gap-2 truncate">
                          <span className="h-1.5 w-1.5 rounded-full bg-primary shrink-0" aria-hidden="true" />
                          <span className="truncate">{selectedExam.display_name || selectedExam.label}</span>
                        </span>
                      ) : (
                        'Select examination'
                      )}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent className="z-50 min-w-[270px] bg-popover border border-border shadow-md">
                    {exams.map((exam) => {
                      const count = examRecordCounts[exam.id]
                      return (
                        <SelectItem key={exam.id} value={String(exam.id)} className="text-xs py-2 cursor-pointer">
                          <div className="flex items-center justify-between gap-4 w-full">
                            <div className="min-w-0">
                              <span className="font-medium text-foreground">{exam.display_name || exam.label}</span>
                              {exam.exam_date && (
                                <span className="text-muted-foreground ml-1.5 font-mono text-[11px]">
                                  {exam.exam_date}
                                </span>
                              )}
                            </div>
                            {typeof count === 'number' && (
                              <span
                                className={cn(
                                  'font-mono tabular-nums text-[11px] shrink-0',
                                  count > 0 ? 'text-muted-foreground' : 'text-muted-foreground/60'
                                )}
                              >
                                {count > 0 ? count : 'empty'}
                              </span>
                            )}
                          </div>
                        </SelectItem>
                      )
                    })}
                  </SelectContent>
                </Select>
              )}

              <Button
                variant="outline"
                size="sm"
                className="h-9 gap-1.5 text-xs"
                disabled={examId === null}
                onClick={() => downloadEligibilityPdf('eligible')}
              >
                <FileDown className="h-3.5 w-3.5" />
                Eligible PDF
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-9 gap-1.5 text-xs"
                disabled={examId === null}
                onClick={() => downloadEligibilityPdf('not_eligible')}
              >
                <FileDown className="h-3.5 w-3.5" />
                Not Eligible PDF
              </Button>

              <Button
                variant="outline"
                size="sm"
                className="h-9 gap-1.5 transition-colors duration-200"
                disabled={isRefreshing || isLoading}
                onClick={() => {
                  if (examId !== null) fetchRecords(examId, { isManualRefresh: true })
                  else bootstrapExams(true)
                }}
              >
                <RefreshCw className={cn('h-3.5 w-3.5', isRefreshing && 'animate-spin')} />
                Refresh
              </Button>
            </div>
          </header>
        </RevealItem>

        {/* ── Summary KPI Row ──────────────────────────────────────────────── */}
        {isLoading ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" aria-busy="true" aria-label="Loading eligibility summary">
            {[0, 1, 2, 3].map((i) => (
              <Card key={i} className="border border-border bg-card ring-0">
                <CardContent className="p-5 space-y-3 animate-pulse">
                  <div className="flex items-center justify-between">
                    <div className="h-3.5 w-24 rounded bg-muted" />
                    <div className="h-4 w-4 rounded bg-muted" />
                  </div>
                  <div className="h-8 w-16 rounded bg-muted" />
                  <div className="h-1.5 w-full rounded-full bg-muted/70" />
                  <div className="h-3 w-28 rounded bg-muted/60" />
                </CardContent>
              </Card>
            ))}
          </div>
        ) : (
          <section aria-label="Eligibility summary" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <SummaryKpiCard
              label="Total students"
              value={counts.all}
              sub={
                counts.overrides > 0
                  ? `${counts.overrides} HOD override${counts.overrides !== 1 ? 's' : ''} active`
                  : selectedExam
                  ? `Evaluated for ${selectedExam.label}`
                  : 'No exam selected'
              }
              icon={Users}
              dotClass="bg-foreground/40"
              delay={0.04}
            />
            <SummaryKpiCard
              label="Eligible"
              value={counts.eligible}
              sub={totalCount > 0 ? `${eligiblePct}% meeting ${thresholdPct}% threshold` : 'No evaluated students'}
              icon={CheckCircle2}
              dotClass="bg-emerald-600 dark:bg-emerald-400"
              barPct={eligiblePct}
              barColorClass="bg-emerald-600 dark:bg-emerald-400"
              delay={0.08}
            />
            <SummaryKpiCard
              label="Borderline"
              value={counts.borderline}
              sub={totalCount > 0 ? `${borderlinePct}% in ${borderlineMin}–${thresholdPct - 0.1}% band` : 'Review band'}
              icon={Clock}
              dotClass="bg-amber-500 dark:bg-amber-400"
              barPct={borderlinePct}
              barColorClass="bg-amber-500 dark:bg-amber-400"
              delay={0.12}
            />
            <SummaryKpiCard
              label="Not eligible"
              value={counts.ineligible}
              sub={totalCount > 0 ? `${ineligiblePct}% below ${borderlineMin}% threshold` : 'Below threshold'}
              icon={BadgeAlert}
              dotClass="bg-rose-600 dark:bg-rose-400"
              barPct={ineligiblePct}
              barColorClass="bg-rose-600 dark:bg-rose-400"
              delay={0.16}
            />
          </section>
        )}

        {/* ── Load Error Banner ────────────────────────────────────────────── */}
        {loadError && (
          <RevealItem delay={0.04}>
            <Card className="border border-destructive/30 bg-card ring-0">
              <CardContent className="p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                <div className="flex items-start gap-3">
                  <AlertCircle className="h-4 w-4 text-destructive shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <p className="text-sm font-medium text-foreground">Unable to load eligibility data</p>
                    <p className="text-xs text-muted-foreground">{loadError}</p>
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  className="shrink-0 h-8 text-xs gap-1.5"
                  onClick={() => {
                    if (examId !== null) fetchRecords(examId, { isManualRefresh: true })
                    else window.location.reload()
                  }}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Retry
                </Button>
              </CardContent>
            </Card>
          </RevealItem>
        )}

        {/* ── Roster Card ──────────────────────────────────────────────────── */}
        <RevealItem delay={0.2}>
          <Card className="border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:shadow-none ring-0 overflow-hidden">
            <CardHeader className="p-5 pb-4 space-y-4 border-b border-border/60">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <CardTitle className="font-display text-base font-semibold text-foreground">
                    Eligibility roster
                    {selectedExam && (
                      <span className="text-muted-foreground font-normal"> · {selectedExam.label}</span>
                    )}
                  </CardTitle>
                  <CardDescription className="text-xs mt-0.5">
                    Showing{' '}
                    <span className="font-mono tabular-nums text-foreground font-medium">
                      {filteredRecords.length}
                    </span>{' '}
                    of{' '}
                    <span className="font-mono tabular-nums text-foreground font-medium">
                      {records.length}
                    </span>{' '}
                    student{records.length !== 1 ? 's' : ''}
                  </CardDescription>
                </div>

                <div className="relative w-full sm:w-72">
                  <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <Input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search name or roll number..."
                    aria-label="Search students by name or roll number"
                    className="h-8 pl-8 pr-8 text-xs bg-background/60"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Clear search"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors duration-150"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Status Filter Segmented Control */}
              <div
                role="tablist"
                aria-label="Filter students by eligibility status"
                className="flex flex-wrap items-center gap-1 rounded-lg bg-muted/60 p-1 w-fit max-w-full"
              >
                {filterTabs.map((tab) => {
                  const active = statusFilter === tab.id
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setStatusFilter(tab.id)}
                      className={cn(
                        'relative inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
                      )}
                    >
                      {active && (
                        <motion.span
                          layoutId={`${filterLayoutId}-active-tab`}
                          transition={{ duration: 0.2, ease: DASHBOARD_EASE }}
                          className="absolute inset-0 rounded-md bg-card border border-border/80 shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none"
                        />
                      )}
                      <span className="relative z-10 inline-flex items-center gap-1.5">
                        {tab.dot && (
                          <span className={cn('h-1.5 w-1.5 rounded-full shrink-0', tab.dot)} aria-hidden="true" />
                        )}
                        <span>{tab.label}</span>
                        <span className="font-mono tabular-nums text-[11px] text-muted-foreground">
                          {tab.count}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
            </CardHeader>

            <CardContent className="p-0">
              {isLoading ? (
                <div className="divide-y divide-border/50" aria-busy="true" aria-label="Loading eligibility roster">
                  {[0, 1, 2, 3, 4, 5].map((i) => (
                    <div key={i} className="flex items-center gap-4 px-5 py-3.5 animate-pulse">
                      <div className="h-3.5 w-24 rounded bg-muted shrink-0" />
                      <div className="h-3.5 w-40 rounded bg-muted flex-1 max-w-[200px]" />
                      <div className="h-2 w-24 rounded-full bg-muted/80 hidden sm:block" />
                      <div className="h-3.5 w-12 rounded bg-muted hidden md:block" />
                      <div className="h-5 w-20 rounded-md bg-muted" />
                      <div className="h-7 w-16 rounded-md bg-muted shrink-0" />
                    </div>
                  ))}
                </div>
              ) : exams.length === 0 ? (
                <div className="py-16 px-6 text-center flex flex-col items-center gap-3">
                  <div className="h-10 w-10 rounded-lg bg-muted flex items-center justify-center">
                    <Upload className="h-4 w-4 text-muted-foreground" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-foreground">No examinations configured yet</p>
                    <p className="text-xs text-muted-foreground max-w-sm leading-relaxed">
                      Upload an attendance workbook to create an examination and compute student eligibility.
                    </p>
                  </div>
                  {canImport && (
                    <Link
                      href="/attendance/upload"
                      className={cn(buttonVariants({ size: 'sm' }), 'mt-1 h-8 text-xs')}
                    >
                      Upload attendance
                    </Link>
                  )}
                </div>
              ) : records.length === 0 ? (
                <div className="py-16 px-6 text-center flex flex-col items-center gap-3">
                  <div className="h-10 w-10 rounded-lg bg-muted flex items-center justify-center">
                    <Users className="h-4 w-4 text-muted-foreground" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-foreground">
                      No eligibility records for {selectedExam?.label ?? 'this examination'}
                    </p>
                    <p className="text-xs text-muted-foreground max-w-md leading-relaxed">
                      {alternativeExamWithRecords
                        ? `This examination has not been computed yet. Switch to ${alternativeExamWithRecords.label} (${examRecordCounts[alternativeExamWithRecords.id]} records) or upload attendance data.`
                        : 'Upload an attendance workbook to calculate overall and per-subject eligibility for this examination.'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2 mt-1">
                    {alternativeExamWithRecords ? (
                      <>
                        <Button
                          size="sm"
                          className="h-8 text-xs"
                          onClick={() => handleExamChange(alternativeExamWithRecords.id)}
                        >
                          Switch to {alternativeExamWithRecords.label}
                        </Button>
                        {canImport && (
                          <Link
                            href="/attendance/upload"
                            className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'h-8 text-xs')}
                          >
                            Upload attendance
                          </Link>
                        )}
                      </>
                    ) : canImport ? (
                      <Link
                        href="/attendance/upload"
                        className={cn(buttonVariants({ size: 'sm' }), 'h-8 text-xs')}
                      >
                        Upload attendance
                      </Link>
                    ) : null}
                  </div>
                </div>
              ) : filteredRecords.length === 0 ? (
                <div className="py-14 px-6 text-center flex flex-col items-center gap-3">
                  <div className="h-10 w-10 rounded-lg bg-muted flex items-center justify-center">
                    <Search className="h-4 w-4 text-muted-foreground" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-foreground">No matching students</p>
                    <p className="text-xs text-muted-foreground max-w-sm">
                      {searchQuery.trim()
                        ? `No students match “${searchQuery.trim()}” in the selected status filter.`
                        : 'No students have this status for the selected examination.'}
                    </p>
                  </div>
                  {hasActiveFilters && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 text-xs mt-1"
                      onClick={() => {
                        setStatusFilter('all')
                        setSearchQuery('')
                      }}
                    >
                      Clear filters
                    </Button>
                  )}
                </div>
              ) : (
                <Table>
                  <TableHeader className="bg-muted/35">
                    <TableRow className="border-b border-border/70 hover:bg-transparent">
                      <TableHead className="px-5 py-2.5 h-9 text-xs font-medium text-muted-foreground">
                        Roll number
                      </TableHead>
                      <TableHead className="px-3 py-2.5 h-9 text-xs font-medium text-muted-foreground">
                        Student
                      </TableHead>
                      <TableHead className="px-3 py-2.5 h-9 text-xs font-medium text-muted-foreground">
                        Overall attendance
                      </TableHead>
                      <TableHead className="px-3 py-2.5 h-9 text-xs font-medium text-muted-foreground text-right">
                        Lowest subject
                      </TableHead>
                      <TableHead className="px-3 py-2.5 h-9 text-xs font-medium text-muted-foreground">
                        Status
                      </TableHead>
                      {canOverride && (
                        <TableHead className="px-5 py-2.5 h-9 text-xs font-medium text-muted-foreground text-right">
                          Action
                        </TableHead>
                      )}
                    </TableRow>
                  </TableHeader>
                  <TableBody className="divide-y divide-border/50">
                    {filteredRecords.map((record) => {
                      const overallNum = parsePct(record.overall_pct)
                      const lowestNum = parsePct(record.lowest_subject_pct)
                      const overallTone = getAttendanceTone(overallNum, thresholdPct)
                      const lowestTone = getAttendanceTone(lowestNum, thresholdPct)
                      const isLowestRisk = lowestNum !== null && lowestNum < thresholdPct
                      return (
                        <TableRow
                          key={record.id}
                          className={cn(
                            'border-b-0 transition-colors duration-150',
                            record.override
                              ? 'bg-primary/[0.035] hover:bg-primary/[0.06]'
                              : 'hover:bg-muted/30'
                          )}
                        >
                          <TableCell className="px-5 py-3 font-mono tabular-nums text-xs font-medium text-foreground">
                            {record.roll_number}
                          </TableCell>
                          <TableCell className="px-3 py-3 max-w-[260px]">
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-foreground truncate">{record.name}</p>
                              {record.override && record.override_reason && (
                                <p className="text-[11px] text-muted-foreground truncate mt-0.5">
                                  Override: {record.override_reason}
                                </p>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="px-3 py-3 min-w-[168px]">
                            <div className="flex items-center gap-3">
                              <div className="w-24 shrink-0">
                                <MeterBar pct={overallNum ?? 0} colorClass={overallTone.bar} />
                              </div>
                              <span
                                className={cn(
                                  'font-mono tabular-nums text-xs font-semibold w-12 text-right',
                                  overallTone.text
                                )}
                              >
                                {formatPct(record.overall_pct)}
                              </span>
                            </div>
                          </TableCell>
                          <TableCell className="px-3 py-3 text-right">
                            <span className="inline-flex items-center justify-end gap-1.5 font-mono tabular-nums text-xs">
                              {isLowestRisk && (
                                <span
                                  className={cn('h-1.5 w-1.5 rounded-full shrink-0', lowestTone.dot)}
                                  title={
                                    lowestNum < borderlineMin
                                      ? `Subject below ${borderlineMin}%`
                                      : `Subject in ${borderlineMin}–${thresholdPct - 0.1}% borderline band`
                                  }
                                />
                              )}
                              <span className={cn(isLowestRisk ? cn('font-medium', lowestTone.text) : 'text-muted-foreground')}>
                                {formatPct(record.lowest_subject_pct)}
                              </span>
                            </span>
                          </TableCell>
                          <TableCell className="px-3 py-3">
                            <div className="flex items-center gap-2">
                              <StatusBadge status={record.status} override={record.override} />
                              {record.override && (
                                <span className="text-[11px] text-muted-foreground hidden xl:inline">
                                  was {record.status}
                                </span>
                              )}
                            </div>
                          </TableCell>
                          {canOverride && (
                            <TableCell className="px-5 py-3 text-right">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleOverrideClick(record)}
                                className="h-7 px-2.5 text-xs font-medium transition-colors duration-150"
                              >
                                {record.override ? 'Edit override' : 'Override'}
                              </Button>
                            </TableCell>
                          )}
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </RevealItem>

        {/* ── Override Modal (Base UI Dialog + Motion AnimatePresence) ─────── */}
        <DialogPrimitive.Root open={overrideModalOpen} onOpenChange={setOverrideModalOpen}>
          <AnimatePresence>
            {overrideModalOpen && (
              <DialogPrimitive.Portal keepMounted>
                <DialogPrimitive.Backdrop
                  render={
                    <motion.div
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.18, ease: DASHBOARD_EASE }}
                      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px]"
                    />
                  }
                />
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none">
                  <DialogPrimitive.Popup
                    render={
                      <motion.div
                        initial={{ opacity: 0, scale: 0.97, y: 8 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.97, y: 6 }}
                        transition={{ duration: 0.2, ease: DASHBOARD_EASE }}
                        className="pointer-events-auto relative w-full max-w-md rounded-xl border border-border bg-popover text-popover-foreground shadow-xl outline-none overflow-hidden"
                      />
                    }
                  >
                    <div className="p-5 pb-4 border-b border-border/70 flex items-start justify-between gap-3">
                      <div className="space-y-1">
                        <DialogPrimitive.Title className="font-display text-base font-semibold text-foreground leading-snug">
                          {selectedRecord?.override ? 'Edit eligibility override' : 'Override eligibility'}
                        </DialogPrimitive.Title>
                        <DialogPrimitive.Description className="text-xs text-muted-foreground leading-relaxed">
                          Changes are recorded in the operations audit log.
                        </DialogPrimitive.Description>
                      </div>
                      <DialogPrimitive.Close
                        render={
                          <Button variant="ghost" size="icon-sm" className="-mt-1 -mr-1 text-muted-foreground" />
                        }
                      >
                        <X className="h-4 w-4" />
                        <span className="sr-only">Close</span>
                      </DialogPrimitive.Close>
                    </div>

                    {selectedRecord && (
                      <div className="p-5 space-y-4">
                        <div className="rounded-lg border border-border bg-muted/40 p-3.5 space-y-2.5">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-foreground truncate">{selectedRecord.name}</p>
                              <p className="text-xs font-mono tabular-nums text-muted-foreground mt-0.5">
                                {selectedRecord.roll_number}
                              </p>
                            </div>
                            <StatusBadge status={selectedRecord.status} override={selectedRecord.override} />
                          </div>
                          <div className="grid grid-cols-2 gap-3 pt-2 border-t border-border/60 text-xs">
                            <div>
                              <span className="text-muted-foreground block">Overall attendance</span>
                              <span
                                className={cn(
                                  'font-mono tabular-nums font-semibold mt-0.5 block',
                                  getAttendanceTone(selectedRecord.overall_pct, thresholdPct).text
                                )}
                              >
                                {formatPct(selectedRecord.overall_pct)}
                              </span>
                            </div>
                            <div>
                              <span className="text-muted-foreground block">Lowest subject</span>
                              <span
                                className={cn(
                                  'font-mono tabular-nums font-semibold mt-0.5 block',
                                  getAttendanceTone(selectedRecord.lowest_subject_pct, thresholdPct).text
                                )}
                              >
                                {formatPct(selectedRecord.lowest_subject_pct)}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <Label htmlFor="override-reason" className="text-xs font-medium text-foreground">
                            Reason for override
                          </Label>
                          <Input
                            id="override-reason"
                            value={overrideReason}
                            onChange={(e) => setOverrideReason(e.target.value)}
                            placeholder="e.g. Medical leave approved by HOD"
                            className="h-9 text-sm"
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && !isSubmitting && overrideReason.trim()) {
                                e.preventDefault()
                                submitOverride(true)
                              }
                            }}
                          />
                          <p className="text-[11px] text-muted-foreground flex items-center gap-1.5 pt-0.5">
                            <ShieldAlert className="h-3 w-3 shrink-0" />
                            Provide official justification for future verification.
                          </p>
                        </div>
                      </div>
                    )}

                    <div className="px-5 py-3.5 bg-muted/35 border-t border-border/70 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2">
                      <div>
                        {selectedRecord?.override && (
                          <Button
                            variant="destructive"
                            size="sm"
                            disabled={isSubmitting}
                            onClick={() => submitOverride(false)}
                            className="h-8 text-xs w-full sm:w-auto"
                          >
                            Remove override
                          </Button>
                        )}
                      </div>
                      <div className="flex items-center justify-end gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={isSubmitting}
                          onClick={() => setOverrideModalOpen(false)}
                          className="h-8 text-xs"
                        >
                          Cancel
                        </Button>
                        <Button
                          size="sm"
                          disabled={isSubmitting || !overrideReason.trim()}
                          onClick={() => submitOverride(true)}
                          className="h-8 text-xs"
                        >
                          {isSubmitting
                            ? 'Saving...'
                            : selectedRecord?.override
                            ? 'Update reason'
                            : 'Grant override'}
                        </Button>
                      </div>
                    </div>
                  </DialogPrimitive.Popup>
                </div>
              </DialogPrimitive.Portal>
            )}
          </AnimatePresence>
        </DialogPrimitive.Root>
      </div>
    </MotionConfig>
  )
}
