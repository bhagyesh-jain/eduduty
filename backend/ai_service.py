"""
AI Service — cloud-first LLM integration for MST Operations Portal.

Architecture:
  - LLM provider chain (tried in order, first success wins):
      1. Groq cloud API   (GROQ_API_KEY)   — free tier, no card, fastest
      2. Gemini cloud API (GEMINI_API_KEY) — free tier via Google AI Studio
      3. Local Ollama     (fallback for fully-offline dev)
    Both cloud providers use the OpenAI-compatible /chat/completions API.
    The backend only needs an API key as an environment variable — nothing to
    install or keep running on the host, so the site works the same on a
    laptop, Render, Railway, or any VPS.
  - Read path:  NL question → LLM generates SELECT → validated → run on ai_reader views → LLM formats answer
  - Write path: NL intent   → LLM returns structured JSON → validated Pydantic schema →
                              dispatched to named ORM operation → audit_log entry created
  - PDF path:   triggered by explicit intent keyword → returns download URL

Never executes raw SQL from the model. Writes go through the ORM CRUD layer only.
API keys are never logged or returned to the client.

PRIVACY NOTE: Contextual query views and prompts sent to external LLM providers
(Groq / Gemini) may contain student names and roll numbers. For strict student data
privacy or air-gapped on-premises deployments, configure local Ollama
(e.g., set AI_PROVIDERS=ollama, leaving cloud API keys unset).
"""

import json
import os
import re
import datetime
import hashlib
import hmac
import logging
import time
import uuid
from typing import Optional
import httpx
from dotenv import load_dotenv

load_dotenv()

from sqlalchemy.orm import Session
from sqlalchemy import text

import models
import crud
from database import get_readonly_connection

logger = logging.getLogger(__name__)

# ── Trusted Identity Context Configuration (Stage B4.2B.2 & B4.2B.5) ──────────
KNOWN_INSECURE_DEV_SECRET = "eduduty_insecure_default_hmac_secret_for_dev_only_32b"


def get_rls_hmac_secret() -> str:
    """
    Retrieve and validate the HMAC signing key for PostgreSQL Row-Level Security identity context.
    Fails closed if the secret is missing, empty, matches known insecure development defaults,
    or has insufficient entropy (< 32 characters).
    """
    secret = os.environ.get("EDUDUTY_RLS_HMAC_SECRET", "").strip()
    if not secret:
        raise RuntimeError(
            "CRITICAL SECURITY CONFIGURATION ERROR: EDUDUTY_RLS_HMAC_SECRET environment variable "
            "is missing or empty. A secure high-entropy signing secret must be supplied."
        )
    if secret == KNOWN_INSECURE_DEV_SECRET:
        raise RuntimeError(
            "CRITICAL SECURITY CONFIGURATION ERROR: The known insecure development signing secret "
            "is rejected. Production and deployable environments must configure a unique, high-entropy secret."
        )
    if len(secret) < 32:
        raise RuntimeError(
            "CRITICAL SECURITY CONFIGURATION ERROR: EDUDUTY_RLS_HMAC_SECRET has insufficient entropy "
            "(minimum 32 characters required)."
        )
    return secret


def mint_signed_identity_context(current_user: Optional[models.User]) -> dict:
    """
    Generate an authenticated, cryptographically signed identity context for PostgreSQL queries.
    Prevents unauthorized GUC manipulation or identity spoofing by untrusted database roles.
    """
    user_id_str = str(current_user.id) if (current_user and current_user.id is not None) else ""
    fac_id_str = str(current_user.faculty_id) if (current_user and current_user.faculty_id is not None) else ""
    role_str = (current_user.role or "").strip().lower() if current_user else ""
    issued_at = str(int(time.time()))
    nonce = uuid.uuid4().hex[:16]

    secret = get_rls_hmac_secret()
    canonical_payload = f"{user_id_str}:{fac_id_str}:{role_str}:{issued_at}:{nonce}"
    sig = hmac.new(
        secret.encode("utf-8"),
        canonical_payload.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()

    return {
        "uid": user_id_str,
        "fac_id": fac_id_str,
        "role": role_str,
        "ts": issued_at,
        "nonce": nonce,
        "sig": sig,
    }

# ── Configuration ──────────────────────────────────────────────────────────────
# Cloud-first: the AI works wherever the backend is hosted — no local Ollama needed.
# Providers are tried in AI_PROVIDERS order; entries without a key are skipped.
#
#   Get a free Groq key (no credit card): https://console.groq.com/keys
#   Windows PowerShell — set for the current session BEFORE starting uvicorn
#   (do NOT commit the key; backend/.env is tracked in git):
#       $env:GROQ_API_KEY="gsk_..."
#   Optional overrides:
#       $env:GROQ_MODEL="openai/gpt-oss-20b"   # if Groq deprecates the default
#       $env:GEMINI_API_KEY="..."              # backup provider from https://aistudio.google.com/
#       $env:AI_PROVIDERS="groq,gemini,ollama"        # change order / drop providers
#   On Render / Railway / VPS: add GROQ_API_KEY as an environment variable.

GROQ_API_KEY  = os.environ.get("GROQ_API_KEY")
GROQ_MODEL    = os.environ.get("GROQ_MODEL", "openai/gpt-oss-20b")
GROQ_BASE_URL = os.environ.get("GROQ_BASE_URL", "https://api.groq.com/openai/v1")

GEMINI_API_KEY  = os.environ.get("GEMINI_API_KEY")
GEMINI_MODEL    = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash")
GEMINI_BASE_URL = os.environ.get(
    "GEMINI_BASE_URL", "https://generativelanguage.googleapis.com/v1beta/openai")

OLLAMA_BASE_URL = os.environ.get("OLLAMA_BASE_URL", "http://localhost:11434")
OLLAMA_MODEL    = os.environ.get("OLLAMA_MODEL", "gemma2:2b")

AI_PROVIDERS = [
    p.strip().lower()
    for p in os.environ.get("AI_PROVIDERS", "groq,gemini,ollama").split(",")
    if p.strip()
]


def _is_cloud_allowed() -> bool:
    """Return True if external cloud LLM providers (Groq, Gemini) are permitted. Default is False."""
    return os.environ.get("AI_ALLOW_CLOUD", "false").strip().lower() in ("true", "1", "yes")


# Only these views are queryable by the AI (read path)
ALLOWED_READ_VIEWS = {
    "ai_eligibility_summary",
    "ai_attendance_summary",
    "ai_vt_candidates",
    "ai_duty_roster",
    "v_vt_follow_up_status",
}

# Only these operations can be triggered by the AI (write path)
ALLOWED_WRITE_OPS = {
    "override_eligibility",
    "mark_attempt_status",
    "assign_duty",
}

# ── Prompts ────────────────────────────────────────────────────────────────────
READ_SYSTEM_PROMPT = """
You are a read-only SQL assistant for an MST (midterm exam) operations database.
You may ONLY query these views (no other tables):

- ai_eligibility_summary(class_name, mst_label, eligible_count, borderline_count, ineligible_count, missing_count)
- ai_attendance_summary(class_name, mst_label, roll_number, student_name, overall_pct, lowest_subject_pct)
- ai_vt_candidates(class_name, roll_number, student_name, mst1_status, mst2_status)
- ai_duty_roster(mst_label, exam_date, room_number, faculty_name, faculty_id, duty_status)
- v_vt_follow_up_status(roll_number, student_name, class_name, mst_1_label, mst_2_label,
    mst_1_appeared, mst_2_appeared, calculated_status, final_status, overridden,
    override_reason, rule_version, updated_at)
  calculated_status/final_status are one of: not_required, compulsory, under_review, excused, completed.
  mst_1_appeared/mst_2_appeared are TRUE (present), FALSE (absent), or NULL (missing record).
  class_name distinguishes sections and years (e.g. 'CI-1', 'CI-2', 'CY', 'CI-1 (Yr 3)', etc.).

Rules:
1. Only generate SELECT statements.
2. No subqueries that touch tables not in the list above.
3. Return ONLY the SQL, nothing else. No markdown, no explanation.
4. Distinguish clearly between MST-1 and MST-2 (`mst_label`) and between classes (`class_name`). Use ONLY the exact columns listed above.

Examples:
Q: How many CI-1 students are eligible for MST-1?
A: SELECT class_name, mst_label, eligible_count, borderline_count, ineligible_count FROM ai_eligibility_summary WHERE class_name LIKE '%CI-1%' AND mst_label='MST-1';

Q: Show eligible students for MST-1 and MST-2
A: SELECT class_name, mst_label, eligible_count, borderline_count, ineligible_count, missing_count FROM ai_eligibility_summary ORDER BY mst_label, class_name;

Q: List borderline students in CI-2
A: SELECT roll_number, student_name, class_name, mst_label, overall_pct FROM ai_attendance_summary WHERE class_name LIKE '%CI-2%' AND overall_pct >= 45 AND overall_pct < 50;

Q: Who is absent in both MST-1 and MST-2?
A: SELECT roll_number, student_name, class_name FROM v_vt_follow_up_status WHERE final_status='compulsory';

Q: What are the VT candidate stats?
A: SELECT final_status, COUNT(*) AS count FROM v_vt_follow_up_status GROUP BY final_status;
"""

WRITE_SYSTEM_PROMPT = """
You are a controlled write assistant for an MST operations database.
You may ONLY produce JSON for one of these three operations:

1. override_eligibility
   {"operation": "override_eligibility", "roll_number": "...", "mst_label": "MST-1 or MST-2", "reason": "..."}

2. mark_attempt_status
   {"operation": "mark_attempt_status", "roll_number": "...", "mst_label": "MST-1 or MST-2", "status": "Present|Absent|Late|Excused|Signature missing"}

3. assign_duty
   {"operation": "assign_duty", "faculty_name": "...", "mst_label": "MST-1 or MST-2", "room_number": "..."}

Rules:
1. Return ONLY valid JSON. No markdown fences, no explanation.
2. If the request is ambiguous or doesn't fit any operation, return: {"operation": "unsupported"}
3. Reason fields must be non-empty strings.
"""

FORMAT_SYSTEM_PROMPT = """
You are a helpful assistant summarising database query results for a college exam coordinator.
Format the result clearly and concisely. Use plain English. No SQL. No JSON. No markdown tables.
Keep it under 4 sentences.
"""

# ── LLM provider chain ─────────────────────────────────────────────────────────

async def _openai_compat_chat(base_url: str, api_key: str, model: str,
                              system: str, user: str, temperature: float) -> str:
    """POST to an OpenAI-compatible /chat/completions endpoint (Groq, Gemini)."""
    payload = {
        "model": model,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user",   "content": user},
        ],
        "temperature": temperature,
        "stream": False,
    }
    async with httpx.AsyncClient(timeout=60.0) as client:
        resp = await client.post(
            f"{base_url}/chat/completions",
            json=payload,
            headers={"Authorization": f"Bearer {api_key}"},
        )
        if resp.status_code == 401:
            raise RuntimeError("API key rejected (401) — check the key and try again.")
        if resp.status_code == 404:
            raise RuntimeError(
                f"Model '{model}' not found (404) — it may have been deprecated. "
                f"Check the provider's current model list and set the *_MODEL env var."
            )
        if resp.status_code == 429:
            raise RuntimeError("Rate limit hit (429) — wait a minute and retry.")
        resp.raise_for_status()
        return resp.json()["choices"][0]["message"]["content"].strip()


