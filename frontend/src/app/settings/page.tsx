'use client'

import { useState, useEffect, useCallback } from 'react'
import Link from 'next/link'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select"
import { useToast } from "@/components/ui/use-toast"
import {
  Settings, Database, Server, RefreshCw, CheckCircle, XCircle,
  Users, ShieldOff, Pencil, Plus, Trash2, Building2, Calendar, Lock, Loader2, KeyRound,
} from 'lucide-react'
import { apiFetch, apiFetchJson, getApiErrorMessage, getCachedJson, onApiMutated } from '@/lib/api'
import { useAuth } from '@/lib/auth/context'
import { can, canAny } from '@/lib/permissions'
import { cn } from '@/lib/utils'

type AIProvider = { name: string; configured: boolean; hint?: string }
type HealthData = { ready: boolean; providers: AIProvider[] }
type SystemInfo = { classes: number; faculty: number; rooms: number; exams: number; environment?: string; dialect?: string }

type FacultyRow = {
  id: number
  name: string
  abbreviation: string | null
  department: string | null
  exempt_from_duty: boolean
  exempt_reason: string | null
  max_duties_per_day: number | null
}

type ClassRow = {
  id: number
  name: string
  branch: string
  year: number
  section: string | null
}

type RoomRow = {
  id: number
  room_number: string
  capacity: number | null
}

type ExamRow = {
  id: number
  label: string
  exam_date: string | null
  time_slot: string | null
  class_id: number | null
  class_name?: string | null
  year?: number | null
  display_name?: string | null
}

const EMPTY_FACULTY_DRAFT = {
  name: '',
  abbreviation: '',
  department: '',
  exempt_from_duty: false,
  exempt_reason: '',
  max_duties_per_day: '2',
}

const EMPTY_CLASS_DRAFT = {
  name: '',
  branch: '',
  year: '2',
  section: '',
}

const EMPTY_ROOM_DRAFT = {
  room_number: '',
  capacity: '60',
}

const EMPTY_EXAM_DRAFT = {
  label: '',
  class_id: '',
  exam_date: '',
  time_slot: '10:30-12:10',
}

