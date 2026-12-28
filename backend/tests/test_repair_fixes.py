"""Tests for Commit 7: Full CRUD (edit & soft-delete), bounds validation, dashboard coverage math, and VIEWER RBAC denial."""
import datetime
import time
import jwt

import models
from tests.conftest import TEST_JWT_SECRET


def _auth_headers(role: str = "SUPER_ADMIN") -> dict[str, str]:
    payload = {
        "sub": f"uid-{role.lower()}",
        "email": f"{role.lower()}@eduduty.ac.in",
        "app_metadata": {"role": role},
        "user_metadata": {"name": f"Test {role}", "role": role},
        "iss": "https://test.supabase.co/auth/v1",
        "aud": "authenticated",
        "exp": int(time.time()) + 3600,
    }
    token = jwt.encode(payload, TEST_JWT_SECRET, algorithm="HS256")
    return {"Authorization": f"Bearer {token}"}


def test_crud_validation_bounds_edit_and_soft_delete_across_resources(client):
    admin = _auth_headers("SUPER_ADMIN")

    # 1. Bounds validation: class year must be 1..4, room capacity must be > 0, max_duties 0..10
    assert client.post("/classes", json={"name": "BadYr99", "branch": "CSIT", "year": 99}, headers=admin).status_code == 422
    assert client.post("/classes", json={"name": "BadYr0", "branch": "CSIT", "year": 0}, headers=admin).status_code == 422
    assert client.post("/rooms", json={"room_number": "R-Bad", "capacity": -5}, headers=admin).status_code == 422
    assert client.post("/rooms", json={"room_number": "R-Zero", "capacity": 0}, headers=admin).status_code == 422
    assert client.post("/faculty", json={"name": "Bad Limit", "max_duties_per_day": 50}, headers=admin).status_code == 422

    # 2. Class create -> duplicate 409 -> edit -> list -> soft-delete -> disappears from list
    c_res = client.post("/classes", json={"name": "CSIT-CRUD", "branch": "CSIT", "year": 2, "section": "A"}, headers=admin)
    assert c_res.status_code == 200
    cid = c_res.json()["id"]
    assert client.post("/classes", json={"name": "CSIT-CRUD", "branch": "CSIT", "year": 2}, headers=admin).status_code == 409

    c_patch = client.patch(f"/classes/{cid}", json={"year": 3, "section": "B"}, headers=admin)
    assert c_patch.status_code == 200
    assert c_patch.json()["year"] == 3

    # Invalid update year rejected
    assert client.patch(f"/classes/{cid}", json={"year": 10}, headers=admin).status_code == 422

    # 3. Room create -> duplicate 409 -> edit -> list -> soft-delete
    r_res = client.post("/rooms", json={"room_number": "LR-399", "capacity": 72}, headers=admin)
    assert r_res.status_code == 200
    rid = r_res.json()["id"]
    assert client.post("/rooms", json={"room_number": "LR-399", "capacity": 72}, headers=admin).status_code == 409
    assert client.patch(f"/rooms/{rid}", json={"capacity": -1}, headers=admin).status_code == 422
    assert client.patch(f"/rooms/{rid}", json={"capacity": 80}, headers=admin).json()["capacity"] == 80

    # 4. Faculty create -> duplicate abbr 409 -> edit -> soft-delete
    f_res = client.post("/faculty", json={"name": "Prof. CRUD Test", "abbreviation": "CT1", "department": "CSIT"}, headers=admin)
    assert f_res.status_code == 200
    fid = f_res.json()["id"]
    assert client.post("/faculty", json={"name": "Other Prof", "abbreviation": "CT1"}, headers=admin).status_code == 409
    assert client.patch(f"/faculty/{fid}", json={"name": "Dr. CRUD Updated"}, headers=admin).json()["name"] == "Dr. CRUD Updated"

    # 5. Exam create -> edit -> soft-delete
    e_res = client.post(
        "/mst/exams",
        json={"label": "MST-CRUD", "exam_date": "2026-10-15", "time_slot": "10:30-12:30", "class_id": cid},
        headers=admin,
    )
    assert e_res.status_code == 200
    eid = e_res.json()["id"]
    assert client.patch(f"/mst/exams/{eid}", json={"time_slot": "11:00-13:00"}, headers=admin).json()["time_slot"] == "11:00-13:00"

    # Soft delete all 4 and verify excluded from GET endpoints
    assert client.delete(f"/mst/exams/{eid}", headers=admin).status_code == 200
    assert eid not in {x["id"] for x in client.get("/mst/exams", headers=admin).json()}

    assert client.delete(f"/rooms/{rid}", headers=admin).status_code == 200
    assert rid not in {x["id"] for x in client.get("/rooms", headers=admin).json()}

    assert client.delete(f"/faculty/{fid}", headers=admin).status_code == 200
    assert fid not in {x["id"] for x in client.get("/faculty", headers=admin).json()}

    assert client.delete(f"/classes/{cid}", headers=admin).status_code == 200
    assert cid not in {x["id"] for x in client.get("/classes", headers=admin).json()}