async def _ollama_chat(system: str, user: str, temperature: float = 0.1) -> str:
    """Send a chat completion request to the local Ollama instance (offline fallback)."""
    payload = {
        "model": OLLAMA_MODEL,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user",   "content": user},
        ],
        "stream": False,
        "options": {"temperature": temperature},
    }
    try:
        async with httpx.AsyncClient(timeout=60.0) as client:
            resp = await client.post(f"{OLLAMA_BASE_URL}/api/chat", json=payload)
            resp.raise_for_status()
            return resp.json()["message"]["content"].strip()
    except httpx.ConnectError:
        raise ConnectionError(
            f"Cannot reach Ollama at {OLLAMA_BASE_URL}. "
            f"Start Ollama (https://ollama.com/download) and run: ollama pull {OLLAMA_MODEL}"
        )


async def _llm_chat(system: str, user: str, temperature: float = 0.1) -> str:
    """Try each configured provider in order; the first success wins. Respects AI_ALLOW_CLOUD."""
    allow_cloud = _is_cloud_allowed()
    errors = []
    for provider in AI_PROVIDERS:
        try:
            if provider == "groq":
                if not allow_cloud:
                    # Cloud provider disabled by AI_ALLOW_CLOUD policy
                    continue
                if not GROQ_API_KEY:
                    errors.append("groq: GROQ_API_KEY not set")
                    continue
                return await _openai_compat_chat(
                    GROQ_BASE_URL, GROQ_API_KEY, GROQ_MODEL, system, user, temperature)
            elif provider == "gemini":
                if not allow_cloud:
                    # Cloud provider disabled by AI_ALLOW_CLOUD policy
                    continue
                if not GEMINI_API_KEY:
                    errors.append("gemini: GEMINI_API_KEY not set")
                    continue
                return await _openai_compat_chat(
                    GEMINI_BASE_URL, GEMINI_API_KEY, GEMINI_MODEL, system, user, temperature)
            elif provider == "ollama":
                return await _ollama_chat(system, user, temperature)
            else:
                errors.append(f"{provider}: unknown provider name")
        except Exception as e:
            errors.append(f"{provider}: {e}")
    raise RuntimeError(
        "AI is unreachable — " + " | ".join(errors) +
        ". Configure Ollama locally or enable AI_ALLOW_CLOUD=true with valid cloud API keys."
    )


def _aggregate_for_cloud(rows: list[dict]) -> str:
    """Strip all PII (names, roll numbers) and aggregate data to summary numbers only."""
    if not rows:
        return json.dumps({"count": 0, "summary": "No matching records found."})

    sensitive_keys = {"student_name", "name", "roll_number", "roll"}
    has_pii = any(sensitive_keys.intersection(k.lower() for k in r.keys()) for r in rows)
    if has_pii:
        return json.dumps({
            "total_records": len(rows),
            "summary_counts": f"{len(rows)} matching records retrieved.",
            "privacy_notice": "Individual names and roll numbers were stripped before cloud summarisation."
        })
    return json.dumps(rows)


# ── SQL validator (read path) ──────────────────────────────────────────────────

def _validate_read_sql(sql: str) -> str:
    """Raise ValueError if SQL is not a safe SELECT over allowed views using sqlglot AST."""
    if not sql or not sql.strip():
        raise ValueError("Empty query.")

    raw = sql.strip()

    # Reject comments
    if "/*" in raw or "--" in raw:
        raise ValueError("Comments are not allowed in queries.")

    # Reject semicolon chaining
    stripped = raw.rstrip(";").strip()
    if ";" in stripped:
        raise ValueError("Multi-statement SQL queries are forbidden.")

    # Reject PRAGMA or ATTACH
    upper_raw = raw.upper()
    if re.search(r"\b(PRAGMA|ATTACH)\b", upper_raw):
        raise ValueError("PRAGMA and ATTACH commands are forbidden.")

    import sqlglot
    from sqlglot import exp

    try:
        tokens = sqlglot.tokenize(stripped)
        if any(t.comments for t in tokens):
            raise ValueError("Comments are not allowed in queries.")
        statements = sqlglot.parse(stripped)
    except Exception as e:
        if isinstance(e, ValueError):
            raise
        raise ValueError(f"Failed to parse SQL: {e}")

    if len(statements) != 1:
        raise ValueError("Exactly one SQL statement is allowed.")

    stmt = statements[0]
    if stmt is None or not isinstance(stmt, (exp.Select, exp.Union, exp.Intersect, exp.Except)):
        raise ValueError("Only SELECT statements are allowed.")

    # Block destructive or administrative operations inside CTEs or subqueries
    forbidden_types = (
        exp.Insert, exp.Update, exp.Delete, exp.Drop,
        exp.Alter, exp.Create, exp.Command, exp.Pragma
    )
    for forbidden in forbidden_types:
        if list(stmt.find_all(forbidden)):
            raise ValueError("Query contains forbidden data manipulation or administrative operations.")

    # Collect CTE aliases across the entire query AST and forbid shadowing allowed views
    cte_names = set()
    for cte in stmt.find_all(exp.CTE):
        if cte.alias_or_name:
            cte_alias = cte.alias_or_name.lower()
            if cte_alias in ALLOWED_READ_VIEWS:
                raise ValueError(f"CTE alias '{cte_alias}' cannot shadow protected reporting views.")
            cte_names.add(cte_alias)

    # Ensure all tables/views referenced are unqualified and in ALLOWED_READ_VIEWS
    for t in stmt.find_all(exp.Table):
        if t.db or t.catalog:
            raise ValueError("Schema-qualified table names are forbidden.")
        table = (t.name or "").lower()
        if not table or table in cte_names:
            continue
        if table not in ALLOWED_READ_VIEWS:
            raise ValueError(f"Access to '{table}' is not permitted. Allowed: {sorted(ALLOWED_READ_VIEWS)}")

    return stripped


# ── Structured Reporting Operations (Production Path) ─────────────────────────

STRUCTURED_REPORTING_OPS = {
    "get_eligibility_summary": {
        "description": "Aggregated count of eligible, borderline, ineligible, and missing students per class/exam.",
        "view": "ai_eligibility_summary",
        "permitted_roles": {"SUPER_ADMIN", "ADMIN", "EXAM_COORDINATOR", "FACULTY"},
        "pii": False,
        "allowed_args": {"class_name", "mst_label"},
    },
    "get_attendance_summary": {
        "description": "Per-student overall and lowest subject attendance percentages.",
        "view": "ai_attendance_summary",
        "permitted_roles": {"SUPER_ADMIN", "ADMIN", "EXAM_COORDINATOR", "FACULTY"},
        "pii": True,
        "allowed_args": {"class_name", "roll_number", "min_pct", "max_pct"},
    },
    "get_vt_candidates": {
        "description": "List students flagged for Virtual Test candidates based on MST status.",
        "view": "ai_vt_candidates",
        "permitted_roles": {"SUPER_ADMIN", "ADMIN", "EXAM_COORDINATOR", "FACULTY"},
        "pii": True,
        "allowed_args": {"class_name", "roll_number"},
    },
    "get_duty_roster": {
        "description": "Invigilation duty allocation details per exam date, room, and faculty.",
        "view": "ai_duty_roster",
        "permitted_roles": {"SUPER_ADMIN", "ADMIN", "EXAM_COORDINATOR", "FACULTY"},
        "pii": True,
        "allowed_args": {"mst_label", "room_number", "faculty_name"},
    },
    "get_vt_follow_up_status": {
        "description": "VT follow-up statuses, appearance records, and override reasons.",
        "view": "v_vt_follow_up_status",
        "permitted_roles": {"SUPER_ADMIN", "ADMIN", "EXAM_COORDINATOR", "FACULTY"},
        "pii": True,
        "allowed_args": {"class_name", "roll_number", "final_status"},
    },
}

