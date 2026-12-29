"use client"

import { useCallback, useEffect, useId, useMemo, useState } from "react"
import Link from "next/link"
import { AnimatePresence, MotionConfig, motion } from "motion/react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import {
  AlertCircle,
  Armchair,
  Building2,
  Check,
  Eye,
  GraduationCap,
  Grid3X3,
  List,
  Lock,
  MinusCircle,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Sparkles,
  UserCheck,
  UserX,
  Users,
  X,
} from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { useToast } from "@/components/ui/use-toast"
import {
  apiFetch,
  apiFetchJson as api,
  getApiErrorMessage,
  openAuthenticatedFile,
} from "@/lib/api"
import { useAuth } from "@/lib/auth/context"
import { cn } from "@/lib/utils"
import {
  AnimatedNumber,
  DASHBOARD_EASE,
  MeterBar,
  RevealItem,
} from "@/components/dashboard/motion-primitives"
import {
  SeatHallGrid,
  type HallSeat,
  type HallSeatStudent,
  type SeatMark,
  type SelectedSeatInfo,
} from "@/components/seating/seat-hall-grid"

type Exam = {
  id: number
  label: string
  exam_date: string | null
  time_slot: string | null
  class_id: number | null
  class_name?: string | null
  year?: number | null
  display_name?: string | null
}
type Room = { id: number; room_number: string; capacity: number | null }
type RoomSeating = {
  room_id: number
  room_number: string
  capacity: number | null
  seats: HallSeat[]
}
type FacultyStatus = {
  faculty_id: number
  faculty_name: string
  abbreviation: string | null
  department: string | null
  status: "Available" | "Teaching" | "On duty" | "Exempt"
  reason: string
}
type Duty = {
  id: number
  room_id: number
  room_number: string
  faculty_id: number | null
  faculty_name: string | null
  status: string
}
type ClassInfo = {
  id: number
  name: string
  branch: string
  year?: number
  section?: string
}
type FetchError = {
  kind: "forbidden" | "network" | "server"
  message: string
}

function nextMark(m: SeatMark): SeatMark {
  return m === "Present" ? "Absent" : "Present"
}

function getRollRange(students: HallSeatStudent[]): string {
  if (students.length === 0) return "None"
  if (students.length === 1) return students[0].roll_number
  return `${students[0].roll_number} – ${students[students.length - 1].roll_number}`
}

function getRoomCapacity(room: RoomSeating): number {
  const deskCapacity = room.seats.length * 2
  // Room capacity is the ceiling; a layout preset must never inflate it.
  if (room.capacity && room.capacity > 0) return Math.min(room.capacity, deskCapacity || room.capacity)
  return deskCapacity
}

function getRoomOccupied(room: RoomSeating): number {
  let count = 0
  for (const s of room.seats) {
    if (s.left) count += 1
    if (s.right) count += 1
  }
  return count
}

function BatchStudentRow({
  student,
  index,
  mark,
  disabled,
  isHighlighted = false,
  isSelected = false,
  onClick,
}: {
  student: HallSeatStudent
  index: number
  mark: SeatMark
  disabled: boolean
  isHighlighted?: boolean
  isSelected?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={
        disabled
          ? `${student.name} (${student.roll_number}) — Read-only view`
          : `${student.name} (${student.roll_number}) — Click to toggle attendance`
      }
      className={cn(
        "group w-full flex items-center justify-between gap-2 px-3 py-2 rounded-md border text-left transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring",
        mark === "Present"
          ? "bg-emerald-500/[0.08] border-emerald-500/35 hover:border-emerald-600/60"
          : mark === "Absent"
          ? "bg-rose-500/[0.08] border-rose-500/35 hover:border-rose-600/60"
          : "bg-card hover:bg-muted/40 border-border/80",
        isHighlighted && "ring-2 ring-primary border-primary bg-primary/[0.06]",
        isSelected && "ring-2 ring-foreground/75"
      )}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="text-[11px] font-mono tabular-nums text-muted-foreground w-5 text-right shrink-0">
          {index + 1}
        </span>
        <div className="min-w-0">
          <div className="font-mono text-xs font-semibold tabular-nums tracking-tight text-foreground truncate">
            {student.roll_number}
          </div>
          <div
            className={cn(
              "text-xs truncate",
              mark === "Absent"
                ? "line-through text-muted-foreground"
                : "text-foreground/85"
            )}
          >
            {student.name}
          </div>
        </div>
      </div>

      <div className="shrink-0">
        {mark === "Present" ? (
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400 bg-emerald-500/12 px-2 py-0.5 rounded-md border border-emerald-500/25">
            <UserCheck className="h-3 w-3" />
            Present
          </span>
        ) : mark === "Absent" ? (
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-rose-700 dark:text-rose-400 bg-rose-500/12 px-2 py-0.5 rounded-md border border-rose-500/25">
            <UserX className="h-3 w-3" />
            Absent
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground bg-muted/60 px-2 py-0.5 rounded-md border border-border/70">
            <MinusCircle className="h-3 w-3 opacity-60" />
            {disabled ? "Unmarked" : "Mark"}
          </span>
        )}
      </div>
    </button>
  )
}

function OccupancyKpi({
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
        <CardContent className="p-4 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 text-xs font-medium text-muted-foreground truncate">
              <span className={cn("h-2 w-2 rounded-full shrink-0", dotClass)} aria-hidden="true" />
              {label}
            </span>
            <Icon className="h-3.5 w-3.5 text-muted-foreground/75 shrink-0" />
          </div>
          <AnimatedNumber
            value={value}
            className="text-2xl font-semibold tracking-tight text-foreground leading-none"
          />
          {typeof barPct === "number" && barColorClass && (
            <MeterBar pct={barPct} colorClass={barColorClass} />
          )}
          <p className="text-[11px] text-muted-foreground truncate">{sub}</p>
        </CardContent>
      </Card>
    </RevealItem>
  )
}

function AnimatedModal({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  description: React.ReactNode
  children: React.ReactNode
  footer?: React.ReactNode
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open && (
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
                    className="pointer-events-auto relative w-full max-w-md max-h-[90vh] flex flex-col rounded-xl border border-border bg-popover text-popover-foreground shadow-xl outline-none overflow-hidden"
                  />
                }
              >
                <div className="p-5 pb-4 border-b border-border/70 flex items-start justify-between gap-3 shrink-0">
                  <div className="space-y-1">
                    <DialogPrimitive.Title className="font-display text-base font-semibold text-foreground leading-snug">
                      {title}
                    </DialogPrimitive.Title>
                    <DialogPrimitive.Description className="text-xs text-muted-foreground leading-relaxed">
                      {description}
                    </DialogPrimitive.Description>
                  </div>
                  <DialogPrimitive.Close
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="-mt-1 -mr-1 text-muted-foreground"
                      />
                    }
                  >
                    <X className="h-4 w-4" />
                    <span className="sr-only">Close</span>
                  </DialogPrimitive.Close>
                </div>
                <div className="p-5 overflow-y-auto">{children}</div>
                {footer && (
                  <div className="px-5 py-3.5 bg-muted/35 border-t border-border/70 flex items-center justify-end gap-2 shrink-0">
                    {footer}
                  </div>
                )}
              </DialogPrimitive.Popup>
            </div>
          </DialogPrimitive.Portal>
        )}
      </AnimatePresence>
    </DialogPrimitive.Root>
  )
}