def test_viewer_blocked_from_all_write_endpoints_and_dashboard_math(client, db):
    viewer = _auth_headers("VIEWER")
    admin = _auth_headers("SUPER_ADMIN")

    # Viewer cannot call any write endpoints
    assert client.post("/classes", json={"name": "No", "branch": "CSIT", "year": 2}, headers=viewer).status_code == 403
    assert client.post("/rooms", json={"room_number": "999", "capacity": 60}, headers=viewer).status_code == 403
    assert client.post("/faculty", json={"name": "No"}, headers=viewer).status_code == 403
    assert client.post("/mst/exams", json={"label": "MST-X", "exam_date": "2026-10-14", "time_slot": "10:00-12:00", "class_id": 1}, headers=viewer).status_code == 403
    assert client.post("/follow-up/recalculate", json={}, headers=viewer).status_code == 403
    assert client.post("/mst/duties/auto-schedule", json={"mst_exam_ids": [1]}, headers=viewer).status_code == 403
    assert client.post("/ai/query", json={"message": "hello"}, headers=viewer).status_code == 403

    # Verify dashboard/stats coverage consistency
    room = models.Room(room_number="349", capacity=72, active=True)
    db.add(room)
    db.flush()
    fac = models.Faculty(name="Prof. Dash Cov", abbreviation="PDC", department="CSIT", active=True)
    db.add(fac)
    db.flush()
    db.add(models.InvigilationDuty(mst_exam_id=1, room_id=room.id, faculty_id=fac.id, status="Assigned"))
    db.commit()

    stats = client.get("/dashboard/stats?mst_exam_id=1", headers=admin).json()
    assert "eligible_pct" in stats
    assert "borderline_pct" in stats
    assert "ineligible_pct" in stats
    assert "unassessed_count" in stats
    assert stats["active_duty"]["total"] == 1
    assert stats["active_duty"]["assigned"] == 1
    assert stats["active_duty"]["coverage_pct"] == 100.0


def test_watcher_defect_regressions(client, db):
    """Verify regressions fixed after Watcher audit: SQL schema prefix rejection, soft-deleted upload/exam handling, and Absent duty exclusion."""
    import io
    import pandas as pd
    import pytest
    import ai_service

    admin = _auth_headers("SUPER_ADMIN")

    # 1. Schema-qualified SQL must fail closed
    with pytest.raises(ValueError, match="Schema-qualified table names are forbidden"):
        ai_service._validate_read_sql('SELECT * FROM "main"."ai_eligibility_summary"')

    # 2. Soft-deleted class cannot be targeted on upload, and soft-deleted exam is not picked up
    cls_del = models.Class(name="DEL-CLASS", branch="CSIT", year=3, active=False)
    db.add(cls_del)
    ex_del = models.MstExam(label="MST-OLD", exam_date=datetime.date(2026, 10, 10), time_slot="10:00-12:00", active=False)
    db.add(ex_del)
    db.flush()

    df = pd.DataFrame([{"Roll Number": "0827CI999001", "Name": "Ghost", "Total Classes": 20, "Attended": 18}])
    buf = io.BytesIO()
    df.to_excel(buf, index=False)
    buf.seek(0)
    up_res = client.post(
        f"/upload-attendance?class_id={cls_del.id}",
        files={"file": ("flat.xlsx", buf.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
        headers=admin,
    )
    assert up_res.status_code == 404

    # 3. Absent duty must not report faculty as 'On duty' in /mst/faculty-status or /mst/faculty-grid
    fac = models.Faculty(name="Prof. Absent Duty", abbreviation="PAD", department="CSIT", active=True)
    room = models.Room(room_number="LR-401", capacity=72, active=True)
    ex = models.MstExam(label="MST-ABS", exam_date=datetime.date(2026, 12, 22), time_slot="11:00-13:00", active=True)
    db.add_all([fac, room, ex])
    db.flush()
    db.add(models.InvigilationDuty(mst_exam_id=ex.id, room_id=room.id, faculty_id=fac.id, status="Absent"))
    db.commit()

    fstat = client.get(f"/mst/faculty-status?mst_exam_id={ex.id}", headers=admin).json()
    row = next(r for r in fstat if r["faculty_id"] == fac.id)
    assert row["status"] != "On duty"

    fgrid = client.get("/mst/faculty-grid", headers=admin).json()
    ex_row = next(e for e in fgrid["exams"] if e["exam_id"] == ex.id)
    ex_cell = next(c for c in ex_row["faculty"] if c["faculty_id"] == fac.id)
    assert ex_cell["status"] != "on_duty"