STRUCTURED_READ_PROMPT = """
You are a reporting assistant for an MST (midterm exam) operations database.
Your job is to select the appropriate reporting operation and extract typed arguments as JSON.

Available operations:
1. get_eligibility_summary
   Arguments: {"class_name": "...", "mst_label": "MST-1 or MST-2"}

2. get_attendance_summary
   Arguments: {"class_name": "...", "roll_number": "...", "min_pct": float, "max_pct": float}

3. get_vt_candidates
   Arguments: {"class_name": "...", "roll_number": "..."}

4. get_duty_roster
   Arguments: {"mst_label": "...", "room_number": "...", "faculty_name": "..."}

5. get_vt_follow_up_status
   Arguments: {"class_name": "...", "roll_number": "...", "final_status": "compulsory|excused|completed|not_required|under_review"}

Rules:
1. Return ONLY valid JSON: {"operation": "<op_name>", "arguments": {...}}
2. Omit any arguments that are not explicitly present in the query.
3. If the request is ambiguous or does not match these operations, return: {"operation": "unsupported", "arguments": {}}
"""


def execute_structured_reporting_op(
    op_name: str,
    args: dict,
    read_db: Session,
    current_user: Optional[models.User] = None,
    scope_class_names: Optional[set] = None,
    user_faculty_name: Optional[str] = None,
) -> dict:
    """
    Execute a production-grade fixed reporting query with typed arguments and server-enforced scope.
    The LLM chooses the operation and arguments; the server owns SQL generation and authorization.
    """
    if op_name not in STRUCTURED_REPORTING_OPS:
        raise ValueError(f"Unknown reporting operation '{op_name}'. Allowed: {set(STRUCTURED_REPORTING_OPS.keys())}")

    meta = STRUCTURED_REPORTING_OPS[op_name]
    user_role = current_user.role if current_user else "VIEWER"
    if user_role not in meta["permitted_roles"]:
        raise ValueError(f"Role '{user_role}' is not authorized to execute operation '{op_name}'.")

    view_name = meta["view"]
    where_clauses = []
    params = {}

    # 1. Enforce Server-Derived Role Scope on student reporting views
    if scope_class_names is not None and view_name != "ai_duty_roster":
        if scope_class_names:
            p_keys = []
            for idx, cname in enumerate(sorted(scope_class_names)):
                pk = f"scope_cls_{idx}"
                params[pk] = cname
                p_keys.append(f":{pk}")
            where_clauses.append(f"class_name IN ({', '.join(p_keys)})")
        else:
            where_clauses.append("1=0")

    # 2. Process Typed User Arguments
    for key, val in (args or {}).items():
        if key not in meta["allowed_args"] or val is None:
            continue
        if key == "class_name":
            params["arg_cname"] = str(val).strip()
            where_clauses.append("class_name = :arg_cname")
        elif key == "mst_label":
            params["arg_mst"] = str(val).strip()
            where_clauses.append("mst_label = :arg_mst")
        elif key == "roll_number":
            params["arg_roll"] = str(val).strip()
            where_clauses.append("roll_number = :arg_roll")
        elif key == "room_number":
            params["arg_room"] = str(val).strip()
            where_clauses.append("room_number = :arg_room")
        elif key == "faculty_name":
            params["arg_fac"] = f"%{str(val).strip()}%"
            where_clauses.append("LOWER(faculty_name) LIKE LOWER(:arg_fac)")
        elif key == "final_status":
            params["arg_status"] = str(val).strip()
            where_clauses.append("final_status = :arg_status")
        elif key == "min_pct":
            try:
                params["arg_min_pct"] = float(val)
                where_clauses.append("overall_pct >= :arg_min_pct")
            except (ValueError, TypeError):
                where_clauses.append("1=0")
        elif key == "max_pct":
            try:
                params["arg_max_pct"] = float(val)
                where_clauses.append("overall_pct <= :arg_max_pct")
            except (ValueError, TypeError):
                where_clauses.append("1=0")

    where_sql = f" WHERE {' AND '.join(where_clauses)}" if where_clauses else ""
    sql = f"SELECT * FROM {view_name}{where_sql}"

    is_pg = _is_pg_session(read_db)
    try:
        if is_pg:
            _inject_pg_identity_context(read_db, current_user)
        rows = read_db.execute(text(sql), params).fetchmany(100)
        data = [dict(r._mapping) for r in rows]
    finally:
        if is_pg:
            try:
                read_db.rollback()
            except Exception:
                pass

    return {
        "operation": op_name,
        "view": view_name,
        "pii_contained": meta["pii"],
        "count": len(data),
        "data": data,
    }



def validate_write_proposal(op_json: dict, db: Session) -> str | None:
    """Return an error if a proposed write targets records that do not exist.

    Runs before the Confirm/Dismiss proposal is shown, so the UI never offers
    to confirm an override/mark/assignment for a non-existent student etc.
    execute_write_op re-checks at confirm time.
    """
    op = op_json.get("operation")
    if op in ("override_eligibility", "mark_attempt_status"):
        roll = str(op_json.get("roll_number") or "").strip()
        label = op_json.get("mst_label")
        student = db.query(models.Student).filter(models.Student.roll_number == roll).first() if roll else None
        if not student:
            return f"Student with roll number {roll or '(missing)'} not found. No change was proposed."
        exam = db.query(models.MstExam).filter(models.MstExam.label == label).first()
        if not exam:
            return f"Exam {label} not found. No change was proposed."
        if op == "override_eligibility":
            if not (op_json.get("reason") or "").strip():
                return "A reason is required for an eligibility override. No change was proposed."
            el = db.query(models.MstEligibility).filter_by(student_id=student.id, mst_exam_id=exam.id).first()
            if not el:
                return f"No eligibility record for roll {roll} in {label} yet. Upload attendance first; no change was proposed."
    elif op == "assign_duty":
        faculty_name = op_json.get("faculty_name")
        label = op_json.get("mst_label")
        room_number = op_json.get("room_number")
        faculty = db.query(models.Faculty).filter(models.Faculty.name.ilike(f"%{faculty_name}%")).first() if faculty_name else None
        if not faculty:
            return f"Faculty '{faculty_name}' not found. No change was proposed."
        if not db.query(models.MstExam).filter(models.MstExam.label == label).first():
            return f"Exam {label} not found. No change was proposed."
        if not db.query(models.Room).filter(models.Room.room_number == room_number).first():
            return f"Room {room_number} not found. No change was proposed."
    return None

# ── Write op dispatcher ────────────────────────────────────────────────────────

