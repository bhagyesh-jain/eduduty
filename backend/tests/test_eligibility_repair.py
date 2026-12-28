"""Tests for Commit 3: 75%/50% eligibility toggle persistence, recalculation, override preservation, and Eligible/Not-Eligible PDFs."""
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


def test_eligibility_threshold_75_toggle_persists_and_recomputes(client, db):
    cls = models.Class(name="CI-Thresh", branch="CSIT", year=2)
    db.add(cls)
    db.flush()

    ex = models.MstExam(label="MST-1", class_id=cls.id, exam_date=datetime.date(2026, 10, 14), time_slot="10:30-12:00")
    db.add(ex)
    db.flush()

    s_60 = models.Student(roll_number="0827CI249001", name="Student 60", class_id=cls.id, active=True)
    s_72 = models.Student(roll_number="0827CI249002", name="Student 72", class_id=cls.id, active=True)
    s_80 = models.Student(roll_number="0827CI249003", name="Student 80", class_id=cls.id, active=True)
    db.add_all([s_60, s_72, s_80])
    db.flush()

    db.add_all([
        models.AttendanceRecord(student_id=s_60.id, classes_conducted=100, classes_attended=60),
        models.AttendanceRecord(student_id=s_72.id, classes_conducted=100, classes_attended=72),
        models.AttendanceRecord(student_id=s_80.id, classes_conducted=100, classes_attended=80),
        models.MstEligibility(student_id=s_60.id, mst_exam_id=ex.id, overall_pct=60.0, lowest_subject_pct=60.0, status="Eligible"),
        models.MstEligibility(student_id=s_72.id, mst_exam_id=ex.id, overall_pct=72.0, lowest_subject_pct=72.0, status="Eligible"),
        models.MstEligibility(student_id=s_80.id, mst_exam_id=ex.id, overall_pct=80.0, lowest_subject_pct=80.0, status="Eligible"),
    ])
    db.commit()

    # VIEWER cannot mutate settings
    viewer_res = client.put("/eligibility/settings", json={"threshold_pct": 75}, headers=_auth_headers("VIEWER"))
    assert viewer_res.status_code == 403

    # Invalid threshold rejected
    bad_res = client.put("/eligibility/settings", json={"threshold_pct": 65}, headers=_auth_headers())
    assert bad_res.status_code == 422

    # Set 75%
    res_75 = client.put("/eligibility/settings", json={"threshold_pct": 75}, headers=_auth_headers())
    assert res_75.status_code == 200
    assert res_75.json()["threshold_pct"] == 75

    # Verify persistence across GET
    get_res = client.get("/eligibility/settings", headers=_auth_headers())
    assert get_res.status_code == 200
    assert get_res.json()["threshold_pct"] == 75

    rows = {r["roll_number"]: r for r in client.get(f"/eligibility/{ex.id}", headers=_auth_headers()).json()}
    assert rows["0827CI249001"]["status"] == "Not eligible"  # 60% < 70%
    assert rows["0827CI249002"]["status"] == "Borderline"    # 72% in 70-74.99%
    assert rows["0827CI249003"]["status"] == "Eligible"      # 80% >= 75%

    # Download both Eligible and Not Eligible PDFs
    pdf_elig = client.get(f"/pdf/eligibility/{ex.id}?filter=eligible", headers=_auth_headers())
    assert pdf_elig.status_code == 200
    assert pdf_elig.content.startswith(b"%PDF-")

    pdf_not = client.get(f"/pdf/eligibility/{ex.id}?filter=not_eligible", headers=_auth_headers())
    assert pdf_not.status_code == 200
    assert pdf_not.content.startswith(b"%PDF-")

    # Toggle back to 50%
    res_50 = client.put("/eligibility/settings", json={"threshold_pct": 50}, headers=_auth_headers())
    assert res_50.status_code == 200
    assert res_50.json()["threshold_pct"] == 50
