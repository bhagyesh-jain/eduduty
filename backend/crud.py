from sqlalchemy import or_
from sqlalchemy.orm import Session
import models, schemas
import datetime
from decimal import Decimal

def get_classes(db: Session):
    return (
        db.query(models.Class)
        .filter(models.Class.active.is_(True))
        .order_by(models.Class.year, models.Class.name)
        .all()
    )

def get_class_by_name(db: Session, name: str):
    return db.query(models.Class).filter(models.Class.name == name).first()

def get_student_by_roll(db: Session, roll_number: str):
    return db.query(models.Student).filter(models.Student.roll_number == roll_number).first()

def create_attendance_record(db: Session, record: schemas.AttendanceRecordBase):
    db_record = models.AttendanceRecord(**record.dict())
    db.add(db_record)
    db.commit()
    db.refresh(db_record)
    return db_record

def get_mst_eligibility(db: Session, mst_exam_id: int):
    # Join MstEligibility and Student
    records = db.query(
        models.MstEligibility.id,
        models.MstEligibility.student_id,
        models.Student.roll_number,
        models.Student.name,
        models.MstEligibility.mst_exam_id,
        models.MstEligibility.overall_pct,
        models.MstEligibility.lowest_subject_pct,
        models.MstEligibility.status,
        models.MstEligibility.override,
        models.MstEligibility.override_reason
    ).join(models.Student, models.MstEligibility.student_id == models.Student.id)\
     .filter(models.MstEligibility.mst_exam_id == mst_exam_id).all()
    
    return [schemas.MstEligibilityDisplay(
        id=r.id,
        student_id=r.student_id,
        roll_number=r.roll_number,
        name=r.name,
        mst_exam_id=r.mst_exam_id,
        overall_pct=r.overall_pct,
        lowest_subject_pct=r.lowest_subject_pct,
        status=r.status,
        override=r.override,
        override_reason=r.override_reason
    ) for r in records]

def update_eligibility_override(db: Session, eligibility_id: int, override: bool, reason: str, user_id: int = None):
    db_record = db.query(models.MstEligibility).filter(models.MstEligibility.id == eligibility_id).first()
    if db_record:
        old_val = str(db_record.override)
        new_val = str(override)

        db_record.override = override
        db_record.override_reason = reason if override else None
        db_record.override_by = user_id if override else None

        # Log to audit with true old and new values
        log = models.AuditLog(
            table_name="mst_eligibility",
            record_id=eligibility_id,
            field_changed="override",
            old_value=old_val,
            new_value=new_val,
            changed_by=user_id,
            reason=reason
        )
        db.add(log)

        db.commit()
        db.refresh(db_record)
    return db_record

def get_eligibility_threshold(db: Session) -> int:
    """Return configured MST eligibility attendance threshold (50 or 75, default 50)."""
    rule = db.query(models.SystemRule).filter(models.SystemRule.key == "eligibility_threshold_pct").first()
    if rule and rule.value is not None:
        try:
            val = int(round(float(rule.value)))
            if val in (50, 75):
                return val
        except (TypeError, ValueError):
            pass
    return 50


def compute_eligibility_for_student(
    db: Session,
    student_id: int,
    mst_exam_id: int,
    threshold_pct: float | None = None,
):
    records = db.query(models.AttendanceRecord).filter(models.AttendanceRecord.student_id == student_id).all()
    if not records:
        return None

    threshold = float(threshold_pct) if threshold_pct is not None else float(get_eligibility_threshold(db))
    borderline_low = max(0.0, threshold - 5.0)

    total_conducted = sum(r.classes_conducted for r in records)
    total_attended = sum(r.classes_attended for r in records)

    overall_pct = (Decimal(total_attended) / Decimal(total_conducted) * 100) if total_conducted > 0 else 0
    overall_pct = round(overall_pct, 2)

    lowest_pct = min([(Decimal(r.classes_attended) / Decimal(r.classes_conducted) * 100) if r.classes_conducted > 0 else 0 for r in records]) if records else 0
    lowest_pct = round(lowest_pct, 2)

    status = "Missing"
    if total_conducted > 0:
        if overall_pct >= threshold:
            status = "Eligible"
        elif borderline_low <= overall_pct < threshold:
            status = "Borderline"
        else:
            status = "Not eligible"

    el_record = db.query(models.MstEligibility).filter(
        models.MstEligibility.student_id == student_id,
        models.MstEligibility.mst_exam_id == mst_exam_id
    ).first()

    if el_record:
        el_record.overall_pct = overall_pct
        el_record.lowest_subject_pct = lowest_pct
        if not el_record.override:
            el_record.status = status
    else:
        el_record = models.MstEligibility(
            student_id=student_id,
            mst_exam_id=mst_exam_id,
            overall_pct=overall_pct,
            lowest_subject_pct=lowest_pct,
            status=status
        )
        db.add(el_record)

    db.commit()
    db.refresh(el_record)
    return el_record