def execute_write_op(
    op_json: dict,
    db: Session,
    ai_user_label: str = "AI_AGENT",
    confirming_user_id: int | None = None
) -> dict:
    """
    Execute a validated write operation through the ORM (never raw SQL).
    Returns a dict describing what changed.
    """
    op = op_json.get("operation")

    if op == "override_eligibility":
        roll    = op_json.get("roll_number")
        label   = op_json.get("mst_label")
        reason  = (op_json.get("reason") or "").strip()
        if not reason:
            raise ValueError("Reason is required for override_eligibility.")

        student = db.query(models.Student).filter(models.Student.roll_number == str(roll).strip()).first()
        if not student:
            raise ValueError(f"Student with roll number {roll} not found.")
        exam = db.query(models.MstExam).filter(models.MstExam.label == label).first()
        if not exam:
            raise ValueError(f"Exam {label} not found.")
        el = db.query(models.MstEligibility).filter_by(
            student_id=student.id, mst_exam_id=exam.id
        ).first()
        if not el:
            raise ValueError("Eligibility record not found for this student/exam.")

        old_override = el.override
        el.override = True
        el.override_reason = reason

        log = models.AuditLog(
            table_name="mst_eligibility",
            record_id=el.id,
            field_changed="override",
            old_value=str(old_override),
            new_value="True",
            changed_by=confirming_user_id,
            reason=f"[AI] {reason}",
        )
        db.add(log)
        db.commit()
        return {"changed": "override_eligibility", "roll_number": roll, "exam": label, "reason": reason}

    elif op == "mark_attempt_status":
        roll   = op_json.get("roll_number")
        label  = op_json.get("mst_label")
        status = op_json.get("status")
        allowed_statuses = {"Present", "Absent", "Late", "Excused", "Signature missing"}
        if status not in allowed_statuses:
            raise ValueError(f"Invalid status '{status}'. Must be one of {allowed_statuses}")

        student = db.query(models.Student).filter(models.Student.roll_number == str(roll).strip()).first()
        if not student:
            raise ValueError(f"Student {roll} not found.")
        exam = db.query(models.MstExam).filter(models.MstExam.label == label).first()
        if not exam:
            raise ValueError(f"Exam {label} not found.")

        attempt = db.query(models.MstAttempt).filter_by(
            student_id=student.id, mst_exam_id=exam.id
        ).first()
        if attempt:
            old_status = attempt.status
            attempt.status = status
        else:
            attempt = models.MstAttempt(student_id=student.id, mst_exam_id=exam.id, status=status)
            db.add(attempt)
            old_status = "None"

        log = models.AuditLog(
            table_name="mst_attempts",
            record_id=attempt.id if attempt.id else 0,
            field_changed="status",
            old_value=old_status,
            new_value=status,
            changed_by=confirming_user_id,
            reason="[AI] mark_attempt_status",
        )
        db.add(log)
        db.commit()
        return {"changed": "mark_attempt_status", "roll_number": roll, "exam": label, "status": status}

    elif op == "assign_duty":
        faculty_name = op_json.get("faculty_name")
        label        = op_json.get("mst_label")
        room_number  = op_json.get("room_number")

        faculty = db.query(models.Faculty).filter(
            models.Faculty.name.ilike(f"%{faculty_name}%")
        ).first()
        if not faculty:
            raise ValueError(f"Faculty '{faculty_name}' not found.")
        exam = db.query(models.MstExam).filter(models.MstExam.label == label).first()
        if not exam:
            raise ValueError(f"Exam {label} not found.")
        room = db.query(models.Room).filter(models.Room.room_number == room_number).first()
        if not room:
            raise ValueError(f"Room {room_number} not found.")

        # Check clash availability via the exact same clash checker as UI path
        day = exam.exam_date.strftime("%a").upper() if exam.exam_date else None
        day_aliases = {
            "MONDAY": "MON", "TUESDAY": "TUE", "WEDNESDAY": "WED",
            "THURSDAY": "THUR", "FRIDAY": "FRI", "SATURDAY": "SAT", "THU": "THUR"
        }
        if day:
            day = day_aliases.get(day, day)
        start, end = "09:00", "12:00"
        if exam.time_slot and "-" in exam.time_slot:
            parts = [p.strip() for p in exam.time_slot.split("-", 1)]
            if len(parts) == 2 and all(parts):
                start, end = parts

        avail_list = crud.check_faculty_availability(db, day or "MON", start, end)
        fac_avail = next((a for a in avail_list if a.faculty_id == faculty.id), None)
        if crud.is_faculty_exempt(faculty) or (fac_avail and fac_avail.status in ("Blocked", "Exempt")):
            reason = fac_avail.reason if fac_avail else "Exempt from invigilation duty"
            status_lbl = fac_avail.status if fac_avail else "Exempt"
            raise ValueError(f"Faculty '{faculty.name}' cannot be assigned due to conflict: {status_lbl} ({reason})")

        existing_duty = db.query(models.InvigilationDuty).filter(
            models.InvigilationDuty.mst_exam_id == exam.id,
            models.InvigilationDuty.faculty_id == faculty.id,
            models.InvigilationDuty.status == "Assigned",
        ).first()
        if existing_duty:
            raise ValueError(f"Faculty '{faculty.name}' is already assigned to a room for {label}.")

        duty = (
            db.query(models.InvigilationDuty)
            .filter(
                models.InvigilationDuty.mst_exam_id == exam.id,
                models.InvigilationDuty.room_id == room.id,
                models.InvigilationDuty.status != "Assigned",
            )
            .first()
        )
        if not duty:
            duty = models.InvigilationDuty(mst_exam_id=exam.id, room_id=room.id, status="Unfilled")
            db.add(duty)

        duty.faculty_id = faculty.id
        duty.status = "Assigned"
        duty.assigned_at = datetime.datetime.utcnow()

        log = models.AuditLog(
            table_name="invigilation_duties",
            record_id=duty.id if duty.id else 0,
            field_changed="faculty_id",
            old_value="None",
            new_value=str(faculty.id),
            changed_by=confirming_user_id,
            reason="[AI] assign_duty",
        )
        db.add(log)
        db.commit()
        return {"changed": "assign_duty", "faculty": faculty.name, "exam": label, "room": room_number}

    else:
        raise ValueError(f"Unsupported or unrecognised operation: '{op}'")

# ── Main AI query handler ──────────────────────────────────────────────────────

def _is_pg_session(session: Optional[Session]) -> bool:
    if session is None:
        return False
    try:
        bind = session.get_bind()
        return bool(bind and bind.dialect.name == "postgresql")
    except Exception:
        return False


def _inject_pg_identity_context(reader_session: Session, current_user: Optional[models.User]) -> None:
    """Apply signed session GUCs on PostgreSQL read_db connections for RLS views."""
    if not _is_pg_session(reader_session):
        return
    ctx = mint_signed_identity_context(current_user)
    reader_session.execute(
        text("""
            SELECT set_config('app.current_user_id', :uid, true),
                   set_config('app.current_faculty_id', :fac_id, true),
                   set_config('app.current_user_role', :role, true),
                   set_config('app.current_context_issued_at', :ts, true),
                   set_config('app.current_context_nonce', :nonce, true),
                   set_config('app.current_context_signature', :sig, true)
        """),
        ctx,
    )


def _match_exam_from_message(msg_lower: str, exams: list[models.MstExam]) -> Optional[models.MstExam]:
    for e in exams:
        lbl = (e.label or "").lower()
        if lbl and (lbl in msg_lower or lbl.replace("-", " ") in msg_lower or lbl.replace("-", "") in msg_lower):
            return e
    return None