export default function SeatingTrackerPage() {
  const { toast } = useToast()
  const { session, loading: authLoading, role } = useAuth()
  const isReadOnly = role === "VIEWER"
  const viewLayoutId = useId()

  const [exams, setExams] = useState<Exam[]>([])
  const [examId, setExamId] = useState<number | null>(null)
  const [rooms, setRooms] = useState<Room[]>([])
  const [classes, setClasses] = useState<ClassInfo[]>([])
  const [seating, setSeating] = useState<RoomSeating[]>([])
  const [marks, setMarks] = useState<Record<number, SeatMark>>({})
  const [faculty, setFaculty] = useState<FacultyStatus[]>([])
  const [duties, setDuties] = useState<Duty[]>([])
  const [fetchError, setFetchError] = useState<FetchError | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)

  // Filtering & UI state
  const [activeRoomTab, setActiveRoomTab] = useState<string>("all")
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid")
  const [hallColumns, setHallColumns] = useState<2 | 4>(4)
  const [searchQuery, setSearchQuery] = useState("")
  const [statusFilter, setStatusFilter] = useState<"all" | "present" | "absent" | "unmarked">("all")
  const [facultyFilter, setFacultyFilter] = useState("all")
  const [assignSel, setAssignSel] = useState<Record<number, string>>({})
  const [selectedSeat, setSelectedSeat] = useState<SelectedSeatInfo | null>(null)

  // Seating Generator Dialog state
  const [showGenerateModal, setShowGenerateModal] = useState(false)
  const [selectedRoomIds, setSelectedRoomIds] = useState<number[]>([])
  const [pairingMode, setPairingMode] = useState<"same_year_batch" | "different_year" | "single">("same_year_batch")
  const [secondaryExamId, setSecondaryExamId] = useState<number | null>(null)
  const [layoutPreset, setLayoutPreset] = useState<"auto" | "72_paired" | "36_single" | "37_single" | "38_single" | "39_single">("72_paired")

  // Setup modal state
  const [showSetupModal, setShowSetupModal] = useState(false)
  const [newExam, setNewExam] = useState({
    label: "",
    exam_date: "",
    time_slot: "09:30-12:30",
    class_id: "",
  })
  const [newRoom, setNewRoom] = useState({ room_number: "", capacity: "60" })

  const exam = exams.find((e) => e.id === examId) ?? null
  const examClassName = useMemo(() => {
    if (exam?.class_name) return exam.class_name
    if (exam?.class_id != null) {
      return classes.find((c) => c.id === exam.class_id)?.name ?? null
    }
    return null
  }, [exam, classes])

  const loadAll = useCallback(async (id: number) => {
    setLoading(true)
    setFetchError(null)
    try {
      const [seatRes, attRes, facRes, dutyRes] = await Promise.all([
        apiFetch(`/mst/seating/${id}`, { bypassCache: true }),
        apiFetch(`/mst/attendance/${id}`, { bypassCache: true }),
        apiFetch(`/mst/faculty-status?mst_exam_id=${id}`, { bypassCache: true }).catch(() => null),
        apiFetch(`/mst/duties/${id}`, { bypassCache: true }).catch(() => null),
      ])

      if (seatRes.status === 401 || seatRes.status === 403) {
        const msg = await getApiErrorMessage(
          seatRes,
          "Your account role does not have permission to view this seating plan."
        )
        setSeating([])
        setFetchError({ kind: "forbidden", message: msg })
        return
      }

      if (!seatRes.ok) {
        const msg = await getApiErrorMessage(seatRes, "Could not load seating arrangement.")
        setFetchError({ kind: "server", message: msg })
        return
      }

      const seatData: RoomSeating[] = await seatRes.json()
      setSeating(Array.isArray(seatData) ? seatData : [])

      if (attRes.ok) {
        const attData: { student_id: number; status: string }[] = await attRes.json()
        const m: Record<number, SeatMark> = {}
        if (Array.isArray(attData)) {
          for (const a of attData) m[a.student_id] = a.status as SeatMark
        }
        setMarks(m)
      } else {
        setMarks({})
      }

      if (facRes && facRes.ok) {
        const facData: FacultyStatus[] = await facRes.json()
        setFaculty(Array.isArray(facData) ? facData : [])
      } else {
        setFaculty([])
      }

      if (dutyRes && dutyRes.ok) {
        const dutyData: Duty[] = await dutyRes.json()
        setDuties(Array.isArray(dutyData) ? dutyData : [])
      } else {
        setDuties([])
      }
    } catch (err) {
      setFetchError({
        kind: "network",
        message:
          err instanceof Error
            ? err.message
            : "Could not reach the backend API. Check your connection and retry.",
      })
    } finally {
      setLoading(false)
    }
  }, [])

  // Initial bootstrap
  useEffect(() => {
    if (authLoading || !session) return
    let cancelled = false

    async function bootstrap() {
      setLoading(true)
      setFetchError(null)
      try {
        const [eRes, rRes, cRes] = await Promise.all([
          apiFetch("/mst/exams", { bypassCache: true }),
          apiFetch("/rooms", { bypassCache: true }).catch(() => null),
          apiFetch("/classes", { bypassCache: true }).catch(() => null),
        ])

        if (cancelled) return

        if (eRes.status === 401 || eRes.status === 403) {
          const msg = await getApiErrorMessage(
            eRes,
            "Your account role does not have permission to view examination seating."
          )
          setFetchError({ kind: "forbidden", message: msg })
          setLoading(false)
          return
        }

        if (!eRes.ok) {
          const msg = await getApiErrorMessage(eRes, "Could not load examinations.")
          setFetchError({ kind: "server", message: msg })
          setLoading(false)
          return
        }

        const eList: Exam[] = await eRes.json()
        const rList: Room[] = rRes && rRes.ok ? await rRes.json() : []
        const cList: ClassInfo[] = cRes && cRes.ok ? await cRes.json() : []

        if (cancelled) return

        setExams(Array.isArray(eList) ? eList : [])
        setRooms(Array.isArray(rList) ? rList : [])
        setClasses(Array.isArray(cList) ? cList : [])
        setSelectedRoomIds((prev) =>
          prev.length > 0 ? prev : (Array.isArray(rList) ? rList.map((x) => x.id) : [])
        )

        if (Array.isArray(eList) && eList.length > 0) {
          setExamId((prev) => prev ?? eList[0].id)
        } else {
          setLoading(false)
        }
      } catch (err) {
        if (!cancelled) {
          setFetchError({
            kind: "network",
            message:
              err instanceof Error
                ? err.message
                : "Could not reach the backend API. Check your connection and retry.",
          })
          setLoading(false)
        }
      }
    }

    bootstrap()
    return () => {
      cancelled = true
    }
  }, [authLoading, session])

  // Load exam details when examId changes
  useEffect(() => {
    if (authLoading || !session || examId == null) return
    setActiveRoomTab("all")
    setSelectedSeat(null)
    loadAll(examId)
  }, [authLoading, session, examId, loadAll])

  // Rooms sorted naturally
  const sortedRooms = useMemo(() => {
    return [...seating].sort((a, b) =>
      a.room_number.localeCompare(b.room_number, undefined, { numeric: true })
    )
  }, [seating])

  const displayedRooms = useMemo(() => {
    if (activeRoomTab === "all") return sortedRooms
    return sortedRooms.filter((r) => String(r.room_id) === activeRoomTab)
  }, [sortedRooms, activeRoomTab])

  // Occupancy & attendance metrics scoped to the active room selection
  const metrics = useMemo(() => {
    let totalCapacity = 0
    let filled = 0
    let present = 0
    let absent = 0
    let searchMatches = 0
    const q = searchQuery.trim().toLowerCase()

    for (const room of displayedRooms) {
      totalCapacity += getRoomCapacity(room)
      for (const s of room.seats) {
        const sides: Array<{ st: HallSeatStudent | null; fallback?: string | null }> = [
          { st: s.left, fallback: s.left_status },
          { st: s.right, fallback: s.right_status },
        ]
        for (const { st, fallback } of sides) {
          if (!st) continue
          filled += 1
          const mk = marks[st.id] ?? (fallback as SeatMark) ?? null
          if (mk === "Present") present += 1
          else if (mk === "Absent") absent += 1
          if (
            q &&
            (st.roll_number.toLowerCase().includes(q) || st.name.toLowerCase().includes(q))
          ) {
            searchMatches += 1
          }
        }
      }
    }

    const empty = Math.max(0, totalCapacity - filled)
    const occupancyPct = totalCapacity > 0 ? Math.round((filled / totalCapacity) * 100) : 0
    const unmarked = Math.max(0, filled - present - absent)
    const presentPct = filled > 0 ? Math.round((present / filled) * 100) : 0
    return {
      totalCapacity,
      filled,
      empty,
      occupancyPct,
      present,
      absent,
      unmarked,
      presentPct,
      searchMatches,
    }
  }, [displayedRooms, marks, searchQuery])

  const presetBenchesPerRoom = useMemo(() => {
    if (layoutPreset === "72_paired" || layoutPreset === "36_single") return 36
    if (layoutPreset === "37_single") return 37
    if (layoutPreset === "38_single") return 38
    if (layoutPreset === "39_single") return 39
    return null
  }, [layoutPreset])

  const selectedRoomsCapacity = useMemo(() => {
    const selected = rooms.filter((r) => selectedRoomIds.includes(r.id))
    if (presetBenchesPerRoom !== null) {
      const multiplier = pairingMode === "single" ? 1 : 2
      const layoutCapacity = presetBenchesPerRoom * multiplier
      return selected.reduce((acc, r) => acc + Math.min(layoutCapacity, r.capacity || layoutCapacity), 0)
    }
    return selected.reduce((acc, r) => acc + (r.capacity || 60), 0)
  }, [rooms, selectedRoomIds, presetBenchesPerRoom, pairingMode])

  // Set attendance mark explicitly or toggle
  async function setStudentMark(student: HallSeatStudent, target: SeatMark) {
    if (examId == null || isReadOnly) return
    const current = marks[student.id] ?? (student.status as SeatMark) ?? null
    setMarks((prev) => ({ ...prev, [student.id]: target }))
    setSelectedSeat((prev) =>
      prev && prev.student?.id === student.id ? { ...prev, mark: target } : prev
    )

    try {
      await api("/mst/attendance/mark", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mst_exam_id: examId, student_id: student.id, status: target }),
      })
    } catch (err) {
      setMarks((prev) => ({ ...prev, [student.id]: current }))
      setSelectedSeat((prev) =>
        prev && prev.student?.id === student.id ? { ...prev, mark: current } : prev
      )
      toast({
        title: "Couldn't save attendance mark",
        description: (err as Error).message,
        variant: "destructive",
      })
    }
  }

  async function toggleMark(student: HallSeatStudent) {
    const current = marks[student.id] ?? (student.status as SeatMark) ?? null
    await setStudentMark(student, nextMark(current))
  }

  async function handleGenerateSeating() {
    if (examId == null) {
      toast({ title: "Select an exam first", variant: "destructive" })
      return
    }
    if (selectedRoomIds.length === 0) {
      toast({
        title: "Select at least one room",
        description: "Pick which examination halls to allocate.",
        variant: "destructive",
      })
      return
    }
    if (pairingMode === "different_year" && secondaryExamId == null) {
      toast({
        title: "Select secondary exam",
        description: "Choose a second exam from another year/class for mixed-year pairing.",
        variant: "destructive",
      })
      return
    }

    setBusy(true)
    try {
      const effectiveMode =
        layoutPreset.endsWith("_single") ? "single" : pairingMode
      const res = await api<{
        seats_created: number
        students_seated: number
        unseated?: string[]
        pairing_mode?: string
      }>("/mst/seating/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mst_exam_id: examId,
          room_ids: selectedRoomIds,
          pairing_mode: effectiveMode,
          secondary_mst_exam_id:
            effectiveMode === "different_year" ? secondaryExamId : null,
          benches_per_room: presetBenchesPerRoom,
          columns: hallColumns,
        }),
      })

      if (!res || res.students_seated === 0) {
        toast({
          title: "0 students seated",
          description: "No eligible or borderline students matched this exam setup.",
          variant: "destructive",
        })
        return
      }

      toast({
        title: "Seating plan generated",
        description: `Allocated ${res.seats_created} desks (${res.students_seated} students seated · mode: ${effectiveMode.replace(/_/g, " ")}).`,
      })
      setShowGenerateModal(false)
      await loadAll(examId)
    } catch (err) {
      toast({
        title: "Seating generation failed",
        description: (err as Error).message,
        variant: "destructive",
      })
    } finally {
      setBusy(false)
    }
  }

  async function createExam() {
    if (!newExam.label.trim()) {
      toast({ title: "Exam label required", description: "Enter an exam label.", variant: "destructive" })
      return
    }
    if (!newExam.exam_date) {
      toast({
        title: "Exam date required",
        description: "Exam date is needed for faculty duty clash detection.",
        variant: "destructive",
      })
      return
    }
    if (!newExam.time_slot.trim()) {
      toast({
        title: "Time slot required",
        description: "Time slot is needed to verify teaching timetable conflicts.",
        variant: "destructive",
      })
      return
    }
    if (!newExam.class_id) {
      toast({ title: "Class required", description: "Select which class sits this exam.", variant: "destructive" })
      return
    }
    setBusy(true)
    try {
      const created = await api<{ id: number; label: string }>("/mst/exams", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: newExam.label.trim(),
          exam_date: newExam.exam_date,
          time_slot: newExam.time_slot.trim(),
          class_id: Number(newExam.class_id),
        }),
      })
      const e = await api<Exam[]>("/mst/exams")
      setExams(e)
      setExamId(created.id)
      setNewExam({ label: "", exam_date: "", time_slot: "09:30-12:30", class_id: "" })
      toast({
        title: "Exam scheduled",
        description: `${created.label} (${newExam.exam_date} ${newExam.time_slot}) is ready.`,
      })
      setShowSetupModal(false)
    } catch (err) {
      toast({ title: "Couldn't create exam", description: (err as Error).message, variant: "destructive" })
    } finally {
      setBusy(false)
    }
  }

  async function addRoom() {
    if (!newRoom.room_number.trim()) return
    const capVal = Number(newRoom.capacity)
    if (!Number.isFinite(capVal) || capVal <= 0) {
      toast({ title: "Invalid room capacity", description: "Capacity must be greater than 0.", variant: "destructive" })
      return
    }
    try {
      await api("/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          room_number: newRoom.room_number.trim(),
          capacity: capVal,
        }),
      })
      const updatedRooms = await api<Room[]>("/rooms")
      setRooms(updatedRooms)
      setSelectedRoomIds((prev) =>
        updatedRooms.length > 0 ? [...prev, updatedRooms[updatedRooms.length - 1].id] : prev
      )
      setNewRoom({ room_number: "", capacity: "60" })
      toast({ title: "Room added" })
    } catch (err) {
      toast({ title: "Couldn't add room", description: (err as Error).message, variant: "destructive" })
    }
  }

  async function assignDuty(roomId: number) {
    const fid = assignSel[roomId]
    if (!fid || examId == null || isReadOnly) return
    try {
      await api("/mst/duties/assign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mst_exam_id: examId, room_id: roomId, faculty_id: Number(fid) }),
      })
      const [d, f] = await Promise.all([
        api<Duty[]>(`/mst/duties/${examId}`),
        api<FacultyStatus[]>(`/mst/faculty-status?mst_exam_id=${examId}`),
      ])
      setDuties(d)
      setFaculty(f)
      setAssignSel((p) => ({ ...p, [roomId]: "" }))
      toast({ title: "Invigilator assigned" })
    } catch (err) {
      toast({ title: "Assign failed", description: (err as Error).message, variant: "destructive" })
    }
  }

  async function unassignDuty(dutyId: number) {
    if (examId == null || isReadOnly) return
    try {
      await api(`/mst/duties/unassign/${dutyId}`, { method: "POST" })
      const [d, f] = await Promise.all([
        api<Duty[]>(`/mst/duties/${examId}`),
        api<FacultyStatus[]>(`/mst/faculty-status?mst_exam_id=${examId}`),
      ])
      setDuties(d)
      setFaculty(f)
      toast({ title: "Duty unassigned" })
    } catch (err) {
      toast({ title: "Couldn't unassign", description: (err as Error).message, variant: "destructive" })
    }
  }

  const dutiesByRoom = useMemo(() => {
    const m: Record<number, Duty[]> = {}
    for (const d of duties) {
      if (!m[d.room_id]) m[d.room_id] = []
      m[d.room_id].push(d)
    }
    return m
  }, [duties])

  const filteredFaculty = faculty.filter((f) =>
    facultyFilter === "all"
      ? true
      : facultyFilter === "free"
      ? f.status === "Available"
      : f.status ===
        (facultyFilter === "onduty"
          ? "On duty"
          : facultyFilter === "teaching"
          ? "Teaching"
          : "Exempt")
  )

  const facultyStatusStyle = (s: FacultyStatus["status"]) => {
    if (s === "Available") {
      return "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/25"
    }
    if (s === "On duty") {
      return "bg-primary/10 text-primary border-primary/25"
    }
    if (s === "Teaching") {
      return "bg-amber-500/10 text-amber-800 dark:text-amber-400 border-amber-500/25"
    }
    return "bg-muted text-muted-foreground border-border"
  }

  const selectedKey = selectedSeat ? `${selectedSeat.seatId}-${selectedSeat.side}` : null

  return (
    <MotionConfig reducedMotion="user">
      <div className="max-w-7xl mx-auto space-y-6 pb-10">

        {/* ── Header with Exam & Room Selectors ────────────────────────────── */}
        <RevealItem delay={0}>
          <header className="flex flex-col gap-4 pb-5 border-b border-border lg:flex-row lg:items-end lg:justify-between">
            <div className="space-y-1.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-display text-2xl sm:text-[28px] font-semibold tracking-[-0.025em] text-foreground leading-tight">
                  MST Seat Map
                </h1>
                {isReadOnly && (
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                    <Eye className="h-3.5 w-3.5" />
                    Read-only view
                  </span>
                )}
              </div>
              <p className="text-sm text-muted-foreground max-w-2xl leading-relaxed">
                Examination hall layout with interleaved B1/B2 bench allocation. Select any seat to inspect student details{isReadOnly ? "." : " or record attendance."}
              </p>
              {exam && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5 rounded-md bg-secondary px-2 py-0.5 font-medium text-secondary-foreground">
                    <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />
                    {exam.label}
                  </span>
                  {exam.exam_date && <span className="font-mono tabular-nums">{exam.exam_date}</span>}
                  {exam.time_slot && (
                    <>
                      <span className="text-border" aria-hidden="true">|</span>
                      <span className="font-mono tabular-nums">{exam.time_slot}</span>
                    </>
                  )}
                  {examClassName && (
                    <>
                      <span className="text-border" aria-hidden="true">|</span>
                      <span>{examClassName}</span>
                    </>
                  )}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {exams.length > 0 && (
                <Select
                  value={examId != null ? String(examId) : ""}
                  onValueChange={(v) => {
                    if (v) setExamId(Number(v))
                  }}
                >
                  <SelectTrigger
                    className="min-w-[210px] sm:w-[240px] h-9 text-xs font-medium bg-card border-border"
                    aria-label="Select examination"
                  >
                    <SelectValue placeholder="Select examination">
                      {exam ? exam.display_name || exam.label : "Select examination"}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent className="z-50 min-w-[250px] bg-popover border border-border shadow-md">
                    {exams.map((e) => (
                      <SelectItem key={e.id} value={String(e.id)} className="text-xs py-2 cursor-pointer">
                        <span className="font-medium text-foreground">{e.display_name || e.label}</span>
                        {e.exam_date && (
                          <span className="text-muted-foreground ml-1.5 font-mono text-[11px]">
                            {e.exam_date}
                          </span>
                        )}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}

              {sortedRooms.length > 0 && (
                <Select
                  value={activeRoomTab}
                  onValueChange={(v) => {
                    if (v) {
                      setActiveRoomTab(v)
                      setSelectedSeat(null)
                    }
                  }}
                >
                  <SelectTrigger
                    className="min-w-[140px] h-9 text-xs font-medium bg-card border-border"
                    aria-label="Select room"
                  >
                    <SelectValue placeholder="All rooms">
                      {activeRoomTab === "all"
                        ? `All rooms (${sortedRooms.length})`
                        : `Room ${sortedRooms.find((r) => String(r.room_id) === activeRoomTab)?.room_number ?? ""}`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent className="z-50 bg-popover border border-border shadow-md">
                    <SelectItem value="all" className="text-xs py-1.5 cursor-pointer">
                      All rooms ({sortedRooms.length})
                    </SelectItem>
                    {sortedRooms.map((r) => (
                      <SelectItem key={r.room_id} value={String(r.room_id)} className="text-xs py-1.5 cursor-pointer font-mono">
                        Room {r.room_number} ({getRoomOccupied(r)}/{getRoomCapacity(r)})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}

              {!isReadOnly && (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setShowSetupModal(true)}
                    className="h-9 gap-1.5 text-xs"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Setup
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => setShowGenerateModal(true)}
                    className="h-9 gap-1.5 text-xs"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {seating.length > 0 ? "Regenerate" : "Generate seating"}
                  </Button>
                </>
              )}
            </div>
          </header>
        </RevealItem>

        {/* ── Error State (Permission-limited vs Network/Server) ──────────── */}
        {fetchError && (
          <RevealItem delay={0.04}>
            <Card
              className={cn(
                "border bg-card ring-0",
                fetchError.kind === "forbidden" ? "border-amber-500/35" : "border-destructive/35"
              )}
            >
              <CardContent className="p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                <div className="flex items-start gap-3.5">
                  <div
                    className={cn(
                      "h-9 w-9 rounded-lg flex items-center justify-center shrink-0",
                      fetchError.kind === "forbidden"
                        ? "bg-amber-500/12 text-amber-800 dark:text-amber-400"
                        : "bg-destructive/10 text-destructive"
                    )}
                  >
                    {fetchError.kind === "forbidden" ? (
                      <Lock className="h-4 w-4" />
                    ) : (
                      <AlertCircle className="h-4 w-4" />
                    )}
                  </div>
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-foreground">
                      {fetchError.kind === "forbidden"
                        ? "Limited access to seating data"
                        : "Could not load seating data"}
                    </p>
                    <p className="text-xs text-muted-foreground max-w-xl leading-relaxed">
                      {fetchError.message}
                    </p>
                  </div>
                </div>
                {fetchError.kind === "forbidden" ? (
                  <Link
                    href="/dashboard"
                    className={cn(buttonVariants({ variant: "outline", size: "sm" }), "shrink-0 h-8 text-xs")}
                  >
                    Back to Dashboard
                  </Link>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    className="shrink-0 h-8 text-xs gap-1.5"
                    onClick={() => {
                      if (examId != null) loadAll(examId)
                      else window.location.reload()
                    }}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Retry
                  </Button>
                )}
              </CardContent>
            </Card>
          </RevealItem>
        )}

        {/* ── Loading Skeleton ─────────────────────────────────────────────── */}
        {loading && !fetchError && (
          <div className="space-y-6" aria-busy="true" aria-label="Loading seat map">
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
              {[0, 1, 2, 3, 4].map((i) => (
                <Card key={i} className="border border-border bg-card ring-0">
                  <CardContent className="p-4 space-y-2.5 animate-pulse">
                    <div className="h-3 w-20 rounded bg-muted" />
                    <div className="h-7 w-14 rounded bg-muted" />
                    <div className="h-1.5 w-full rounded-full bg-muted/70" />
                    <div className="h-2.5 w-24 rounded bg-muted/60" />
                  </CardContent>
                </Card>
              ))}
            </div>
            <Card className="border border-border bg-card ring-0">
              <CardContent className="p-5 space-y-4 animate-pulse">
                <div className="h-7 w-64 rounded bg-muted mx-auto" />
                {[0, 1, 2].map((row) => (
                  <div key={row} className="grid grid-cols-[2.25rem_minmax(0,1fr)] gap-3">
                    <div className="h-20 rounded bg-muted" />
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      {[0, 1, 2].map((col) => (
                        <div key={col} className="h-20 rounded-lg bg-muted/70" />
                      ))}
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          </div>
        )}

        {/* ── Empty State: No Examinations ─────────────────────────────────── */}
        {!loading && !fetchError && exams.length === 0 && (
          <RevealItem delay={0.05}>
            <Card className="border border-dashed border-border bg-card ring-0">
              <CardContent className="py-16 px-6 flex flex-col items-center justify-center text-center max-w-md mx-auto gap-3">
                <div className="h-11 w-11 rounded-lg bg-muted flex items-center justify-center">
                  <Armchair className="h-5 w-5 text-muted-foreground" />
                </div>
                <div className="space-y-1">
                  <h2 className="font-display text-base font-semibold text-foreground">
                    No examinations configured yet
                  </h2>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    Upload attendance data or schedule an exam slot before generating examination hall seating.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2 mt-1">
                  <Link
                    href="/attendance/upload"
                    className={cn(buttonVariants({ size: "sm" }), "h-8 text-xs")}
                  >
                    Upload attendance
                  </Link>
                  {!isReadOnly && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setShowSetupModal(true)}
                      className="h-8 text-xs"
                    >
                      Setup rooms & exams
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          </RevealItem>
        )}

        {/* ── Empty State: No Seating Generated for Selected Exam ──────────── */}
        {!loading && !fetchError && exam && seating.length === 0 && (
          <RevealItem delay={0.05}>
            <Card className="border border-dashed border-border bg-card ring-0">
              <CardContent className="py-16 px-6 flex flex-col items-center justify-center text-center max-w-md mx-auto gap-3">
                <div className="h-11 w-11 rounded-lg bg-muted flex items-center justify-center">
                  <Armchair className="h-5 w-5 text-muted-foreground" />
                </div>
                <div className="space-y-1">
                  <h2 className="font-display text-base font-semibold text-foreground">
                    No seating plan for {exam.label}
                  </h2>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    {isReadOnly
                      ? "A seating plan has not been published for this examination yet. Check back after the coordinator generates it."
                      : "Generate an interleaved B1/B2 hall layout across your selected rooms to view seat assignments and track attendance."}
                  </p>
                </div>
                {!isReadOnly ? (
                  <Button
                    size="sm"
                    onClick={() => setShowGenerateModal(true)}
                    className="h-8 text-xs gap-1.5 mt-1"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Generate seating plan
                  </Button>
                ) : (
                  <Link
                    href="/dashboard"
                    className={cn(buttonVariants({ variant: "outline", size: "sm" }), "h-8 text-xs mt-1")}
                  >
                    Back to Dashboard
                  </Link>
                )}
              </CardContent>
            </Card>
          </RevealItem>
        )}

        {/* ── Active Seat Map View ─────────────────────────────────────────── */}
        {!loading && !fetchError && seating.length > 0 && (
          <>
            {/* Occupancy Summary Row */}
            <section aria-label="Hall occupancy and attendance summary" className="grid grid-cols-2 lg:grid-cols-5 gap-4">
              <OccupancyKpi
                label="Seats filled"
                value={metrics.filled}
                sub={`${metrics.occupancyPct}% of capacity`}
                icon={Users}
                dotClass="bg-primary"
                barPct={metrics.occupancyPct}
                barColorClass="bg-primary"
                delay={0.04}
              />
              <OccupancyKpi
                label="Empty seats"
                value={metrics.empty}
                sub={
                  activeRoomTab === "all"
                    ? `Across ${sortedRooms.length} room${sortedRooms.length !== 1 ? "s" : ""}`
                    : "Available in this room"
                }
                icon={Armchair}
                dotClass="bg-muted-foreground/45"
                barPct={metrics.totalCapacity > 0 ? Math.round((metrics.empty / metrics.totalCapacity) * 100) : 0}
                barColorClass="bg-muted-foreground/45"
                delay={0.08}
              />
              <OccupancyKpi
                label="Total capacity"
                value={metrics.totalCapacity}
                sub={`${displayedRooms.length} active hall${displayedRooms.length !== 1 ? "s" : ""}`}
                icon={Building2}
                dotClass="bg-foreground/40"
                delay={0.12}
              />
              <OccupancyKpi
                label="Present"
                value={metrics.present}
                sub={`${metrics.presentPct}% of seated`}
                icon={UserCheck}
                dotClass="bg-emerald-600 dark:bg-emerald-400"
                barPct={metrics.presentPct}
                barColorClass="bg-emerald-600 dark:bg-emerald-400"
                delay={0.16}
              />
              <OccupancyKpi
                label="Absent"
                value={metrics.absent}
                sub={`${metrics.unmarked} unmarked`}
                icon={UserX}
                dotClass="bg-rose-600 dark:bg-rose-400"
                barPct={metrics.filled > 0 ? Math.round((metrics.absent / metrics.filled) * 100) : 0}
                barColorClass="bg-rose-600 dark:bg-rose-400"
                delay={0.2}
              />
            </section>

            {/* Main Grid + Side Detail/Faculty Column */}
            <div className="grid gap-5 xl:grid-cols-12 items-start">
              {/* Primary Hall Column */}
              <div className="xl:col-span-8 space-y-4 min-w-0">
                {/* Toolbar: View Switcher, Search, Filter, Legend */}
                <Card className="border border-border bg-card ring-0">
                  <CardContent className="p-3.5 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      {/* View Toggle */}
                      <div
                        role="tablist"
                        aria-label="Seat map view mode"
                        className="inline-flex items-center rounded-lg bg-muted/60 p-0.5 w-fit"
                      >
                        {(
                          [
                            { id: "grid", label: "Hall grid", icon: Grid3X3 },
                            { id: "list", label: "Batch lists", icon: List },
                          ] as const
                        ).map((mode) => {
                          const Icon = mode.icon
                          const active = viewMode === mode.id
                          return (
                            <button
                              key={mode.id}
                              type="button"
                              role="tab"
                              aria-selected={active}
                              onClick={() => setViewMode(mode.id)}
                              className={cn(
                                "relative inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                active ? "text-foreground" : "text-muted-foreground hover:text-foreground"
                              )}
                            >
                              {active && (
                                <motion.span
                                  layoutId={`${viewLayoutId}-mode`}
                                  transition={{ duration: 0.2, ease: DASHBOARD_EASE }}
                                  className="absolute inset-0 rounded-md bg-card border border-border/80 shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none"
                                />
                              )}
                              <span className="relative z-10 inline-flex items-center gap-1.5">
                                <Icon className="h-3.5 w-3.5" />
                                {mode.label}
                              </span>
                            </button>
                          )
                        })}
                      </div>

                      {/* Search & Status Filter */}
                      <div className="flex flex-wrap items-center gap-2">
                        {/* Hall grid column density (9x4 = 4 cols vs 2 cols) */}
                        {viewMode === "grid" && (
                          <div className="inline-flex items-center rounded-md border border-border bg-background/60 p-0.5 text-[11px]">
                            <button
                              type="button"
                              onClick={() => setHallColumns(4)}
                              className={cn(
                                "px-2 py-1 rounded font-medium transition-colors",
                                hallColumns === 4
                                  ? "bg-primary text-primary-foreground"
                                  : "text-muted-foreground hover:text-foreground"
                              )}
                            >
                              4 Cols (9x4)
                            </button>
                            <button
                              type="button"
                              onClick={() => setHallColumns(2)}
                              className={cn(
                                "px-2 py-1 rounded font-medium transition-colors",
                                hallColumns === 2
                                  ? "bg-primary text-primary-foreground"
                                  : "text-muted-foreground hover:text-foreground"
                              )}
                            >
                              2 Cols
                            </button>
                          </div>
                        )}
                        <div className="relative flex-1 sm:flex-initial">
                          <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                          <Input
                            placeholder="Search roll or name..."
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            aria-label="Highlight seat by roll number or student name"
                            className="h-8 pl-8 pr-7 text-xs w-full sm:w-52 bg-background/60"
                          />
                          {searchQuery && (
                            <button
                              type="button"
                              onClick={() => setSearchQuery("")}
                              aria-label="Clear search"
                              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>

                        <Select
                          value={statusFilter}
                          onValueChange={(v) =>
                            setStatusFilter(v as "all" | "present" | "absent" | "unmarked")
                          }
                        >
                          <SelectTrigger className="h-8 text-xs w-[122px] bg-background/60" aria-label="Filter by attendance status">
                            <SelectValue placeholder="All marks">
                              {statusFilter === "present"
                                ? "Present"
                                : statusFilter === "absent"
                                ? "Absent"
                                : statusFilter === "unmarked"
                                ? "Unmarked"
                                : "All marks"}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="all" className="text-xs">All marks</SelectItem>
                            <SelectItem value="present" className="text-xs">Present</SelectItem>
                            <SelectItem value="absent" className="text-xs">Absent</SelectItem>
                            <SelectItem value="unmarked" className="text-xs">Unmarked</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>

                    {/* Legend Strip + Search Feedback */}
                    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pt-2.5 border-t border-border/60 text-[11px] text-muted-foreground">
                      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5">
                        <span className="inline-flex items-center gap-1.5">
                          <span className="h-2.5 w-2.5 rounded-sm border border-border bg-card" aria-hidden="true" />
                          Occupied
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="h-2.5 w-2.5 rounded-sm border border-emerald-500/45 bg-emerald-500/15" aria-hidden="true" />
                          Present
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="h-2.5 w-2.5 rounded-sm border border-rose-500/45 bg-rose-500/15" aria-hidden="true" />
                          Absent
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="h-2.5 w-2.5 rounded-sm border border-dashed border-border bg-muted/40" aria-hidden="true" />
                          Empty
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="h-2 w-2 rounded-full bg-indigo-600 dark:bg-indigo-400" aria-hidden="true" />
                          B1
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="h-2 w-2 rounded-full bg-teal-600 dark:bg-teal-400" aria-hidden="true" />
                          B2
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="h-2 w-2 rounded-full bg-amber-500 dark:bg-amber-400" aria-hidden="true" />
                          Borderline
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="h-2 w-2 rounded-full bg-primary" aria-hidden="true" />
                          Override
                        </span>
                      </div>

                      {searchQuery.trim() && (
                        <span className="font-mono tabular-nums text-foreground font-medium">
                          {metrics.searchMatches} match{metrics.searchMatches !== 1 ? "es" : ""}
                        </span>
                      )}
                    </div>
                  </CardContent>
                </Card>

                {/* Room Allocation Summary (All Rooms mode) */}
                {activeRoomTab === "all" && sortedRooms.length > 1 && (
                  <Card className="border border-border bg-card ring-0 overflow-hidden">
                    <CardHeader className="py-3 px-5 border-b border-border/60">
                      <div className="flex items-center justify-between gap-2">
                        <CardTitle className="font-display text-sm font-semibold text-foreground">
                          Room allocation summary
                        </CardTitle>
                        <span className="text-[11px] text-muted-foreground font-mono tabular-nums">
                          {sortedRooms.length} halls
                        </span>
                      </div>
                    </CardHeader>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead className="bg-muted/35 border-b border-border/60 text-muted-foreground">
                          <tr>
                            <th className="py-2.5 px-5 font-medium">Room</th>
                            <th className="py-2.5 px-3 font-medium text-right">Occupancy</th>
                            <th className="py-2.5 px-3 font-medium">Batch 1 range</th>
                            <th className="py-2.5 px-3 font-medium">Batch 2 range</th>
                            <th className="py-2.5 px-3 font-medium">Invigilator</th>
                            <th className="py-2.5 px-5 font-medium text-right">Export</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border/50">
                          {sortedRooms.map((r) => {
                            const b1 = r.seats
                              .map((s) => s.left)
                              .filter((s): s is HallSeatStudent => Boolean(s))
                              .sort((a, b) =>
                                a.roll_number.localeCompare(b.roll_number, undefined, { numeric: true })
                              )
                            const b2 = r.seats
                              .map((s) => s.right)
                              .filter((s): s is HallSeatStudent => Boolean(s))
                              .sort((a, b) =>
                                a.roll_number.localeCompare(b.roll_number, undefined, { numeric: true })
                              )
                            const roomDuties = (dutiesByRoom[r.room_id] || []).filter((d) => d.status === "Assigned" && Boolean(d.faculty_name))
                            const cap = getRoomCapacity(r)
                            return (
                              <tr key={r.room_id} className="hover:bg-muted/30 transition-colors duration-150">
                                <td className="py-2.5 px-5 font-mono font-medium text-foreground">
                                  <button
                                    type="button"
                                    onClick={() => setActiveRoomTab(String(r.room_id))}
                                    className="hover:text-primary hover:underline underline-offset-2"
                                  >
                                    Room {r.room_number}
                                  </button>
                                </td>
                                <td className="py-2.5 px-3 font-mono tabular-nums text-right text-foreground">
                                  {b1.length + b2.length}/{cap}
                                </td>
                                <td className="py-2.5 px-3 font-mono tabular-nums text-indigo-700 dark:text-indigo-300">
                                  {getRollRange(b1)}{" "}
                                  <span className="text-muted-foreground text-[10px]">({b1.length})</span>
                                </td>
                                <td className="py-2.5 px-3 font-mono tabular-nums text-teal-700 dark:text-teal-300">
                                  {getRollRange(b2)}{" "}
                                  <span className="text-muted-foreground text-[10px]">({b2.length})</span>
                                </td>
                                <td className="py-2.5 px-3">
                                  {roomDuties.length > 0 ? (
                                    <span className="text-foreground">
                                      {roomDuties.map((d) => d.faculty_name).join(", ")}
                                    </span>
                                  ) : (
                                    <span className="text-muted-foreground">Unassigned</span>
                                  )}
                                </td>
                                <td className="py-2.5 px-5 text-right">
                                  {examId && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        openAuthenticatedFile(`/pdf/seating/${examId}/${r.room_id}`).catch(
                                          (e) =>
                                            toast({
                                              title: "PDF export failed",
                                              description: (e as Error).message,
                                              variant: "destructive",
                                            })
                                        )
                                      }
                                      className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
                                    >
                                      <Printer className="h-3 w-3" />
                                      PDF
                                    </button>
                                  )}
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                  </Card>
                )}

                {/* Individual Room Cards */}
                <AnimatePresence mode="wait">
                  <motion.div
                    key={`${examId ?? "none"}-${activeRoomTab}-${viewMode}`}
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.18, ease: DASHBOARD_EASE }}
                    className="space-y-4"
                  >
                    {displayedRooms.map((room) => {
                      const roomDuties = (dutiesByRoom[room.room_id] || []).filter((d) => d.status === "Assigned" && Boolean(d.faculty_name))
                      const cap = getRoomCapacity(room)
                      const occupied = getRoomOccupied(room)
                      const roomPct = cap > 0 ? Math.round((occupied / cap) * 100) : 0
                      const availableFaculty = faculty.filter(
                        (f) =>
                          f.status === "Available" &&
                          !["SHB", "PG", "VK"].includes((f.abbreviation || "").trim().toUpperCase()) &&
                          !/\b(shilpa\s*bhalerao|praveen\s*gupta|vandana\s*kate|praveen|vandana)\b/i.test(f.faculty_name)
                      )
                      const busyFaculty = faculty.filter((f) => f.status === "Teaching")
                      const exemptFaculty = faculty.filter((f) => f.status === "Exempt")

                      const b1Students = room.seats
                        .map((s) => s.left)
                        .filter((s): s is HallSeatStudent => Boolean(s))
                        .sort((a, b) =>
                          a.roll_number.localeCompare(b.roll_number, undefined, { numeric: true })
                        )
                      const b2Students = room.seats
                        .map((s) => s.right)
                        .filter((s): s is HallSeatStudent => Boolean(s))
                        .sort((a, b) =>
                          a.roll_number.localeCompare(b.roll_number, undefined, { numeric: true })
                        )

                      const filterFn = (s: HallSeatStudent) => {
                        const q = searchQuery.toLowerCase().trim()
                        const matchSearch =
                          !q ||
                          s.roll_number.toLowerCase().includes(q) ||
                          s.name.toLowerCase().includes(q)
                        if (!matchSearch) return false
                        const mark = marks[s.id] ?? (s.status as SeatMark) ?? null
                        if (statusFilter === "present") return mark === "Present"
                        if (statusFilter === "absent") return mark === "Absent"
                        if (statusFilter === "unmarked") return mark === null
                        return true
                      }

                      const filteredB1 = b1Students.filter(filterFn)
                      const filteredB2 = b2Students.filter(filterFn)

                      return (
                        <Card
                          key={room.room_id}
                          className="border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:shadow-none ring-0 overflow-hidden"
                        >
                          <CardHeader className="p-4 sm:p-5 border-b border-border/60 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-3">
                              <div className="flex items-center gap-3 min-w-0">
                                <div className="h-9 min-w-[2.5rem] w-auto px-2.5 rounded-lg bg-secondary text-secondary-foreground flex items-center justify-center font-mono font-semibold text-sm whitespace-nowrap shrink-0">
                                  {room.room_number}
                                </div>
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <CardTitle className="font-display text-base font-semibold text-foreground">
                                      Room <span className="font-mono">{room.room_number}</span>
                                    </CardTitle>
                                    <Badge variant="outline" className="font-mono tabular-nums text-[11px] font-medium">
                                      {occupied}/{cap} filled
                                    </Badge>
                                  </div>
                                  <p className="text-xs text-muted-foreground font-mono tabular-nums mt-0.5 truncate">
                                    B1: {getRollRange(b1Students)} ({b1Students.length}) · B2:{" "}
                                    {getRollRange(b2Students)} ({b2Students.length})
                                  </p>
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-2">
                                {roomDuties.map((d) => (
                                  <div key={d.id} className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2.5 py-1 text-xs">
                                    <GraduationCap className="h-3.5 w-3.5 text-primary shrink-0" />
                                    <span className="font-medium text-foreground">{d.faculty_name}</span>
                                    {!isReadOnly && (
                                      <button
                                        type="button"
                                        onClick={() => unassignDuty(d.id)}
                                        className="ml-1 text-[11px] text-muted-foreground hover:text-destructive transition-colors"
                                      >
                                        Remove
                                      </button>
                                    )}
                                  </div>
                                ))}
                                {!isReadOnly && roomDuties.length < 2 && (
                                    <div className="flex items-center gap-1.5">
                                      <Select
                                        value={assignSel[room.room_id] ?? ""}
                                        onValueChange={(v) =>
                                          setAssignSel((p) => ({ ...p, [room.room_id]: v ?? "" }))
                                        }
                                      >
                                        <SelectTrigger className="w-[185px] h-8 text-xs">
                                          <SelectValue placeholder="Assign invigilator">
                                            {assignSel[room.room_id]
                                              ? (availableFaculty.find((f) => String(f.faculty_id) === assignSel[room.room_id])?.faculty_name ?? "Select invigilator")
                                              : "Assign invigilator"}
                                          </SelectValue>
                                        </SelectTrigger>
                                        <SelectContent className="max-h-[280px]">
                                          {availableFaculty.length > 0 && (
                                            <>
                                              <div className="px-2 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                                                Available ({availableFaculty.length})
                                              </div>
                                              {availableFaculty.map((f) => (
                                                <SelectItem key={f.faculty_id} value={String(f.faculty_id)} className="text-xs">
                                                  {f.abbreviation ? `${f.abbreviation} — ` : ""}
                                                  {f.faculty_name}
                                                </SelectItem>
                                              ))}
                                            </>
                                          )}
                                          {busyFaculty.length > 0 && (
                                            <>
                                              <div className="px-2 py-1 text-[11px] font-medium text-amber-800 dark:text-amber-400 mt-1">
                                                Teaching ({busyFaculty.length})
                                              </div>
                                              {busyFaculty.map((f) => (
                                                <SelectItem
                                                  key={f.faculty_id}
                                                  value={String(f.faculty_id)}
                                                  disabled
                                                  className="text-xs opacity-60"
                                                >
                                                  {f.abbreviation ? `${f.abbreviation} — ` : ""}
                                                  {f.faculty_name}
                                                </SelectItem>
                                              ))}
                                            </>
                                          )}
                                          {exemptFaculty.length > 0 && (
                                            <>
                                              <div className="px-2 py-1 text-[11px] font-medium text-muted-foreground mt-1">
                                                Exempt ({exemptFaculty.length})
                                              </div>
                                              {exemptFaculty.map((f) => (
                                                <SelectItem
                                                  key={f.faculty_id}
                                                  value={String(f.faculty_id)}
                                                  disabled
                                                  className="text-xs opacity-60"
                                                >
                                                  {f.abbreviation ? `${f.abbreviation} — ` : ""}
                                                  {f.faculty_name}
                                                </SelectItem>
                                              ))}
                                            </>
                                          )}
                                          {faculty.length === 0 && (
                                            <div className="p-2 text-xs text-muted-foreground">
                                              No faculty found
                                            </div>
                                          )}
                                        </SelectContent>
                                      </Select>
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        className="h-8 text-xs"
                                        disabled={!assignSel[room.room_id]}
                                        onClick={() => assignDuty(room.room_id)}
                                      >
                                        Assign
                                      </Button>
                                    </div>
                                )}

                                {examId && (
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    className="h-8 px-2.5 text-xs gap-1.5"
                                    onClick={() =>
                                      openAuthenticatedFile(`/pdf/seating/${examId}/${room.room_id}`).catch(
                                        (e) =>
                                          toast({
                                            title: "PDF export failed",
                                            description: (e as Error).message,
                                            variant: "destructive",
                                          })
                                      )
                                    }
                                  >
                                    <Printer className="h-3.5 w-3.5" />
                                    PDF
                                  </Button>
                                )}
                              </div>
                            </div>
                            <MeterBar pct={roomPct} colorClass="bg-primary" />
                          </CardHeader>

                          <CardContent className="p-4 sm:p-5">
                            {room.seats.length === 0 ? (
                              <div className="py-10 px-4 text-center flex flex-col items-center gap-2 rounded-lg border border-dashed border-border">
                                <p className="text-xs font-medium text-foreground">
                                  No desks allocated in Room {room.room_number}
                                </p>
                                <p className="text-xs text-muted-foreground max-w-sm">
                                  {isReadOnly
                                    ? "This room currently has no assigned seats."
                                    : "Regenerate seating and include this room to allocate students."}
                                </p>
                                {!isReadOnly && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-7 text-xs mt-1"
                                    onClick={() => setShowGenerateModal(true)}
                                  >
                                    Regenerate seating
                                  </Button>
                                )}
                              </div>
                            ) : viewMode === "grid" ? (
                              <SeatHallGrid
                                roomId={room.room_id}
                                roomNumber={room.room_number}
                                seats={room.seats}
                                marks={marks}
                                searchQuery={searchQuery}
                                statusFilter={statusFilter}
                                selectedKey={selectedKey}
                                onSelectSeat={setSelectedSeat}
                                columnsPerRow={hallColumns}
                              />
                            ) : (
                              <div className="grid gap-4 md:grid-cols-2">
                                <div className="rounded-lg border border-border/80 bg-muted/15 p-3.5 space-y-2.5">
                                  <div className="flex items-center justify-between pb-2 border-b border-border/60">
                                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                                      <span className="h-2 w-2 rounded-full bg-indigo-600 dark:bg-indigo-400" />
                                      Batch 1 (B1)
                                    </span>
                                    <span className="text-[11px] font-mono tabular-nums text-muted-foreground">
                                      {filteredB1.length} student{filteredB1.length !== 1 ? "s" : ""}
                                    </span>
                                  </div>
                                  <div className="space-y-1.5 max-h-[520px] overflow-y-auto pr-1">
                                    {filteredB1.map((student, idx) => {
                                      const mk = marks[student.id] ?? (student.status as SeatMark) ?? null
                                      return (
                                        <BatchStudentRow
                                          key={student.id}
                                          student={student}
                                          index={idx}
                                          mark={mk}
                                          disabled={isReadOnly}
                                          isHighlighted={Boolean(
                                            searchQuery.trim() &&
                                              (student.roll_number
                                                .toLowerCase()
                                                .includes(searchQuery.toLowerCase()) ||
                                                student.name
                                                  .toLowerCase()
                                                  .includes(searchQuery.toLowerCase()))
                                          )}
                                          onClick={() => {
                                            if (!isReadOnly) toggleMark(student)
                                          }}
                                        />
                                      )
                                    })}
                                    {filteredB1.length === 0 && (
                                      <p className="py-8 text-center text-xs text-muted-foreground">
                                        {b1Students.length === 0
                                          ? "No Batch 1 students in this room."
                                          : "No Batch 1 students match your filter."}
                                      </p>
                                    )}
                                  </div>
                                </div>

                                <div className="rounded-lg border border-border/80 bg-muted/15 p-3.5 space-y-2.5">
                                  <div className="flex items-center justify-between pb-2 border-b border-border/60">
                                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                                      <span className="h-2 w-2 rounded-full bg-teal-600 dark:bg-teal-400" />
                                      Batch 2 (B2)
                                    </span>
                                    <span className="text-[11px] font-mono tabular-nums text-muted-foreground">
                                      {filteredB2.length} student{filteredB2.length !== 1 ? "s" : ""}
                                    </span>
                                  </div>
                                  <div className="space-y-1.5 max-h-[520px] overflow-y-auto pr-1">
                                    {filteredB2.map((student, idx) => {
                                      const mk = marks[student.id] ?? (student.status as SeatMark) ?? null
                                      return (
                                        <BatchStudentRow
                                          key={student.id}
                                          student={student}
                                          index={idx}
                                          mark={mk}
                                          disabled={isReadOnly}
                                          isHighlighted={Boolean(
                                            searchQuery.trim() &&
                                              (student.roll_number
                                                .toLowerCase()
                                                .includes(searchQuery.toLowerCase()) ||
                                                student.name
                                                  .toLowerCase()
                                                  .includes(searchQuery.toLowerCase()))
                                          )}
                                          onClick={() => {
                                            if (!isReadOnly) toggleMark(student)
                                          }}
                                        />
                                      )
                                    })}
                                    {filteredB2.length === 0 && (
                                      <p className="py-8 text-center text-xs text-muted-foreground">
                                        {b2Students.length === 0
                                          ? "No Batch 2 students in this room."
                                          : "No Batch 2 students match your filter."}
                                      </p>
                                    )}
                                  </div>
                                </div>
                              </div>
                            )}
                          </CardContent>
                        </Card>
                      )
                    })}
                  </motion.div>
                </AnimatePresence>
              </div>

              {/* Right Column: Selected Seat Detail Panel + Faculty Availability */}
              <div className="xl:col-span-4 space-y-4 xl:sticky xl:top-6">
                {/* Selected Seat Detail Panel */}
                <Card className="border border-border bg-card ring-0 overflow-hidden">
                  <CardHeader className="p-4 pb-3 border-b border-border/60 flex flex-row items-center justify-between gap-2 space-y-0">
                    <div>
                      <CardTitle className="font-display text-sm font-semibold text-foreground">
                        Seat details
                      </CardTitle>
                      <CardDescription className="text-xs mt-0.5">
                        Inspect position, student record, and mark status
                      </CardDescription>
                    </div>
                    {selectedSeat && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Clear selected seat"
                        onClick={() => setSelectedSeat(null)}
                        className="text-muted-foreground"
                      >
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </CardHeader>
                  <CardContent className="p-4">
                    <AnimatePresence mode="wait">
                      {!selectedSeat ? (
                        <motion.div
                          key="no-seat"
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.15, ease: DASHBOARD_EASE }}
                          className="py-6 text-center flex flex-col items-center gap-2"
                        >
                          <div className="h-9 w-9 rounded-lg bg-muted flex items-center justify-center">
                            <Armchair className="h-4 w-4 text-muted-foreground" />
                          </div>
                          <p className="text-xs font-medium text-foreground">No seat selected</p>
                          <p className="text-xs text-muted-foreground max-w-[240px]">
                            Click any desk slot in the hall grid to view student details and attendance status.
                          </p>
                        </motion.div>
                      ) : (
                        <motion.div
                          key={`${selectedSeat.seatId}-${selectedSeat.side}`}
                          initial={{ opacity: 0, y: 6 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: -4 }}
                          transition={{ duration: 0.18, ease: DASHBOARD_EASE }}
                          className="space-y-4"
                        >
                          {/* Seat Position Strip */}
                          <div className="rounded-lg border border-border bg-muted/35 p-3 flex items-center justify-between gap-2 text-xs">
                            <div className="space-y-0.5">
                              <p className="text-muted-foreground">Seat position</p>
                              <p className="font-mono font-semibold text-foreground">
                                Room {selectedSeat.roomNumber} · Row {selectedSeat.rowLabel}, Col{" "}
                                {selectedSeat.colIndex}
                              </p>
                            </div>
                            <Badge variant="outline" className="font-mono text-[11px] shrink-0">
                              #{selectedSeat.seatNumber} · {selectedSeat.batchLabel}
                            </Badge>
                          </div>

                          {!selectedSeat.student ? (
                            <div className="py-4 text-center rounded-lg border border-dashed border-border space-y-1">
                              <p className="text-xs font-medium text-foreground">Seat is empty</p>
                              <p className="text-xs text-muted-foreground">
                                No student is assigned to the {selectedSeat.side} ({selectedSeat.batchLabel}) slot on this desk.
                              </p>
                            </div>
                          ) : (
                            <>
                              <div className="space-y-3">
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <p className="text-sm font-semibold text-foreground truncate">
                                      {selectedSeat.student.name}
                                    </p>
                                    <p className="font-mono tabular-nums text-xs text-muted-foreground mt-0.5">
                                      {selectedSeat.student.roll_number}
                                    </p>
                                  </div>
                                  {selectedSeat.mark === "Present" ? (
                                    <Badge
                                      variant="outline"
                                      className="border-emerald-500/30 bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 text-[11px]"
                                    >
                                      Present
                                    </Badge>
                                  ) : selectedSeat.mark === "Absent" ? (
                                    <Badge
                                      variant="outline"
                                      className="border-rose-500/30 bg-rose-500/12 text-rose-700 dark:text-rose-400 text-[11px]"
                                    >
                                      Absent
                                    </Badge>
                                  ) : (
                                    <Badge variant="secondary" className="text-[11px]">
                                      Unmarked
                                    </Badge>
                                  )}
                                </div>

                                <div className="grid grid-cols-2 gap-3 pt-2.5 border-t border-border/60 text-xs">
                                  <div>
                                    <span className="text-muted-foreground block">Class</span>
                                    <span className="font-medium text-foreground mt-0.5 block">
                                      {examClassName || "—"}
                                    </span>
                                  </div>
                                  <div>
                                    <span className="text-muted-foreground block">Batch</span>
                                    <span className="font-mono font-medium text-foreground mt-0.5 block">
                                      {selectedSeat.student.batch_number != null
                                        ? `B${selectedSeat.student.batch_number}`
                                        : selectedSeat.batchLabel}
                                    </span>
                                  </div>
                                  {selectedSeat.student.eligibility_status && (
                                    <div className="col-span-2">
                                      <span className="text-muted-foreground block">Eligibility standing</span>
                                      <span className="inline-flex items-center gap-1.5 font-medium text-foreground mt-0.5">
                                        {selectedSeat.student.override
                                          ? `Overridden (was ${selectedSeat.student.eligibility_status})`
                                          : selectedSeat.student.eligibility_status}
                                      </span>
                                    </div>
                                  )}
                                </div>
                              </div>

                              {isReadOnly ? (
                                <div className="rounded-md bg-muted/50 border border-border/70 px-3 py-2 text-[11px] text-muted-foreground flex items-center gap-2">
                                  <Eye className="h-3.5 w-3.5 shrink-0" />
                                  Viewer mode is read-only. Attendance cannot be modified.
                                </div>
                              ) : (
                                <div className="grid grid-cols-2 gap-2 pt-1">
                                  <Button
                                    size="sm"
                                    variant={selectedSeat.mark === "Present" ? "default" : "outline"}
                                    onClick={() => setStudentMark(selectedSeat.student!, "Present")}
                                    className="h-8 text-xs gap-1.5"
                                  >
                                    <UserCheck className="h-3.5 w-3.5" />
                                    Mark present
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant={selectedSeat.mark === "Absent" ? "destructive" : "outline"}
                                    onClick={() => setStudentMark(selectedSeat.student!, "Absent")}
                                    className="h-8 text-xs gap-1.5"
                                  >
                                    <UserX className="h-3.5 w-3.5" />
                                    Mark absent
                                  </Button>
                                </div>
                              )}
                            </>
                          )}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </CardContent>
                </Card>

                {/* Faculty Availability Panel */}
                <Card className="border border-border bg-card ring-0">
                  <CardHeader className="p-4 pb-2.5">
                    <CardTitle className="font-display text-sm font-semibold text-foreground flex items-center gap-2">
                      <GraduationCap className="h-4 w-4 text-primary" />
                      Faculty availability
                    </CardTitle>
                    <CardDescription className="text-xs">
                      {exam ? `${exam.label} · ${exam.time_slot || "Slot unset"}` : "Select an examination"}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="p-4 pt-1 space-y-3">
                    <div className="flex flex-wrap gap-1">
                      {[
                        ["all", "All"],
                        ["free", "Free"],
                        ["onduty", "On duty"],
                        ["teaching", "Teaching"],
                        ["exempt", "Exempt"],
                      ].map(([val, label]) => (
                        <button
                          key={val}
                          type="button"
                          onClick={() => setFacultyFilter(val)}
                          className={cn(
                            "px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors duration-150",
                            facultyFilter === val
                              ? "bg-secondary text-secondary-foreground"
                              : "text-muted-foreground hover:bg-muted hover:text-foreground"
                          )}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    <div className="max-h-[360px] overflow-y-auto space-y-1.5 pr-1">
                      {filteredFaculty.map((f) => (
                        <div
                          key={f.faculty_id}
                          className="p-2.5 rounded-md border border-border/70 bg-background/50 hover:bg-muted/35 transition-colors duration-150"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium truncate text-foreground">
                              {f.faculty_name}
                            </span>
                            <Badge
                              variant="outline"
                              className={cn("shrink-0 text-[10px] px-1.5 py-0 font-medium", facultyStatusStyle(f.status))}
                            >
                              {f.status}
                            </Badge>
                          </div>
                          <p className="text-[11px] text-muted-foreground truncate mt-0.5">
                            {f.department ? `${f.department} · ` : ""}
                            {f.reason}
                          </p>
                        </div>
                      ))}
                      {filteredFaculty.length === 0 && (
                        <p className="text-xs text-muted-foreground text-center py-6">
                          No faculty in this category.
                        </p>
                      )}
                    </div>
                  </CardContent>
                </Card>
              </div>
            </div>
          </>
        )}

        {/* ── Generate Seating Plan Modal ──────────────────────────────────── */}
        <AnimatedModal
          open={showGenerateModal}
          onOpenChange={setShowGenerateModal}
          title={
            <span className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-primary" />
              Generate seating plan
            </span>
          }
          description="Allocate eligible students across selected examination halls using B1/B2 bench interleaving."
          footer={
            <>
              <Button variant="outline" size="sm" onClick={() => setShowGenerateModal(false)} disabled={busy} className="h-8 text-xs">
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={handleGenerateSeating}
                disabled={busy || selectedRoomIds.length === 0}
                className="h-8 text-xs gap-1.5"
              >
                {busy ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                {busy ? "Generating..." : "Generate seating"}
              </Button>
            </>
          }
        >
          <div className="space-y-4">
            <div className="rounded-lg border border-border bg-muted/35 p-3 space-y-1">
              <p className="text-[11px] text-muted-foreground">Selected examination</p>
              <div className="text-sm font-semibold text-foreground flex items-center gap-2">
                <span>{exam?.display_name || exam?.label || "No exam selected"}</span>
                {exam?.time_slot && (
                  <Badge variant="outline" className="text-[11px] font-mono tabular-nums">
                    {exam.time_slot}
                  </Badge>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs font-medium text-foreground">Pairing mode</Label>
                <Select
                  value={pairingMode}
                  onValueChange={(v) => {
                    const next = v as "same_year_batch" | "different_year" | "single"
                    setPairingMode(next)
                    if (next === "single" && !layoutPreset.endsWith("_single")) {
                      setLayoutPreset("36_single")
                    } else if (next !== "single" && layoutPreset.endsWith("_single")) {
                      setLayoutPreset("72_paired")
                    }
                  }}
                >
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue placeholder="Select pairing mode">
                      {pairingMode === "different_year"
                        ? "Different-Year Mixed"
                        : pairingMode === "single"
                        ? "Single (1 per bench)"
                        : "Same-Year Batch (B1/B2)"}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="same_year_batch" className="text-xs">Same-Year Batch (B1/B2)</SelectItem>
                    <SelectItem value="different_year" className="text-xs">Different-Year Mixed</SelectItem>
                    <SelectItem value="single" className="text-xs">Single (1 per bench)</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-medium text-foreground">Hall layout</Label>
                <Select
                  value={layoutPreset}
                  onValueChange={(v) => {
                    const next = v as typeof layoutPreset
                    setLayoutPreset(next)
                    if (next.endsWith("_single")) {
                      setPairingMode("single")
                    } else if (pairingMode === "single") {
                      setPairingMode("same_year_batch")
                    }
                  }}
                >
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue placeholder="Hall layout">
                      {layoutPreset === "72_paired"
                        ? "72 seats (9x4x2 paired)"
                        : layoutPreset === "36_single"
                        ? "36 seats (9x4 single)"
                        : layoutPreset === "37_single"
                        ? "37 seats (Single)"
                        : layoutPreset === "38_single"
                        ? "38 seats (Single)"
                        : layoutPreset === "39_single"
                        ? "39 seats (Single)"
                        : "Room capacity (Auto)"}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="72_paired" className="text-xs">72 seats (9x4x2 paired)</SelectItem>
                    <SelectItem value="36_single" className="text-xs">36 seats (9x4 single)</SelectItem>
                    <SelectItem value="37_single" className="text-xs">37 seats (Single)</SelectItem>
                    <SelectItem value="38_single" className="text-xs">38 seats (Single)</SelectItem>
                    <SelectItem value="39_single" className="text-xs">39 seats (Single)</SelectItem>
                    <SelectItem value="auto" className="text-xs">Room capacity (Auto)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {pairingMode === "different_year" && (
              <div className="space-y-1.5">
                <Label className="text-xs font-medium text-foreground">Second exam / year to pair on right seat</Label>
                <Select
                  value={secondaryExamId != null ? String(secondaryExamId) : ""}
                  onValueChange={(v) => setSecondaryExamId(v ? Number(v) : null)}
                >
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue placeholder="Select secondary exam">
                      {secondaryExamId != null
                        ? (exams.find((e) => e.id === secondaryExamId)?.display_name ||
                           exams.find((e) => e.id === secondaryExamId)?.label ||
                           "Selected exam")
                        : "Select secondary exam"}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {exams
                      .filter((e) => e.id !== examId)
                      .map((e) => (
                        <SelectItem key={e.id} value={String(e.id)} className="text-xs">
                          {e.display_name || e.label}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-medium text-foreground">Examination halls</Label>
                <div className="flex items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setSelectedRoomIds(rooms.map((r) => r.id))}
                    className="text-primary hover:underline font-medium"
                  >
                    Select all
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedRoomIds([])}
                    className="text-muted-foreground hover:text-foreground hover:underline"
                  >
                    Clear
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 max-h-[220px] overflow-y-auto pr-1">
                {rooms.map((r) => {
                  const isSelected = selectedRoomIds.includes(r.id)
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() =>
                        setSelectedRoomIds((prev) =>
                          isSelected ? prev.filter((id) => id !== r.id) : [...prev, r.id]
                        )
                      }
                      className={cn(
                        "flex items-center justify-between p-2.5 rounded-lg border text-left transition-colors duration-150",
                        isSelected
                          ? "border-primary bg-primary/[0.08] text-foreground"
                          : "border-border hover:border-foreground/30 bg-card text-foreground"
                      )}
                    >
                      <div className="min-w-0">
                        <div className="font-mono text-xs font-semibold">Room {r.room_number}</div>
                        <div className="text-[11px] text-muted-foreground font-mono tabular-nums">
                          {r.capacity || 60} seats
                        </div>
                      </div>
                      <span
                        className={cn(
                          "h-4 w-4 rounded flex items-center justify-center border transition-colors",
                          isSelected
                            ? "bg-primary border-primary text-primary-foreground"
                            : "border-border"
                        )}
                      >
                        {isSelected && <Check className="h-3 w-3" />}
                      </span>
                    </button>
                  )
                })}
                {rooms.length === 0 && (
                  <p className="col-span-2 py-4 text-center text-xs text-muted-foreground">
                    No rooms configured yet. Add rooms in Setup first.
                  </p>
                )}
              </div>
            </div>

            <div className="rounded-lg border border-border bg-muted/30 p-3 text-xs space-y-1">
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground">Halls selected</span>
                <span className="font-mono tabular-nums font-medium text-foreground">
                  {selectedRoomIds.length}
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground">Combined capacity</span>
                <span className="font-mono tabular-nums font-semibold text-primary">
                  {selectedRoomsCapacity} seats
                </span>
              </div>
            </div>
          </div>
        </AnimatedModal>

        {/* ── Setup Rooms & Exams Modal ────────────────────────────────────── */}
        <AnimatedModal
          open={showSetupModal}
          onOpenChange={(open) => {
            setShowSetupModal(open)
            if (open) {
              setNewRoom({ room_number: "", capacity: "60" })
              setNewExam({ label: "", exam_date: "", time_slot: "09:30-12:30", class_id: "" })
            }
          }}
          title={
            <span className="flex items-center gap-2">
              <Building2 className="h-4 w-4 text-primary" />
              Examination setup
            </span>
          }
          description="Add examination halls or schedule a new MST examination slot."
        >
          <div className="space-y-5">
            <div className="space-y-2 pb-4 border-b border-border/70">
              <Label className="text-xs font-medium text-foreground">Add examination room</Label>
              <div className="flex gap-2">
                <Input
                  placeholder="Room no. (e.g. 104)"
                  value={newRoom.room_number}
                  onChange={(e) => setNewRoom({ ...newRoom, room_number: e.target.value })}
                  className="h-8 text-xs"
                />
                <Input
                  type="number"
                  min={1}
                  placeholder="60"
                  value={newRoom.capacity}
                  onChange={(e) => setNewRoom({ ...newRoom, capacity: e.target.value })}
                  className="h-8 text-xs w-24 font-mono tabular-nums"
                />
                <Button size="sm" variant="outline" onClick={addRoom} className="h-8 text-xs">
                  Add
                </Button>
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <Label className="text-xs font-medium text-foreground">Schedule new exam</Label>
                <span className="text-[11px] text-muted-foreground">All fields required</span>
              </div>
              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="space-y-1">
                  <Label className="text-[11px] text-muted-foreground">Exam label</Label>
                  <Input
                    placeholder="e.g. MST-1"
                    value={newExam.label}
                    onChange={(e) => setNewExam({ ...newExam, label: e.target.value })}
                    className="h-8 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-[11px] text-muted-foreground">Class</Label>
                  <Select
                    value={newExam.class_id}
                    onValueChange={(v) => setNewExam({ ...newExam, class_id: v ?? "" })}
                  >
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue placeholder="Select class">
                        {newExam.class_id
                          ? (classes.find((c) => String(c.id) === newExam.class_id)?.name ?? "Selected class")
                          : "Select class"}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {classes.map((c) => (
                        <SelectItem key={c.id} value={String(c.id)} className="text-xs">
                          {c.name} {c.year ? `(Year ${c.year})` : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-[11px] text-muted-foreground">Exam date</Label>
                  <Input
                    type="date"
                    value={newExam.exam_date}
                    onChange={(e) => setNewExam({ ...newExam, exam_date: e.target.value })}
                    className="h-8 text-xs font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-[11px] text-muted-foreground">Time slot</Label>
                  <Input
                    placeholder="10:30-12:10"
                    value={newExam.time_slot}
                    onChange={(e) => setNewExam({ ...newExam, time_slot: e.target.value })}
                    className="h-8 text-xs font-mono"
                  />
                  <div className="flex gap-1 pt-0.5">
                    {["10:30-12:10", "09:30-12:30"].map((slot) => (
                      <button
                        key={slot}
                        type="button"
                        onClick={() => setNewExam({ ...newExam, time_slot: slot })}
                        className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-muted hover:bg-muted/80 text-muted-foreground transition-colors"
                      >
                        {slot}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <Button
                size="sm"
                onClick={createExam}
                disabled={
                  busy ||
                  !newExam.label.trim() ||
                  !newExam.exam_date ||
                  !newExam.time_slot.trim() ||
                  !newExam.class_id
                }
                className="w-full text-xs h-8 mt-1"
              >
                {busy ? "Creating..." : "Create exam slot"}
              </Button>
            </div>
          </div>
        </AnimatedModal>
      </div>
    </MotionConfig>
  )
}