def recalculate_eligibility_threshold(db: Session, threshold_pct: float) -> int:
    """Recompute all student eligibility records for active exams using the updated threshold."""
    borderline_low = max(0.0, float(threshold_pct) - 5.0)
    records = db.query(models.MstEligibility).all()
    if records:
        updated = 0
        for rec in records:
            overall = float(rec.overall_pct or 0.0)
            if overall <= 0:
                continue
            if overall >= float(threshold_pct):
                new_status = "Eligible"
            elif borderline_low <= overall < float(threshold_pct):
                new_status = "Borderline"
            else:
                new_status = "Not eligible"
            if not rec.override:
                rec.status = new_status
                updated += 1
        db.commit()
        return updated

    # Fallback: compute from attendance records for all active exams
    count = 0
    students = db.query(models.Student).filter(models.Student.active.is_(True)).all()
    exams = db.query(models.MstExam).filter(models.MstExam.active.is_(True)).all()
    for ex in exams:
        for s in students:
            if ex.class_id and s.class_id != ex.class_id:
                continue
            if compute_eligibility_for_student(db, s.id, ex.id, threshold_pct=float(threshold_pct)):
                count += 1
    return count


# ── Timetable ──────────────────────────────────────────────────────────────────

def create_timetable_version(db: Session, v: schemas.TimetableVersionCreate):
    """
    Create a new timetable version for a class+semester.
    Any previously active version for the same class+semester is deactivated so
    old data is preserved but no longer treated as current.
    """
    db.query(models.TimetableVersion).filter(
        models.TimetableVersion.class_id == v.class_id,
        models.TimetableVersion.semester == v.semester,
        models.TimetableVersion.active == True,
    ).update({"active": False})
    obj = models.TimetableVersion(**v.dict(), active=True)
    db.add(obj)
    db.commit()
    db.refresh(obj)
    return obj

def active_timetable_query(db: Session):
    """
    Query FacultyTimetable joined to TimetableVersion such that only active
    versions are returned, but preserving legacy/unversioned rows where
    timetable_version_id is NULL.
    """
    return (
        db.query(models.FacultyTimetable)
        .outerjoin(
            models.TimetableVersion,
            models.FacultyTimetable.timetable_version_id == models.TimetableVersion.id,
        )
        .filter(
            or_(
                models.FacultyTimetable.timetable_version_id.is_(None),
                models.TimetableVersion.active.is_(True),
            )
        )
    )

def create_timetable_entry(db: Session, e: schemas.TimetableEntryCreate):
    obj = models.FacultyTimetable(**e.dict())
    db.add(obj)
    db.commit()
    db.refresh(obj)
    return obj

def bulk_create_timetable_entries(db: Session, entries: list):
    """Insert a list of TimetableEntryCreate dicts/objects in one transaction."""
    objs = [models.FacultyTimetable(**e.dict()) for e in entries]
    db.add_all(objs)
    db.commit()
    return objs

def get_timetable_for_class(db: Session, class_id: int, semester: str = None):
    q = (
        active_timetable_query(db)
        .add_columns(models.Faculty.name.label("fac_name"))
        .join(models.Faculty, models.FacultyTimetable.faculty_id == models.Faculty.id)
        .filter(models.FacultyTimetable.class_id == class_id)
    )
    if semester:
        q = q.filter(models.FacultyTimetable.semester == semester)
    results = []
    for entry, fac_name in q.all():
        # Attach faculty_name so TimetableEntryOut can serialise it
        entry.faculty_name = fac_name
        results.append(entry)
    return results

import re as _re

