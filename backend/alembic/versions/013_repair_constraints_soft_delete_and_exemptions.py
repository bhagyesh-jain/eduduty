"""Repair mst_attempts constraint name, add soft-delete active columns, CHECK constraints, and faculty exemptions

Revision ID: 013_repair_soft_del_exemptions
Revises: 012_staging_schema_and_rules
Create Date: 2026-12-28 15:00:00.000000

"""
from contextlib import contextmanager
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# Note: kept <= 32 chars for PostgreSQL alembic_version.version_num VARCHAR(32)
revision: str = "013_repair_soft_del_exemptions"
down_revision: Union[str, None] = "012_staging_schema_and_rules"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

SOFT_DELETE_TABLES: tuple[str, ...] = ("classes", "faculty", "rooms", "mst_exams")

CHECK_CONSTRAINTS: list[tuple[str, str, str]] = [
    ("classes", "ck_classes_year_range", "year >= 1 AND year <= 4"),
    ("rooms", "ck_rooms_capacity_positive", "capacity IS NULL OR capacity > 0"),
    (
        "faculty",
        "ck_faculty_max_duties_range",
        "max_duties_per_day IS NULL OR (max_duties_per_day >= 0 AND max_duties_per_day <= 10)",
    ),
]

CHECKS_BY_TABLE: dict[str, tuple[str, str]] = {
    table: (ck_name, ck_expr) for table, ck_name, ck_expr in CHECK_CONSTRAINTS
}

EXEMPT_DEFAULT_REASON = "HOD / Senior faculty — excluded from invigilation duty"


def _column_exists(inspector: sa.Inspector, table_name: str, column_name: str) -> bool:
    return any(col["name"] == column_name for col in inspector.get_columns(table_name))


def _check_constraint_exists(
    bind: sa.Connection, inspector: sa.Inspector, table_name: str, name: str
) -> bool:
    if bind.dialect.name == "postgresql":
        found = bind.execute(
            sa.text(
                "SELECT 1 FROM pg_constraint c "
                "JOIN pg_class t ON t.oid = c.conrelid "
                "JOIN pg_namespace n ON n.oid = t.relnamespace "
                "WHERE n.nspname = 'public' AND t.relname = :tbl "
                "AND c.conname = :conname AND c.contype = 'c'"
            ),
            {"tbl": table_name, "conname": name},
        ).scalar()
        if found:
            return True
    return any(ck.get("name") == name for ck in inspector.get_check_constraints(table_name))


def _unique_constraint_exists_by_name(
    bind: sa.Connection, inspector: sa.Inspector, table_name: str, name: str
) -> bool:
    if bind.dialect.name == "postgresql":
        found = bind.execute(
            sa.text(
                "SELECT 1 FROM pg_constraint c "
                "JOIN pg_class t ON t.oid = c.conrelid "
                "JOIN pg_namespace n ON n.oid = t.relnamespace "
                "WHERE n.nspname = 'public' AND t.relname = :tbl "
                "AND c.conname = :conname AND c.contype = 'u'"
            ),
            {"tbl": table_name, "conname": name},
        ).scalar()
        if found:
            return True
    return any(uq.get("name") == name for uq in inspector.get_unique_constraints(table_name))


@contextmanager
def _preserve_sqlite_views(bind: sa.Connection):
    """Snapshot, drop, and recreate SQLite views around batch_alter_table operations."""
    views: list[tuple[str, str]] = []
    if bind.dialect.name == "sqlite":
        rows = bind.execute(
            sa.text(
                "SELECT name, sql FROM sqlite_master "
                "WHERE type = 'view' AND sql IS NOT NULL ORDER BY name"
            )
        ).fetchall()
        views = [(str(r[0]), str(r[1])) for r in rows]
        for view_name, _ in views:
            escaped_name = view_name.replace('"', '""')
            op.execute(f'DROP VIEW IF EXISTS "{escaped_name}";')
    try:
        yield
    finally:
        for _, view_sql in views:
            op.execute(view_sql)


