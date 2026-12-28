"""Tests for AI assistant repair (Commit 1): boolean/integer fix, SQL error sanitization, MST-1/2 queries, and Eligibility PDF."""
from unittest.mock import patch, AsyncMock
import datetime
import time
import jwt
import pytest
from sqlalchemy import text

import models
import ai_service
from main import _AI_VIEW_DEFS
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


def _ensure_test_views(db):
    for vname, vbody in _AI_VIEW_DEFS.items():
        db.execute(text(f"CREATE VIEW IF NOT EXISTS {vname} AS {vbody}"))
    db.commit()


def _seed_ai_eligibility_data(db):
    _ensure_test_views(db)
    cls = db.query(models.Class).filter_by(name="CI-1").first()
    if not cls:
        cls = models.Class(name="CI-1", branch="CSIT", year=2)
        db.add(cls)
        db.flush()

    ex1 = db.query(models.MstExam).filter_by(label="MST-1").first()
    if not ex1:
        ex1 = models.MstExam(label="MST-1", class_id=cls.id, exam_date=datetime.date(2026, 10, 14), time_slot="10:30-12:00")
        db.add(ex1)
        db.flush()

    ex2 = db.query(models.MstExam).filter_by(label="MST-2").first()
    if not ex2:
        ex2 = models.MstExam(label="MST-2", class_id=cls.id, exam_date=datetime.date(2026, 12, 21), time_slot="11:00-13:00")
        db.add(ex2)
        db.flush()

    s1 = models.Student(roll_number="0827CI241001", name="Alice Sharma", class_id=cls.id, batch_number="1", active=True)
    s2 = models.Student(roll_number="0827CI241002", name="Bob Verma", class_id=cls.id, batch_number="1", active=True)
    db.add_all([s1, s2])
    db.flush()

    db.add_all([
        models.MstEligibility(student_id=s1.id, mst_exam_id=ex1.id, overall_pct=82.0, lowest_subject_pct=75.0, status="Eligible"),
        models.MstEligibility(student_id=s2.id, mst_exam_id=ex1.id, overall_pct=38.0, lowest_subject_pct=30.0, status="Not eligible"),
        models.MstEligibility(student_id=s1.id, mst_exam_id=ex2.id, overall_pct=80.0, lowest_subject_pct=74.0, status="Eligible"),
        models.MstEligibility(student_id=s2.id, mst_exam_id=ex2.id, overall_pct=47.0, lowest_subject_pct=45.0, status="Borderline"),
    ])
    db.commit()
    return cls, ex1, ex2


def test_ai_read_prompt_uses_006_view_columns_only():
    assert "class_year" not in ai_service.READ_SYSTEM_PROMPT
    assert "mst_exam_id" not in ai_service.READ_SYSTEM_PROMPT
    assert "borderline_count" in ai_service.READ_SYSTEM_PROMPT
    assert "faculty_id" in ai_service.READ_SYSTEM_PROMPT


@pytest.mark.asyncio
async def test_ai_query_offline_heuristic_eligibility_mst1_and_mst2(db):
    _seed_ai_eligibility_data(db)

    with patch("ai_service._llm_chat", new=AsyncMock(side_effect=RuntimeError("Offline"))):
        res = await ai_service.handle_ai_message(
            "How many students are eligible for MST-1 and MST-2?",
            db,
            read_db=db,
        )

    assert res["type"] == "answer"
    assert "Alice Sharma" in res["content"]
    assert "MST-1" in res["content"]
    assert "MST-2" in res["content"]
    assert "/pdf/eligibility/" in res["content"]


def test_ai_query_sanitizes_internal_sql_errors(client):
    with patch(
        "ai_service.handle_ai_message",
        new=AsyncMock(side_effect=Exception('psycopg2.errors.UndefinedColumn: column "type" does not exist LINE 1: SELECT * FROM foo')),
    ):
        resp = client.post("/ai/query", json={"message": "How many eligible?"}, headers=_auth_headers())

    assert resp.status_code == 500
    detail = resp.json().get("detail", "")
    assert "psycopg2" not in detail
    assert "SELECT" not in detail
    assert "does not exist" not in detail


