"""Tests for Commit 2: Seating generation modes, 72 (9x4x2) / 36-39 single layouts, no 0-student silent no-op, and Acropolis PDF."""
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


def test_seating_does_not_leak_unrelated_class_eligibility_or_zero_noop(client, db):
    """When exam B has no eligibility for its class, never copy class A eligibility or return 200 with 0 students."""
    cls_a = models.Class(name="CSIT-1A", branch="CSIT", year=2)
    cls_b = models.Class(name="CY-Empty", branch="CY", year=3)
    db.add_all([cls_a, cls_b])
    db.flush()

    room = models.Room(room_number="335", capacity=72, active=True)
    ex_a = models.MstExam(label="MST-1", class_id=cls_a.id, exam_date=datetime.date(2026, 10, 14), time_slot="11:00-13:00")
    ex_b = models.MstExam(label="MST-1", class_id=cls_b.id, exam_date=datetime.date(2026, 10, 14), time_slot="11:00-13:00")
    db.add_all([room, ex_a, ex_b])
    db.flush()

    s_a = models.Student(roll_number="0827CI241001", name="Class A Student", class_id=cls_a.id, batch_number=1, active=True)
    s_b = models.Student(roll_number="0827CY231001", name="Class B Student", class_id=cls_b.id, batch_number=1, active=True)
    db.add_all([s_a, s_b])
    db.flush()

    db.add(models.MstEligibility(student_id=s_a.id, mst_exam_id=ex_a.id, overall_pct=85.0, lowest_subject_pct=80.0, status="Eligible"))
    db.commit()

    res = client.post(
        "/mst/seating/generate",
        json={"mst_exam_id": ex_b.id, "room_ids": [room.id]},
        headers=_auth_headers(),
    )
    assert res.status_code == 409


def test_seating_72_paired_different_year_and_37_single_and_acropolis_pdf(client, db):
    cls_yr2 = models.Class(name="CI-1 Yr2", branch="CSIT", year=2)
    cls_yr3 = models.Class(name="CI-1 Yr3", branch="CSIT", year=3)
    db.add_all([cls_yr2, cls_yr3])
    db.flush()

    room = models.Room(room_number="336", capacity=80, active=True)
    ex_yr2 = models.MstExam(label="MST-2", class_id=cls_yr2.id, exam_date=datetime.date(2026, 12, 21), time_slot="11:00-13:00")
    ex_yr3 = models.MstExam(label="MST-2", class_id=cls_yr3.id, exam_date=datetime.date(2026, 12, 21), time_slot="11:00-13:00")
    db.add_all([room, ex_yr2, ex_yr3])
    db.flush()

    for i in range(1, 39):
        s2 = models.Student(roll_number=f"0827CI2410{i:02d}", name=f"Yr2 S{i}", class_id=cls_yr2.id, batch_number=1, active=True)
        db.add(s2)
        db.flush()
        db.add(models.MstEligibility(student_id=s2.id, mst_exam_id=ex_yr2.id, overall_pct=78.0, lowest_subject_pct=70.0, status="Eligible"))

        s3 = models.Student(roll_number=f"0827CI2310{i:02d}", name=f"Yr3 S{i}", class_id=cls_yr3.id, batch_number=2, active=True)
        db.add(s3)
        db.flush()
        db.add(models.MstEligibility(student_id=s3.id, mst_exam_id=ex_yr3.id, overall_pct=82.0, lowest_subject_pct=75.0, status="Eligible"))

    db.commit()

    # 1. Different-year mixed 9x4x2 = 72 layout
    res_mixed = client.post(
        "/mst/seating/generate",
        json={
            "mst_exam_id": ex_yr2.id,
            "room_ids": [room.id],
            "pairing_mode": "different_year",
            "secondary_mst_exam_id": ex_yr3.id,
            "benches_per_room": 36,
            "columns": 4,
        },
        headers=_auth_headers(),
    )
    assert res_mixed.status_code == 200
    data_mixed = res_mixed.json()
    assert data_mixed["seats_created"] == 36
    assert data_mixed["students_seated"] == 72
    assert len(data_mixed["unseated"]) == 4  # 38*2 - 72 = 4

    chart_res = client.get(f"/mst/seating/{ex_yr2.id}", headers=_auth_headers())
    assert chart_res.status_code == 200
    seats = chart_res.json()[0]["seats"]
    assert seats[0]["left"]["year"] == 2
    assert seats[0]["right"]["year"] == 3

    # 2. Acropolis Seating PDF builds cleanly
    pdf_res = client.get(f"/pdf/seating/{ex_yr2.id}/{room.id}", headers=_auth_headers())
    assert pdf_res.status_code == 200
    assert pdf_res.content.startswith(b"%PDF-")

    # 3. Single layout (37 benches = 37 single-seated students)
    res_single = client.post(
        "/mst/seating/generate",
        json={
            "mst_exam_id": ex_yr2.id,
            "room_ids": [room.id],
            "pairing_mode": "single",
            "benches_per_room": 37,
        },
        headers=_auth_headers(),
    )
    assert res_single.status_code == 200
    data_single = res_single.json()
    assert data_single["seats_created"] == 37
    assert data_single["students_seated"] == 37
    assert len(data_single["unseated"]) == 1