EXEMPT_ABBREVIATIONS = {"SHB", "PG", "VK"}
_EXEMPT_NAME_PREFIXES = ("shilpa bhalerao", "praveen gupta", "vandana kate", "praveen", "vandana")
_DEPT_CORE_RE = _re.compile(
    r"\b(csit|cse|cs|cy|it|computer\s+science|cyber(?:\s+security)?|information\s+technology)\b",
    _re.IGNORECASE,
)


def is_faculty_exempt(faculty: models.Faculty | None) -> bool:
    """Return True for inactive, DB-exempt, or policy-exempt faculty (SHB, PG, VK)."""
    if not faculty or not getattr(faculty, "active", True):
        return True
    if getattr(faculty, "exempt_from_duty", False):
        return True
    abbr = (faculty.abbreviation or "").strip().upper()
    if abbr in EXEMPT_ABBREVIATIONS:
        return True
    norm = _re.sub(r"^(prof\.?|dr\.?)\s*", "", (faculty.name or "").strip().lower())
    if any(norm == p or norm.startswith(p + " ") for p in _EXEMPT_NAME_PREFIXES):
        return True
    return False


def is_non_dept_faculty(faculty: models.Faculty | None) -> bool:
    """Return True when faculty belongs explicitly to a non-CSIT/CSE department (period-only)."""
    if not faculty:
        return False
    dept = (faculty.department or "").strip()
    if not dept:
        return False
    return not bool(_DEPT_CORE_RE.search(dept))


def check_faculty_availability(db: Session, day_of_week: str, period_start: str, period_end: str):
    """
    Core clash rule (from timetable images):
    A faculty member is BLOCKED if they have ANY class, in ANY year/class, whose
    period overlaps this slot (exact period-only overlap check).
    """
    all_faculty = db.query(models.Faculty).filter(models.Faculty.active.is_(True)).all()
    overlapping_entries = active_timetable_query(db).filter(
        models.FacultyTimetable.day_of_week == day_of_week,
        models.FacultyTimetable.period_start < period_end,
        models.FacultyTimetable.period_end > period_start,
    ).all()
    clash_by_faculty = {}
    for entry in overlapping_entries:
        clash_by_faculty.setdefault(entry.faculty_id, entry)

    results = []
    for f in all_faculty:
        if is_faculty_exempt(f):
            results.append(schemas.FacultyAvailabilityResult(
                faculty_id=f.id,
                faculty_name=f.name,
                status="Exempt",
                reason=f.exempt_reason or "Excluded by administrator",
            ))
            continue

        clash = clash_by_faculty.get(f.id)

        if clash:
            results.append(schemas.FacultyAvailabilityResult(
                faculty_id=f.id,
                faculty_name=f.name,
                status="Blocked",
                reason=(
                    f"Year {clash.year} class — {clash.subject_code or 'class'} "
                    f"({clash.period_start}–{clash.period_end})"
                ),
            ))
        elif is_non_dept_faculty(f):
            results.append(schemas.FacultyAvailabilityResult(
                faculty_id=f.id,
                faculty_name=f.name,
                status="Available",
                reason=f"Period-only ({f.department}): free during {period_start}–{period_end}",
            ))
        else:
            results.append(schemas.FacultyAvailabilityResult(
                faculty_id=f.id,
                faculty_name=f.name,
                status="Available",
                reason="No class or duty conflict",
            ))
    return results

# ── VT / follow-up rule engine ─────────────────────────────────────────────────
# Rule version: absent-both-mst-v1
#   absent in BOTH MST-1 and MST-2  -> compulsory
#   missing appearance data        -> under_review (missing != absent)
#   otherwise                      -> not_required
# Never derived from eligibility — an eligible-but-absent student is the target.

FOLLOW_UP_RULE_VERSION = "absent-both-mst-v1"

FOLLOW_UP_STATUSES = ("not_required", "compulsory", "under_review", "excused", "completed")

# final_status values a human may set (calculated_status stays system-owned)
OVERRIDABLE_FINAL_STATUSES = ("under_review", "excused", "completed")


def _find_mst_exam(db: Session, student, label: str):
    """Newest active exam with this label, preferring the student's class, else unscoped."""
    exam = (
        db.query(models.MstExam)
        .filter(models.MstExam.label == label,
                models.MstExam.class_id == student.class_id,
                models.MstExam.active.is_(True))
        .order_by(models.MstExam.id.desc())
        .first()
    )
    if exam is None:
        exam = (
            db.query(models.MstExam)
            .filter(models.MstExam.label == label,
                    models.MstExam.class_id.is_(None),
                    models.MstExam.active.is_(True))
            .order_by(models.MstExam.id.desc())
            .first()
        )
    return exam