async def handle_ai_message(
    message: str,
    db: Session,
    read_db: Optional[Session] = None,
    scope_class_names: Optional[set] = None,
    user_faculty_name: Optional[str] = None,
    current_user: Optional[models.User] = None,
) -> dict:
    """
    Route a user message to read, write, or PDF path.
    Returns a dict:
      { "type": "answer"|"write_proposal"|"pdf_link"|"error",
        "content": str | dict }
    """
    msg_lower = message.lower().strip()

    # ── PDF intent detection ──────────────────────────────────────────────────
    if any(k in msg_lower for k in ["pdf", "download", "print", "report card", "export"]):
        # 1. Look for roll number candidate and verify against DB
        roll_tokens = re.findall(r"\b[A-Za-z0-9_-]{3,}\b", message)
        stop_words = {
            "pdf", "download", "print", "report", "card", "student", "roll", "for",
            "the", "get", "give", "show", "view", "link", "exam", "room", "mst",
            "what", "which", "where", "how", "why", "when", "who", "are", "please",
            "can", "you", "generate", "need", "want", "export", "eligible",
            "ineligible", "not", "list", "students",
        }
        candidates = [
            t for t in roll_tokens
            if t.lower() not in stop_words and any(ch.isdigit() for ch in t)
        ]

        matched_student = None
        for cand in candidates:
            # Exact match
            matched_student = (
                db.query(models.Student)
                .filter(models.Student.roll_number.ilike(cand), models.Student.active.is_(True))
                .first()
            )
            if not matched_student:
                # Partial match (e.g. '241001' matching '0827CI241001' or '231006')
                matched_student = (
                    db.query(models.Student)
                    .filter(models.Student.roll_number.ilike(f"%{cand}%"), models.Student.active.is_(True))
                    .first()
                )
            if matched_student:
                break

        if matched_student:
            if scope_class_names is not None:
                stu_cls = db.query(models.Class.name).filter(models.Class.id == matched_student.class_id).scalar()
                if not stu_cls or stu_cls not in scope_class_names:
                    return {
                        "type": "answer",
                        "content": "Access denied: That student record is outside your assigned academic scope.",
                    }
            return {
                "type": "pdf_link",
                "content": f"/pdf/student/{matched_student.roll_number}",
                "message": f"Here is the PDF attendance & eligibility report for **{matched_student.name}** (`{matched_student.roll_number}`).",
            }

        # 2. Look for exam + room for seating chart PDF
        if "seating" in msg_lower or ("room" in msg_lower and ("exam" in msg_lower or "mst" in msg_lower or "chart" in msg_lower)):
            rooms = db.query(models.Room).filter(models.Room.active.is_(True)).all()
            matched_room = None
            for r in rooms:
                if r.room_number and r.room_number.lower() in msg_lower:
                    matched_room = r
                    break

            exams = db.query(models.MstExam).filter(models.MstExam.active.is_(True)).all()
            matched_exam = _match_exam_from_message(msg_lower, exams)

            if matched_room and matched_exam:
                return {
                    "type": "pdf_link",
                    "content": f"/pdf/seating/{matched_exam.id}/{matched_room.id}",
                    "message": f"Here is the seating chart PDF link for **{matched_exam.label}** in **Room {matched_room.room_number}**.",
                }
            elif matched_exam and not matched_room:
                active_rooms_str = ", ".join(r.room_number for r in sorted(rooms, key=lambda x: x.room_number)) or "configured rooms"
                return {
                    "type": "answer",
                    "content": (
                        f"### 📄 Seating Chart PDF Request\n\n"
                        f"Please specify an exam room for **{matched_exam.label}**.\n\n"
                        f"Active classrooms: **{active_rooms_str}**\n\n"
                        f"*Example: 'Seating PDF for {matched_exam.label} in Room 335'*"
                    )
                }

        # 3. Eligibility list PDF (MST-1 / MST-2 / eligible / not eligible / borderline)
        if any(k in msg_lower for k in ["eligib", "ineligib", "borderline"]):
            exams = db.query(models.MstExam).filter(models.MstExam.active.is_(True)).order_by(models.MstExam.id.asc()).all()
            matched_exam = _match_exam_from_message(msg_lower, exams)
            if not matched_exam and exams:
                matched_exam = exams[0]
            if matched_exam:
                if any(k in msg_lower for k in ["not eligib", "ineligib", "detained", "shortage"]):
                    filter_val = "not_eligible"
                    filter_label = "Not Eligible Students"
                elif "borderline" in msg_lower:
                    filter_val = "borderline"
                    filter_label = "Borderline Students"
                else:
                    filter_val = "eligible"
                    filter_label = "Eligible Students"
                return {
                    "type": "pdf_link",
                    "content": f"/pdf/eligibility/{matched_exam.id}?filter={filter_val}",
                    "message": f"Here is the **{filter_label}** PDF report for **{matched_exam.label}**.",
                }

        # 4. Duty roster PDF
        if any(k in msg_lower for k in ["duty", "duties", "invigilat"]):
            exams = db.query(models.MstExam).filter(models.MstExam.active.is_(True)).order_by(models.MstExam.id.asc()).all()
            matched_exam = _match_exam_from_message(msg_lower, exams) or (exams[0] if exams else None)
            if matched_exam:
                return {
                    "type": "pdf_link",
                    "content": f"/pdf/duties/{matched_exam.id}",
                    "message": f"Here is the invigilation duty roster PDF for **{matched_exam.label}**.",
                }

        # 5. VT / Follow-up PDF
        if any(k in msg_lower for k in ["vt", "remedial", "follow-up", "follow up"]):
            return {
                "type": "pdf_link",
                "content": "/follow-up/export-pdf",
                "message": "Here is the VT / Remedial Follow-up PDF report.",
            }

        # 6. If roll candidate was provided (or explicit roll/seating requested)
        if candidates or "roll" in msg_lower:
            cand_str = candidates[0] if candidates else "specified"
            return {
                "type": "answer",
                "content": (
                    f"### 🔍 Student Record Not Found\n\n"
                    f"Could not find any student matching roll number **'{cand_str}'** in the database.\n\n"
                    f"Please check the roll number and try again."
                )
            }
        # Generic PDF question without a roll number or room falls through to Q&A path

    # ── Missing Class Attendance Guard ────────────────────────────────────────
    try:
        classes_with_students = [
            r[0] for r in (
                db.query(models.Class.name)
                .join(models.Student, models.Student.class_id == models.Class.id)
                .filter(models.Student.active.is_(True), models.Class.active.is_(True))
                .distinct()
                .all()
            )
        ]
        all_classes = [
            c.name for c in (
                db.query(models.Class)
                .filter(models.Class.active.is_(True))
                .all()
            )
        ]
    except Exception:
        classes_with_students = []
        all_classes = []
    target_class = None
    for cname in all_classes:
        digits = re.findall(r"\d+", cname)
        synonyms = [cname.lower(), cname.lower().replace("-", " "), cname.lower().replace("-", "")]
        if digits:
            num = digits[0]
            synonyms.extend([f"csit{num}", f"csit {num}", f"csit-{num}", f"ci{num}", f"ci {num}", f"ci-{num}", f"cs{num}", f"cs {num}"])
        if any(re.search(rf"\b{re.escape(syn)}\b", msg_lower) for syn in synonyms):
            target_class = cname
            break

    if target_class and target_class not in classes_with_students and not any(w in msg_lower for w in ["timetable", "schedule", "room", "venue"]):
        classes_list_str = ", ".join(f"**{c}**" for c in classes_with_students) if classes_with_students else "None"
        return {
            "type": "answer",
            "content": (
                f"### ⚠️ No Attendance Data Uploaded for {target_class}\n\n"
                f"You requested attendance or borderline data for **{target_class}**, but student attendance records have **not been uploaded** for {target_class} yet.\n\n"
                f"- **Classes currently in database with attendance**: {classes_list_str}\n"
                f"- **Timetable Data**: Timetable entries are active in the **[Timetable](/timetable)** section.\n\n"
                f"Please upload the {target_class} Excel attendance sheet on the **[Upload Attendance](/attendance/upload)** page to evaluate its students."
            )
        }

    # ── Write intent detection ────────────────────────────────────────────────
    write_keywords = ["override", "mark", "assign", "update", "change", "set"]
    if any(k in msg_lower for k in write_keywords):
        try:
            raw_json = await _llm_chat(WRITE_SYSTEM_PROMPT, message)
            raw_json = re.sub(r"```[a-z]*\n?", "", raw_json).strip()
            op_json  = json.loads(raw_json)

            if op_json.get("operation") == "unsupported":
                return {"type": "answer", "content": "I'm not sure how to make that change safely. Could you rephrase or use the UI?"}

            if op_json.get("operation") not in ALLOWED_WRITE_OPS:
                raise ValueError("Operation not in allow-list.")

            validation_error = validate_write_proposal(op_json, db)
            if validation_error:
                return {"type": "error", "content": validation_error}

            return {"type": "write_proposal", "content": op_json}

        except (ConnectionError, RuntimeError):
            # Fallback local write intent parser when LLM is offline
            fb_op = _fallback_write_intent(message, db)
            if fb_op:
                validation_error = validate_write_proposal(fb_op, db)
                if validation_error:
                    return {"type": "error", "content": validation_error}
                return {"type": "write_proposal", "content": fb_op}
            return {"type": "error", "content": "AI write parser offline. Please specify the operation clearly, e.g., 'Override roll 0827CI241001 for MST-1 with reason Medical ground'."}
        except (json.JSONDecodeError, ValueError) as e:
            return {"type": "error", "content": f"Could not parse write intent: {e}"}

    # ── Read / Q&A path ───────────────────────────────────────────────────────
    # Always obtain an isolated read-only session before running any read query (never fall back to write db).
    owns_reader = False
    reader_session = read_db
    if reader_session is None:
        try:
            import database as _db_mod
            reader_session = _db_mod.AIReaderSessionLocal()
            owns_reader = True
        except Exception:
            return {"type": "error", "content": "AI read-only database connection is unavailable."}

    try:
        app_env = os.environ.get("APP_ENV", "").strip().lower()
        is_dev_env = app_env in ("development", "dev", "test", "testing")
        raw_freeform = os.environ.get("ENABLE_FREEFORM_SQL_READ", "false").strip().lower() in ("true", "1", "yes")
        enable_freeform = raw_freeform and is_dev_env

        if not enable_freeform:
            try:
                raw_json = await _llm_chat(STRUCTURED_READ_PROMPT, message)
                raw_json = re.sub(r"```[a-z]*\n?", "", raw_json).strip()
                op_json = json.loads(raw_json)
                if not isinstance(op_json, dict):
                    raise ValueError("Structured output must be a JSON object.")

                op_name = op_json.get("operation")
                op_args = op_json.get("arguments", {})

                if op_name == "unsupported" or op_name not in STRUCTURED_REPORTING_OPS:
                    return {
                        "type": "answer",
                        "content": "I could not map your query to a supported reporting operation. Please specify a class, exam label, or roll number.",
                    }

                op_res = execute_structured_reporting_op(
                    op_name=op_name,
                    args=op_args if isinstance(op_args, dict) else {},
                    read_db=reader_session,
                    current_user=current_user,
                    scope_class_names=scope_class_names,
                    user_faculty_name=user_faculty_name,
                )

                payload_str = _aggregate_for_cloud(op_res["data"]) if _is_cloud_allowed() else str(op_res["data"])
                try:
                    formatted = await _llm_chat(
                        FORMAT_SYSTEM_PROMPT,
                        f"Question: {message}\nQuery result: {payload_str}",
                        temperature=0.3,
                    )
                except (ConnectionError, RuntimeError):
                    formatted = f"Retrieved **{op_res['count']}** matching record(s) from `{op_res['view']}`."
                return {
                    "type": "answer",
                    "content": formatted,
                    "structured_op": op_res,
                }
            except (ConnectionError, RuntimeError):
                return _heuristic_answer(
                    message,
                    reader_session,
                    current_user=current_user,
                    scope_class_names=scope_class_names,
                )
            except (json.JSONDecodeError, ValueError) as e:
                return {"type": "error", "content": f"Structured reporting classification failed: {e}"}

        # ── Dev/Test Free-Form Path: Text-to-SQL + CTE Scope Injection ────────
        sql_raw = await _llm_chat(READ_SYSTEM_PROMPT, message)
        sql = _validate_read_sql(sql_raw)

        is_pg = _is_pg_session(reader_session)
        query_params = {}
        if scope_class_names is not None and not is_pg:
            if scope_class_names:
                param_names = []
                for idx, cname in enumerate(sorted(scope_class_names)):
                    pkey = f"scope_cls_{idx}"
                    query_params[pkey] = cname
                    param_names.append(f":{pkey}")
                where_class_clause = f"WHERE class_name IN ({', '.join(param_names)})"
            else:
                where_class_clause = "WHERE 1=0"

            if user_faculty_name:
                query_params["user_fac_name"] = user_faculty_name
                where_fac_clause = "WHERE LOWER(faculty_name) = LOWER(:user_fac_name)"
            else:
                where_fac_clause = ""

            cte_prefix = (
                "WITH\n"
                f"ai_eligibility_summary AS (SELECT * FROM main.ai_eligibility_summary {where_class_clause}),\n"
                f"ai_attendance_summary AS (SELECT * FROM main.ai_attendance_summary {where_class_clause}),\n"
                f"ai_vt_candidates AS (SELECT * FROM main.ai_vt_candidates {where_class_clause}),\n"
                f"v_vt_follow_up_status AS (SELECT * FROM main.v_vt_follow_up_status {where_class_clause}),\n"
                f"ai_duty_roster AS (SELECT * FROM main.ai_duty_roster {where_fac_clause})\n"
            )
            final_sql = f"{cte_prefix}\n{sql}"
        else:
            final_sql = sql

        try:
            if is_pg:
                try:
                    _inject_pg_identity_context(reader_session, current_user)
                except RuntimeError:
                    return {"type": "error", "content": "AI read-only security context is not configured."}
            rows = reader_session.execute(text(final_sql), query_params).fetchall()
        except Exception as exc:
            logger.warning("AI read SQL failed: %s", exc)
            return {"type": "error", "content": "AI read query rejected or failed on read-only connection."}
        finally:
            if is_pg:
                try:
                    reader_session.rollback()
                except Exception:
                    pass

        dict_rows = [dict(r._mapping) for r in rows]

        if _is_cloud_allowed():
            result_str = _aggregate_for_cloud(dict_rows)
        else:
            result_str = str(dict_rows)

        # Format result in plain English
        formatted = await _llm_chat(
            FORMAT_SYSTEM_PROMPT,
            f"Question: {message}\nQuery result: {result_str}",
            temperature=0.3,
        )
        return {"type": "answer", "content": formatted}

    except ValueError as e:
        return {"type": "error", "content": f"Query rejected: {e}"}
    except Exception:
        # LLM unreachable — answer using local read-only query engine (never primary write session)
        return _heuristic_answer(
            message,
            reader_session,
            current_user=current_user,
            scope_class_names=scope_class_names,
        )
    finally:
        if owns_reader and reader_session is not None:
            reader_session.close()


