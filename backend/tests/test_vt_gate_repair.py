"""Tests for Commit 6: Remedial/VT compulsory on absent both MST-1 & MST-2, gated until both MSTs are complete."""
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


def test_vt_compulsory_absent_both_mst_gated_until_both_done(client, db):
    cls = models.Class(name="CI-VTGate", branch="CSIT", year=2)
    db.add(cls)
    db.flush()

    ex1 = models.MstExam(label="MST-1", class_id=cls.id, exam_date=datetime.date(2026, 10, 14), time_slot="10:30-12:00", active=True)
    ex2 = models.MstExam(label="MST-2", class_id=cls.id, exam_date=datetime.date(2026, 12, 21), time_slot="11:00-13:00", active=True)
    db.add_all([ex1, ex2])
    db.flush()

    s_both_abs = models.Student(roll_number="0827CI247001", name="Double Absent", class_id=cls.id, active=True)
    s_one_pres = models.Student(roll_number="0827CI247002", name="Cleared MST2", class_id=cls.id, active=True)
    db.add_all([s_both_abs, s_one_pres])
    db.flush()

    for ex in (ex1, ex2):
        for s in (s_both_abs, s_one_pres):
            db.add(models.MstEligibility(student_id=s.id, mst_exam_id=ex.id, overall_pct=85.0, lowest_subject_pct=80.0, status="Eligible"))
    db.commit()

    headers = _auth_headers()

    # Step 1: Mark only MST-1 Absent for both students -> gate MUST remain locked
    for s in (s_both_abs, s_one_pres):
        r1 = client.post("/mst/attendance/mark", json={"mst_exam_id": ex1.id, "student_id": s.id, "status": "Absent"}, headers=headers)
        assert r1.status_code == 200

    stats_half = client.get(f"/follow-up/stats?class_id={cls.id}", headers=headers).json()
    assert stats_half["mst_1_completed"] is True
    assert stats_half["mst_2_completed"] is False
    assert stats_half["both_msts_completed"] is False

    # Premature export blocked (409)
    assert client.get(f"/follow-up/export?class_id={cls.id}", headers=headers).status_code == 409
    assert client.get(f"/follow-up/export-pdf?class_id={cls.id}", headers=headers).status_code == 409

    # Rows are under_review until MST-2 completes
    rows_half = {r["student_id"]: r for r in client.get(f"/follow-up?class_id={cls.id}", headers=headers).json()}
    assert rows_half[s_both_abs.id]["final_status"] == "under_review"

    # Step 2: Mark MST-2 Absent for s_both_abs and Present for s_one_pres -> gate unlocks!
    assert client.post("/mst/attendance/mark", json={"mst_exam_id": ex2.id, "student_id": s_both_abs.id, "status": "Absent"}, headers=headers).status_code == 200
    assert client.post("/mst/attendance/mark", json={"mst_exam_id": ex2.id, "student_id": s_one_pres.id, "status": "Present"}, headers=headers).status_code == 200

    stats_done = client.get(f"/follow-up/stats?class_id={cls.id}", headers=headers).json()
    assert stats_done["mst_1_completed"] is True
    assert stats_done["mst_2_completed"] is True
    assert stats_done["both_msts_completed"] is True
    assert stats_done["by_final_status"].get("compulsory") == 1
    assert stats_done["by_final_status"].get("not_required") == 1

    rows_done = {r["student_id"]: r for r in client.get(f"/follow-up?class_id={cls.id}", headers=headers).json()}
    assert rows_done[s_both_abs.id]["calculated_status"] == "compulsory"
    assert rows_done[s_both_abs.id]["final_status"] == "compulsory"
    assert rows_done[s_one_pres.id]["final_status"] == "not_required"

    # Unlocked exports succeed cleanly
    xlsx_res = client.get(f"/follow-up/export?class_id={cls.id}", headers=headers)
    assert xlsx_res.status_code == 200
    assert xlsx_res.content.startswith(b"PK\x03\x04")

    pdf_res = client.get(f"/follow-up/export-pdf?class_id={cls.id}", headers=headers)
    assert pdf_res.status_code == 200
    assert pdf_res.content.startswith(b"%PDF-")