def _appeared(db: Session, student_id: int, exam):
    """True/False from the attempt record; None when there is no record."""
    if exam is None:
        return None
    att = (
        db.query(models.MstAttempt)
        .filter_by(student_id=student_id, mst_exam_id=exam.id)
        .first()
    )
    if att is None:
        return None
    return att.status == "Present"


def calculate_follow_up_status(mst_1_appeared, mst_2_appeared) -> str:
    if mst_1_appeared is None or mst_2_appeared is None:
        return "under_review"
    if not mst_1_appeared and not mst_2_appeared:
        return "compulsory"
    return "not_required"


def recalculate_follow_up(db: Session, student_id: int):
    """Recompute one student's follow-up record from MST-1/MST-2 appearance.

    Returns the FollowUpStatus row. Writes an audit entry when the
    calculated status changes. A manual override never changes the
    calculated recommendation — only the final status.
    """
    student = db.query(models.Student).filter_by(id=student_id).first()
    if student is None:
        return None

    exam1 = _find_mst_exam(db, student, "MST-1")
    exam2 = _find_mst_exam(db, student, "MST-2")
    m1 = _appeared(db, student_id, exam1)
    m2 = _appeared(db, student_id, exam2)
    calculated = calculate_follow_up_status(m1, m2)

    now = datetime.datetime.utcnow()
    row = (
        db.query(models.FollowUpStatus)
        .filter_by(student_id=student_id)
        .first()
    )
    if row is None:
        row = models.FollowUpStatus(
            student_id=student_id,
            rule_version=FOLLOW_UP_RULE_VERSION,
            mst_1_exam_id=exam1.id if exam1 else None,
            mst_2_exam_id=exam2.id if exam2 else None,
            mst_1_appeared=m1,
            mst_2_appeared=m2,
            calculated_status=calculated,
            final_status=calculated,   # no override yet: final follows calculation
            override=False,
            calculated_at=now,
            updated_at=now,
        )
        db.add(row)
        db.commit()
        db.refresh(row)
        return row

    old_calculated = row.calculated_status
    row.mst_1_exam_id = exam1.id if exam1 else None
    row.mst_2_exam_id = exam2.id if exam2 else None
    row.mst_1_appeared = m1
    row.mst_2_appeared = m2
    row.calculated_status = calculated
    row.calculated_at = now
    row.updated_at = now
    # A fresh calculation refreshes final_status only when nobody overrode it.
    if not row.override:
        row.final_status = calculated

    if old_calculated != calculated:
        db.add(models.AuditLog(
            table_name="follow_up_statuses",
            record_id=row.id,
            field_changed="calculated_status",
            old_value=old_calculated,
            new_value=calculated,
            changed_by=None,   # system action, not a human
            reason=(
                f"Rule {FOLLOW_UP_RULE_VERSION}: "
                f"MST-1={'Present' if m1 else 'Absent' if m1 is False else 'missing'}, "
                f"MST-2={'Present' if m2 else 'Absent' if m2 is False else 'missing'}"
            ),
        ))
    db.commit()
    db.refresh(row)
    return row


def recalculate_all_follow_ups(db: Session, class_id: int = None) -> dict:
    """Batch recalculation for every active student (optionally one class)."""
    q = db.query(models.Student).filter(models.Student.active.is_(True))
    if class_id:
        q = q.filter(models.Student.class_id == class_id)
    counts = {"evaluated": 0, "changed": 0}
    for student in q.all():
        before = (
            db.query(models.FollowUpStatus.calculated_status)
            .filter_by(student_id=student.id)
            .scalar()
        )
        recalculate_follow_up(db, student.id)
        counts["evaluated"] += 1
        if before is not None and before != (
            db.query(models.FollowUpStatus.calculated_status)
            .filter_by(student_id=student.id)
            .scalar()
        ):
            counts["changed"] += 1
    return counts