def _fallback_write_intent(message: str, db: Session) -> dict | None:
    """Extract structured write intent from plain English when LLM is offline."""
    msg = message.strip()
    msg_lower = msg.lower()

    # 1. Override eligibility: "override roll 0827CI241001 for MST-1"
    if "override" in msg_lower:
        roll_match = re.search(r"\b([0-9]{4}[A-Za-z0-9_-]+|[0-9]{3,})\b", msg)
        exam_match = re.search(r"\b(mst[- ]?[1234])\b", msg_lower)
        exam_label = exam_match.group(1).upper().replace(" ", "-") if exam_match else "MST-1"
        if roll_match:
            roll = roll_match.group(1)
            reason_match = re.search(r"reason[:\s]+(.+)", msg, re.IGNORECASE)
            reason = reason_match.group(1).strip() if reason_match else "Authorized coordinator approval via AI Assistant"
            return {
                "operation": "override_eligibility",
                "roll_number": roll,
                "mst_label": exam_label,
                "reason": reason,
            }

    # 2. Mark attendance: "mark roll 0827CI241001 present for MST-1"
    if "mark" in msg_lower:
        roll_match = re.search(r"\b([0-9]{4}[A-Za-z0-9_-]+|[0-9]{3,})\b", msg)
        exam_match = re.search(r"\b(mst[- ]?[1234])\b", msg_lower)
        exam_label = exam_match.group(1).upper().replace(" ", "-") if exam_match else "MST-1"
        status = "Present" if "present" in msg_lower else "Absent" if "absent" in msg_lower else "Present"
        if roll_match:
            return {
                "operation": "mark_attempt_status",
                "roll_number": roll_match.group(1),
                "mst_label": exam_label,
                "status": status,
            }

    # 3. Assign duty: "assign [Faculty] to room 335 for MST-1"
    if "assign" in msg_lower and "room" in msg_lower:
        room_match = re.search(r"room\s*([0-9A-Za-z-]+)", msg, re.IGNORECASE)
        exam_match = re.search(r"\b(mst[- ]?[1234])\b", msg_lower)
        exam_label = exam_match.group(1).upper().replace(" ", "-") if exam_match else "MST-1"
        faculty_name = None
        for f in db.query(models.Faculty).all():
            if f.name.lower() in msg_lower:
                faculty_name = f.name
                break
        if room_match and faculty_name:
            return {
                "operation": "assign_duty",
                "faculty_name": faculty_name,
                "mst_label": exam_label,
                "room_number": room_match.group(1),
            }

    return None