def upgrade() -> None:
    bind = op.get_bind()
    is_pg = bind.dialect.name == "postgresql"
    inspector = sa.inspect(bind)

    if is_pg:
        # 1. Soft-delete active flags
        for table in SOFT_DELETE_TABLES:
            if not _column_exists(inspector, table, "active"):
                op.add_column(
                    table,
                    sa.Column(
                        "active",
                        sa.Boolean(),
                        server_default=sa.text("true"),
                        nullable=False,
                    ),
                )

        # 2. Repair mst_attempts unique constraint name to match models.MstAttempt
        has_old_uq = _unique_constraint_exists_by_name(
            bind, inspector, "mst_attempts", "uq_mst_attempts_student_exam"
        )
        has_new_uq = _unique_constraint_exists_by_name(
            bind, inspector, "mst_attempts", "uq_mst_attempt_student_exam"
        )
        if has_old_uq and not has_new_uq:
            op.execute(
                "ALTER TABLE public.mst_attempts "
                "RENAME CONSTRAINT uq_mst_attempts_student_exam TO uq_mst_attempt_student_exam;"
            )
        else:
            if has_old_uq:
                op.execute(
                    "ALTER TABLE public.mst_attempts DROP CONSTRAINT IF EXISTS uq_mst_attempts_student_exam;"
                )
            if not has_new_uq:
                op.execute(
                    "ALTER TABLE public.mst_attempts "
                    "ADD CONSTRAINT uq_mst_attempt_student_exam UNIQUE (student_id, mst_exam_id);"
                )

        # 3. Domain CHECK constraints
        for table, ck_name, ck_expr in CHECK_CONSTRAINTS:
            if not _check_constraint_exists(bind, inspector, table, ck_name):
                op.execute(
                    f"ALTER TABLE public.{table} ADD CONSTRAINT {ck_name} CHECK ({ck_expr});"
                )
    else:
        with _preserve_sqlite_views(bind):
            # 1 & 3. Add active columns and CHECK constraints on SQLite
            for table in SOFT_DELETE_TABLES:
                needs_active = not _column_exists(inspector, table, "active")
                ck_spec = CHECKS_BY_TABLE.get(table)
                needs_ck = ck_spec is not None and not _check_constraint_exists(
                    bind, inspector, table, ck_spec[0]
                )
                if not needs_active and not needs_ck:
                    continue

                if needs_ck:
                    with op.batch_alter_table(table) as batch_op:
                        if needs_active:
                            batch_op.add_column(
                                sa.Column(
                                    "active",
                                    sa.Boolean(),
                                    server_default=sa.text("true"),
                                    nullable=False,
                                )
                            )
                        batch_op.create_check_constraint(ck_spec[0], ck_spec[1])
                else:
                    op.add_column(
                        table,
                        sa.Column(
                            "active",
                            sa.Boolean(),
                            server_default=sa.text("true"),
                            nullable=False,
                        ),
                    )

            # 2. Repair mst_attempts unique constraint name to match models.MstAttempt
            has_old_uq = _unique_constraint_exists_by_name(
                bind, inspector, "mst_attempts", "uq_mst_attempts_student_exam"
            )
            has_new_uq = _unique_constraint_exists_by_name(
                bind, inspector, "mst_attempts", "uq_mst_attempt_student_exam"
            )
            has_new_idx = any(
                idx.get("name") == "uq_mst_attempt_student_exam"
                for idx in inspector.get_indexes("mst_attempts")
            )
            if has_old_uq or not has_new_uq:
                if has_new_idx and not has_new_uq:
                    op.execute("DROP INDEX IF EXISTS uq_mst_attempt_student_exam;")
                with op.batch_alter_table("mst_attempts") as batch_op:
                    if has_old_uq:
                        batch_op.drop_constraint("uq_mst_attempts_student_exam", type_="unique")
                    if not has_new_uq:
                        batch_op.create_unique_constraint(
                            "uq_mst_attempt_student_exam", ["student_id", "mst_exam_id"]
                        )

    # 4. Idempotent allocation exemption rule for Praveen & Vandana (PG / VK)
    op.execute(
        sa.text(
            """
            UPDATE faculty
            SET exempt_from_duty = TRUE,
                exempt_reason = COALESCE(
                    NULLIF(TRIM(exempt_reason), ''),
                    :default_reason
                )
            WHERE LOWER(name) LIKE '%praveen%'
               OR LOWER(name) LIKE '%vandana%'
               OR UPPER(COALESCE(abbreviation, '')) IN ('PG', 'VK')
            """
        ).bindparams(default_reason=EXEMPT_DEFAULT_REASON)
    )


def downgrade() -> None:
    bind = op.get_bind()
    is_pg = bind.dialect.name == "postgresql"
    inspector = sa.inspect(bind)

    if is_pg:
        for table, ck_name, _ in reversed(CHECK_CONSTRAINTS):
            op.execute(f"ALTER TABLE public.{table} DROP CONSTRAINT IF EXISTS {ck_name};")

        has_old_uq = _unique_constraint_exists_by_name(
            bind, inspector, "mst_attempts", "uq_mst_attempts_student_exam"
        )
        has_new_uq = _unique_constraint_exists_by_name(
            bind, inspector, "mst_attempts", "uq_mst_attempt_student_exam"
        )
        if has_new_uq and not has_old_uq:
            op.execute(
                "ALTER TABLE public.mst_attempts "
                "RENAME CONSTRAINT uq_mst_attempt_student_exam TO uq_mst_attempts_student_exam;"
            )

        for table in reversed(SOFT_DELETE_TABLES):
            if _column_exists(inspector, table, "active"):
                op.drop_column(table, "active")
    else:
        with _preserve_sqlite_views(bind):
            has_old_uq = _unique_constraint_exists_by_name(
                bind, inspector, "mst_attempts", "uq_mst_attempts_student_exam"
            )
            has_new_uq = _unique_constraint_exists_by_name(
                bind, inspector, "mst_attempts", "uq_mst_attempt_student_exam"
            )
            if has_new_uq and not has_old_uq:
                with op.batch_alter_table("mst_attempts") as batch_op:
                    batch_op.drop_constraint("uq_mst_attempt_student_exam", type_="unique")
                    batch_op.create_unique_constraint(
                        "uq_mst_attempts_student_exam", ["student_id", "mst_exam_id"]
                    )

            for table in reversed(SOFT_DELETE_TABLES):
                ck_spec = CHECKS_BY_TABLE.get(table)
                has_ck = ck_spec is not None and _check_constraint_exists(
                    bind, inspector, table, ck_spec[0]
                )
                has_active = _column_exists(inspector, table, "active")
                if not has_ck and not has_active:
                    continue

                with op.batch_alter_table(table) as batch_op:
                    if has_ck:
                        batch_op.drop_constraint(ck_spec[0], type_="check")
                    if has_active:
                        batch_op.drop_column("active")