def override_follow_up(db: Session, follow_up_id: int, final_status: str,
                       reason: str, changed_by: int = None):
    """Authorized human decision. calculated_status is never touched."""
    if final_status not in OVERRIDABLE_FINAL_STATUSES:
        raise ValueError(
            f"final_status must be one of {OVERRIDABLE_FINAL_STATUSES}"
        )
    if not reason or not reason.strip():
        raise ValueError("A typed reason is required for every override.")
    row = db.query(models.FollowUpStatus).filter_by(id=follow_up_id).first()
    if row is None:
        raise ValueError("Follow-up record not found.")

    old_final = row.final_status
    now = datetime.datetime.utcnow()
    row.final_status = final_status
    row.override = True
    row.override_reason = reason.strip()
    row.override_by = changed_by
    row.overridden_at = now
    row.updated_at = now
    db.add(models.AuditLog(
        table_name="follow_up_statuses",
        record_id=row.id,
        field_changed="final_status",
        old_value=old_final,
        new_value=final_status,
        changed_by=changed_by,
        reason=reason.strip(),
    ))
    db.commit()
    db.refresh(row)
    return row


def restore_calculated_follow_up(db: Session, follow_up_id: int,
                                 reason: str, changed_by: int = None):
    """Drop the human override; final_status follows the rule again."""
    if not reason or not reason.strip():
        raise ValueError("A typed reason is required to restore the calculated status.")
    row = db.query(models.FollowUpStatus).filter_by(id=follow_up_id).first()
    if row is None:
        raise ValueError("Follow-up record not found.")
    old_final = row.final_status
    row.final_status = row.calculated_status
    row.override = False
    row.override_reason = None
    row.override_by = None
    row.overridden_at = None
    row.updated_at = datetime.datetime.utcnow()
    db.add(models.AuditLog(
        table_name="follow_up_statuses",
        record_id=row.id,
        field_changed="final_status",
        old_value=old_final,
        new_value=row.calculated_status,
        changed_by=changed_by,
        reason=f"Override cleared — restored calculated status. {reason.strip()}",
    ))
    db.commit()
    db.refresh(row)
    return row

# ── Invigilation duty auto-scheduler ───────────────────────────────────────────
# Greedy, explainable, deterministic: for each exam (chronological) and each
# room, pick the free faculty member with the fewest duties so far.
# A teacher is "free" for an exam slot when they:
#   1. are not exempt from duty,
#   2. have no regular class overlapping the slot (any year/class),
#   3. have no other invigilation duty overlapping the slot,
#   4. have not hit max_duties_per_day.
# The scheduler only PROPOSES — a human reviews and applies.

_DAY_ALIASES = {"THU": "THUR"}


def _exam_slot(exam):
    """Return (day_code, start, end) or (None, None, None) if unschedulable."""
    if not exam.exam_date or not exam.time_slot or "-" not in exam.time_slot:
        return None, None, None
    parts = [p.strip() for p in exam.time_slot.split("-", 1)]
    if len(parts) != 2 or not all(parts):
        return None, None, None
    day = exam.exam_date.strftime("%a").upper()
    day = _DAY_ALIASES.get(day, day)
    return day, parts[0], parts[1]


def _slots_overlap(s1, e1, s2, e2):
    return s1 < e2 and e1 > s2


def _faculty_day_duties(db: Session, faculty_id: int, exam_date):
    """Existing assigned duties for this faculty on this date (with slots)."""
    rows = (
        db.query(models.InvigilationDuty, models.MstExam)
        .join(models.MstExam,
              models.InvigilationDuty.mst_exam_id == models.MstExam.id)
        .filter(models.InvigilationDuty.faculty_id == faculty_id,
                models.InvigilationDuty.status == "Assigned",
                models.MstExam.exam_date == exam_date)
        .all()
    )
    return rows