def _heuristic_answer(
    message: str,
    db: Session,
    current_user: Optional[models.User] = None,
    scope_class_names: Optional[set] = None,
) -> dict:
    """Accurately answers queries directly from the approved AI views without leaking schema internals."""
    msg = message.lower().strip()

    # 1. Parse Year (matched against class_name markers, since 006 views expose class_name)
    target_year = None
    if any(w in msg for w in ["3rd year", "year 3", "yr 3", "3rd yr", "sem 5", "sem v", "semester 5", "semester v"]):
        target_year = 3
    elif any(w in msg for w in ["2nd year", "year 2", "yr 2", "2nd yr", "sem 3", "sem iii", "semester 3", "semester iii"]):
        target_year = 2

    # 2. Parse Exam (MST-1 vs MST-2)
    target_exam = None
    has_mst1 = any(w in msg for w in ["mst 1", "mst-1", "mst1", "first mst"])
    has_mst2 = any(w in msg for w in ["mst 2", "mst-2", "mst2", "second mst"])
    if has_mst1 and not has_mst2:
        target_exam = "MST-1"
    elif has_mst2 and not has_mst1:
        target_exam = "MST-2"

    conn = db
    is_pg = _is_pg_session(conn)
    if is_pg:
        try:
            _inject_pg_identity_context(conn, current_user)
        except RuntimeError:
            return {"type": "error", "content": "AI read-only security context is not configured."}

    try:
        try:
            classes_with_data = [
                r[0] for r in conn.execute(
                    text("SELECT DISTINCT class_name FROM ai_attendance_summary WHERE class_name IS NOT NULL ORDER BY class_name")
                ).fetchall()
            ]
        except Exception:
            if is_pg:
                conn.rollback()
                _inject_pg_identity_context(conn, current_user)
            classes_with_data = []

        if not is_pg:
            all_classes_in_db = [r[0] for r in conn.execute(text("SELECT name FROM classes WHERE active IS TRUE ORDER BY name")).fetchall()]
        else:
            all_classes_in_db = [r[0] for r in conn.execute(text("SELECT name FROM classes ORDER BY name")).fetchall()]
        if scope_class_names is not None:
            classes_with_data = [c for c in classes_with_data if c in scope_class_names]
            all_classes_in_db = [c for c in all_classes_in_db if c in scope_class_names]

        # 3. Resolve Target Class dynamically from DB class names
        target_class = None
        for cname in all_classes_in_db:
            cl = cname.lower()
            is_yr3_name = any(tok in cl for tok in ["yr 3", "yr3", "sem 5", "sem v", "v "])
            if target_year == 3 and not is_yr3_name and any(any(tok in c.lower() for tok in ["yr 3", "yr3", "sem 5"]) for c in all_classes_in_db):
                continue
            digits = re.findall(r"\d+", cl)
            syns = [cl, cl.replace("-", " "), cl.replace("-", "")]
            if digits:
                num = digits[0]
                syns.extend([f"ci {num}", f"ci-{num}", f"ci{num}", f"csit {num}", f"csit-{num}", f"csit{num}"])
            if "cy" in cl or "cyber" in cl:
                syns.extend(["cyber", "cy"])
            if any(re.search(rf"\b{re.escape(s)}\b", msg) for s in syns):
                target_class = cname
                break

        # Missing class attendance guard
        if target_class and classes_with_data and target_class not in classes_with_data and not any(w in msg for w in ["timetable", "schedule", "room", "venue", "class"]):
            classes_list_str = ", ".join(f"**{c}**" for c in classes_with_data) if classes_with_data else "None"
            return {
                "type": "answer",
                "content": (
                    f"### ⚠️ No Attendance Data Uploaded for {target_class}\n\n"
                    f"You requested data for **{target_class}**, but student attendance records have **not been uploaded** for {target_class} yet.\n\n"
                    f"- **Classes currently in database with uploaded attendance**: {classes_list_str}\n"
                    f"- **Timetable Data**: Check active schedules in the **[Timetable](/timetable)** section.\n\n"
                    f"Please upload the {target_class} Excel attendance sheet on the **[Upload Attendance](/attendance/upload)** page first."
                )
            }

        # ── Handler 1: Classrooms / Exam Venues / Capacity / Desks ──────────
        if any(w in msg for w in ["room", "rooms", "classroom", "classrooms", "hall", "halls", "venue", "venues", "capacity", "desk", "desks", "bench", "benches"]):
            if not is_pg:
                try:
                    rooms = conn.execute(text("SELECT room_number, capacity FROM rooms WHERE active IS TRUE ORDER BY room_number")).fetchall()
                except Exception:
                    rooms = conn.execute(text("SELECT room_number, capacity FROM rooms ORDER BY room_number")).fetchall()
                table_lines = ["| Classroom | Capacity | Desk Layout & Seating |", "| :--- | :--- | :--- |"]
                total_cap = 0
                for r in rooms:
                    rn = r[0]
                    cap = r[1] or 0
                    total_cap += cap
                    desks = cap // 2
                    table_lines.append(f"| **Room {rn}** | {cap} students | {desks} desks · 2 students per desk |")
                summary_line = f"- **Total Seating Capacity**: **{total_cap} students** across {len(rooms)} classrooms."
            else:
                rooms = conn.execute(text("SELECT room_number FROM rooms ORDER BY room_number")).fetchall()
                table_lines = ["| Classroom |", "| :--- |"]
                for r in rooms:
                    table_lines.append(f"| **Room {r[0]}** |")
                summary_line = f"- **Configured Classrooms**: **{len(rooms)}** rooms active in the database."
            return {
                "type": "answer",
                "content": (
                    f"### Configured Examination Classrooms\n\n" +
                    "\n".join(table_lines) +
                    f"\n\n{summary_line}"
                )
            }

        # ── Handler 2: Duty Scheduler Operation & Rules ───────────────────────
        if any(w in msg for w in ["how duty work", "how does duty", "how invigilation work", "explain duty", "duty operate", "duty scheduler work", "how to assign duty"]):
            return {
                "type": "answer",
                "content": (
                    "### How the Faculty Invigilation Scheduler Operates\n\n"
                    "The Faculty Duty Scheduler prevents timetable clashes and balances invigilation loads:\n\n"
                    "1. **Mandatory Exam Constraints**: Every scheduled exam requires a **Scheduled Date** and **Time Slot**.\n"
                    "2. **Timetable Cross-Referencing**: The engine checks each faculty member's weekly teaching timetable during the exam window.\n"
                    "3. **Minimum Coverage**: At least **2 invigilators per active room** are proposed from free faculty.\n"
                    "4. **Exemptions**: Leadership faculty marked exempt (`SHB`, `PG`, `VK`) cannot be assigned invigilation duties."
                )
            }

        # ── Handler 3: VT / Remedial Training Rules ───────────────────────────
        if any(w in msg for w in ["vt rule", "what is vt", "explain vt", "when is vt", "remedial rule", "vocational training rule"]):
            return {
                "type": "answer",
                "content": (
                    "### Vocational Training (VT) / Remedial Exam Policy\n\n"
                    "1. **Compulsory VT Rule**: A student is flagged for **Compulsory VT** *only* after being marked **Absent in both MST-1 and MST-2**.\n"
                    "2. **Clearing Criteria**: Appearing in either MST-1 or MST-2 marks VT as **Not Required**.\n"
                    "3. **Completion Gate**: Final compulsory VT decisions depend on both MST-1 and MST-2 roll calls being recorded."
                )
            }

        # ── Handler 4: Free Faculty / Teaching Clashes / Exemptions ───────────
        if any(w in msg for w in ["free faculty", "free teacher", "free teachers", "teachers are free", "faculty are free", "available faculty", "who is free", "duty free", "free prof", "teaching clash", "exempt", "who is teaching", "teachers free", "faculty free"]) or ("free" in msg and any(k in msg for k in ["teacher", "faculty", "prof", "staff", "who"])):
            fac_rows = conn.execute(text("SELECT id, name FROM faculty ORDER BY name")).fetchall()
            roster_rows = conn.execute(
                text("SELECT mst_label, exam_date, room_number, faculty_name, duty_status FROM ai_duty_roster ORDER BY exam_date DESC LIMIT 15")
            ).fetchall()

            table_lines = ["| Exam | Date | Room | Faculty | Status |", "| :--- | :--- | :--- | :--- | :--- |"]
            for r in roster_rows:
                m = dict(r._mapping)
                table_lines.append(f"| {m['mst_label']} | {m.get('exam_date') or 'Scheduled'} | **{m['room_number']}** | {m.get('faculty_name') or 'Unassigned'} | {m['duty_status']} |")

            roster_md = "\n".join(table_lines) if roster_rows else "*No duties assigned yet — use the **Duty Scheduler** page to generate a proposal.*"
            return {
                "type": "answer",
                "content": (
                    f"### Faculty Availability & Duty Overview\n\n"
                    f"- **Faculty Profiles**: **{len(fac_rows)}**\n"
                    f"- **Exempt Leadership**: Dr. Praveen Gupta, Dr. Vandana Kate, Dr. Shilpa Bhalerao are exempt from invigilation.\n\n"
                    f"**Recent Invigilation Roster**:\n\n"
                    f"{roster_md}\n\n"
                    f"*Check period-by-period availability on the **[Timetable](/timetable)** and **[Duty Scheduler](/duties)** pages.*"
                )
            }

        # ── Handler 5: Specific Student Roll Number Lookup ────────────────────
        roll_match = re.search(r"\b([0-9]{4}[A-Za-z0-9_-]+|[0-9]{4,})\b", message)
        if roll_match and not any(k in msg for k in ["mst-1", "mst-2", "mst1", "mst2", "room", "class"]):
            roll = roll_match.group(1)
            row = conn.execute(
                text("SELECT class_name, mst_label, roll_number, student_name, overall_pct, lowest_subject_pct FROM ai_attendance_summary WHERE roll_number LIKE :r"),
                {"r": f"%{roll}%"}
            ).fetchone()
            if row:
                m = dict(row._mapping)
                elig_rows = conn.execute(
                    text("""
                        SELECT e.label, me.status
                        FROM mst_eligibility me
                        JOIN students s ON s.id = me.student_id
                        LEFT JOIN mst_exams e ON e.id = me.mst_exam_id
                        WHERE s.roll_number = :r
                        ORDER BY e.id
                    """),
                    {"r": m["roll_number"]}
                ).fetchall()
                elig_status_str = ", ".join(f"{r[0] or 'Exam'}: **{r[1]}**" for r in elig_rows) if elig_rows else "Evaluated"
                return {
                    "type": "answer",
                    "content": (
                        f"### Student Record: {m.get('student_name')} (`{m.get('roll_number')}`)\n\n"
                        f"- **Class**: {m.get('class_name')}\n"
                        f"- **Overall Attendance**: **{float(m.get('overall_pct') or 0):.1f}%**\n"
                        f"- **Lowest Subject Attendance**: **{float(m.get('lowest_subject_pct') or 0):.1f}%**\n"
                        f"- **MST Eligibility**: {elig_status_str}\n\n"
                        f"[Download Student PDF Report](/pdf/student/{m['roll_number']})"
                    )
                }
            return {
                "type": "answer",
                "content": (
                    f"### Student Record Not Found\n\n"
                    f"No student matching roll number **'{roll}'** was found in the database."
                )
            }

        # ── Handler 6: Borderline Attendance Queries ──────────────────────────
        if "borderline" in msg or "border line" in msg:
            conds = ["overall_pct >= 45", "overall_pct < 50"]
            params = {}
            if target_class:
                conds.append("class_name = :cls")
                params["cls"] = target_class
            if target_exam:
                conds.append("mst_label = :exam")
                params["exam"] = target_exam

            where_str = " WHERE " + " AND ".join(conds)
            rows = conn.execute(
                text(f"SELECT roll_number, student_name, class_name, mst_label, overall_pct FROM ai_attendance_summary{where_str} ORDER BY overall_pct ASC LIMIT 30"),
                params
            ).fetchall()

            if rows:
                table_lines = ["| Roll Number | Student Name | Class | Exam | Attendance |", "| :--- | :--- | :--- | :--- | :--- |"]
                for r in rows:
                    m = dict(r._mapping)
                    table_lines.append(f"| `{m['roll_number']}` | {m['student_name']} | {m['class_name']} | {m.get('mst_label') or '-'} | **{float(m['overall_pct']):.1f}%** |")
                return {
                    "type": "answer",
                    "content": (
                        f"### Borderline Students\n\n"
                        f"Found **{len(rows)}** borderline candidates requiring departmental review:\n\n" +
                        "\n".join(table_lines)
                    )
                }
            return {"type": "answer", "content": "No borderline students found matching the selected filters."}

        # ── Handler 7: VT Candidates / Remedial Follow-up ─────────────────────
        if any(w in msg for w in ["vt", "remedial", "follow-up", "follow up", "candidate"]):
            conds = []
            params = {}
            if target_class:
                conds.append("class_name = :cls")
                params["cls"] = target_class

            where_str = (" WHERE " + " AND ".join(conds)) if conds else ""
            total_evaluated = conn.execute(
                text(f"SELECT COUNT(*) FROM v_vt_follow_up_status{where_str}"), params
            ).scalar() or 0

            status_rows = conn.execute(
                text(f"SELECT final_status, COUNT(*) FROM v_vt_follow_up_status{where_str} GROUP BY final_status"), params
            ).fetchall()
            counts = {r[0]: r[1] for r in status_rows}

            compulsory = counts.get("compulsory", 0)
            under_review = counts.get("under_review", 0)
            excused = counts.get("excused", 0)
            not_required = counts.get("not_required", 0)
            completed = counts.get("completed", 0)

            action_conds = ["final_status IN ('compulsory', 'under_review', 'excused')"]
            if target_class:
                action_conds.append("class_name = :cls")
            action_where = " WHERE " + " AND ".join(action_conds)

            action_rows = conn.execute(
                text(f"SELECT roll_number, student_name, class_name, mst_1_label, mst_2_label, final_status, override_reason FROM v_vt_follow_up_status{action_where} ORDER BY CASE WHEN final_status = 'compulsory' THEN 1 WHEN final_status = 'excused' THEN 2 ELSE 3 END, roll_number ASC LIMIT 30"),
                params
            ).fetchall()

            table_section = ""
            if action_rows:
                table_lines = ["| Roll Number | Student Name | Class | VT Status | Reason / Notes |", "| :--- | :--- | :--- | :--- | :--- |"]
                for r in action_rows:
                    m = dict(r._mapping)
                    badge_status = f"**{m['final_status'].upper()}**" if m['final_status'] == 'compulsory' else m['final_status']
                    table_lines.append(f"| `{m['roll_number']}` | {m['student_name']} | {m['class_name']} | {badge_status} | {m.get('override_reason') or 'Absent in both MST-1 & MST-2'} |")
                table_section = "\n\n### Students Flagged for Follow-Up Action\n" + "\n".join(table_lines)
            elif compulsory == 0:
                table_section = f"\n\n*Zero students are currently flagged as compulsory for VT follow-up. All {total_evaluated} evaluated students have cleared MST or are excused.*"

            title_suffix = f" ({target_class})" if target_class else ""
            content = (
                f"### Vocational Training (VT) / Follow-up Status Overview{title_suffix}\n\n"
                f"- **Rule Engine**: Students absent in **both MST-1 and MST-2** are flagged for compulsory remedial VT.\n"
                f"- **Total Students Evaluated**: `{total_evaluated}`\n"
                f"- **Compulsory Follow-Up**: `{compulsory}`\n"
                f"- **Cleared & Exempted**: `{not_required + completed}`\n"
                f"- **Under Review**: `{under_review}`\n"
                f"- **Excused / Approved**: `{excused}`"
                f"{table_section}"
            )
            return {"type": "answer", "content": content}

        # ── Handler 8: Duty Roster Queries ────────────────────────────────────
        if any(w in msg for w in ["duty", "duties", "invigilat", "roster"]):
            conds = []
            params = {}
            if target_exam:
                conds.append("mst_label = :exam")
                params["exam"] = target_exam
            where_str = (" WHERE " + " AND ".join(conds)) if conds else ""
            rows = conn.execute(
                text(f"SELECT mst_label, exam_date, room_number, faculty_name, duty_status FROM ai_duty_roster{where_str} ORDER BY exam_date DESC LIMIT 20"),
                params
            ).fetchall()
            if rows:
                table_lines = ["| Exam | Date | Room | Faculty Assigned | Duty Status |", "| :--- | :--- | :--- | :--- | :--- |"]
                for r in rows:
                    m = dict(r._mapping)
                    table_lines.append(f"| {m['mst_label']} | {m.get('exam_date') or 'Scheduled'} | **{m['room_number']}** | {m.get('faculty_name') or 'Unassigned'} | {m['duty_status']} |")
                return {
                    "type": "answer",
                    "content": "### Examination Invigilation Roster\n\n" + "\n".join(table_lines),
                }
            return {"type": "answer", "content": "No duty assignments have been created yet. Generate them in the Duty Scheduler tab."}

        # ── Handler 9: Eligibility & MST-1 / MST-2 Queries + PDF links ────────
        if any(w in msg for w in ["eligib", "how many", "count", "number of", "attendance", "stats", "summary", "ineligible", "not eligible", "percent", "mst-1", "mst-2", "mst 1", "mst 2", "mst1", "mst2"]):
            conds = []
            params = {}
            if target_class:
                conds.append("class_name = :cls")
                params["cls"] = target_class
            if target_exam:
                conds.append("mst_label = :exam")
                params["exam"] = target_exam

            where_str = (" WHERE " + " AND ".join(conds)) if conds else ""
            rows = conn.execute(
                text(f"SELECT class_name, mst_label, eligible_count, borderline_count, ineligible_count, missing_count FROM ai_eligibility_summary{where_str} ORDER BY mst_label, class_name"),
                params
            ).fetchall()

            if not is_pg:
                exams_in_db = conn.execute(text("SELECT id, label FROM mst_exams WHERE active IS TRUE ORDER BY id")).fetchall()
            else:
                exams_in_db = conn.execute(text("SELECT id, label FROM mst_exams ORDER BY id")).fetchall()

            if rows:
                total_eligible = sum(int(dict(r._mapping).get("eligible_count") or 0) for r in rows)
                total_borderline = sum(int(dict(r._mapping).get("borderline_count") or 0) for r in rows)
                total_ineligible = sum(int(dict(r._mapping).get("ineligible_count") or 0) for r in rows)
                total_missing = sum(int(dict(r._mapping).get("missing_count") or 0) for r in rows)
                total_students = total_eligible + total_borderline + total_ineligible + total_missing

                cls_str = f" in **{target_class}**" if target_class else ""
                exam_str = f" for **{target_exam}**" if target_exam else " across configured MST exams"
                direct_answer = (
                    f"There are **{total_eligible}** eligible students{cls_str}{exam_str} "
                    f"(out of {total_students} records: {total_borderline} borderline, {total_ineligible} not eligible, {total_missing} pending)."
                )

                table_lines = ["| Class | Exam | Eligible | Borderline | Not Eligible | Pending |", "| :--- | :--- | :--- | :--- | :--- | :--- |"]
                for r in rows:
                    m = dict(r._mapping)
                    table_lines.append(
                        f"| **{m['class_name']}** | {m['mst_label']} | **{m.get('eligible_count', 0)}** | {m.get('borderline_count', 0)} | {m.get('ineligible_count', 0)} | {m.get('missing_count', 0)} |"
                    )

                # Student roster preview when user asks for eligible / not eligible / list
                roster_section = ""
                wants_ineligible = any(w in msg for w in ["not eligible", "ineligible"])
                wants_eligible_list = any(w in msg for w in ["list", "show", "who", "students", "eligible", "ineligible"])
                if wants_eligible_list:
                    stu_conds = []
                    if target_class:
                        stu_conds.append("c.name = :cls")
                    if target_exam:
                        stu_conds.append("e.label = :exam")
                    if wants_ineligible:
                        stu_conds.append("LOWER(me.status) IN ('not eligible', 'ineligible')")
                        list_title = "Not Eligible Students Preview"
                    elif "eligible" in msg:
                        stu_conds.append("LOWER(me.status) = 'eligible'")
                        list_title = "Eligible Students Preview"
                    else:
                        list_title = ""

                    if list_title:
                        stu_where = (" WHERE " + " AND ".join(stu_conds)) if stu_conds else ""
                        stu_rows = conn.execute(
                            text(f"""
                                SELECT s.roll_number, s.name AS student_name, c.name AS class_name, e.label AS mst_label, me.overall_pct, me.status
                                FROM mst_eligibility me
                                JOIN students s ON s.id = me.student_id
                                JOIN classes c ON c.id = s.class_id
                                JOIN mst_exams e ON e.id = me.mst_exam_id
                                {stu_where}
                                ORDER BY e.id, c.name, s.roll_number
                                LIMIT 20
                            """),
                            params,
                        ).fetchall()
                        if stu_rows:
                            s_lines = ["| Roll Number | Student Name | Class | Exam | Attendance | Status |", "| :--- | :--- | :--- | :--- | :--- | :--- |"]
                            for sr in stu_rows:
                                sm = dict(sr._mapping)
                                s_lines.append(
                                    f"| `{sm['roll_number']}` | {sm['student_name']} | {sm['class_name']} | {sm['mst_label']} | {float(sm['overall_pct'] or 0):.1f}% | {sm['status']} |"
                                )
                            roster_section = f"\n\n### {list_title}\n" + "\n".join(s_lines)

                pdf_filter = "not_eligible" if wants_ineligible else "eligible"
                pdf_label = "Not Eligible PDF" if wants_ineligible else "Eligible PDF"
                pdf_links = []
                for ex_id, ex_lbl in exams_in_db:
                    if target_exam and ex_lbl != target_exam:
                        continue
                    pdf_links.append(f"[{ex_lbl} {pdf_label}](/pdf/eligibility/{ex_id}?filter={pdf_filter})")
                links_line = f"\n\n**PDF Reports**: " + " · ".join(pdf_links) if pdf_links else ""

                title_parts = [p for p in [target_class, target_exam] if p]
                title_suffix = f" ({', '.join(title_parts)})" if title_parts else ""
                content = (
                    f"### Examination Eligibility Summary{title_suffix}\n\n"
                    f"{direct_answer}\n\n"
                    f"- **Eligible**: `{total_eligible}` | **Borderline**: `{total_borderline}` | **Not Eligible**: `{total_ineligible}` | **Pending**: `{total_missing}`\n\n" +
                    "\n".join(table_lines) +
                    roster_section +
                    links_line
                )
                return {"type": "answer", "content": content}

            return {
                "type": "answer",
                "content": "No MST eligibility records have been computed yet. Upload attendance records and click **Recalculate Eligibility** first.",
            }

        # ── Handler 10: General Intelligent Fallback ──────────────────────────
        total_students = conn.execute(text("SELECT COUNT(id) FROM students")).scalar() or 0
        total_classes = conn.execute(text("SELECT COUNT(id) FROM classes")).scalar() or 0
        total_rooms = conn.execute(text("SELECT COUNT(id) FROM rooms")).scalar() or 0
        return {
            "type": "answer",
            "content": (
                f"### 👋 EduDuty MST Operations Assistant\n\n"
                f"Active system status: **{total_students} students**, **{total_classes} classes**, and **{total_rooms} examination rooms**.\n\n"
                f"You can ask me questions like:\n"
                f"- **Eligibility counts**: *'How many students are eligible for MST-1 and MST-2?'*\n"
                f"- **Eligibility PDF**: *'Download eligible students PDF for MST-1'* or *'Not eligible PDF for MST-2'*\n"
                f"- **Borderline students**: *'List borderline students in CI-1'*\n"
                f"- **Classrooms & capacity**: *'What rooms are configured?'*\n"
                f"- **Faculty availability**: *'Which teachers are free for duty?'*\n"
                f"- **VT follow-up**: *'Who are the VT candidates after MST-2?'* or *'What is the VT rule?'*\n"
                f"- **Student PDF reports**: *'PDF for roll 241001'* or *'Seating PDF for MST-1 in Room 335'*"
            )
        }
    finally:
        if is_pg:
            try:
                conn.rollback()
            except Exception:
                pass
