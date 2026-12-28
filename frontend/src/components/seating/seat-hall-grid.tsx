"use client"

import { motion, useReducedMotion } from "motion/react"
import { cn } from "@/lib/utils"
import { DASHBOARD_EASE } from "@/components/dashboard/motion-primitives"

export type HallSeatStudent = {
  id: number
  roll_number: string
  name: string
  batch_number: number | null
  class_name?: string | null
  year?: number | null
  status?: string | null
  is_borderline?: boolean
  eligibility_status?: string | null
  override?: boolean
}

export type HallSeat = {
  id: number
  seat_number: string | null
  room_id: number
  room_number: string
  left: HallSeatStudent | null
  right: HallSeatStudent | null
  left_status?: string | null
  right_status?: string | null
}

export type SeatMark = "Present" | "Absent" | null

export type SelectedSeatInfo = {
  seatId: number
  roomId: number
  roomNumber: string
  seatNumber: string
  rowLabel: string
  colIndex: number
  side: "left" | "right"
  batchLabel: "B1" | "B2"
  student: HallSeatStudent | null
  mark: SeatMark
}

function rowIndexToLabel(index: number): string {
  let label = ""
  let n = index
  while (n >= 0) {
    label = String.fromCharCode(65 + (n % 26)) + label
    n = Math.floor(n / 26) - 1
  }
  return label
}

function matchesSearch(student: HallSeatStudent | null, query: string): boolean {
  if (!student || !query) return false
  const q = query.toLowerCase()
  return (
    student.roll_number.toLowerCase().includes(q) ||
    student.name.toLowerCase().includes(q)
  )
}

function matchesStatusFilter(
  student: HallSeatStudent | null,
  mark: SeatMark,
  filter: "all" | "present" | "absent" | "unmarked"
): boolean {
  if (filter === "all") return true
  if (!student) return false
  if (filter === "present") return mark === "Present"
  if (filter === "absent") return mark === "Absent"
  return mark === null
}

function SeatSlotButton({
  side,
  batchLabel,
  seatLabel,
  student,
  mark,
  isSelected,
  isMatch,
  isDimmed,
  onSelect,
}: {
  side: "left" | "right"
  batchLabel: "B1" | "B2"
  seatLabel: string
  student: HallSeatStudent | null
  mark: SeatMark
  isSelected: boolean
  isMatch: boolean
  isDimmed: boolean
  onSelect: () => void
}) {
  if (!student) {
    return (
      <button
        type="button"
        onClick={onSelect}
        aria-label={`Desk ${seatLabel} ${batchLabel}, empty seat`}
        className={cn(
          "flex flex-col items-start justify-between rounded-md border border-dashed border-border/80 bg-muted/25 px-2.5 py-2 text-left min-h-[60px] transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring hover:border-foreground/30 hover:bg-muted/45",
          isSelected && "ring-2 ring-primary border-primary/60 bg-primary/5",
          isDimmed && "opacity-35"
        )}
      >
        <span className="inline-flex items-center gap-1 text-[10px] font-mono text-muted-foreground">
          <span
            className={cn(
              "h-1.5 w-1.5 rounded-full shrink-0",
              side === "left" ? "bg-indigo-500/40" : "bg-teal-500/40"
            )}
            aria-hidden="true"
          />
          {batchLabel}
        </span>
        <span className="text-[11px] text-muted-foreground/80">Empty</span>
      </button>
    )
  }

  const stateClasses =
    mark === "Present"
      ? "border-emerald-500/40 bg-emerald-500/[0.08] hover:border-emerald-600/60"
      : mark === "Absent"
      ? "border-rose-500/40 bg-rose-500/[0.08] hover:border-rose-600/60"
      : "border-border bg-card hover:border-foreground/30 hover:bg-muted/35"

  const markDot =
    mark === "Present"
      ? "bg-emerald-600 dark:bg-emerald-400"
      : mark === "Absent"
      ? "bg-rose-600 dark:bg-rose-400"
      : "bg-foreground/30"

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-label={`Desk ${seatLabel} ${batchLabel}, ${student.name}, roll ${student.roll_number}, ${mark ?? "unmarked"}`}
      aria-pressed={isSelected}
      className={cn(
        "group flex flex-col items-start justify-between rounded-md border px-2.5 py-2 text-left min-h-[60px] transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring",
        stateClasses,
        isMatch && "ring-2 ring-primary border-primary bg-primary/[0.07]",
        isSelected && "ring-2 ring-foreground/80 border-foreground/60",
        isDimmed && "opacity-30"
      )}
    >
      <div className="flex items-center justify-between gap-1.5 w-full">
        <span className="inline-flex items-center gap-1 text-[10px] font-mono text-muted-foreground">
          <span
            className={cn(
              "h-1.5 w-1.5 rounded-full shrink-0",
              side === "left"
                ? "bg-indigo-600 dark:bg-indigo-400"
                : "bg-teal-600 dark:bg-teal-400"
            )}
            aria-hidden="true"
          />
          {batchLabel}
        </span>
        <span className="inline-flex items-center gap-1 shrink-0">
          {student.override && (
            <span
              className="h-1.5 w-1.5 rounded-full bg-primary"
              title="HOD override"
              aria-label="HOD override"
            />
          )}
          {student.is_borderline && !student.override && (
            <span
              className="h-1.5 w-1.5 rounded-full bg-amber-500 dark:bg-amber-400"
              title="Borderline attendance"
              aria-label="Borderline attendance"
            />
          )}
          <span
            className={cn("h-1.5 w-1.5 rounded-full shrink-0", markDot)}
            aria-hidden="true"
          />
        </span>
      </div>

      <div className="w-full min-w-0 mt-1">
        <div
          className={cn(
            "font-mono tabular-nums text-[11px] font-semibold tracking-tight leading-tight whitespace-nowrap",
            mark === "Present"
              ? "text-emerald-900 dark:text-emerald-200"
              : mark === "Absent"
              ? "text-rose-900 dark:text-rose-200 line-through"
              : "text-foreground"
          )}
        >
          {student.roll_number}
        </div>
        <div className="text-[11px] text-muted-foreground leading-tight truncate mt-0.5">
          {student.name}
        </div>
        {student.class_name && (
          <div className="text-[9px] font-mono text-muted-foreground/80 truncate mt-0.5">
            {student.class_name}{student.year ? ` · Yr ${student.year}` : ""}
          </div>
        )}
      </div>
    </button>
  )
}