def test_ai_pdf_intent_and_eligibility_pdf_endpoints(client, db):
    _, ex1, ex2 = _seed_ai_eligibility_data(db)
    headers = _auth_headers()

    resp_ai = client.post("/ai/query", json={"message": "Download not eligible students PDF for MST-1"}, headers=headers)
    assert resp_ai.status_code == 200
    payload = resp_ai.json()
    assert payload["type"] == "pdf_link"
    assert payload["content"] == f"/pdf/eligibility/{ex1.id}?filter=not_eligible"

    pdf_elig = client.get(f"/pdf/eligibility/{ex1.id}?filter=eligible", headers=headers)
    assert pdf_elig.status_code == 200
    assert pdf_elig.headers["content-type"].startswith("application/pdf")
    assert pdf_elig.content.startswith(b"%PDF-")

    pdf_not = client.get(f"/pdf/eligibility/{ex1.id}?filter=not_eligible", headers=headers)
    assert pdf_not.status_code == 200
    assert pdf_not.content.startswith(b"%PDF-")

    pdf_bord = client.get(f"/pdf/eligibility/{ex2.id}?filter=borderline", headers=headers)
    assert pdf_bord.status_code == 200
    assert pdf_bord.content.startswith(b"%PDF-")


def test_rls_hmac_helpers_present_and_fail_closed(monkeypatch):
    monkeypatch.delenv("EDUDUTY_RLS_HMAC_SECRET", raising=False)
    with pytest.raises(RuntimeError):
        ai_service.get_rls_hmac_secret()

    monkeypatch.setenv("EDUDUTY_RLS_HMAC_SECRET", ai_service.KNOWN_INSECURE_DEV_SECRET)
    with pytest.raises(RuntimeError):
        ai_service.get_rls_hmac_secret()

    monkeypatch.setenv("EDUDUTY_RLS_HMAC_SECRET", "a_very_secure_random_test_hmac_secret_value_12345")
    ctx = ai_service.mint_signed_identity_context(None)
    assert set(ctx.keys()) == {"uid", "fac_id", "role", "ts", "nonce", "sig"}
    assert len(ctx["sig"]) == 64


def test_super_admin_structured_reporting_and_pg_heuristic_compatibility(db, monkeypatch):
    """Ensure SUPER_ADMIN can run all 5 structured ops and _heuristic_answer avoids ungranted .active columns on PG."""
    _, ex1, _ = _seed_ai_eligibility_data(db)
    super_admin = models.User(id=99, name="Super Admin", role="SUPER_ADMIN", email="sa@eduduty.ac.in")

    for op_name in (
        "get_eligibility_summary",
        "get_attendance_summary",
        "get_vt_candidates",
        "get_duty_roster",
        "get_vt_follow_up_status",
    ):
        res = ai_service.execute_structured_reporting_op(op_name, {}, db, current_user=super_admin)
        assert res["operation"] == op_name

    # Guard against queries using ungranted columns like classes.active or mst_exams.active when is_pg=True
    monkeypatch.setenv("EDUDUTY_RLS_HMAC_SECRET", "a_very_secure_random_test_hmac_secret_value_12345")
    executed_sqls: list[str] = []
    orig_execute = db.execute

    def _spy_execute(stmt, *args, **kwargs):
        sql_txt = str(stmt)
        executed_sqls.append(sql_txt)
        if "set_config" in sql_txt:
            return None
        return orig_execute(stmt, *args, **kwargs)

    with patch("ai_service._is_pg_session", return_value=True), patch.object(db, "execute", side_effect=_spy_execute):
        ans = ai_service._heuristic_answer("How many students are eligible for MST-1?", db, current_user=super_admin)
        assert ans["type"] == "answer"
        assert f"/pdf/eligibility/{ex1.id}" in ans["content"]

    assert not any("active IS TRUE" in s for s in executed_sqls)
