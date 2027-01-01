"""Regression: flat attendance upload must dedupe students and compute eligibility.

Staging incident: uploading Sem VI flat attendance (headers
"Enrollment No. / Student Name / Total Classes Conducted / Attended / Batch")
duplicated students 244 -> 493 and left eligibility at 0/unassessed.
"""
import io

import pandas as pd

import models
from tests.test_upload_attendance import _get_auth_headers

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _flat_bytes(rows):
    output = io.BytesIO()
    df = pd.DataFrame(rows, columns=[
        "Enrollment No.", "Student Name", "Total Classes Conducted",
        "Attended", "Batch",
    ])
    with pd.ExcelWriter(output, engine="openpyxl") as writer:
        df.to_excel(writer, sheet_name="Attendance", index=False)
    return output.getvalue()


def test_flat_upload_dedupes_existing_student_and_computes_eligibility(client, db):
    # Seeded by conftest: class 1 "CI-1", exam 1 MST-1 class 1,
    # student roll 0827CI211001 in class 1.
    headers = _get_auth_headers("EXAM_COORDINATOR")
    before_students = db.query(models.Student).count()
    payload = _flat_bytes([
        ["0827CI211001", "Test Student", 100, 80, 1],   # already exists
        ["0827CI211002", "New Student", 100, 40, 2],    # genuinely new
        ["0827CI211002", "New Student", 100, 40, 2],    # duplicate row in file
    ])
    files = {"file": ("attendance-CI-1-semVI.xlsx", payload, XLSX)}
    resp = client.post("/upload-attendance", headers=headers, files=files,
                       data={"class_id": "1", "batch_label": "MST-attendance-semVI"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["rows_imported"] == 2

    # Only the genuinely new student is created; no duplicates.
    assert db.query(models.Student).count() == before_students + 1
    rolls = [s.roll_number for s in db.query(models.Student).all()]
    assert rolls.count("0827CI211001") == 1
    assert rolls.count("0827CI211002") == 1

    # Eligibility computed on upload for the class exam.
    elig = db.query(models.MstEligibility).filter_by(mst_exam_id=1).all()
    by_roll = {db.query(models.Student).get(e.student_id).roll_number: e
               for e in elig}
    assert by_roll["0827CI211001"].status == "Eligible"
    assert float(by_roll["0827CI211001"].overall_pct) == 80.0
    assert by_roll["0827CI211002"].status in ("Not eligible", "Borderline")

    # Re-upload same batch: idempotent — no new students, no duplicate
    # attendance records, eligibility unchanged.
    att_before = db.query(models.AttendanceRecord).count()
    files = {"file": ("attendance-CI-1-semVI.xlsx", payload, XLSX)}
    resp2 = client.post("/upload-attendance", headers=headers, files=files,
                        data={"class_id": "1",
                              "batch_label": "MST-attendance-semVI"})
    assert resp2.status_code == 200, resp2.text
    assert db.query(models.Student).count() == before_students + 1
    assert db.query(models.AttendanceRecord).count() == att_before


def test_flat_upload_roll_normalization_matches_existing(client, db):
    headers = _get_auth_headers("EXAM_COORDINATOR")
    before = db.query(models.Student).count()
    payload = _flat_bytes([[" 0827ci211001 ", "Test Student", 50, 50, 1]])
    files = {"file": ("attendance.xlsx", payload, XLSX)}
    resp = client.post("/upload-attendance", headers=headers, files=files,
                       data={"class_id": "1", "batch_label": "norm-test"})
    assert resp.status_code == 200, resp.text
    assert db.query(models.Student).count() == before