def propose_invigilation_duties(
    db: Session,
    mst_exam_ids: list,
    invigilators_per_room: int = 2,
):
    """Return a duty proposal (>= invigilators_per_room per room) + explanations + unfilled rooms.

    Does NOT write anything. Call apply_duty_proposal() to save.
    """
    target_per_room = max(1, int(invigilators_per_room or 2))
    exams = (
        db.query(models.MstExam)
        .filter(models.MstExam.id.in_(mst_exam_ids), models.MstExam.active.is_(True))
        .order_by(models.MstExam.exam_date, models.MstExam.id)
        .all()
    )
    faculty = {
        f.id: f
        for f in db.query(models.Faculty).filter(models.Faculty.active.is_(True)).all()
    }
    rooms = {
        r.id: r.room_number
        for r in db.query(models.Room).filter(models.Room.active.is_(True)).all()
    }

    # running counts: existing assigned duties per faculty (all dates) + proposal
    total_duties = {
        f.id: db.query(models.InvigilationDuty)
                .filter_by(faculty_id=f.id, status="Assigned").count()
        for f in faculty.values()
    }
    # (faculty_id, date) -> list of (start, end) already committed in this proposal
    proposal_busy: dict[tuple[int, str], list[tuple[str, str]]] = {}

    proposal = []
    unfilled = []
    skipped_exams = []
    filled_rooms_set = set()

    for exam in exams:
        day, start, end = _exam_slot(exam)
        if not day:
            skipped_exams.append({
                "mst_exam_id": exam.id, "label": exam.label,
                "reason": "Exam needs a date and a time slot like 09:30-12:30",
            })
            continue
        room_ids = sorted({
            s.room_id for s in
            db.query(models.Seat.room_id).filter_by(mst_exam_id=exam.id).distinct()
            if s.room_id in rooms
        })
        if not room_ids:
            skipped_exams.append({
                "mst_exam_id": exam.id, "label": exam.label,
                "reason": "No seating plan (no rooms) for this exam yet",
            })
            continue

        # Track faculty already assigned/proposed on this exact exam so we don't duplicate
        exam_assigned_fac = {
            d.faculty_id
            for d in db.query(models.InvigilationDuty).filter_by(
                mst_exam_id=exam.id, status="Assigned"
            ).all()
            if d.faculty_id is not None
        }

        for room_id in room_ids:
            existing_assigned = (
                db.query(models.InvigilationDuty)
                .filter_by(mst_exam_id=exam.id, room_id=room_id, status="Assigned")
                .filter(models.InvigilationDuty.faculty_id.isnot(None))
                .all()
            )
            needed = max(0, target_per_room - len(existing_assigned))
            if needed == 0:
                filled_rooms_set.add((exam.id, room_id))
                continue

            proposed_for_room = 0
            last_blockers: list[str] = []
            for slot_idx in range(needed):
                candidates = []
                blockers = []
                for f in faculty.values():
                    if is_faculty_exempt(f):
                        blockers.append(f"{f.name}: exempt ({f.exempt_reason or 'policy exemption'})")
                        continue
                    if is_non_dept_faculty(f):
                        blockers.append(f"{f.name}: non-dept ({f.department}; period-only)")
                        continue
                    if f.id in exam_assigned_fac:
                        blockers.append(f"{f.name}: already assigned in {exam.label}")
                        continue
                    clash = active_timetable_query(db).filter(
                        models.FacultyTimetable.faculty_id == f.id,
                        models.FacultyTimetable.day_of_week == day,
                        models.FacultyTimetable.period_start < end,
                        models.FacultyTimetable.period_end > start,
                    ).first()
                    if clash:
                        blockers.append(
                            f"{f.name}: teaching "
                            f"{clash.subject_code or 'a class'} ({clash.period_start}-{clash.period_end})")
                        continue
                    # overlapping invigilation duty already in DB
                    overlap = False
                    for d, e in _faculty_day_duties(db, f.id, exam.exam_date):
                        es, ee = _exam_slot(e)[1:]
                        if es and _slots_overlap(start, end, es, ee):
                            blockers.append(
                                f"{f.name}: already invigilating room "
                                f"{rooms.get(d.room_id, d.room_id)} ({es}-{ee})")
                            overlap = True
                            break
                    if overlap:
                        continue
                    # overlapping duty already proposed in this run
                    for ps, pe in proposal_busy.get((f.id, str(exam.exam_date)), []):
                        if _slots_overlap(start, end, ps, pe):
                            blockers.append(f"{f.name}: already proposed for an overlapping slot")
                            overlap = True
                            break
                    if overlap:
                        continue
                    # max duties per day
                    day_count = sum(
                        1 for d, e in _faculty_day_duties(db, f.id, exam.exam_date)
                    ) + sum(
                        1 for (fid, fdate), slots in proposal_busy.items()
                        if fid == f.id and fdate == str(exam.exam_date)
                        for _ in slots
                    )
                    if day_count >= (f.max_duties_per_day or 2):
                        blockers.append(
                            f"{f.name}: at daily limit ({day_count}/{f.max_duties_per_day or 2})")
                        continue
                    candidates.append((total_duties[f.id], f.name, f,
                                       f"Free {start}-{end}; {total_duties[f.id]} duties so far (Slot {len(existing_assigned) + slot_idx + 1}/{target_per_room})"))

                if candidates:
                    candidates.sort(key=lambda c: (c[0], c[1]))
                    _, _, chosen, why = candidates[0]
                    proposal.append({
                        "mst_exam_id": exam.id,
                        "exam_label": exam.label,
                        "exam_date": str(exam.exam_date),
                        "time_slot": exam.time_slot,
                        "room_id": room_id,
                        "room_number": rooms.get(room_id, str(room_id)),
                        "faculty_id": chosen.id,
                        "faculty_name": chosen.name,
                        "slot_number": len(existing_assigned) + slot_idx + 1,
                        "reason": why,
                    })
                    total_duties[chosen.id] += 1
                    exam_assigned_fac.add(chosen.id)
                    proposal_busy.setdefault(
                        (chosen.id, str(exam.exam_date)), []).append((start, end))
                    proposed_for_room += 1
                else:
                    last_blockers = blockers
                    break

            total_after = len(existing_assigned) + proposed_for_room
            if total_after >= target_per_room:
                filled_rooms_set.add((exam.id, room_id))
            else:
                missing_slots = target_per_room - total_after
                unfilled.append({
                    "mst_exam_id": exam.id,
                    "exam_label": exam.label,
                    "exam_date": str(exam.exam_date),
                    "time_slot": exam.time_slot,
                    "room_id": room_id,
                    "room_number": rooms.get(room_id, str(room_id)),
                    "missing_slots": missing_slots,
                    "reason": "No free faculty" if total_after == 0 else f"Only {total_after}/{target_per_room} invigilators assigned",
                    "blockers": last_blockers,
                })

    return {
        "proposal": proposal,
        "unfilled": unfilled,
        "skipped_exams": skipped_exams,
        "stats": {
            "exams": len(exams),
            "rooms_filled": len(filled_rooms_set),
            "assignments_proposed": len(proposal),
            "rooms_unfilled": len(unfilled),
        },
    }


