/**
 * Frontend RBAC permission mapping matching backend/core/security.py ROLE_PERMISSIONS.
 * Used to hide/disable write CTAs for roles without backend authority.
 */

export const ROLES = {
  SUPER_ADMIN: 'SUPER_ADMIN',
  ADMIN: 'ADMIN',
  EXAM_COORDINATOR: 'EXAM_COORDINATOR',
  FACULTY: 'FACULTY',
  INVIGILATOR: 'INVIGILATOR',
  VIEWER: 'VIEWER',
} as const

export type Role = (typeof ROLES)[keyof typeof ROLES] | string

export const ROLE_PERMISSIONS: Record<string, ReadonlySet<string>> = {
  SUPER_ADMIN: new Set([
    'student.read', 'student.create', 'student.update', 'student.delete',
    'faculty.read', 'faculty.manage',
    'exam.read', 'exam.create', 'exam.update', 'exam.approve',
    'attendance.read', 'attendance.import', 'attendance.mark',
    'eligibility.read', 'eligibility.override',
    'seating.read', 'seating.generate', 'seating.manage',
    'duty.read', 'duty.generate', 'duty.assign', 'duty.override',
    'vt.read', 'vt.override',
    'reports.read', 'reports.export',
    'audit.read',
    'ai.read', 'ai.write',
    'system.manage',
  ]),
  ADMIN: new Set([
    'student.read', 'student.create', 'student.update',
    'faculty.read', 'faculty.manage',
    'exam.read', 'exam.create', 'exam.update', 'exam.approve',
    'attendance.read', 'attendance.import', 'attendance.mark',
    'eligibility.read', 'eligibility.override',
    'seating.read', 'seating.generate', 'seating.manage',
    'duty.read', 'duty.generate', 'duty.assign', 'duty.override',
    'vt.read', 'vt.override',
    'reports.read', 'reports.export',
    'audit.read',
    'ai.read', 'ai.write',
  ]),
  EXAM_COORDINATOR: new Set([
    'student.read',
    'faculty.read',
    'exam.read', 'exam.create', 'exam.update',
    'attendance.read', 'attendance.import', 'attendance.mark',
    'eligibility.read', 'eligibility.override',
    'seating.read', 'seating.generate', 'seating.manage',
    'duty.read', 'duty.generate', 'duty.assign', 'duty.override',
    'vt.read', 'vt.override',
    'reports.read', 'reports.export',
    'audit.read',
    'ai.read', 'ai.write',
  ]),
  FACULTY: new Set([
    'student.read',
    'faculty.read',
    'exam.read',
    'attendance.read', 'attendance.mark',
    'seating.read',
    'duty.read',
    'vt.read',
    'reports.read',
    'ai.read',
  ]),
  INVIGILATOR: new Set([
    'student.read',
    'exam.read',
    'attendance.mark',
    'seating.read',
    'duty.read',
    'reports.read',
  ]),
  VIEWER: new Set([
    'student.read',
    'faculty.read',
    'exam.read',
    'eligibility.read',
    'seating.read',
    'duty.read',
    'vt.read',
    'reports.read',
  ]),
}

/**
 * Return true if the given user role holds the specified permission.
 */
export function can(role: string | null | undefined, permission: string): boolean {
  if (!role) return false
  if (role === ROLES.SUPER_ADMIN) return true
  const perms = ROLE_PERMISSIONS[role]
  return perms ? perms.has(permission) : false
}

/**
 * Return true if the given user role holds at least one of the listed permissions.
 */
export function canAny(role: string | null | undefined, permissions: readonly string[]): boolean {
  return permissions.some((p) => can(role, p))
}
