"""Staging schema parity, default system_rules seeding, and RLS signing-key verification

Revision ID: 012_staging_schema_and_rules
Revises: 011_supabase_prod_hardening
Create Date: 2026-12-24 20:20:00.000000

"""
import os
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "012_staging_schema_and_rules"
down_revision: Union[str, None] = "011_supabase_prod_hardening"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

KNOWN_INSECURE_DEV_SECRET = "eduduty_insecure_default_hmac_secret_for_dev_only_32b"

DEFAULT_SYSTEM_RULES = [
    ("eligibility_threshold_pct", "50", "Minimum overall attendance % to be MST-eligible"),
    ("borderline_band_pct", "45-49.99", "Attendance % range flagged as borderline"),
    ("vt_rule", "compulsory_if_both_mst_missed", "Configurable VT eligibility rule"),
]


def _column_exists(inspector: sa.Inspector, table_name: str, column_name: str) -> bool:
    return any(col["name"] == column_name for col in inspector.get_columns(table_name))


def _unique_constraint_exists(bind: sa.Connection, inspector: sa.Inspector, table_name: str, name: str, cols: list[str]) -> bool:
    if bind.dialect.name == "postgresql":
        found = bind.execute(
            sa.text("SELECT 1 FROM pg_constraint WHERE conname = :conname AND contype = 'u'"),
            {"conname": name},
        ).scalar()
        if found:
            return True
    for uq in inspector.get_unique_constraints(table_name):
        if uq.get("name") == name or list(uq.get("column_names") or []) == cols:
            return True
    for idx in inspector.get_indexes(table_name):
        if idx.get("unique") and list(idx.get("column_names") or []) == cols:
            return True
    return False


