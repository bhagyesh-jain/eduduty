"""Tests for Commit 4: Duty >=2/room, SHB/PG/VK unassignable everywhere, absent marking + replacement, and non-dept period-only."""
import datetime
import time
import jwt

import models
from tests.conftest import TEST_JWT_SECRET


def _auth_headers(role: str = "EXAM_COORDINATOR") -> dict[str, str]:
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


def test_duty_auto_assign_2_per_room_exemptions_absent_and_non_dept(client, db):
    cls = models.Class(name="CI-Duty", branch="CSIT", year=2)
    room = models.Room(room_number="346", capacity=72, active=True)
    db.add_all([cls, room])
    db.flush()

    ex = models.MstExam(
        label="MST-1",
        class_id=cls.id,
        exam_date=datetime.date(2026, 10, 14),  # WED
        time_slot="11:00-13:00",
        active=True,
    )
    db.add(ex)
    db.flush()

    s1 = models.Student(roll_number="0827CI245001", name="Stu One", class_id=cls.id, active=True)
    db.add(s1)
    db.flush()
    db.add(models.Seat(room_id=room.id, mst_exam_id=ex.id, seat_number="1", left_student=s1.id))

    f_free1 = models.Faculty(name="Prof. Free One", abbreviation="FO1", department="CSIT", active=True)
    f_free2 = models.Faculty(name="Prof. Free Two", abbreviation="FO2", department="CSE", active=True)
    f_busy = models.Faculty(name="Prof. Teaching Clash", abbreviation="BTC", department="CSIT", active=True)
    f_nondept = models.Faculty(name="Prof. Humanities Visiting", abbreviation="PHV", department="Humanities", active=True)
    # Even without exempt_from_duty=True explicitly set, SHB/PG/VK are blocked by policy
    f_shb = models.Faculty(name="Dr. Shilpa Bhalerao", abbreviation="SHB", department="CSIT", exempt_from_duty=False, active=True)
    f_pg = models.Faculty(name="Dr. Praveen Gupta", abbreviation="PG", department="CSIT", exempt_from_duty=False, active=True)
    f_vk = models.Faculty(name="Dr. Vandana Kate", abbreviation="VK", department="CSIT", exempt_from_duty=False, active=True)
    db.add_all([f_free1, f_free2, f_busy, f_nondept, f_shb, f_pg, f_vk])
    db.flush()

    db.add(models.FacultyTimetable(
        faculty_id=f_busy.id,
        day_of_week="WED",
        period_start="11:20",
        period_end="12:10",
        subject_code="CSIT-303",
        class_id=cls.id,
        year=2,
    ))
    db.commit()

    headers = _auth_headers()

    # 1. Auto-schedule proposes 2 free CSIT faculty for 1 room (ignores busy, non-dept, and SHB/PG/VK)
    res_prop = client.post("/mst/duties/auto-schedule", json={"mst_exam_ids": [ex.id]}, headers=headers)
    assert res_prop.status_code == 200
    prop = res_prop.json()
    assert len(prop["proposal"]) == 2
    proposed_ids = {p["faculty_id"] for p in prop["proposal"]}
    assert proposed_ids == {f_free1.id, f_free2.id}

    # 2. Apply creates 2 separate duty rows in Room 346 (no overwriting)
    res_apply = client.post("/mst/duties/auto-schedule/apply", json={"assignments": prop["proposal"]}, headers=headers)
    assert res_apply.status_code == 200
    assert res_apply.json()["applied"] == 2

    duties = client.get(f"/mst/duties/{ex.id}", headers=headers).json()
    assert len(duties) == 2
    assert {d["faculty_id"] for d in duties} == {f_free1.id, f_free2.id}

    # 3. Exempt SHB, PG, VK rejected on manual assign and apply
    for ex_fac in (f_shb, f_pg, f_vk):
        r_bad = client.post("/mst/duties/assign", json={"mst_exam_id": ex.id, "room_id": room.id, "faculty_id": ex_fac.id}, headers=headers)
        assert r_bad.status_code == 400
        r_bad_apply = client.post("/mst/duties/auto-schedule/apply", json={"assignments": [{"mst_exam_id": ex.id, "room_id": room.id, "faculty_id": ex_fac.id}]}, headers=headers)
        assert r_bad_apply.status_code == 400

    # 4. Non-dept faculty reported as Period-only in faculty-status
    fstat = {f["faculty_id"]: f for f in client.get(f"/mst/faculty-status?mst_exam_id={ex.id}", headers=headers).json()}
    assert "Period-only" in fstat[f_nondept.id]["reason"]
    assert fstat[f_shb.id]["status"] == "Exempt"
    assert fstat[f_pg.id]["status"] == "Exempt"
    assert fstat[f_vk.id]["status"] == "Exempt"

    # 5. Mark absent + replacement creates DutyReplacement and replaces slot
    first_duty_id = duties[0]["id"]
    r_rep = client.post(
        f"/mst/duties/{first_duty_id}/mark-absent",
        json={"reason": "Medical emergency", "replacement_faculty_id": f_nondept.id},
        headers=headers,
    )
    assert r_rep.status_code == 200
    assert r_rep.json()["replacement_faculty_id"] == f_nondept.id

    updated_duties = {d["id"]: d for d in client.get(f"/mst/duties/{ex.id}", headers=headers).json()}
    assert updated_duties[first_duty_id]["faculty_id"] == f_nondept.id
    assert updated_duties[first_duty_id]["replaced_from"] is not None
