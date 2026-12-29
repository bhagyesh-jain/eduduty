"use client"

import { useCallback, useEffect, useState } from "react"
import Link from "next/link"
import { MotionConfig } from "motion/react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button, buttonVariants } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import {
  Users, CheckCircle2, Clock, CalendarDays, Upload, PenLine, Activity,
  ServerOff, Armchair, ArrowUpRight, AlertTriangle,
  ShieldCheck, ClipboardList, UserCheck, BadgeAlert,
  RefreshCw, Server, Shield, Calendar, BookOpen, Eye, Settings
} from "lucide-react"
import { apiFetch, getApiErrorMessage, getCachedJson } from "@/lib/api"
import { useAuth } from "@/lib/auth/context"
import { can, canAny } from "@/lib/permissions"
import { cn } from "@/lib/utils"
import {
  AnimatedNumber,
  DonutRing,
  MeterBar,
  RevealItem,
} from "@/components/dashboard/motion-primitives"

type ActivityItem = {
  kind: string
  title: string
  detail: string
  at: string | null
}

type ClassRow = {
  class: string
  students: number
  eligible: number
  borderline: number
  ineligible: number
}

type Stats = {
  exam_label: string
  eligibility_threshold_pct?: number
  borderline_min_pct?: number
  total_students: number
  eligible: number
  eligible_pct: number
  borderline: number
  borderline_pct?: number
  ineligible: number
  ineligible_pct?: number
  unassessed_count?: number
  unassessed_pct?: number
  overrides: number
  per_class: ClassRow[]
  timetable: { versions: number; periods: number; classes: string[] }
  active_duty: { total: number; assigned: number; unfilled: number; coverage_pct?: number }
  recent_activity: ActivityItem[]
}

type MstExam = {
  id: number
  label: string
  exam_date: string | null
  time_slot: string | null
  class_id: number | null
}

type FollowUpStats = {
  total_evaluated: number
  total_students: number
  missing_records: number
  by_final_status: Record<string, number>
  by_calculated_status: Record<string, number>
}

type DutyItem = {
  id: number
  room_id: number
  room_number: string
  faculty_id: number | null
  faculty_name: string | null
  status: string
  exam_label?: string
  exam_date?: string | null
  time_slot?: string | null
}

type TimetableSlot = {
  id: number
  faculty_id: number
  day_of_week: string
  period_start: string
  period_end: string
  subject_code: string | null
  subject_name: string | null
  room: string | null
  batch: string | null
}

function timeAgo(iso: string | null): string {
  if (!iso) return ""
  const secs = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000))
  if (secs < 60) return "just now"
  const mins = Math.floor(secs / 60)
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  return days === 1 ? "yesterday" : `${days}d ago`
}

function KpiCard({
  label,
  value,
  decimals = 0,
  suffix = "",
  sub,
  icon: Icon,
  dotClass,
  barPct,
  barColorClass,
  delay,
}: {
  label: string
  value: number
  decimals?: number
  suffix?: string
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
        <CardContent className="p-5 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className={cn("h-2 w-2 rounded-full shrink-0", dotClass)} aria-hidden="true" />
              <span className="text-[13px] font-medium text-muted-foreground truncate">{label}</span>
            </div>
            <Icon className="h-4 w-4 text-muted-foreground/75 shrink-0" />
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <AnimatedNumber
              value={value}
              decimals={decimals}
              suffix={suffix}
              className="text-3xl font-semibold tracking-tight text-foreground leading-none"
            />
          </div>
          {typeof barPct === "number" && barColorClass && (
            <MeterBar pct={barPct} colorClass={barColorClass} />
          )}
          <p className="text-xs text-muted-foreground leading-snug truncate">{sub}</p>
        </CardContent>
      </Card>
    </RevealItem>
  )
}