export function SeatHallGrid({
  roomId,
  roomNumber,
  seats,
  marks,
  searchQuery,
  statusFilter,
  selectedKey,
  onSelectSeat,
  columnsPerRow = 2,
}: {
  roomId: number
  roomNumber: string
  seats: HallSeat[]
  marks: Record<number, SeatMark>
  searchQuery: string
  statusFilter: "all" | "present" | "absent" | "unmarked"
  selectedKey: string | null
  onSelectSeat: (info: SelectedSeatInfo) => void
  columnsPerRow?: number
}) {
  const prefersReduced = useReducedMotion()
  const q = searchQuery.trim()
  const hasFilter = q.length > 0 || statusFilter !== "all"

  const sortedSeats = [...seats].sort((a, b) => {
    const na = Number(a.seat_number)
    const nb = Number(b.seat_number)
    if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb
    return String(a.seat_number ?? a.id).localeCompare(String(b.seat_number ?? b.id), undefined, {
      numeric: true,
    })
  })

  const rows: HallSeat[][] = []
  for (let i = 0; i < sortedSeats.length; i += columnsPerRow) {
    rows.push(sortedSeats.slice(i, i + columnsPerRow))
  }

  return (
    <div className="space-y-4">
      {/* Front of Hall / Invigilator Orientation Bar */}
      <div className="flex flex-col items-center gap-1.5 pb-1">
        <div className="w-full max-w-md rounded-md border border-border bg-muted/45 px-4 py-1.5 text-center">
          <span className="text-[11px] font-medium text-muted-foreground tracking-wide">
            Front of hall · Invigilator desk & board
          </span>
        </div>
      </div>

      {/* Column Headers (visible on desktop/tablet matching bench columns) */}
      <div className="hidden md:grid grid-cols-[2.25rem_minmax(0,1fr)] gap-3 items-center px-1">
        <span />
        <div
          className="grid gap-3"
          style={{ gridTemplateColumns: `repeat(${columnsPerRow}, minmax(0, 1fr))` }}
        >
          {Array.from({ length: columnsPerRow }).map((_, colIdx) => (
            <div
              key={colIdx}
              className="text-center text-[11px] font-mono text-muted-foreground"
            >
              Column {colIdx + 1}
            </div>
          ))}
        </div>
      </div>

      {/* Hall Rows */}
      <div className="space-y-2.5 overflow-x-auto pb-1">
        {rows.map((rowSeats, rowIdx) => {
          const rowLabel = rowIndexToLabel(rowIdx)
          return (
            <div
              key={`${roomId}-row-${rowLabel}`}
              className="grid grid-cols-[2.25rem_minmax(0,1fr)] gap-2.5 sm:gap-3 items-stretch"
            >
              {/* Row Label */}
              <div className="flex items-center justify-center rounded-md bg-muted/50 border border-border/70 text-xs font-mono font-semibold text-muted-foreground">
                {rowLabel}
              </div>

              {/* Desks in Row */}
              <div
                className={cn(
                  "grid grid-cols-1 gap-2.5 sm:gap-3",
                  columnsPerRow >= 4
                    ? "sm:grid-cols-2 lg:grid-cols-4"
                    : columnsPerRow >= 3
                    ? "sm:grid-cols-2 lg:grid-cols-3"
                    : "md:grid-cols-2"
                )}
              >
                {rowSeats.map((seat, colIdx) => {
                  const flatIndex = rowIdx * columnsPerRow + colIdx
                  const seatLabel = seat.seat_number || String(flatIndex + 1)
                  const leftMark = seat.left
                    ? (marks[seat.left.id] ?? (seat.left_status as SeatMark) ?? null)
                    : null
                  const rightMark = seat.right
                    ? (marks[seat.right.id] ?? (seat.right_status as SeatMark) ?? null)
                    : null

                  const leftMatch = matchesSearch(seat.left, q)
                  const rightMatch = matchesSearch(seat.right, q)
                  const leftFilterOk = matchesStatusFilter(seat.left, leftMark, statusFilter)
                  const rightFilterOk = matchesStatusFilter(seat.right, rightMark, statusFilter)

                  const leftDimmed = hasFilter && !(q ? leftMatch && leftFilterOk : leftFilterOk)
                  const rightDimmed = hasFilter && !(q ? rightMatch && rightFilterOk : rightFilterOk)

                  return (
                    <motion.div
                      key={seat.id}
                      initial={prefersReduced ? false : { opacity: 0, y: 4 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{
                        duration: 0.2,
                        delay: prefersReduced ? 0 : Math.min(flatIndex * 0.015, 0.24),
                        ease: DASHBOARD_EASE,
                      }}
                      className="rounded-lg border border-border/80 bg-muted/20 p-2 space-y-1.5"
                    >
                      <div className="flex items-center justify-between px-0.5 text-[10px] font-mono text-muted-foreground">
                        <span>
                          Desk {rowLabel}
                          {colIdx + 1} · #{seatLabel}
                        </span>
                        <span className="tabular-nums">
                          {(seat.left ? 1 : 0) + (seat.right ? 1 : 0)}/2
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        <SeatSlotButton
                          side="left"
                          batchLabel="B1"
                          seatLabel={seatLabel}
                          student={seat.left}
                          mark={leftMark}
                          isSelected={selectedKey === `${seat.id}-left`}
                          isMatch={leftMatch && leftFilterOk}
                          isDimmed={leftDimmed}
                          onSelect={() =>
                            onSelectSeat({
                              seatId: seat.id,
                              roomId,
                              roomNumber,
                              seatNumber: seatLabel,
                              rowLabel,
                              colIndex: colIdx + 1,
                              side: "left",
                              batchLabel: "B1",
                              student: seat.left,
                              mark: leftMark,
                            })
                          }
                        />
                        <SeatSlotButton
                          side="right"
                          batchLabel="B2"
                          seatLabel={seatLabel}
                          student={seat.right}
                          mark={rightMark}
                          isSelected={selectedKey === `${seat.id}-right`}
                          isMatch={rightMatch && rightFilterOk}
                          isDimmed={rightDimmed}
                          onSelect={() =>
                            onSelectSeat({
                              seatId: seat.id,
                              roomId,
                              roomNumber,
                              seatNumber: seatLabel,
                              rowLabel,
                              colIndex: colIdx + 1,
                              side: "right",
                              batchLabel: "B2",
                              student: seat.right,
                              mark: rightMark,
                            })
                          }
                        />
                      </div>
                    </motion.div>
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
