"use client"

import { useEffect, useRef } from "react"
import { animate, motion, useMotionValue, useReducedMotion } from "motion/react"
import { cn } from "@/lib/utils"

export const DASHBOARD_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1]

export function RevealItem({
  children,
  delay = 0,
  className,
}: {
  children: React.ReactNode
  delay?: number
  className?: string
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, delay, ease: DASHBOARD_EASE }}
      className={className}
    >
      {children}
    </motion.div>
  )
}

export function AnimatedNumber({
  value,
  decimals = 0,
  suffix = "",
  className,
}: {
  value: number
  decimals?: number
  suffix?: string
  className?: string
}) {
  const prefersReduced = useReducedMotion()
  const ref = useRef<HTMLSpanElement>(null)
  const motionVal = useMotionValue(0)
  const prevRef = useRef<number>(0)

  const format = (n: number) =>
    decimals > 0
      ? n.toFixed(decimals)
      : Math.round(n).toLocaleString("en-IN")

  useEffect(() => {
    const el = ref.current
    if (!el) return

    const formatNum = (n: number) =>
      decimals > 0
        ? n.toFixed(decimals)
        : Math.round(n).toLocaleString("en-IN")

    if (prefersReduced) {
      motionVal.set(value)
      el.textContent = `${formatNum(value)}${suffix}`
      prevRef.current = value
      return
    }

    const from = prevRef.current
    motionVal.set(from)
    el.textContent = `${formatNum(from)}${suffix}`

    const controls = animate(motionVal, value, {
      duration: 0.55,
      ease: DASHBOARD_EASE,
      onUpdate: (latest) => {
        if (ref.current) {
          ref.current.textContent = `${formatNum(latest)}${suffix}`
        }
      },
    })
    prevRef.current = value

    return () => controls.stop()
  }, [value, decimals, suffix, prefersReduced, motionVal])

  return (
    <span ref={ref} className={cn("font-mono tabular-nums", className)}>
      {format(value)}
      {suffix}
    </span>
  )
}

export interface RingSegment {
  label: string
  value: number
  colorClass: string
}

export function DonutRing({
  segments,
  size = 128,
  strokeWidth = 12,
  centerValue,
  centerLabel,
  className,
}: {
  segments: RingSegment[]
  size?: number
  strokeWidth?: number
  centerValue: React.ReactNode
  centerLabel: string
  className?: string
}) {
  const prefersReduced = useReducedMotion()
  const radius = (size - strokeWidth) / 2
  const circumference = 2 * Math.PI * radius
  const total = segments.reduce((sum, s) => sum + Math.max(0, s.value), 0)

  let offset = 0
  const arcs = segments
    .filter((s) => s.value > 0)
    .map((s) => {
      const fraction = total > 0 ? s.value / total : 0
      const length = fraction * circumference
      const dashOffset = -offset
      offset += length
      return { ...s, length, dashOffset, fraction }
    })

  return (
    <div
      className={cn("relative inline-flex items-center justify-center shrink-0", className)}
      style={{ width: size, height: size }}
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className="-rotate-90"
        aria-hidden="true"
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          className="stroke-muted"
        />
        {arcs.map((arc) => (
          <motion.circle
            key={arc.label}
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            strokeWidth={strokeWidth}
            strokeLinecap={arcs.length === 1 ? "round" : "butt"}
            strokeDashoffset={arc.dashOffset}
            initial={
              prefersReduced
                ? { strokeDasharray: `${arc.length} ${circumference}` }
                : { strokeDasharray: `0 ${circumference}` }
            }
            animate={{ strokeDasharray: `${arc.length} ${circumference}` }}
            transition={{ duration: 0.55, ease: DASHBOARD_EASE }}
            className={arc.colorClass}
          />
        ))}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none">
        <div className="text-xl font-semibold tracking-tight text-foreground leading-none">
          {centerValue}
        </div>
        <div className="text-[11px] text-muted-foreground mt-1 leading-none">
          {centerLabel}
        </div>
      </div>
    </div>
  )
}

export function MeterBar({
  pct,
  colorClass,
  className,
}: {
  pct: number
  colorClass: string
  className?: string
}) {
  const prefersReduced = useReducedMotion()
  const clamped = Math.max(0, Math.min(100, pct))
  return (
    <div className={cn("h-1.5 w-full overflow-hidden rounded-full bg-muted", className)}>
      <motion.div
        initial={prefersReduced ? { scaleX: clamped / 100 } : { scaleX: 0 }}
        animate={{ scaleX: clamped / 100 }}
        transition={{ duration: 0.45, ease: DASHBOARD_EASE }}
        style={{ transformOrigin: "left" }}
        className={cn("h-full w-full rounded-full", colorClass)}
      />
    </div>
  )
}