def upgrade() -> None:
    bind = op.get_bind()
    is_pg = bind.dialect.name == "postgresql"
    inspector = sa.inspect(bind)

    # 1. Add attendance_records.batch_label matching models.py (String(100), nullable=True)
    if not _column_exists(inspector, "attendance_records", "batch_label"):
        op.add_column("attendance_records", sa.Column("batch_label", sa.String(length=100), nullable=True))

    # 2. Ensure unique constraint uq_faculty_abbreviation on faculty.abbreviation
    if not _unique_constraint_exists(bind, inspector, "faculty", "uq_faculty_abbreviation", ["abbreviation"]):
        dups = bind.execute(
            sa.text(
                "SELECT abbreviation, COUNT(*) FROM faculty "
                "WHERE abbreviation IS NOT NULL GROUP BY abbreviation HAVING COUNT(*) > 1"
            )
        ).fetchall()
        if dups:
            raise RuntimeError(
                "Cannot create uq_faculty_abbreviation: duplicate faculty.abbreviation values found: "
                + ", ".join(f"{r[0]} (count={r[1]})" for r in dups)
            )
        if is_pg:
            op.execute(
                "ALTER TABLE public.faculty ADD CONSTRAINT uq_faculty_abbreviation UNIQUE (abbreviation);"
            )
        else:
            # SQLite cannot batch_alter_table('faculty') while view ai_duty_roster references it
            view_sql = bind.execute(
                sa.text("SELECT sql FROM sqlite_master WHERE type='view' AND name='ai_duty_roster'")
            ).scalar()
            if view_sql:
                op.execute("DROP VIEW IF EXISTS ai_duty_roster;")
            try:
                with op.batch_alter_table("faculty") as batch_op:
                    batch_op.create_unique_constraint("uq_faculty_abbreviation", ["abbreviation"])
            finally:
                if view_sql:
                    op.execute(view_sql)

    # 3. Seed the 3 default system_rules idempotently
    for key, value, description in DEFAULT_SYSTEM_RULES:
        if is_pg:
            op.execute(
                sa.text(
                    "INSERT INTO public.system_rules (key, value, description) "
                    "VALUES (:key, :value, :description) "
                    "ON CONFLICT (key) DO NOTHING;"
                ).bindparams(key=key, value=value, description=description)
            )
        else:
            op.execute(
                sa.text(
                    "INSERT OR IGNORE INTO system_rules (key, value, description) "
                    "VALUES (:key, :value, :description);"
                ).bindparams(key=key, value=value, description=description)
            )

    if not is_pg:
        return

    # 4. Defensive RLS ownership membership and helper EXECUTE grants for managed Supabase PostgreSQL
    op.execute("""
        DO $r$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'eduduty_rls_owner') THEN
                BEGIN
                    EXECUTE format('GRANT eduduty_rls_owner TO %I', CURRENT_USER);
                EXCEPTION WHEN insufficient_privilege THEN
                    NULL;
                END;
            END IF;
        END $r$;
    """)

    op.execute("""
        DO $g$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ai_reader') THEN
                GRANT EXECUTE ON FUNCTION public.can_current_user_access_class(int) TO ai_reader;
                GRANT EXECUTE ON FUNCTION public.can_current_user_access_student(int) TO ai_reader;
                GRANT EXECUTE ON FUNCTION public.can_current_user_access_duty_roster() TO ai_reader;
            END IF;
        END $g$;
    """)

    # 5. Validate / seed EDUDUTY_RLS_HMAC_SECRET and fail closed if zero active signing keys exist
    env_secret = os.environ.get("EDUDUTY_RLS_HMAC_SECRET", "").strip()
    if env_secret:
        if env_secret == KNOWN_INSECURE_DEV_SECRET or len(env_secret) < 32:
            raise RuntimeError(
                "MIGRATION ERROR: EDUDUTY_RLS_HMAC_SECRET must be a unique secret of at least "
                "32 characters (cannot be the retired development secret). Set a valid secret "
                "matching your Vercel backend environment before running alembic upgrade head."
            )
        op.execute(
            sa.text(
                "INSERT INTO auth_internal.context_signing_key (secret_key, active) "
                "SELECT :sec, true "
                "WHERE NOT EXISTS ("
                "    SELECT 1 FROM auth_internal.context_signing_key "
                "    WHERE secret_key = :sec AND active = true"
                ");"
            ).bindparams(sec=env_secret)
        )

    active_key_count = bind.execute(
        sa.text(
            "SELECT COUNT(*) FROM auth_internal.context_signing_key "
            "WHERE active = true "
            "AND secret_key IS NOT NULL "
            "AND TRIM(secret_key) <> '' "
            "AND length(secret_key) >= 32 "
            "AND secret_key <> :dev_sec;"
        ),
        {"dev_sec": KNOWN_INSECURE_DEV_SECRET},
    ).scalar()

    if not active_key_count or active_key_count < 1:
        raise RuntimeError(
            "MIGRATION ERROR: auth_internal.context_signing_key has zero active valid signing keys. "
            "Export EDUDUTY_RLS_HMAC_SECRET (minimum 32 random characters, identical to your Vercel "
            "backend env var) BEFORE running 'python -m alembic upgrade head'."
        )


def downgrade() -> None:
    """Revert schema parity additions (preserves system_rules rows to avoid deleting admin config)."""
    bind = op.get_bind()
    is_pg = bind.dialect.name == "postgresql"
    inspector = sa.inspect(bind)

    # Drop uq_faculty_abbreviation if present
    if is_pg:
        op.execute("ALTER TABLE public.faculty DROP CONSTRAINT IF EXISTS uq_faculty_abbreviation;")
    else:
        has_named_uq = any(
            uq.get("name") == "uq_faculty_abbreviation"
            for uq in inspector.get_unique_constraints("faculty")
        )
        if has_named_uq:
            view_sql = bind.execute(
                sa.text("SELECT sql FROM sqlite_master WHERE type='view' AND name='ai_duty_roster'")
            ).scalar()
            if view_sql:
                op.execute("DROP VIEW IF EXISTS ai_duty_roster;")
            try:
                with op.batch_alter_table("faculty") as batch_op:
                    batch_op.drop_constraint("uq_faculty_abbreviation", type_="unique")
            finally:
                if view_sql:
                    op.execute(view_sql)

    # Drop attendance_records.batch_label if present
    if _column_exists(inspector, "attendance_records", "batch_label"):
        with op.batch_alter_table("attendance_records") as batch_op:
            batch_op.drop_column("batch_label")