def apply_duty_proposal(db: Session, assignments: list, changed_by: int = None):
    """Save a reviewed proposal supporting >=2 invigilators per room. Rejects exempt faculty."""
    applied = []
    now = datetime.datetime.utcnow()
    for a in assignments:
        fac = db.query(models.Faculty).filter_by(id=a["faculty_id"]).first()
        if not fac:
            raise ValueError(f"Faculty {a['faculty_id']} not found.")
        if is_faculty_exempt(fac):
            raise ValueError(f"Faculty '{fac.name}' is exempt from invigilation duties and cannot be assigned.")

        # Reuse exact match or an unfilled/absent slot in that room before inserting a 2nd/3rd row
        same_fac_duty = db.query(models.InvigilationDuty).filter_by(
            mst_exam_id=a["mst_exam_id"],
            room_id=a["room_id"],
            faculty_id=fac.id,
        ).first()
        if same_fac_duty:
            d = same_fac_duty
        else:
            unfilled_slot = (
                db.query(models.InvigilationDuty)
                .filter(
                    models.InvigilationDuty.mst_exam_id == a["mst_exam_id"],
                    models.InvigilationDuty.room_id == a["room_id"],
                    models.InvigilationDuty.status != "Assigned",
                )
                .first()
            )
            if unfilled_slot:
                d = unfilled_slot
                old_faculty = d.faculty_id
                d.faculty_id = fac.id
                d.status = "Assigned"
                d.assigned_at = now
                db.flush()
            else:
                old_faculty = None
                d = models.InvigilationDuty(
                    mst_exam_id=a["mst_exam_id"],
                    room_id=a["room_id"],
                    faculty_id=fac.id,
                    status="Assigned",
                    assigned_at=now,
                )
                db.add(d)
                db.flush()
        if same_fac_duty:
            old_faculty = d.faculty_id
            d.faculty_id = fac.id
            d.status = "Assigned"
            d.assigned_at = now
            db.flush()

        db.add(models.AuditLog(
            table_name="invigilation_duties",
            record_id=d.id,
            field_changed="faculty_id",
            old_value=str(old_faculty) if old_faculty else None,
            new_value=str(fac.id),
            changed_by=changed_by,
            reason=f"Auto-scheduler proposal applied: {fac.name}",
        ))
        applied.append(d.id)
    db.commit()
    return {"applied": len(applied), "duty_ids": applied}