function ConfirmDeleteDialog({
  open,
  title,
  description,
  busy,
  onCancel,
  onConfirm,
}: {
  open: boolean
  title: string
  description: string
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) onCancel() }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-destructive flex items-center gap-2">
            <Trash2 className="h-4 w-4 shrink-0" />
            {title}
          </DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel} disabled={busy}>Cancel</Button>
          <Button variant="destructive" onClick={onConfirm} disabled={busy} className="gap-1.5">
            {busy && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
            Delete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ── Faculty Management Tab ────────────────────────────────────────────────────
function FacultyTab({ canManage }: { canManage: boolean }) {
  const { toast } = useToast()
  const { session, loading: authLoading } = useAuth()
  const [faculty, setFaculty] = useState<FacultyRow[]>(() => getCachedJson<FacultyRow[]>('/faculty') ?? [])
  const [loading, setLoading] = useState(() => !getCachedJson<FacultyRow[]>('/faculty'))
  const [editing, setEditing] = useState<FacultyRow | null>(null)
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState({ ...EMPTY_FACULTY_DRAFT })
  const [deleteTarget, setDeleteTarget] = useState<FacultyRow | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const data = await apiFetchJson<FacultyRow[]>('/faculty', { bypassCache: true })
      setFaculty(data)
    } catch {
      // handled gracefully
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (authLoading || !session) return
    const cached = getCachedJson<FacultyRow[]>('/faculty')
    if (cached) {
      setFaculty(cached)
      setLoading(false)
    }
    load()
    return onApiMutated((ep) => {
      if (ep.startsWith('/faculty')) void load()
    })
  }, [authLoading, session, load])

  function resetModal() {
    setEditing(null)
    setAdding(false)
    setDraft({ ...EMPTY_FACULTY_DRAFT })
  }

  function openEdit(f: FacultyRow) {
    setAdding(false)
    setEditing(f)
    setDraft({
      name: f.name ?? '',
      abbreviation: f.abbreviation ?? '',
      department: f.department ?? '',
      exempt_from_duty: Boolean(f.exempt_from_duty),
      exempt_reason: f.exempt_reason ?? '',
      max_duties_per_day: String(f.max_duties_per_day ?? 2),
    })
  }

  function openAdd() {
    setEditing(null)
    setDraft({ ...EMPTY_FACULTY_DRAFT })
    setAdding(true)
  }

  async function save() {
    const trimmedName = draft.name.trim()
    if (!trimmedName) {
      toast({ title: 'Name is required', variant: 'destructive' })
      return
    }
    const maxDuties = Number(draft.max_duties_per_day)
    if (!Number.isInteger(maxDuties) || maxDuties < 0 || maxDuties > 10) {
      toast({
        title: 'Invalid max duties per day',
        description: 'Max duties per day must be a whole number between 0 and 10.',
        variant: 'destructive',
      })
      return
    }
    if (draft.exempt_from_duty && !draft.exempt_reason.trim()) {
      toast({
        title: 'Exemption reason required',
        description: 'Please enter a reason when marking a faculty member exempt from duty.',
        variant: 'destructive',
      })
      return
    }

    const payload = {
      name: trimmedName,
      abbreviation: draft.abbreviation.trim() || null,
      department: draft.department.trim() || null,
      exempt_from_duty: draft.exempt_from_duty,
      exempt_reason: draft.exempt_from_duty ? draft.exempt_reason.trim() : null,
      max_duties_per_day: maxDuties,
    }

    setBusy(true)
    try {
      if (adding) {
        await apiFetchJson('/faculty', { method: 'POST', body: JSON.stringify(payload) })
        toast({ title: 'Faculty added' })
      } else if (editing) {
        await apiFetchJson(`/faculty/${editing.id}`, { method: 'PATCH', body: JSON.stringify(payload) })
        toast({ title: 'Faculty updated' })
      }
      await load()
      resetModal()
    } catch (e) {
      toast({ title: 'Save failed', description: (e as Error).message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return
    setBusy(true)
    try {
      const res = await apiFetch(`/faculty/${deleteTarget.id}`, { method: 'DELETE' })
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not remove faculty member'))
      toast({ title: 'Faculty archived', description: `${deleteTarget.name} was soft-deleted.` })
      setDeleteTarget(null)
      await load()
    } catch (e) {
      toast({ title: 'Delete failed', description: (e as Error).message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  async function toggleExempt(f: FacultyRow) {
    if (!canManage) return
    const newExempt = !f.exempt_from_duty
    if (newExempt && !f.exempt_reason) {
      openEdit({ ...f, exempt_from_duty: true })
      return
    }
    try {
      await apiFetchJson(`/faculty/${f.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ exempt_from_duty: newExempt }),
      })
      await load()
    } catch (e) {
      toast({ title: 'Update failed', description: (e as Error).message, variant: 'destructive' })
    }
  }

  const dialogOpen = !!editing || adding

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Manage faculty exemptions, duty limits, and abbreviations used by the timetable and duty scheduler.
        </p>
        {canManage ? (
          <Button size="sm" onClick={openAdd} className="gap-2 shrink-0">
            <Plus className="h-3.5 w-3.5" /> Add faculty
          </Button>
        ) : (
          <Badge variant="secondary" className="text-xs">Read-only for your role</Badge>
        )}
      </div>

      <div className="rounded-xl border overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-muted/40 border-b">
            <tr>
              <th className="px-4 py-2.5 text-left font-semibold">Name</th>
              <th className="px-3 py-2.5 text-left font-semibold">Abbr</th>
              <th className="px-3 py-2.5 text-left font-semibold">Dept</th>
              <th className="px-3 py-2.5 text-center font-semibold">Max duties/day</th>
              <th className="px-3 py-2.5 text-center font-semibold">Exempt</th>
              {canManage && <th className="px-3 py-2.5 text-right font-semibold">Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y">
            {loading ? (
              <tr>
                <td colSpan={canManage ? 6 : 5} className="px-4 py-10 text-center text-xs text-muted-foreground">
                  Loading faculty roster...
                </td>
              </tr>
            ) : faculty.length === 0 ? (
              <tr>
                <td colSpan={canManage ? 6 : 5} className="px-4 py-12 text-center text-xs text-muted-foreground">
                  No active faculty members found.{canManage ? ' Click "Add faculty" to register one.' : ''}
                </td>
              </tr>
            ) : (
              faculty.map(f => (
                <tr key={f.id} className="hover:bg-muted/20 transition-colors">
                  <td className="px-4 py-2.5 font-medium">{f.name}</td>
                  <td className="px-3 py-2.5 font-mono text-xs text-muted-foreground">{f.abbreviation ?? '—'}</td>
                  <td className="px-3 py-2.5 text-muted-foreground text-xs">{f.department ?? '—'}</td>
                  <td className="px-3 py-2.5 text-center font-mono">{f.max_duties_per_day ?? 2}</td>
                  <td className="px-3 py-2.5 text-center">
                    {f.exempt_from_duty ? (
                      <button
                        type="button"
                        onClick={() => toggleExempt(f)}
                        disabled={!canManage}
                        title={f.exempt_reason ?? 'Exempt'}
                        className="inline-flex items-center gap-1 text-xs font-medium text-destructive hover:underline disabled:no-underline disabled:cursor-default"
                      >
                        <ShieldOff className="h-3.5 w-3.5" /> Exempt
                      </button>
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </td>
                  {canManage && (
                    <td className="px-3 py-2.5 text-right whitespace-nowrap space-x-1">
                      <Button variant="ghost" size="sm" onClick={() => openEdit(f)} className="h-7 gap-1">
                        <Pencil className="h-3 w-3" /> Edit
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setDeleteTarget(f)}
                        className="h-7 gap-1 text-muted-foreground hover:text-destructive"
                        aria-label={`Delete ${f.name}`}
                      >
                        <Trash2 className="h-3 w-3" /> Delete
                      </Button>
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <Dialog open={dialogOpen} onOpenChange={(next) => { if (!next && !busy) resetModal() }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{adding ? 'Add faculty member' : `Edit — ${editing?.name}`}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Name *</label>
              <Input
                id="fac-dialog-name"
                value={draft.name}
                onChange={e => setDraft(d => ({ ...d, name: e.target.value }))}
                placeholder="Prof. Full Name"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Abbreviation</label>
                <Input
                  id="fac-dialog-abbr"
                  value={draft.abbreviation}
                  onChange={e => setDraft(d => ({ ...d, abbreviation: e.target.value }))}
                  placeholder="e.g. VK"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Max duties / day (0–10)</label>
                <Input
                  id="fac-dialog-maxduty"
                  type="number"
                  min={0}
                  max={10}
                  value={draft.max_duties_per_day}
                  onChange={e => setDraft(d => ({ ...d, max_duties_per_day: e.target.value }))}
                />
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Department</label>
              <Input
                id="fac-dialog-dept"
                value={draft.department}
                onChange={e => setDraft(d => ({ ...d, department: e.target.value }))}
                placeholder="e.g. CSE"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground flex items-center gap-2 cursor-pointer">
                <input
                  id="fac-dialog-exempt"
                  type="checkbox"
                  className="rounded"
                  checked={draft.exempt_from_duty}
                  onChange={e => setDraft(d => ({ ...d, exempt_from_duty: e.target.checked }))}
                />
                Exempt from invigilation duty
              </label>
            </div>
            {draft.exempt_from_duty && (
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Exemption reason *</label>
                <Input
                  id="fac-dialog-exempt-reason"
                  value={draft.exempt_reason}
                  onChange={e => setDraft(d => ({ ...d, exempt_reason: e.target.value }))}
                  placeholder="e.g. HOD — excluded by department policy"
                />
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={resetModal} disabled={busy}>Cancel</Button>
            <Button id="fac-dialog-save" onClick={save} disabled={busy} className="gap-2">
              {busy && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDeleteDialog
        open={!!deleteTarget}
        title="Delete faculty member?"
        description={`This will archive "${deleteTarget?.name ?? ''}" and hide them from future duty assignments while preserving historical audit logs.`}
        busy={busy}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
      />
    </div>
  )
}

// ── Classes Management Tab ────────────────────────────────────────────────────
function ClassesTab({ canManage }: { canManage: boolean }) {
  const { toast } = useToast()
  const { session, loading: authLoading } = useAuth()
  const [classes, setClasses] = useState<ClassRow[]>(() => getCachedJson<ClassRow[]>('/classes') ?? [])
  const [loading, setLoading] = useState(() => !getCachedJson<ClassRow[]>('/classes'))
  const [editing, setEditing] = useState<ClassRow | null>(null)
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState({ ...EMPTY_CLASS_DRAFT })
  const [deleteTarget, setDeleteTarget] = useState<ClassRow | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const data = await apiFetchJson<ClassRow[]>('/classes', { bypassCache: true })
      setClasses(data)
    } catch {
      // handled gracefully
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (authLoading || !session) return
    const cached = getCachedJson<ClassRow[]>('/classes')
    if (cached) {
      setClasses(cached)
      setLoading(false)
    }
    load()
    return onApiMutated((ep) => {
      if (ep.startsWith('/classes')) void load()
    })
  }, [authLoading, session, load])

  function resetModal() {
    setEditing(null)
    setAdding(false)
    setDraft({ ...EMPTY_CLASS_DRAFT })
  }

  function openAdd() {
    setEditing(null)
    setDraft({ ...EMPTY_CLASS_DRAFT })
    setAdding(true)
  }

  function openEdit(c: ClassRow) {
    setAdding(false)
    setEditing(c)
    setDraft({
      name: c.name ?? '',
      branch: c.branch ?? '',
      year: String(c.year ?? 2),
      section: c.section ?? '',
    })
  }

  async function save() {
    const trimmedName = draft.name.trim()
    const trimmedBranch = draft.branch.trim()
    if (!trimmedName || !trimmedBranch) {
      toast({ title: 'Name and branch are required', variant: 'destructive' })
      return
    }
    const yearNum = Number(draft.year)
    if (!Number.isInteger(yearNum) || yearNum < 1 || yearNum > 4) {
      toast({
        title: 'Invalid year',
        description: 'Class year must be a whole number between 1 and 4.',
        variant: 'destructive',
      })
      return
    }

    const payload = {
      name: trimmedName,
      branch: trimmedBranch,
      year: yearNum,
      section: draft.section.trim() || null,
    }

    setBusy(true)
    try {
      if (adding) {
        await apiFetchJson('/classes', { method: 'POST', body: JSON.stringify(payload) })
        toast({ title: 'Class added' })
      } else if (editing) {
        await apiFetchJson(`/classes/${editing.id}`, { method: 'PATCH', body: JSON.stringify(payload) })
        toast({ title: 'Class updated' })
      }
      await load()
      resetModal()
    } catch (e) {
      toast({ title: 'Failed', description: (e as Error).message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return
    setBusy(true)
    try {
      const res = await apiFetch(`/classes/${deleteTarget.id}`, { method: 'DELETE' })
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not delete class'))
      toast({ title: 'Class archived', description: `${deleteTarget.name} was soft-deleted.` })
      setDeleteTarget(null)
      await load()
    } catch (e) {
      toast({ title: 'Delete failed', description: (e as Error).message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  const dialogOpen = !!editing || adding

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Classes define which students belong to which branch and year. Timetable entries are attached to a class.
        </p>
        {canManage ? (
          <Button size="sm" onClick={openAdd} className="gap-2 shrink-0">
            <Plus className="h-3.5 w-3.5" /> Add class
          </Button>
        ) : (
          <Badge variant="secondary" className="text-xs">Read-only for your role</Badge>
        )}
      </div>

      <div className="rounded-xl border overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-muted/40 border-b">
            <tr>
              <th className="px-4 py-2.5 text-left font-semibold">Name</th>
              <th className="px-4 py-2.5 text-left font-semibold">Branch</th>
              <th className="px-4 py-2.5 text-center font-semibold">Year</th>
              <th className="px-4 py-2.5 text-left font-semibold">Section</th>
              {canManage && <th className="px-4 py-2.5 text-right font-semibold">Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y">
            {loading ? (
              <tr>
                <td colSpan={canManage ? 5 : 4} className="px-4 py-10 text-center text-xs text-muted-foreground">
                  Loading classes...
                </td>
              </tr>
            ) : classes.length === 0 ? (
              <tr>
                <td colSpan={canManage ? 5 : 4} className="px-4 py-12 text-center text-xs text-muted-foreground">
                  No classes configured yet.{canManage ? ' Click "Add class" to create one.' : ''}
                </td>
              </tr>
            ) : (
              classes.map(c => (
                <tr key={c.id} className="hover:bg-muted/20 transition-colors">
                  <td className="px-4 py-2.5 font-mono font-medium">{c.name}</td>
                  <td className="px-4 py-2.5">{c.branch}</td>
                  <td className="px-4 py-2.5 text-center font-mono">{c.year}</td>
                  <td className="px-4 py-2.5 text-muted-foreground">{c.section ?? '—'}</td>
                  {canManage && (
                    <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-1">
                      <Button variant="ghost" size="sm" onClick={() => openEdit(c)} className="h-7 gap-1">
                        <Pencil className="h-3 w-3" /> Edit
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setDeleteTarget(c)}
                        className="h-7 gap-1 text-muted-foreground hover:text-destructive"
                        aria-label={`Delete ${c.name}`}
                      >
                        <Trash2 className="h-3 w-3" /> Delete
                      </Button>
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <Dialog open={dialogOpen} onOpenChange={(next) => { if (!next && !busy) resetModal() }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{adding ? 'Add class' : `Edit class — ${editing?.name}`}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Name * (e.g. CI-1 III)</label>
              <Input id="cls-name" value={draft.name} onChange={e => setDraft(d => ({ ...d, name: e.target.value }))} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Branch * (e.g. CI-1)</label>
                <Input id="cls-branch" value={draft.branch} onChange={e => setDraft(d => ({ ...d, branch: e.target.value }))} />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Year * (1–4)</label>
                <Input
                  id="cls-year"
                  type="number"
                  min={1}
                  max={4}
                  value={draft.year}
                  onChange={e => setDraft(d => ({ ...d, year: e.target.value }))}
                />
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Section (optional)</label>
              <Input id="cls-section" value={draft.section} onChange={e => setDraft(d => ({ ...d, section: e.target.value }))} placeholder="A / B" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={resetModal} disabled={busy}>Cancel</Button>
            <Button id="cls-add-btn" onClick={save} disabled={busy}>
              {busy && <RefreshCw className="h-3.5 w-3.5 animate-spin mr-1.5" />}
              {adding ? 'Add' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDeleteDialog
        open={!!deleteTarget}
        title="Delete class?"
        description={`This will archive "${deleteTarget?.name ?? ''}" and hide it from active selectors while preserving existing attendance records.`}
        busy={busy}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
      />
    </div>
  )
}

// ── Rooms Management Tab ──────────────────────────────────────────────────────
function RoomsTab({ canManage }: { canManage: boolean }) {
  const { toast } = useToast()
  const { session, loading: authLoading } = useAuth()
  const [rooms, setRooms] = useState<RoomRow[]>(() => getCachedJson<RoomRow[]>('/rooms') ?? [])
  const [loading, setLoading] = useState(() => !getCachedJson<RoomRow[]>('/rooms'))
  const [editing, setEditing] = useState<RoomRow | null>(null)
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState({ ...EMPTY_ROOM_DRAFT })
  const [deleteTarget, setDeleteTarget] = useState<RoomRow | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const data = await apiFetchJson<RoomRow[]>('/rooms', { bypassCache: true })
      setRooms(data)
    } catch {
      // handled gracefully
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (authLoading || !session) return
    const cached = getCachedJson<RoomRow[]>('/rooms')
    if (cached) {
      setRooms(cached)
      setLoading(false)
    }
    load()
    return onApiMutated((ep) => {
      if (ep.startsWith('/rooms')) void load()
    })
  }, [authLoading, session, load])

  function resetModal() {
    setEditing(null)
    setAdding(false)
    setDraft({ ...EMPTY_ROOM_DRAFT })
  }

  function openAdd() {
    setEditing(null)
    setDraft({ ...EMPTY_ROOM_DRAFT })
    setAdding(true)
  }

  function openEdit(r: RoomRow) {
    setAdding(false)
    setEditing(r)
    setDraft({
      room_number: r.room_number ?? '',
      capacity: String(r.capacity ?? 60),
    })
  }

  async function save() {
    const trimmedRoom = draft.room_number.trim()
    if (!trimmedRoom) {
      toast({ title: 'Room number is required', variant: 'destructive' })
      return
    }
    const cap = Number(draft.capacity)
    if (!Number.isInteger(cap) || cap <= 0) {
      toast({
        title: 'Invalid capacity',
        description: 'Room capacity must be a positive whole number (> 0).',
        variant: 'destructive',
      })
      return
    }

    const payload = { room_number: trimmedRoom, capacity: cap }

    setBusy(true)
    try {
      if (adding) {
        await apiFetchJson('/rooms', { method: 'POST', body: JSON.stringify(payload) })
        toast({ title: 'Room added' })
      } else if (editing) {
        await apiFetchJson(`/rooms/${editing.id}`, { method: 'PATCH', body: JSON.stringify(payload) })
        toast({ title: 'Room updated' })
      }
      await load()
      resetModal()
    } catch (e) {
      toast({ title: 'Save failed', description: (e as Error).message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return
    setBusy(true)
    try {
      const res = await apiFetch(`/rooms/${deleteTarget.id}`, { method: 'DELETE' })
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not delete room'))
      toast({ title: 'Room archived', description: `Room ${deleteTarget.room_number} was soft-deleted.` })
      setDeleteTarget(null)
      await load()
    } catch (e) {
      toast({ title: 'Delete failed', description: (e as Error).message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  const dialogOpen = !!editing || adding

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Configure examination halls and seating capacities used by Seat Map generation and Duty Scheduler.
        </p>
        {canManage && (
          <Button size="sm" onClick={openAdd} className="gap-2 shrink-0">
            <Plus className="h-3.5 w-3.5" /> Add room
          </Button>
        )}
      </div>

      <div className="rounded-xl border overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-muted/40 border-b">
            <tr>
              <th className="px-4 py-2.5 text-left font-semibold">Room Number</th>
              <th className="px-4 py-2.5 text-center font-semibold">Seating Capacity</th>
              {canManage && <th className="px-4 py-2.5 text-right font-semibold">Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y">
            {loading ? (
              <tr>
                <td colSpan={canManage ? 3 : 2} className="px-4 py-10 text-center text-xs text-muted-foreground">
                  Loading rooms...
                </td>
              </tr>
            ) : rooms.length === 0 ? (
              <tr>
                <td colSpan={canManage ? 3 : 2} className="px-4 py-12 text-center text-xs text-muted-foreground">
                  No rooms configured yet.{canManage ? ' Click "Add room" to register an exam hall.' : ''}
                </td>
              </tr>
            ) : (
              rooms.map(r => (
                <tr key={r.id} className="hover:bg-muted/20 transition-colors">
                  <td className="px-4 py-2.5 font-mono font-medium">Room {r.room_number}</td>
                  <td className="px-4 py-2.5 text-center font-mono">{r.capacity ?? '—'}</td>
                  {canManage && (
                    <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-1">
                      <Button variant="ghost" size="sm" onClick={() => openEdit(r)} className="h-7 gap-1">
                        <Pencil className="h-3 w-3" /> Edit
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setDeleteTarget(r)}
                        className="h-7 gap-1 text-muted-foreground hover:text-destructive"
                        aria-label={`Delete Room ${r.room_number}`}
                      >
                        <Trash2 className="h-3 w-3" /> Delete
                      </Button>
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <Dialog open={dialogOpen} onOpenChange={(next) => { if (!next && !busy) resetModal() }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{adding ? 'Add examination room' : `Edit — Room ${editing?.room_number}`}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Room number *</label>
              <Input
                id="room-dialog-number"
                value={draft.room_number}
                onChange={e => setDraft(d => ({ ...d, room_number: e.target.value }))}
                placeholder="e.g. 104 or LH-1"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Capacity * (&gt; 0)</label>
              <Input
                id="room-dialog-capacity"
                type="number"
                min={1}
                value={draft.capacity}
                onChange={e => setDraft(d => ({ ...d, capacity: e.target.value }))}
                placeholder="60"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={resetModal} disabled={busy}>Cancel</Button>
            <Button id="room-dialog-save" onClick={save} disabled={busy} className="gap-2">
              {busy && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
              {adding ? 'Add room' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDeleteDialog
        open={!!deleteTarget}
        title="Delete room?"
        description={`This will archive Room ${deleteTarget?.room_number ?? ''} so it is excluded from new seating and duty allocations.`}
        busy={busy}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
      />
    </div>
  )
}

// ── Exams Management Tab ──────────────────────────────────────────────────────
function ExamsTab({ canManage }: { canManage: boolean }) {
  const { toast } = useToast()
  const { session, loading: authLoading } = useAuth()
  const [exams, setExams] = useState<ExamRow[]>(() => getCachedJson<ExamRow[]>('/mst/exams') ?? [])
  const [classes, setClasses] = useState<ClassRow[]>(() => getCachedJson<ClassRow[]>('/classes') ?? [])
  const [loading, setLoading] = useState(() => !getCachedJson<ExamRow[]>('/mst/exams'))
  const [editing, setEditing] = useState<ExamRow | null>(null)
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState({ ...EMPTY_EXAM_DRAFT })
  const [deleteTarget, setDeleteTarget] = useState<ExamRow | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const [eData, cData] = await Promise.all([
        apiFetchJson<ExamRow[]>('/mst/exams', { bypassCache: true }),
        apiFetchJson<ClassRow[]>('/classes', { bypassCache: true }),
      ])
      setExams(eData)
      setClasses(cData)
    } catch {
      // handled gracefully
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (authLoading || !session) return
    const ce = getCachedJson<ExamRow[]>('/mst/exams')
    const cc = getCachedJson<ClassRow[]>('/classes')
    if (ce) {
      setExams(ce)
      setLoading(false)
    }
    if (cc) setClasses(cc)
    load()
    return onApiMutated((ep) => {
      if (ep.startsWith('/mst/exams') || ep.startsWith('/classes')) void load()
    })
  }, [authLoading, session, load])

  function resetModal() {
    setEditing(null)
    setAdding(false)
    setDraft({ ...EMPTY_EXAM_DRAFT })
  }

  function openAdd() {
    setEditing(null)
    setDraft({ ...EMPTY_EXAM_DRAFT })
    setAdding(true)
  }

  function openEdit(ex: ExamRow) {
    setAdding(false)
    setEditing(ex)
    setDraft({
      label: ex.label ?? '',
      class_id: ex.class_id != null ? String(ex.class_id) : '',
      exam_date: ex.exam_date ?? '',
      time_slot: ex.time_slot ?? '10:30-12:10',
    })
  }

  async function save() {
    const trimmedLabel = draft.label.trim()
    if (!trimmedLabel) {
      toast({ title: 'Exam label is required', variant: 'destructive' })
      return
    }
    if (!draft.class_id) {
      toast({ title: 'Class selection is required', variant: 'destructive' })
      return
    }
    if (!draft.exam_date) {
      toast({ title: 'Exam date is required', variant: 'destructive' })
      return
    }
    if (!draft.time_slot.trim()) {
      toast({ title: 'Time slot is required', variant: 'destructive' })
      return
    }

    const payload = {
      label: trimmedLabel,
      class_id: Number(draft.class_id),
      exam_date: draft.exam_date,
      time_slot: draft.time_slot.trim(),
    }

    setBusy(true)
    try {
      if (adding) {
        await apiFetchJson('/mst/exams', { method: 'POST', body: JSON.stringify(payload) })
        toast({ title: 'Exam scheduled' })
      } else if (editing) {
        await apiFetchJson(`/mst/exams/${editing.id}`, { method: 'PATCH', body: JSON.stringify(payload) })
        toast({ title: 'Exam updated' })
      }
      await load()
      resetModal()
    } catch (e) {
      toast({ title: 'Save failed', description: (e as Error).message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return
    setBusy(true)
    try {
      const res = await apiFetch(`/mst/exams/${deleteTarget.id}`, { method: 'DELETE' })
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not delete exam'))
      toast({ title: 'Exam archived', description: `${deleteTarget.display_name || deleteTarget.label} was soft-deleted.` })
      setDeleteTarget(null)
      await load()
    } catch (e) {
      toast({ title: 'Delete failed', description: (e as Error).message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  const selectedClass = classes.find((c) => String(c.id) === draft.class_id) ?? null
  const dialogOpen = !!editing || adding

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Manage MST examination slots. Dates and time slots drive clash checks in the Timetable and Duty Scheduler.
        </p>
        {canManage && (
          <Button size="sm" onClick={openAdd} className="gap-2 shrink-0">
            <Plus className="h-3.5 w-3.5" /> Add exam
          </Button>
        )}
      </div>

      <div className="rounded-xl border overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-muted/40 border-b">
            <tr>
              <th className="px-4 py-2.5 text-left font-semibold">Exam</th>
              <th className="px-3 py-2.5 text-left font-semibold">Class</th>
              <th className="px-3 py-2.5 text-left font-semibold">Date</th>
              <th className="px-3 py-2.5 text-left font-semibold">Time Slot</th>
              {canManage && <th className="px-3 py-2.5 text-right font-semibold">Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y">
            {loading ? (
              <tr>
                <td colSpan={canManage ? 5 : 4} className="px-4 py-10 text-center text-xs text-muted-foreground">
                  Loading exams...
                </td>
              </tr>
            ) : exams.length === 0 ? (
              <tr>
                <td colSpan={canManage ? 5 : 4} className="px-4 py-12 text-center text-xs text-muted-foreground">
                  No examinations scheduled yet.{canManage ? ' Click "Add exam" to create an exam slot.' : ''}
                </td>
              </tr>
            ) : (
              exams.map(ex => {
                const clsName = ex.class_name || classes.find(c => c.id === ex.class_id)?.name || 'All Classes'
                return (
                  <tr key={ex.id} className="hover:bg-muted/20 transition-colors">
                    <td className="px-4 py-2.5 font-medium">{ex.label}</td>
                    <td className="px-3 py-2.5 text-muted-foreground text-xs">{clsName}</td>
                    <td className="px-3 py-2.5 font-mono text-xs">{ex.exam_date ?? 'Not set'}</td>
                    <td className="px-3 py-2.5 font-mono text-xs">{ex.time_slot ?? 'Not set'}</td>
                    {canManage && (
                      <td className="px-3 py-2.5 text-right whitespace-nowrap space-x-1">
                        <Button variant="ghost" size="sm" onClick={() => openEdit(ex)} className="h-7 gap-1">
                          <Pencil className="h-3 w-3" /> Edit
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setDeleteTarget(ex)}
                          className="h-7 gap-1 text-muted-foreground hover:text-destructive"
                          aria-label={`Delete ${ex.display_name || ex.label}`}
                        >
                          <Trash2 className="h-3 w-3" /> Delete
                        </Button>
                      </td>
                    )}
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>

      <Dialog open={dialogOpen} onOpenChange={(next) => { if (!next && !busy) resetModal() }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{adding ? 'Add MST exam slot' : `Edit exam — ${editing?.display_name || editing?.label}`}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Exam label *</label>
                <Input
                  id="exam-dialog-label"
                  value={draft.label}
                  onChange={e => setDraft(d => ({ ...d, label: e.target.value }))}
                  placeholder="e.g. MST-1"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Class *</label>
                <Select
                  value={draft.class_id || null}
                  onValueChange={(v) => setDraft(d => ({ ...d, class_id: v ?? '' }))}
                >
                  <SelectTrigger id="exam-dialog-class" className="w-full h-9 text-xs">
                    <SelectValue placeholder="Select class...">
                      {selectedClass
                        ? `${selectedClass.name} (Yr ${selectedClass.year})`
                        : undefined}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {classes.map(c => (
                      <SelectItem key={c.id} value={String(c.id)} className="text-xs">
                        {c.name} (Yr {c.year})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Exam date *</label>
                <Input
                  id="exam-dialog-date"
                  type="date"
                  value={draft.exam_date}
                  onChange={e => setDraft(d => ({ ...d, exam_date: e.target.value }))}
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Time slot *</label>
                <Input
                  id="exam-dialog-slot"
                  value={draft.time_slot}
                  onChange={e => setDraft(d => ({ ...d, time_slot: e.target.value }))}
                  placeholder="10:30-12:10"
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {['10:30-12:10', '09:30-12:30', '13:50-15:30'].map((slot) => (
                <button
                  key={slot}
                  type="button"
                  onClick={() => setDraft(d => ({ ...d, time_slot: slot }))}
                  className="text-[11px] font-mono px-2 py-0.5 rounded bg-muted hover:bg-muted/80 text-muted-foreground transition-colors"
                >
                  {slot}
                </button>
              ))}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={resetModal} disabled={busy}>Cancel</Button>
            <Button id="exam-dialog-save" onClick={save} disabled={busy} className="gap-2">
              {busy && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
              {adding ? 'Create exam' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDeleteDialog
        open={!!deleteTarget}
        title="Delete exam slot?"
        description={`This will archive "${deleteTarget?.display_name || deleteTarget?.label || ''}" and remove it from active exam pickers.`}
        busy={busy}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
      />
    </div>
  )
}

// ── System Status Tab ─────────────────────────────────────────────────────────
function SystemTab() {
  const { session, loading: authLoading } = useAuth()
  const [health, setHealth] = useState<HealthData | null>(() => getCachedJson<HealthData>('/ai/health'))
  const [info, setInfo] = useState<SystemInfo | null>(() => {
    const c = getCachedJson<unknown[]>('/classes')
    const f = getCachedJson<unknown[]>('/faculty')
    const r = getCachedJson<unknown[]>('/rooms')
    const e = getCachedJson<unknown[]>('/mst/exams')
    if (c && f && r && e) {
      return { classes: c.length, faculty: f.length, rooms: r.length, exams: e.length }
    }
    return null
  })
  const [loading, setLoading] = useState<boolean>(() => {
    return !(
      getCachedJson('/classes') &&
      getCachedJson('/faculty') &&
      getCachedJson('/rooms') &&
      getCachedJson('/mst/exams')
    )
  })
  const [refreshing, setRefreshing] = useState(false)
  const [thresholdPct, setThresholdPct] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)

  const loadAll = useCallback(async (isManual = false) => {
    if (authLoading || !session) return
    if (isManual) setRefreshing(true)
    else setLoading((prev) => prev && !info)
    setError(null)
    try {
      const [sysRes, healthRes, classesRes, facultyRes, roomsRes, examsRes, eligRes] = await Promise.all([
        apiFetch('/health', { bypassCache: true }),
        apiFetch('/ai/health', { bypassCache: true }),
        apiFetch('/classes', { bypassCache: true }),
        apiFetch('/faculty', { bypassCache: true }),
        apiFetch('/rooms', { bypassCache: true }),
        apiFetch('/mst/exams', { bypassCache: true }),
        apiFetch('/eligibility/settings', { bypassCache: true }).catch(() => null),
      ])

      if (!sysRes.ok) {
        throw new Error(await getApiErrorMessage(sysRes, 'Backend health check failed'))
      }

      const [sysJson, healthJson, classesJson, facultyJson, roomsJson, examsJson] = await Promise.all([
        sysRes.json(),
        healthRes.ok ? healthRes.json() : null,
        classesRes.ok ? classesRes.json() : [],
        facultyRes.ok ? facultyRes.json() : [],
        roomsRes.ok ? roomsRes.json() : [],
        examsRes.ok ? examsRes.json() : [],
      ])

      if (healthJson) setHealth(healthJson)
      if (eligRes?.ok) { const cfg = await eligRes.json().catch(() => null); if (cfg?.threshold_pct) setThresholdPct(cfg.threshold_pct) }
      setInfo({
        classes: Array.isArray(classesJson) ? classesJson.length : 0,
        faculty: Array.isArray(facultyJson) ? facultyJson.length : 0,
        rooms: Array.isArray(roomsJson) ? roomsJson.length : 0,
        exams: Array.isArray(examsJson) ? examsJson.length : 0,
        environment: sysJson?.environment,
        dialect: sysJson?.database_dialect,
      })
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Cannot reach backend API — verify server status')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, session])

  useEffect(() => {
    if (authLoading || !session) return
    void loadAll(false)
    return onApiMutated(() => {
      void loadAll(false)
    })
  }, [authLoading, session, loadAll])

  return (
    <div className="space-y-6">
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Server className="h-4 w-4" /> Backend Connection
            </CardTitle>
            <CardDescription>FastAPI backend service</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {loading && !info ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground py-2">
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                <span>Checking backend status...</span>
              </div>
            ) : error && !info ? (
              <div className="flex items-center gap-2 text-sm text-red-600 dark:text-red-400">
                <XCircle className="h-4 w-4 shrink-0" />
                <span>Cannot reach backend API — {error}</span>
              </div>
            ) : info ? (
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-sm text-emerald-600 dark:text-emerald-400 font-medium">
                  <CheckCircle className="h-4 w-4" /> Connected
                  {info.dialect && (
                    <Badge variant="outline" className="text-[10px] font-mono ml-1">
                      {info.dialect}
                    </Badge>
                  )}
                </div>
                {error && (
                  <p className="text-xs text-amber-600 dark:text-amber-400">
                    Last refresh failed: {error}
                  </p>
                )}
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm text-muted-foreground">
                  <span>Classes</span><span className="font-mono font-medium text-foreground">{info.classes}</span>
                  <span>Faculty</span><span className="font-mono font-medium text-foreground">{info.faculty}</span>
                  <span>Rooms</span><span className="font-mono font-medium text-foreground">{info.rooms}</span>
                  <span>MST Exams</span><span className="font-mono font-medium text-foreground">{info.exams}</span>
                </div>
              </div>
            ) : null}
            <Button variant="outline" size="sm" onClick={() => loadAll(true)} disabled={refreshing}>
              <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${refreshing ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Database className="h-4 w-4" /> AI Providers
            </CardTitle>
            <CardDescription>Configure API keys in backend environment to enable AI</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {health ? (
              health.providers.map(p => (
                <div key={p.name} className="flex items-start gap-2">
                  {p.configured
                    ? <CheckCircle className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
                    : <XCircle className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
                  }
                  <div>
                    <span className="text-sm font-medium capitalize">{p.name}</span>
                    <Badge className="ml-2 text-[10px]" variant={p.configured ? 'default' : 'secondary'}>
                      {p.configured ? 'Active' : 'Not set'}
                    </Badge>
                    {p.hint && <p className="text-xs text-muted-foreground mt-0.5">{p.hint}</p>}
                  </div>
                </div>
              ))
            ) : (
              <p className="text-sm text-muted-foreground">Checking AI provider status...</p>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Eligibility Rules</CardTitle>
          <CardDescription>These thresholds govern automatic eligibility computation after each upload.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-3 sm:grid-cols-3">
            {[
              { label: 'Eligible threshold', value: thresholdPct ? `>= ${thresholdPct}%` : 'Loading…', desc: 'Overall attendance required to sit the exam' },
              { label: 'Borderline zone', value: thresholdPct ? `${Math.max(0, thresholdPct - 5)}–${thresholdPct - 0.1}%` : 'Loading…', desc: 'HOD review required before final decision' },
              { label: 'Not eligible', value: thresholdPct ? `< ${Math.max(0, thresholdPct - 5)}%` : 'Loading…', desc: 'Student is barred unless HOD grants an override' },
            ].map(rule => (
              <div key={rule.label} className="rounded-lg border p-4 space-y-1">
                <div className="text-xs text-muted-foreground font-medium uppercase tracking-wide">{rule.label}</div>
                <div className="text-xl font-bold font-mono">{rule.value}</div>
                <div className="text-xs text-muted-foreground">{rule.desc}</div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">VT / Follow-up Rule</CardTitle>
          <CardDescription>Rule: absent-both-mst-v1</CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            A student is marked Compulsory VT if they were absent in <strong>both</strong> MST-1 and MST-2.
            Appearing in at least one exam removes the VT requirement.
            An approved absence (medical, HOD override) does <em>not</em> exempt from VT — it only affects eligibility bookkeeping.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Data Flow</CardTitle>
          <CardDescription>How the pieces connect end-to-end</CardDescription>
        </CardHeader>
        <CardContent>
          <ol className="space-y-2 text-sm text-muted-foreground list-decimal pl-5">
            <li><strong className="text-foreground">Upload Attendance</strong> — import Excel sheets (.xlsx). Each subject sheet data is stored per student.</li>
            <li><strong className="text-foreground">Eligibility</strong> — automatically computed from the latest records. View and HOD-override here.</li>
            <li><strong className="text-foreground">Seating Arrangement</strong> — create exams + rooms, generate seating (B1/B2 interleaved), mark attendance during exam.</li>
            <li><strong className="text-foreground">MST Roll Call</strong> — alternative list-based roll-call view, syncs the same attendance records.</li>
            <li><strong className="text-foreground">VT / Follow-up</strong> — auto-calculated after marking. Export as Excel or PDF.</li>
            <li><strong className="text-foreground">Duty Scheduler</strong> — auto-assigns free faculty to rooms based on timetable data.</li>
            <li><strong className="text-foreground">Timetable</strong> — enter class schedules for all years; view faculty free-busy grid for clash detection.</li>
            <li><strong className="text-foreground">AI Assistant</strong> — query data or propose writes in plain English (all writes need confirmation).</li>
          </ol>
        </CardContent>
      </Card>
    </div>
  )
}

type UserAccountRow = {
  id: number
  email: string | null
  name: string
  role: string
  faculty_id: number | null
  faculty_name: string | null
  supabase_uid: string | null
  linked_status: 'active' | 'pending' | string
}

const ROLE_OPTIONS = [
  'FACULTY',
  'INVIGILATOR',
  'EXAM_COORDINATOR',
  'VIEWER',
  'ADMIN',
  'SUPER_ADMIN',
] as const

// ── Faculty Logins & Access Assignment Tab ────────────────────────────────────
function LoginsTab({
  canManage,
  currentRole,
}: {
  canManage: boolean
  currentRole: string | null | undefined
}) {
  const { toast } = useToast()
  const [users, setUsers] = useState<UserAccountRow[]>([])
  const [faculty, setFaculty] = useState<FacultyRow[]>([])
  const [loading, setLoading] = useState(true)
  const [modalOpen, setModalOpen] = useState(false)
  const [editingUser, setEditingUser] = useState<UserAccountRow | null>(null)
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [assignRole, setAssignRole] = useState<string>('FACULTY')
  const [facultyId, setFacultyId] = useState<string>('')
  const [saving, setSaving] = useState(false)

  const loadData = useCallback(async () => {
    setLoading(true)
    try {
      const [uRes, fRes] = await Promise.all([
        apiFetch('/users', { bypassCache: true }),
        apiFetch('/faculty', { bypassCache: true }),
      ])
      if (uRes.ok) {
        const uData = await uRes.json()
        setUsers(Array.isArray(uData) ? uData : [])
      }
      if (fRes.ok) {
        const fData = await fRes.json()
        setFaculty(Array.isArray(fData) ? fData : [])
      }
    } catch {
      toast({ title: 'Could not load logins', variant: 'destructive' })
    } finally {
      setLoading(false)
    }
  }, [toast])

  useEffect(() => {
    void loadData()
  }, [loadData])

  function openAssignModal(presetFaculty?: FacultyRow) {
    setEditingUser(null)
    setEmail('')
    setName(presetFaculty?.name ?? '')
    setAssignRole('FACULTY')
    setFacultyId(presetFaculty ? String(presetFaculty.id) : '')
    setModalOpen(true)
  }

  function openEditModal(u: UserAccountRow) {
    setEditingUser(u)
    setEmail(u.email ?? '')
    setName(u.name ?? '')
    setAssignRole(u.role)
    setFacultyId(u.faculty_id != null ? String(u.faculty_id) : '')
    setModalOpen(true)
  }

  async function saveLoginAssignment() {
    if (!editingUser && !email.trim()) {
      toast({ title: 'Email required', description: 'Enter the faculty account email.', variant: 'destructive' })
      return
    }
    setSaving(true)
    try {
      if (editingUser) {
        await apiFetchJson(`/users/${editingUser.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: name.trim() || undefined,
            role: assignRole,
            faculty_id: facultyId ? Number(facultyId) : null,
            clear_faculty_link: !facultyId,
          }),
        })
        toast({ title: 'Login assignment updated' })
      } else {
        await apiFetchJson('/users/assign-login', {
          method: 'POST',
          body: JSON.stringify({
            email: email.trim().toLowerCase(),
            name: name.trim() || undefined,
            role: assignRole,
            faculty_id: facultyId ? Number(facultyId) : null,
          }),
        })
        toast({ title: 'Faculty login assigned' })
      }
      setModalOpen(false)
      await loadData()
    } catch (err) {
      toast({
        title: 'Save failed',
        description: err instanceof Error ? err.message : 'Could not save login assignment.',
        variant: 'destructive',
      })
    } finally {
      setSaving(false)
    }
  }

  async function removeUser(u: UserAccountRow) {
    if (!confirm(`Remove login assignment for ${u.email || u.name}?`)) return
    try {
      const res = await apiFetch(`/users/${u.id}`, { method: 'DELETE' })
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Delete failed'))
      toast({ title: 'Login removed' })
      await loadData()
    } catch (err) {
      toast({
        title: 'Could not remove login',
        description: err instanceof Error ? err.message : 'Delete failed',
        variant: 'destructive',
      })
    }
  }

  const availableRoles = ROLE_OPTIONS.filter(
    (r) => r !== 'SUPER_ADMIN' || currentRole === 'SUPER_ADMIN'
  )

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3">
          <div>
            <CardTitle className="text-base font-semibold flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-primary" />
              Faculty Login &amp; Role Assignments
            </CardTitle>
            <CardDescription className="text-xs mt-1">
              Pre-assign email logins, roles, and faculty profiles. When the user signs in via Supabase, their role and faculty scope sync automatically.
            </CardDescription>
          </div>
          {canManage && (
            <Button size="sm" className="h-8 text-xs gap-1.5 shrink-0" onClick={() => openAssignModal()}>
              <Plus className="h-3.5 w-3.5" /> Assign Faculty Login
            </Button>
          )}
        </CardHeader>
        <div className="px-4 py-2 text-xs text-muted-foreground border-b">
          {users.filter((u) => u.faculty_name).length} of {users.length} accounts linked to a faculty profile
          {users.some((u) => !u.faculty_name) ? ' — unlinked accounts have no faculty scope until linked via Edit.' : '.'}
        </div>
        <CardContent className="p-0 overflow-x-auto">
          {loading ? (
            <div className="p-8 text-center text-xs text-muted-foreground flex items-center justify-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading user access mappings...
            </div>
          ) : users.length === 0 ? (
            <div className="p-8 text-center text-xs text-muted-foreground">
              No login accounts registered yet.
            </div>
          ) : (
            <table className="w-full text-xs">
              <thead className="bg-muted/40 border-y text-muted-foreground">
                <tr>
                  <th className="py-2.5 px-4 text-left font-medium">Account</th>
                  <th className="py-2.5 px-3 text-left font-medium">Role</th>
                  <th className="py-2.5 px-3 text-left font-medium">Linked Faculty</th>
                  <th className="py-2.5 px-3 text-left font-medium">Status</th>
                  {canManage && <th className="py-2.5 px-4 text-right font-medium">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50">
                {users.map((u) => (
                  <tr key={u.id} className="hover:bg-muted/20">
                    <td className="py-2.5 px-4">
                      <div className="font-medium text-foreground">{u.name}</div>
                      <div className="font-mono text-[11px] text-muted-foreground">{u.email || '—'}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {u.role}
                      </Badge>
                    </td>
                    <td className="py-2.5 px-3">
                      {u.faculty_name ? (
                        <span className="font-medium text-foreground">{u.faculty_name}</span>
                      ) : (
                        <span className="text-amber-600 dark:text-amber-400">Not linked to faculty — use Edit to link</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <Badge
                        variant={u.linked_status === 'active' ? 'default' : 'secondary'}
                        className="text-[10px]"
                      >
                        {u.linked_status === 'active' ? 'Account active' : 'Pending first login'}
                      </Badge>
                    </td>
                    {canManage && (
                      <td className="py-2.5 px-4 text-right">
                        <div className="flex items-center justify-end gap-1">
                          <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => openEditModal(u)}>
                            <Pencil className="h-3 w-3 mr-1" /> Edit
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2 text-xs text-muted-foreground hover:text-destructive"
                            onClick={() => removeUser(u)}
                          >
                            <Trash2 className="h-3 w-3" />
                          </Button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base">
              {editingUser ? `Edit Access — ${editingUser.email || editingUser.name}` : 'Assign Faculty Login'}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Link an email address to a faculty profile and RBAC role.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2 text-xs">
            <div className="space-y-1">
              <label className="text-muted-foreground font-medium block">Login Email *</label>
              <Input
                type="email"
                placeholder="faculty@acropolis.in"
                value={email}
                disabled={Boolean(editingUser)}
                onChange={(e) => setEmail(e.target.value)}
                className="h-8 text-xs"
              />
            </div>

            <div className="space-y-1">
              <label className="text-muted-foreground font-medium block">Display Name</label>
              <Input
                placeholder="e.g. Prof. Manoj Gupta"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="h-8 text-xs"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-muted-foreground font-medium block">Portal Role *</label>
                <Select value={assignRole} onValueChange={(v) => v && setAssignRole(v)}>
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue placeholder="Role">{assignRole}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {availableRoles.map((r) => (
                      <SelectItem key={r} value={r} className="text-xs font-mono">
                        {r}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1">
                <label className="text-muted-foreground font-medium block">Faculty Profile</label>
                <Select value={facultyId || '__none__'} onValueChange={(v) => {
                  const next = v === '__none__' ? '' : (v ?? '')
                  setFacultyId(next)
                  if (!name.trim() && next) {
                    const matched = faculty.find((f) => String(f.id) === next)
                    if (matched) setName(matched.name)
                  }
                }}>
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue placeholder="Unlinked">
                      {facultyId
                        ? (faculty.find((f) => String(f.id) === facultyId)?.name ?? 'Linked faculty')
                        : 'Unlinked'}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__" className="text-xs">Unlinked</SelectItem>
                    {faculty.map((f) => (
                      <SelectItem key={f.id} value={String(f.id)} className="text-xs">
                        {f.name}{f.abbreviation ? ` (${f.abbreviation})` : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setModalOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button size="sm" onClick={saveLoginAssignment} disabled={saving}>
              {saving ? 'Saving...' : 'Save Assignment'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export default function SettingsPage() {
  const { role, loading: authLoading } = useAuth()
  const canAccessSettings = canAny(role, ['faculty.manage', 'seating.manage', 'exam.create', 'system.manage'])
  const canManageFacultyAndClasses = can(role, 'faculty.manage')
  const canManageRooms = can(role, 'seating.manage')
  const canManageExams = can(role, 'exam.create') || can(role, 'exam.update')

  if (!authLoading && !canAccessSettings) {
    return (
      <div className="max-w-xl mx-auto py-12">
        <Card className="border-amber-500/30">
          <CardContent className="p-6 flex flex-col items-center text-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-400 flex items-center justify-center">
              <Lock className="h-5 w-5" />
            </div>
            <div className="space-y-1">
              <h1 className="text-lg font-semibold">Access Restricted</h1>
              <p className="text-sm text-muted-foreground">
                Your current role (<span className="font-mono">{role ?? 'VIEWER'}</span>) does not have permission to manage portal settings.
              </p>
            </div>
            <Link href="/dashboard" className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'mt-2')}>
              Back to Dashboard
            </Link>
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      <div>
        <h1 className="text-3xl font-bold tracking-tight flex items-center gap-3">
          <Settings className="h-8 w-8" />
          Settings
        </h1>
        <p className="text-muted-foreground mt-2">
          System configuration, faculty, classes, rooms, exam schedules, and status overview.
        </p>
      </div>

      <Tabs defaultValue={canManageFacultyAndClasses ? 'faculty' : 'rooms'} className="space-y-5">
        <TabsList className="flex-wrap h-auto">
          <TabsTrigger value="faculty" className="gap-2">
            <Users className="h-3.5 w-3.5" /> Faculty
          </TabsTrigger>
          <TabsTrigger value="classes" className="gap-2">
            <Database className="h-3.5 w-3.5" /> Classes
          </TabsTrigger>
          <TabsTrigger value="rooms" className="gap-2">
            <Building2 className="h-3.5 w-3.5" /> Rooms
          </TabsTrigger>
          <TabsTrigger value="exams" className="gap-2">
            <Calendar className="h-3.5 w-3.5" /> Exams
          </TabsTrigger>
          {canManageFacultyAndClasses && (
            <TabsTrigger value="logins" className="gap-2">
              <KeyRound className="h-3.5 w-3.5" /> Faculty Logins
            </TabsTrigger>
          )}
          <TabsTrigger value="system" className="gap-2">
            <Server className="h-3.5 w-3.5" /> System
          </TabsTrigger>
        </TabsList>

        <TabsContent value="faculty">
          <FacultyTab canManage={canManageFacultyAndClasses} />
        </TabsContent>
        <TabsContent value="classes">
          <ClassesTab canManage={canManageFacultyAndClasses} />
        </TabsContent>
        <TabsContent value="rooms">
          <RoomsTab canManage={canManageRooms} />
        </TabsContent>
        <TabsContent value="exams">
          <ExamsTab canManage={canManageExams} />
        </TabsContent>
        {canManageFacultyAndClasses && (
          <TabsContent value="logins">
            <LoginsTab canManage={canManageFacultyAndClasses} currentRole={role} />
          </TabsContent>
        )}
        <TabsContent value="system">
          <SystemTab />
        </TabsContent>
      </Tabs>
    </div>
  )
}