export default function Dashboard() {
  const { user, session, loading: authLoading, role, facultyId } = useAuth()
  const [stats, setStats] = useState<Stats | null>(() => getCachedJson<Stats>("/dashboard/stats"))
  const [error, setError] = useState(false)
  const [exams, setExams] = useState<MstExam[]>(() => getCachedJson<MstExam[]>("/mst/exams") ?? [])
  const [followUpStats, setFollowUpStats] = useState<FollowUpStats | null>(() => getCachedJson<FollowUpStats>("/follow-up/stats"))
  const [myDuties, setMyDuties] = useState<DutyItem[]>([])
  const [myTimetable, setMyTimetable] = useState<TimetableSlot[]>([])
  const [aiHealth, setAiHealth] = useState<{ ready: boolean; status?: string; active_provider?: string | null } | null>(
    () => getCachedJson<{ ready: boolean; status?: string; active_provider?: string | null }>("/ai/health")
  )
  const [sysHealth, setSysHealth] = useState<{ environment?: string; database_dialect?: string } | null>(
    () => getCachedJson<{ environment?: string; database_dialect?: string }>("/health")
  )
  const [loading, setLoading] = useState(() => !getCachedJson<Stats>("/dashboard/stats"))
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const loadStats = useCallback(async () => {
    if (authLoading || !session) {
      return
    }
    try {
      const r = await apiFetch("/dashboard/stats", { bypassCache: true })
      if (!r.ok) {
        const msg = await getApiErrorMessage(r, "Could not load dashboard statistics")
        throw new Error(msg)
      }
      const data: Stats = await r.json()
      setStats(data)
      setError(false)
      setErrorMessage(null)
    } catch (err) {
      setError(true)
      setErrorMessage(err instanceof Error ? err.message : "Error connecting to backend API")
    }
  }, [authLoading, session])

  useEffect(() => {
    if (authLoading || !session) {
      return
    }
    let isMounted = true

    async function loadDashboardData() {
      const cachedStats = getCachedJson<Stats>("/dashboard/stats")
      const cachedExams = getCachedJson<MstExam[]>("/mst/exams")
      const cachedFollowUp = getCachedJson<FollowUpStats>("/follow-up/stats")
      const cachedAi = getCachedJson<{ ready: boolean; status?: string; active_provider?: string | null }>("/ai/health")
      const cachedSys = getCachedJson<{ environment?: string; database_dialect?: string }>("/health")

      if (cachedStats) {
        setStats(cachedStats)
        setError(false)
        setLoading(false)
      } else {
        setLoading(true)
      }
      if (cachedExams) setExams(cachedExams)
      if (cachedFollowUp) setFollowUpStats(cachedFollowUp)
      if (cachedAi) setAiHealth(cachedAi)
      if (cachedSys) setSysHealth(cachedSys)

      if (role === "FACULTY" && facultyId != null && cachedExams) {
        const cachedDuties = cachedExams.flatMap((exam) => {
          const list = getCachedJson<DutyItem[]>(`/mst/duties/${exam.id}`) ?? []
          return list
            .filter((d) => d.faculty_id === facultyId)
            .map((d) => ({ ...d, exam_label: exam.label, exam_date: exam.exam_date, time_slot: exam.time_slot }))
        })
        if (cachedDuties.length > 0) setMyDuties(cachedDuties)

        const cachedClasses = getCachedJson<{ id: number }[]>("/classes")
        if (cachedClasses) {
          const cachedSlots = cachedClasses.flatMap((c) =>
            (getCachedJson<TimetableSlot[]>(`/timetable/class/${c.id}`) ?? []).filter((s) => s.faculty_id === facultyId)
          )
          if (cachedSlots.length > 0) setMyTimetable(cachedSlots)
        }
      }

      try {
        const isAdminOrCoord = role === "EXAM_COORDINATOR" || role === "SUPER_ADMIN" || role === "ADMIN"
        const isSuperAdmin = role === "SUPER_ADMIN"
        const revalidateOpts = { bypassCache: true }

        const [statsRes, examsRes, followUpData, aiHealthData, sysHealthData] = await Promise.all([
          apiFetch("/dashboard/stats", revalidateOpts),
          apiFetch("/mst/exams", revalidateOpts),
          isAdminOrCoord
            ? apiFetch("/follow-up/stats", revalidateOpts).then((r) => (r.ok ? r.json() : null)).catch(() => null)
            : Promise.resolve(null),
          isSuperAdmin
            ? apiFetch("/ai/health", revalidateOpts).then((r) => (r.ok ? r.json() : null)).catch(() => null)
            : Promise.resolve(null),
          isSuperAdmin
            ? apiFetch("/health", revalidateOpts).then((r) => (r.ok ? r.json() : null)).catch(() => null)
            : Promise.resolve(null),
        ])

        if (!statsRes.ok) {
          const msg = await getApiErrorMessage(statsRes, "Could not load dashboard statistics")
          throw new Error(msg)
        }
        const statsData: Stats = await statsRes.json()
        if (isMounted) {
          setStats(statsData)
          setError(false)
        }

        let examsData: MstExam[] = []
        if (examsRes.ok) {
          examsData = await examsRes.json()
          if (isMounted) setExams(examsData)
        }

        if (isMounted && followUpData) setFollowUpStats(followUpData)
        if (isMounted && aiHealthData) setAiHealth(aiHealthData)
        if (isMounted && sysHealthData) setSysHealth(sysHealthData)

        if (role === "FACULTY") {
          if (facultyId == null) {
            if (isMounted) {
              setMyDuties([])
              setMyTimetable([])
            }
          } else {
            const [dutiesPerExam, classesRes] = await Promise.all([
              Promise.all(
                examsData.map(async (exam) => {
                  try {
                    const dRes = await apiFetch(`/mst/duties/${exam.id}`, revalidateOpts)
                    if (!dRes.ok) return [] as DutyItem[]
                    const dutiesList: DutyItem[] = await dRes.json()
                    return dutiesList
                      .filter((d) => d.faculty_id === facultyId)
                      .map((d) => ({
                        ...d,
                        exam_label: exam.label,
                        exam_date: exam.exam_date,
                        time_slot: exam.time_slot,
                      }))
                  } catch {
                    return [] as DutyItem[]
                  }
                })
              ),
              apiFetch("/classes", revalidateOpts).catch(() => null),
            ])

            if (isMounted) setMyDuties(dutiesPerExam.flat())

            if (classesRes && classesRes.ok) {
              try {
                const classesList: { id: number }[] = await classesRes.json()
                const slotsPerClass = await Promise.all(
                  classesList.map(async (c) => {
                    try {
                      const ttRes = await apiFetch(`/timetable/class/${c.id}`, revalidateOpts)
                      if (!ttRes.ok) return [] as TimetableSlot[]
                      const ttData: TimetableSlot[] = await ttRes.json()
                      return ttData.filter((slot) => slot.faculty_id === facultyId)
                    } catch {
                      return [] as TimetableSlot[]
                    }
                  })
                )
                if (isMounted) setMyTimetable(slotsPerClass.flat())
              } catch {
                // Ignore timetable auxiliary error
              }
            }
          }
        }

        if (isMounted) setErrorMessage(null)
      } catch (err) {
        if (isMounted) {
          setError(true)
          setErrorMessage(err instanceof Error ? err.message : "Error connecting to backend API")
        }
      } finally {
        if (isMounted) setLoading(false)
      }
    }

    loadDashboardData()
    const interval = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return
      loadStats()
    }, 15000)

    return () => {
      isMounted = false
      clearInterval(interval)
    }
  }, [authLoading, session, role, facultyId, loadStats])

  const canImportAttendance = can(role, "attendance.import")
  const canMarkAttendance = can(role, "attendance.mark")
  const canManageDuties = canAny(role, ["duty.generate", "duty.assign"])
  const canReadEligibility = can(role, "eligibility.read")
  const canReadVt = can(role, "vt.read")
  const canAccessSettings = canAny(role, ["faculty.manage", "seating.manage", "exam.create", "system.manage"])

  const totalStudents = stats?.total_students ?? 0
  const eligibleShare =
    stats?.eligible_pct ??
    (totalStudents > 0 ? Math.round(((stats?.eligible ?? 0) / totalStudents) * 1000) / 10 : 0)
  const borderlineShare =
    stats?.borderline_pct ??
    (totalStudents > 0 ? Math.round(((stats?.borderline ?? 0) / totalStudents) * 1000) / 10 : 0)
  const ineligibleShare =
    stats?.ineligible_pct ??
    (totalStudents > 0 ? Math.round(((stats?.ineligible ?? 0) / totalStudents) * 1000) / 10 : 0)
  const assessedCount = (stats?.eligible ?? 0) + (stats?.borderline ?? 0) + (stats?.ineligible ?? 0)
  const unassessedCount = stats?.unassessed_count ?? Math.max(0, totalStudents - assessedCount)
  const unassessedShare =
    stats?.unassessed_pct ??
    (totalStudents > 0 ? Math.round((unassessedCount / totalStudents) * 1000) / 10 : 0)

  const dutyTotal = stats?.active_duty?.total ?? 0
  const dutyAssigned = stats?.active_duty?.assigned ?? 0
  const dutyUnfilled = stats?.active_duty?.unfilled ?? 0
  const dutyPct =
    stats?.active_duty?.coverage_pct ??
    (dutyTotal > 0 ? Math.round((dutyAssigned / dutyTotal) * 1000) / 10 : 0)

  const dutyRingColor =
    dutyPct === 100
      ? "stroke-emerald-600 dark:stroke-emerald-400"
      : dutyPct >= 50
      ? "stroke-primary"
      : "stroke-amber-500 dark:stroke-amber-400"

  const dutyBarColor =
    dutyPct === 100
      ? "bg-emerald-600 dark:bg-emerald-400"
      : dutyPct >= 50
      ? "bg-primary"
      : "bg-amber-500 dark:bg-amber-400"

  return (
    <MotionConfig reducedMotion="user">
      <div className="max-w-7xl mx-auto space-y-6 pb-10">

        {/* ── Workspace Header ─────────────────────────────────────────────── */}
        <RevealItem delay={0}>
          <header className="flex flex-col gap-5 pb-5 border-b border-border lg:flex-row lg:items-end lg:justify-between">
            <div className="space-y-2 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-display text-2xl sm:text-[28px] font-semibold tracking-[-0.025em] text-foreground leading-tight">
                  Examination Overview
                </h1>
                {role === "VIEWER" && (
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                    <Eye className="h-3.5 w-3.5" />
                    Read-only view
                  </span>
                )}
              </div>
              <p className="text-sm text-muted-foreground max-w-2xl leading-relaxed">
                Attendance eligibility, room seating readiness, invigilation coverage, and follow-up actions across enrolled classes.
              </p>
              {stats && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-1 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5 rounded-md bg-secondary px-2 py-0.5 font-medium text-secondary-foreground">
                    <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />
                    {stats.exam_label}
                  </span>
                  <span className="font-mono tabular-nums">
                    {stats.per_class.length} class{stats.per_class.length !== 1 ? "es" : ""}
                  </span>
                  <span className="text-border" aria-hidden="true">|</span>
                  <span className="font-mono tabular-nums">
                    {stats.total_students.toLocaleString("en-IN")} students
                  </span>
                  {role && (
                    <>
                      <span className="text-border" aria-hidden="true">|</span>
                      <Badge variant="outline" className="text-[11px] font-medium px-2 py-0 h-5">
                        {role.replace("_", " ")}
                      </Badge>
                    </>
                  )}
                  {user?.email && (
                    <>
                      <span className="text-border hidden sm:inline" aria-hidden="true">|</span>
                      <span className="hidden sm:inline truncate max-w-[240px]">{user.email}</span>
                    </>
                  )}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <Button size="sm" asChild className="transition-colors duration-200">
                <Link href="/attendance/tracker" className="inline-flex items-center gap-1.5">
                  <Armchair className="h-3.5 w-3.5 shrink-0" />
                  <span>Seating Plan</span>
                </Link>
              </Button>
              <Button size="sm" variant="outline" asChild className="transition-colors duration-200">
                <Link href="/duties" className="inline-flex items-center gap-1.5">
                  <Users className="h-3.5 w-3.5 shrink-0" />
                  <span>Duty Scheduler</span>
                </Link>
              </Button>
              {canImportAttendance && (
                <Button size="sm" variant="outline" asChild className="transition-colors duration-200">
                  <Link href="/attendance/upload" className="inline-flex items-center gap-1.5">
                    <Upload className="h-3.5 w-3.5 shrink-0" />
                    <span>Upload Data</span>
                  </Link>
                </Button>
              )}
            </div>
          </header>
        </RevealItem>

        {/* ── Error State ──────────────────────────────────────────────────── */}
        {(error || errorMessage) && !stats && (
          <RevealItem delay={0.04}>
            <Card className="border border-destructive/30 bg-card ring-0">
              <CardContent className="p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                <div className="flex items-start gap-3.5">
                  <div className="h-9 w-9 rounded-lg bg-destructive/10 text-destructive flex items-center justify-center shrink-0">
                    <ServerOff className="h-4 w-4" />
                  </div>
                  <div className="space-y-1">
                    <p className="font-medium text-sm text-foreground">Dashboard statistics could not be loaded</p>
                    <p className="text-xs text-muted-foreground max-w-xl leading-relaxed">
                      {errorMessage || "The backend API did not respond. Check that the server is running and retry."}
                    </p>
                  </div>
                </div>
                <Button size="sm" variant="outline" onClick={loadStats} className="shrink-0 gap-1.5 transition-colors duration-200">
                  <RefreshCw className="h-3.5 w-3.5" />
                  Retry connection
                </Button>
              </CardContent>
            </Card>
          </RevealItem>
        )}

        {/* ── Loading Skeleton ─────────────────────────────────────────────── */}
        {loading && !stats && !error && !errorMessage && (
          <div className="space-y-6" aria-busy="true" aria-label="Loading dashboard">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <Card key={i} className="border border-border bg-card ring-0">
                  <CardContent className="p-5 space-y-3 animate-pulse">
                    <div className="flex items-center justify-between">
                      <div className="h-3.5 w-24 rounded bg-muted" />
                      <div className="h-4 w-4 rounded bg-muted" />
                    </div>
                    <div className="h-8 w-20 rounded bg-muted" />
                    <div className="h-1.5 w-full rounded-full bg-muted/70" />
                    <div className="h-3 w-32 rounded bg-muted/60" />
                  </CardContent>
                </Card>
              ))}
            </div>
            <div className="grid gap-4 lg:grid-cols-12">
              <Card className="lg:col-span-5 border border-border bg-card ring-0">
                <CardContent className="p-5 h-44 animate-pulse flex items-center gap-6">
                  <div className="h-28 w-28 rounded-full bg-muted shrink-0" />
                  <div className="flex-1 space-y-3">
                    <div className="h-3 w-3/4 rounded bg-muted" />
                    <div className="h-3 w-2/3 rounded bg-muted" />
                    <div className="h-3 w-1/2 rounded bg-muted" />
                  </div>
                </CardContent>
              </Card>
              <Card className="lg:col-span-4 border border-border bg-card ring-0">
                <CardContent className="p-5 h-44 animate-pulse space-y-4">
                  <div className="h-3.5 w-32 rounded bg-muted" />
                  <div className="h-8 w-24 rounded bg-muted" />
                  <div className="h-2 w-full rounded-full bg-muted" />
                </CardContent>
              </Card>
              <Card className="lg:col-span-3 border border-border bg-card ring-0">
                <CardContent className="p-5 h-44 animate-pulse space-y-3">
                  <div className="h-3.5 w-24 rounded bg-muted" />
                  <div className="h-8 w-16 rounded bg-muted" />
                  <div className="h-3 w-full rounded bg-muted/60" />
                  <div className="h-3 w-2/3 rounded bg-muted/60" />
                </CardContent>
              </Card>
            </div>
          </div>
        )}

        {/* ── Live Dashboard Content ───────────────────────────────────────── */}
        {stats && (
          <>
            {/* Transient revalidation error when stale stats are still visible */}
            {(error || errorMessage) && (
              <RevealItem delay={0.02}>
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-900 dark:text-amber-300">
                  <span className="flex items-center gap-2">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>Showing last loaded data. Refresh failed: {errorMessage || "Backend unreachable"}.</span>
                  </span>
                  <button
                    type="button"
                    onClick={loadStats}
                    className="font-medium underline underline-offset-2 hover:opacity-80 transition-opacity duration-150"
                  >
                    Retry
                  </button>
                </div>
              </RevealItem>
            )}

            {/* ── Hero KPI Row (Single focused row) ──────────────────────────── */}
            <section aria-label="Key examination metrics" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <KpiCard
                label="Total students"
                value={stats.total_students}
                sub={`${stats.per_class.filter((c) => c.students > 0).length} classes with students · ${stats.per_class.length} total`}
                icon={Users}
                dotClass="bg-foreground/40"
                delay={0.04}
              />
              <KpiCard
                label="Eligible for exam"
                value={stats.eligible}
                sub={`${stats.eligible_pct}% rate · ${stats.overrides} override${stats.overrides !== 1 ? "s" : ""}`}
                icon={CheckCircle2}
                dotClass="bg-emerald-600 dark:bg-emerald-400"
                barPct={stats.eligible_pct}
                barColorClass="bg-emerald-600 dark:bg-emerald-400"
                delay={0.08}
              />
              <KpiCard
                label="Borderline attendance"
                value={stats.borderline}
                sub={`${stats.borderline_min_pct ?? Math.max(0, (stats.eligibility_threshold_pct ?? 50) - 5)}–${(stats.eligibility_threshold_pct ?? 50) - 0.1}% band requiring review`}
                icon={Clock}
                dotClass="bg-amber-500 dark:bg-amber-400"
                barPct={borderlineShare}
                barColorClass="bg-amber-500 dark:bg-amber-400"
                delay={0.12}
              />
              <KpiCard
                label="Not eligible"
                value={stats.ineligible}
                sub={`Below ${stats.borderline_min_pct ?? Math.max(0, (stats.eligibility_threshold_pct ?? 50) - 5)}% attendance (threshold ${stats.eligibility_threshold_pct ?? 50}%)`}
                icon={BadgeAlert}
                dotClass="bg-rose-600 dark:bg-rose-400"
                barPct={ineligibleShare}
                barColorClass="bg-rose-600 dark:bg-rose-400"
                delay={0.16}
              />
            </section>

            {/* ── Role-Specific Operational Context ──────────────────────────── */}
            {role === "SUPER_ADMIN" && (
              <RevealItem delay={0.18}>
                <section aria-label="System administration status" className="grid gap-4 sm:grid-cols-3">
                  <Card className="border border-border bg-card ring-0 transition-colors duration-200 hover:border-foreground/20">
                    <CardContent className="p-4 flex items-center gap-3.5">
                      <div className="h-9 w-9 rounded-lg bg-muted flex items-center justify-center shrink-0">
                        <Server className="h-4 w-4 text-foreground/80" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs text-muted-foreground">AI and system services</p>
                        <p className="text-sm font-medium text-foreground flex items-center gap-1.5 mt-0.5">
                          <span
                            className={cn(
                              "h-1.5 w-1.5 rounded-full shrink-0",
                              aiHealth?.ready
                                ? "bg-emerald-600 dark:bg-emerald-400"
                                : aiHealth
                                ? "bg-amber-500 dark:bg-amber-400"
                                : "bg-muted-foreground/50"
                            )}
                            aria-hidden="true"
                          />
                          {aiHealth?.ready ? "Operational" : aiHealth ? "AI unconfigured" : "Checking"}
                        </p>
                        <p className="text-[11px] text-muted-foreground truncate mt-0.5">
                          {aiHealth?.active_provider ? (
                            <>Provider: <span className="font-mono">{aiHealth.active_provider}</span></>
                          ) : (
                            "No AI provider active"
                          )}
                        </p>
                      </div>
                    </CardContent>
                  </Card>

                  <Card className="border border-border bg-card ring-0 transition-colors duration-200 hover:border-foreground/20">
                    <CardContent className="p-4 flex items-center gap-3.5">
                      <div className="h-9 w-9 rounded-lg bg-muted flex items-center justify-center shrink-0">
                        <UserCheck className="h-4 w-4 text-foreground/80" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs text-muted-foreground">Security and RBAC</p>
                        <p className="text-sm font-medium text-foreground flex items-center gap-1.5 mt-0.5">
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-600 dark:bg-emerald-400 shrink-0" aria-hidden="true" />
                          Server-enforced
                        </p>
                        <p className="text-[11px] text-muted-foreground mt-0.5">
                          <span className="font-mono">6</span> roles mapped
                        </p>
                      </div>
                    </CardContent>
                  </Card>

                  <Card className="border border-border bg-card ring-0 transition-colors duration-200 hover:border-foreground/20">
                    <CardContent className="p-4 flex items-center gap-3.5">
                      <div className="h-9 w-9 rounded-lg bg-muted flex items-center justify-center shrink-0">
                        <Shield className="h-4 w-4 text-foreground/80" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs text-muted-foreground">Data environment</p>
                        <p className="text-sm font-medium text-foreground mt-0.5 truncate">
                          {sysHealth?.database_dialect === "postgresql"
                            ? "PostgreSQL connected"
                            : sysHealth?.database_dialect === "sqlite"
                            ? "SQLite connected"
                            : "Backend connected"}
                        </p>
                        <p className="text-[11px] text-muted-foreground mt-0.5">
                          Mode: <span className="font-mono">{sysHealth?.environment || "unknown"}</span>
                        </p>
                      </div>
                    </CardContent>
                  </Card>
                </section>
              </RevealItem>
            )}

            {role === "EXAM_COORDINATOR" && followUpStats && (
              <RevealItem delay={0.18}>
                <section aria-label="Coordinator action items" className="grid gap-4 sm:grid-cols-2">
                  <Card className="border border-border bg-card ring-0 transition-colors duration-200 hover:border-foreground/20">
                    <CardContent className="p-4 flex items-start justify-between gap-4">
                      <div className="flex items-start gap-3">
                        <div className="h-8 w-8 rounded-lg bg-amber-500/12 text-amber-800 dark:text-amber-400 flex items-center justify-center shrink-0 mt-0.5">
                          <AlertTriangle className="h-4 w-4" />
                        </div>
                        <div className="space-y-0.5">
                          <p className="text-sm font-medium text-foreground">Follow-up and VT actions</p>
                          <p className="text-xs text-muted-foreground leading-relaxed">
                            <span className="font-mono tabular-nums font-medium text-foreground">
                              {followUpStats.by_final_status?.compulsory || 0}
                            </span>{" "}
                            student{(followUpStats.by_final_status?.compulsory || 0) !== 1 ? "s" : ""} missed both MST examinations and need institutional follow-up.
                          </p>
                        </div>
                      </div>
                      <Link
                        href="/follow-up"
                        className={cn(buttonVariants({ variant: "outline", size: "sm" }), "shrink-0 h-8 text-xs")}
                      >
                        Review list
                      </Link>
                    </CardContent>
                  </Card>

                  <Card className="border border-border bg-card ring-0 transition-colors duration-200 hover:border-foreground/20">
                    <CardContent className="p-4 flex items-start justify-between gap-4">
                      <div className="flex items-start gap-3">
                        <div className="h-8 w-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0 mt-0.5">
                          <Users className="h-4 w-4" />
                        </div>
                        <div className="space-y-0.5">
                          <p className="text-sm font-medium text-foreground">Invigilation duty readiness</p>
                          <p className="text-xs text-muted-foreground leading-relaxed">
                            <span className="font-mono tabular-nums font-medium text-foreground">{exams.length}</span>{" "}
                            active exam{exams.length !== 1 ? "s" : ""} configured with automatic teaching-timetable conflict checks.
                          </p>
                        </div>
                      </div>
                      <Link
                        href="/duties"
                        className={cn(buttonVariants({ variant: "outline", size: "sm" }), "shrink-0 h-8 text-xs")}
                      >
                        Open scheduler
                      </Link>
                    </CardContent>
                  </Card>
                </section>
              </RevealItem>
            )}

            {role === "FACULTY" && (
              <RevealItem delay={0.18}>
                <section aria-label="Faculty schedule" className="grid gap-4 md:grid-cols-2">
                  <Card className="border border-border bg-card ring-0">
                    <CardHeader className="p-5 pb-3 border-b border-border/60">
                      <div className="flex items-center justify-between gap-2">
                        <CardTitle className="font-display text-sm font-semibold flex items-center gap-2 text-foreground">
                          <Calendar className="h-4 w-4 text-primary" />
                          My assigned invigilation duties
                        </CardTitle>
                        <span className="text-xs font-mono tabular-nums bg-muted text-muted-foreground px-2 py-0.5 rounded-md">
                          {myDuties.length}
                        </span>
                      </div>
                      <CardDescription className="text-xs mt-1">
                        Upcoming examination rooms assigned to your profile.
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="p-5">
                      {facultyId == null ? (
                        <div className="flex flex-col items-center justify-center text-center py-6 px-4 rounded-lg border border-dashed border-border gap-2">
                          <p className="text-xs font-medium text-foreground">Faculty profile not linked</p>
                          <p className="text-xs text-muted-foreground max-w-xs">
                            Ask an administrator to link your account to a faculty record so your duties appear here.
                          </p>
                        </div>
                      ) : myDuties.length === 0 ? (
                        <div className="flex flex-col items-center justify-center text-center py-6 px-4 rounded-lg border border-dashed border-border gap-2.5">
                          <p className="text-xs font-medium text-foreground">No duties assigned yet</p>
                          <p className="text-xs text-muted-foreground max-w-xs">
                            Your upcoming rooms will appear here once the coordinator publishes the duty roster.
                          </p>
                          <Link
                            href="/duties"
                            className={cn(buttonVariants({ variant: "outline", size: "sm" }), "h-7 text-xs mt-0.5")}
                          >
                            View duty roster
                          </Link>
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {myDuties.map((duty) => (
                            <div
                              key={duty.id}
                              className="flex items-center justify-between gap-3 p-3 rounded-lg border border-border/80 bg-background/50 hover:bg-muted/40 transition-colors duration-150"
                            >
                              <div className="min-w-0 space-y-0.5">
                                <p className="font-medium text-sm text-foreground truncate">
                                  {duty.exam_label || "MST Exam"} <span className="text-muted-foreground font-normal">in</span>{" "}
                                  <span className="font-mono">Room {duty.room_number}</span>
                                </p>
                                <p className="text-xs text-muted-foreground font-mono tabular-nums">
                                  {duty.exam_date || "Date pending"}
                                  {duty.time_slot ? ` ${duty.time_slot}` : ""}
                                </p>
                              </div>
                              <span className="inline-flex items-center rounded-md bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 px-2 py-0.5 text-xs font-medium shrink-0">
                                {duty.status}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </CardContent>
                  </Card>

                  <Card className="border border-border bg-card ring-0">
                    <CardHeader className="p-5 pb-3 border-b border-border/60">
                      <div className="flex items-center justify-between gap-2">
                        <CardTitle className="font-display text-sm font-semibold flex items-center gap-2 text-foreground">
                          <BookOpen className="h-4 w-4 text-primary" />
                          My teaching commitments
                        </CardTitle>
                        <Link
                          href="/timetable"
                          className="text-xs font-medium text-primary hover:underline inline-flex items-center gap-1"
                        >
                          Full timetable
                          <ArrowUpRight className="h-3 w-3" />
                        </Link>
                      </div>
                      <CardDescription className="text-xs mt-1">
                        Active periods checked automatically to prevent duty clashes.
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="p-5">
                      {myTimetable.length === 0 ? (
                        <div className="flex flex-col items-center justify-center text-center py-6 px-4 rounded-lg border border-dashed border-border gap-2.5">
                          <p className="text-xs font-medium text-foreground">No teaching slots indexed</p>
                          <p className="text-xs text-muted-foreground max-w-xs">
                            No periods match your profile in the active timetable version.
                          </p>
                          <Link
                            href="/timetable"
                            className={cn(buttonVariants({ variant: "outline", size: "sm" }), "h-7 text-xs mt-0.5")}
                          >
                            Open timetable
                          </Link>
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {myTimetable.slice(0, 4).map((slot) => (
                            <div
                              key={slot.id}
                              className="flex items-center justify-between gap-3 p-3 rounded-lg border border-border/80 bg-background/50 hover:bg-muted/40 transition-colors duration-150"
                            >
                              <div className="min-w-0 space-y-0.5">
                                <p className="font-medium text-xs text-foreground truncate">
                                  {slot.subject_code && (
                                    <span className="font-mono text-muted-foreground mr-1.5">{slot.subject_code}</span>
                                  )}
                                  {slot.subject_name || "Lecture"}
                                </p>
                                <p className="text-[11px] text-muted-foreground font-mono tabular-nums">
                                  {slot.day_of_week} {slot.period_start}–{slot.period_end}
                                  {slot.room ? ` · Rm ${slot.room}` : ""}
                                </p>
                              </div>
                              <span className="text-[11px] bg-muted text-muted-foreground px-2 py-0.5 rounded-md font-medium shrink-0">
                                Teaching
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </CardContent>
                  </Card>
                </section>
              </RevealItem>
            )}

            {/* ── Operational Visuals Row (12-col: 5 + 4 + 3) ────────────────── */}
            <section aria-label="Eligibility and duty coverage" className="grid gap-4 lg:grid-cols-12">
              {/* Eligibility Distribution Donut */}
              <RevealItem delay={0.2} className="lg:col-span-5">
                <Card className="h-full border border-border bg-card ring-0 transition-colors duration-200 hover:border-foreground/20">
                  <CardHeader className="p-5 pb-3 flex flex-row items-start justify-between gap-2 space-y-0">
                    <div>
                      <CardTitle className="font-display text-sm font-semibold text-foreground">
                        Eligibility distribution
                      </CardTitle>
                      <CardDescription className="text-xs mt-0.5">
                        Status share across {stats.exam_label}
                      </CardDescription>
                    </div>
                    <Button variant="ghost" size="sm" asChild className="h-7 px-2 text-xs gap-1 shrink-0">
                      <Link href="/eligibility">
                        Details <ArrowUpRight className="h-3 w-3" />
                      </Link>
                    </Button>
                  </CardHeader>
                  <CardContent className="p-5 pt-2">
                    {totalStudents === 0 ? (
                      <div className="flex flex-col items-center justify-center text-center py-6 px-3 rounded-lg border border-dashed border-border gap-2">
                        <p className="text-xs font-medium text-foreground">No attendance data yet</p>
                        <p className="text-xs text-muted-foreground max-w-xs">
                          Upload an attendance workbook to calculate eligibility rates.
                        </p>
                        {canImportAttendance && (
                          <Link
                            href="/attendance/upload"
                            className={cn(buttonVariants({ variant: "outline", size: "sm" }), "h-7 text-xs mt-1")}
                          >
                            Upload attendance
                          </Link>
                        )}
                      </div>
                    ) : (
                      <div className="flex flex-col sm:flex-row items-center gap-6">
                        <DonutRing
                          size={132}
                          strokeWidth={13}
                          centerValue={<AnimatedNumber value={eligibleShare} decimals={1} suffix="%" className="text-xl" />}
                          centerLabel="eligible"
                          segments={[
                            { label: "Eligible", value: stats.eligible, colorClass: "stroke-emerald-600 dark:stroke-emerald-400" },
                            { label: "Borderline", value: stats.borderline, colorClass: "stroke-amber-500 dark:stroke-amber-400" },
                            { label: "Not eligible", value: stats.ineligible, colorClass: "stroke-rose-600 dark:stroke-rose-400" },
                            { label: "Pending", value: unassessedCount, colorClass: "stroke-muted-foreground/30" },
                          ]}
                        />
                        <div className="flex-1 w-full space-y-2.5">
                          {[
                            {
                              label: "Eligible",
                              count: stats.eligible,
                              pct: eligibleShare,
                              dot: "bg-emerald-600 dark:bg-emerald-400",
                              text: "text-emerald-700 dark:text-emerald-400",
                            },
                            {
                              label: "Borderline",
                              count: stats.borderline,
                              pct: borderlineShare,
                              dot: "bg-amber-500 dark:bg-amber-400",
                              text: "text-amber-800 dark:text-amber-400",
                            },
                            {
                              label: "Not eligible",
                              count: stats.ineligible,
                              pct: ineligibleShare,
                              dot: "bg-rose-600 dark:bg-rose-400",
                              text: "text-rose-700 dark:text-rose-400",
                            },
                            ...(unassessedCount > 0
                              ? [
                                  {
                                    label: "Unassessed",
                                    count: unassessedCount,
                                    pct: unassessedShare,
                                    dot: "bg-muted-foreground/40",
                                    text: "text-muted-foreground",
                                  },
                                ]
                              : []),
                          ].map((item) => (
                            <div key={item.label} className="flex items-center justify-between gap-2 text-xs">
                              <span className="flex items-center gap-2 text-foreground/90">
                                <span className={cn("h-2 w-2 rounded-full shrink-0", item.dot)} aria-hidden="true" />
                                {item.label}
                              </span>
                              <span className="flex items-center gap-3 font-mono tabular-nums">
                                <span className={cn("font-semibold", item.text)}>
                                  {item.count.toLocaleString("en-IN")}
                                </span>
                                <span className="text-muted-foreground w-10 text-right">{item.pct}%</span>
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </RevealItem>

              {/* Active Duty Coverage Ring */}
              <RevealItem delay={0.24} className="lg:col-span-4">
                <Card className="h-full border border-border bg-card ring-0 transition-colors duration-200 hover:border-foreground/20">
                  <CardHeader className="p-5 pb-3 flex flex-row items-start justify-between gap-2 space-y-0">
                    <div>
                      <CardTitle className="font-display text-sm font-semibold text-foreground">
                        Active duty coverage
                      </CardTitle>
                      <CardDescription className="text-xs mt-0.5">
                        {stats.exam_label} invigilation slots
                      </CardDescription>
                    </div>
                    <Button variant="ghost" size="sm" asChild className="h-7 px-2 text-xs gap-1 shrink-0">
                      <Link href="/duties">
                        {canManageDuties ? "Manage" : "View"} <ArrowUpRight className="h-3 w-3" />
                      </Link>
                    </Button>
                  </CardHeader>
                  <CardContent className="p-5 pt-2">
                    {dutyTotal === 0 ? (
                      <div className="flex flex-col items-center justify-center text-center py-6 px-3 rounded-lg border border-dashed border-border gap-2">
                        <p className="text-xs font-medium text-foreground">No duty slots scheduled</p>
                        <p className="text-xs text-muted-foreground max-w-xs">
                          {canManageDuties
                            ? "Generate room duties against the active exam schedule."
                            : "Invigilation duty slots have not been published yet."}
                        </p>
                        <Link
                          href="/duties"
                          className={cn(buttonVariants({ variant: "outline", size: "sm" }), "h-7 text-xs mt-1")}
                        >
                          {canManageDuties ? "Open Duty Scheduler" : "View Duty Roster"}
                        </Link>
                      </div>
                    ) : (
                      <div className="flex flex-col gap-4">
                        <div className="flex items-center gap-4">
                          <DonutRing
                            size={96}
                            strokeWidth={10}
                            centerValue={
                              <AnimatedNumber
                                value={dutyPct}
                                decimals={Number.isInteger(dutyPct) ? 0 : 1}
                                suffix="%"
                                className="text-lg"
                              />
                            }
                            centerLabel="filled"
                            segments={[
                              { label: "Assigned", value: dutyAssigned, colorClass: dutyRingColor },
                            ]}
                          />
                          <div className="space-y-2 min-w-0 flex-1">
                            <div>
                              <div className="font-mono tabular-nums text-2xl font-semibold text-foreground leading-none">
                                <AnimatedNumber value={dutyAssigned} />
                                <span className="text-base font-normal text-muted-foreground">/{dutyTotal}</span>
                              </div>
                              <p className="text-xs text-muted-foreground mt-1">slots assigned</p>
                            </div>
                            <span
                              className={cn(
                                "inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-medium border",
                                dutyUnfilled === 0
                                  ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20"
                                  : "bg-amber-500/10 text-amber-800 dark:text-amber-400 border-amber-500/25"
                              )}
                            >
                              {dutyUnfilled === 0 ? "Fully covered" : `${dutyUnfilled} unfilled`}
                            </span>
                          </div>
                        </div>
                        <MeterBar pct={dutyPct} colorClass={dutyBarColor} />
                      </div>
                    )}
                  </CardContent>
                </Card>
              </RevealItem>

              {/* Timetable & Quick Actions */}
              <RevealItem delay={0.28} className="lg:col-span-3">
                <Card className="h-full border border-border bg-card ring-0 transition-colors duration-200 hover:border-foreground/20 flex flex-col">
                  <CardHeader className="p-5 pb-3 flex flex-row items-start justify-between gap-2 space-y-0">
                    <div>
                      <CardTitle className="font-display text-sm font-semibold text-foreground flex items-center gap-1.5">
                        <CalendarDays className="h-3.5 w-3.5 text-primary" />
                        Timetable
                      </CardTitle>
                      <CardDescription className="text-xs mt-0.5">Indexed schedule periods</CardDescription>
                    </div>
                    <Link
                      href="/timetable"
                      className="text-xs font-medium text-muted-foreground hover:text-foreground transition-colors duration-150 inline-flex items-center gap-0.5"
                    >
                      View <ArrowUpRight className="h-3 w-3" />
                    </Link>
                  </CardHeader>
                  <CardContent className="p-5 pt-0 flex-1 flex flex-col justify-between gap-4">
                    <div>
                      <AnimatedNumber
                        value={stats.timetable.periods}
                        className="text-2xl font-semibold text-foreground leading-none"
                      />
                      <p className="text-xs text-muted-foreground mt-1.5 leading-snug">
                        {stats.timetable.classes.length > 0
                          ? `${stats.timetable.classes.slice(0, 3).join(", ")}${stats.timetable.classes.length > 3 ? ` +${stats.timetable.classes.length - 3} more` : ""}`
                          : "No timetable uploaded yet"}
                      </p>
                    </div>

                    <div className="border-t border-border/70 pt-3 space-y-1">
                      {[
                        ...(canReadEligibility ? [{ href: "/eligibility", label: "Eligibility audit", icon: CheckCircle2 }] : []),
                        ...(canReadVt ? [{ href: "/follow-up", label: "VT follow-up", icon: ClipboardList }] : []),
                        ...(canMarkAttendance ? [{ href: "/mst-rollcall", label: "MST roll call", icon: ShieldCheck }] : []),
                        ...(canAccessSettings ? [{ href: "/settings", label: "Portal settings", icon: Settings }] : []),
                      ].map(({ href, label, icon: Icon }) => (
                        <Link
                          key={href}
                          href={href}
                          className="group flex items-center justify-between gap-2 px-2 py-1.5 -mx-2 rounded-md text-xs font-medium text-foreground/85 hover:bg-muted hover:text-foreground transition-colors duration-150"
                        >
                          <span className="flex items-center gap-2">
                            <Icon className="h-3.5 w-3.5 text-muted-foreground group-hover:text-primary transition-colors duration-150" />
                            {label}
                          </span>
                          <ArrowUpRight className="h-3 w-3 text-muted-foreground/60 group-hover:text-foreground transition-colors duration-150" />
                        </Link>
                      ))}
                    </div>
                  </CardContent>
                </Card>
              </RevealItem>
            </section>

            {/* ── Detail Row: Class Breakdown + Recent Activity ──────────────── */}
            <section aria-label="Class breakdown and activity" className="grid gap-4 lg:grid-cols-12">
              <RevealItem delay={0.3} className="lg:col-span-7">
                <Card className="h-full border border-border bg-card ring-0 overflow-hidden">
                  <CardHeader className="p-5 pb-3.5 flex flex-row items-center justify-between gap-2 space-y-0 border-b border-border/60">
                    <div>
                      <CardTitle className="font-display text-sm font-semibold text-foreground">
                        Class eligibility breakdown
                      </CardTitle>
                      <CardDescription className="text-xs mt-0.5">
                        Attendance standing by class for {stats.exam_label}
                      </CardDescription>
                    </div>
                    <Button variant="ghost" size="sm" asChild className="h-7 px-2 text-xs gap-1 shrink-0">
                      <Link href="/eligibility">
                        View all <ArrowUpRight className="h-3 w-3" />
                      </Link>
                    </Button>
                  </CardHeader>
                  <CardContent className="p-0">
                    {stats.per_class.length === 0 ? (
                      <div className="py-12 px-5 text-center flex flex-col items-center gap-2.5">
                        <div className="h-10 w-10 rounded-lg bg-muted flex items-center justify-center">
                          <Upload className="h-4 w-4 text-muted-foreground" />
                        </div>
                        <p className="text-sm font-medium text-foreground">No class records available</p>
                        <p className="text-xs text-muted-foreground max-w-sm">
                          Upload an attendance workbook to populate class-by-class eligibility metrics.
                        </p>
                        {canImportAttendance && (
                          <Button size="sm" variant="outline" asChild className="h-8 text-xs mt-1">
                            <Link href="/attendance/upload">Upload attendance</Link>
                          </Button>
                        )}
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs">
                          <thead className="bg-muted/40 border-b border-border/60">
                            <tr className="text-muted-foreground text-left">
                              <th className="py-2.5 px-5 font-medium">Class</th>
                              <th className="py-2.5 px-3 font-medium text-right">Students</th>
                              <th className="py-2.5 px-3 font-medium text-right">Eligible</th>
                              <th className="py-2.5 px-3 font-medium text-right">Borderline</th>
                              <th className="py-2.5 px-3 font-medium text-right">Ineligible</th>
                              <th className="py-2.5 px-5 font-medium text-right">Distribution</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-border/50">
                            {stats.per_class.map((row) => {
                              const ePct = row.students > 0 ? (row.eligible / row.students) * 100 : 0
                              const bPct = row.students > 0 ? (row.borderline / row.students) * 100 : 0
                              const iPct = row.students > 0 ? (row.ineligible / row.students) * 100 : 0
                              const pctRounded = Math.round(ePct)
                              return (
                                <tr
                                  key={row.class}
                                  className="hover:bg-muted/30 transition-colors duration-150"
                                >
                                  <td className="py-3 px-5 font-medium text-foreground whitespace-nowrap">{row.class}</td>
                                  <td className="py-3 px-3 text-right font-mono tabular-nums text-foreground/90">
                                    {row.students}
                                  </td>
                                  <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                                    {row.eligible}
                                  </td>
                                  <td className="py-3 px-3 text-right font-mono tabular-nums font-medium text-amber-800 dark:text-amber-400">
                                    {row.borderline}
                                  </td>
                                  <td className="py-3 px-3 text-right font-mono tabular-nums text-rose-700 dark:text-rose-400">
                                    {row.ineligible}
                                  </td>
                                  <td className="py-3 px-5 text-right">
                                    <div className="flex items-center justify-end gap-2">
                                      <div
                                        className="w-24 h-1.5 rounded-full bg-muted overflow-hidden flex"
                                        title={`Eligible ${pctRounded}% · Borderline ${Math.round(bPct)}% · Ineligible ${Math.round(iPct)}%`}
                                      >
                                        {ePct > 0 && (
                                          <div
                                            className="h-full bg-emerald-600 dark:bg-emerald-400"
                                            style={{ width: `${ePct}%` }}
                                          />
                                        )}
                                        {bPct > 0 && (
                                          <div
                                            className="h-full bg-amber-500 dark:bg-amber-400"
                                            style={{ width: `${bPct}%` }}
                                          />
                                        )}
                                        {iPct > 0 && (
                                          <div
                                            className="h-full bg-rose-600 dark:bg-rose-400"
                                            style={{ width: `${iPct}%` }}
                                          />
                                        )}
                                      </div>
                                      <span className="font-mono tabular-nums text-[11px] text-muted-foreground w-8 text-right">
                                        {pctRounded}%
                                      </span>
                                    </div>
                                  </td>
                                </tr>
                              )
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </RevealItem>

              {/* Operations Audit Log */}
              <RevealItem delay={0.34} className="lg:col-span-5">
                <Card className="h-full border border-border bg-card ring-0 overflow-hidden">
                  <CardHeader className="p-5 pb-3.5 border-b border-border/60">
                    <CardTitle className="font-display text-sm font-semibold text-foreground flex items-center gap-2">
                      <Activity className="h-4 w-4 text-primary" />
                      Recent activity
                    </CardTitle>
                    <CardDescription className="text-xs mt-0.5">
                      Latest attendance imports, overrides, and schedule changes
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="p-5">
                    {stats.recent_activity.length === 0 ? (
                      <div className="py-10 px-4 text-center flex flex-col items-center gap-2.5">
                        <div className="h-10 w-10 rounded-lg bg-muted flex items-center justify-center">
                          <Activity className="h-4 w-4 text-muted-foreground" />
                        </div>
                        <p className="text-sm font-medium text-foreground">No activity recorded yet</p>
                        <p className="text-xs text-muted-foreground max-w-xs">
                          Imports, manual eligibility overrides, and duty changes will be logged here.
                        </p>
                        {canImportAttendance && (
                          <Button size="sm" variant="outline" asChild className="h-8 text-xs mt-1">
                            <Link href="/attendance/upload">Upload attendance</Link>
                          </Button>
                        )}
                      </div>
                    ) : (
                      <div className="divide-y divide-border/50 -my-2">
                        {stats.recent_activity.map((a, i) => (
                          <div
                            key={`${a.kind}-${a.at ?? i}-${i}`}
                            className="flex items-start gap-3 py-3 text-xs"
                          >
                            <div
                              className={cn(
                                "h-7 w-7 rounded-md flex items-center justify-center shrink-0 mt-0.5",
                                a.kind === "upload"
                                  ? "bg-primary/10 text-primary"
                                  : a.kind === "override"
                                  ? "bg-amber-500/12 text-amber-800 dark:text-amber-400"
                                  : "bg-muted text-muted-foreground"
                              )}
                            >
                              {a.kind === "upload" ? (
                                <Upload className="h-3.5 w-3.5" />
                              ) : a.kind === "override" ? (
                                <PenLine className="h-3.5 w-3.5" />
                              ) : (
                                <ShieldCheck className="h-3.5 w-3.5" />
                              )}
                            </div>
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <p className="font-medium text-foreground truncate">{a.title}</p>
                              <p className="text-[11px] text-muted-foreground truncate">{a.detail}</p>
                            </div>
                            <span className="text-[11px] text-muted-foreground shrink-0 font-mono tabular-nums pt-0.5">
                              {timeAgo(a.at)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </CardContent>
                </Card>
              </RevealItem>
            </section>
          </>
        )}
      </div>
    </MotionConfig>
  )
}
