"""Tests for Commit 5: Roll call Present/Absent persistence & Faculty login assignment + JWT role sync."""
import datetime
import time
import jwt

import models
from core import security
from tests.conftest import TEST_JWT_SECRET


def _auth_headers(role: str = "SUPER_ADMIN", uid: str = None, email: str = None) -> dict[str, str]:
    payload = {
        "sub": uid or f"uid-{role.lower()}",
        "email": email or f"{role.lower()}@eduduty.ac.in",
        "app_metadata": {"role": role},
        "user_metadata": {"name": f"Test {role}", "role": role},
        "iss": "https://test.supabase.co/auth/v1",
        "aud": "authenticated",
        "exp": int(time.time()) + 3600,
    }
    token = jwt.encode(payload, TEST_JWT_SECRET, algorithm="HS256")
    return {"Authorization": f"Bearer {token}"}


def test_rollcall_mark_present_then_absent_persists(client, db):
    cls = models.Class(name="CI-Roll", branch="CSIT", year=2)
    db.add(cls)
    db.flush()

    ex = models.MstExam(label="MST-1", class_id=cls.id, exam_date=datetime.date(2026, 10, 14), time_slot="10:30-12:00")
    db.add(ex)
    db.flush()

    s1 = models.Student(roll_number="0827CI246001", name="Riya Joshi", class_id=cls.id, active=True)
    db.add(s1)
    db.flush()
    db.add(models.MstEligibility(student_id=s1.id, mst_exam_id=ex.id, overall_pct=88.0, lowest_subject_pct=80.0, status="Eligible"))
    db.commit()

    headers = _auth_headers("EXAM_COORDINATOR")

    # Click -> Present
    r_p = client.post("/mst/attendance/mark", json={"mst_exam_id": ex.id, "student_id": s1.id, "status": "Present"}, headers=headers)
    assert r_p.status_code == 200
    assert r_p.json()["status"] == "Present"

    rows_p = {r["student_id"]: r["status"] for r in client.get(f"/mst/attendance/rollcall/{ex.id}", headers=headers).json()}
    assert rows_p[s1.id] == "Present"

    # Double-click -> Absent
    r_a = client.post("/mst/attendance/mark", json={"mst_exam_id": ex.id, "student_id": s1.id, "status": "Absent"}, headers=headers)
    assert r_a.status_code == 200
    assert r_a.json()["status"] == "Absent"

    rows_a = {r["student_id"]: r["status"] for r in client.get(f"/mst/attendance/rollcall/{ex.id}", headers=headers).json()}
    assert rows_a[s1.id] == "Absent"


def test_faculty_login_assignment_and_jwt_role_sync(client, db):
    fac = models.Faculty(name="Prof. Ashwinee Gadwal", abbreviation="AG", department="CSIT", active=True)
    db.add(fac)
    db.commit()

    super_headers = _auth_headers("SUPER_ADMIN")
    admin_headers = _auth_headers("ADMIN")
    coord_headers = _auth_headers("EXAM_COORDINATOR")

    # Non-admin roles rejected
    assert client.get("/users", headers=coord_headers).status_code == 403
    assert client.post(
        "/users/assign-login",
        json={"email": "ag@acropolis.in", "role": "FACULTY", "faculty_id": fac.id},
        headers=coord_headers,
    ).status_code == 403

    # ADMIN cannot assign SUPER_ADMIN
    esc = client.post(
        "/users/assign-login",
        json={"email": "ag@acropolis.in", "role": "SUPER_ADMIN", "faculty_id": fac.id},
        headers=admin_headers,
    )
    assert esc.status_code == 403

    # Assign faculty login
    res = client.post(
        "/users/assign-login",
        json={"email": "AG@acropolis.in", "role": "FACULTY", "faculty_id": fac.id},
        headers=super_headers,
    )
    assert res.status_code == 200
    body = res.json()
    assert body["email"] == "ag@acropolis.in"
    assert body["faculty_id"] == fac.id
    assert body["faculty_name"] == "Prof. Ashwinee Gadwal"
    assert body["linked_status"] == "pending"

    # When faculty later signs in with Supabase JWT lacking explicit app_metadata.role, DB assignment sticks
    logged_in = security.get_or_create_user_from_jwt(db, {
        "sub": "supa-uid-ag-1",
        "email": "ag@acropolis.in",
        "app_metadata": {},
        "user_metadata": {"name": "Ashwinee"},
    })
    assert logged_in.supabase_uid == "supa-uid-ag-1"
    assert logged_in.role == "FACULTY"
    assert logged_in.faculty_id == fac.id

    # If Supabase app_metadata.role later promotes VIEWER -> SUPER_ADMIN, re-login syncs DB role
    u_viewer = security.get_or_create_user_from_jwt(db, {
        "sub": "supa-uid-promote",
        "email": "promote@acropolis.in",
        "app_metadata": {"role": "VIEWER"},
    })
    assert u_viewer.role == "VIEWER"

    u_promoted = security.get_or_create_user_from_jwt(db, {
        "sub": "supa-uid-promote",
        "email": "promote@acropolis.in",
        "app_metadata": {"role": "SUPER_ADMIN"},
    })
    assert u_promoted.role == "SUPER_ADMIN"
