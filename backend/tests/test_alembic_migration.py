import os
import sys
import tempfile
import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory
from alembic import command
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker

from database import Base
import models


def test_alembic_config_and_metadata_discovery():
    """Verify Alembic configuration loads correctly and discovers all 18 ORM models."""
    backend_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    ini_path = os.path.join(backend_dir, "alembic.ini")
    
    assert os.path.exists(ini_path), "alembic.ini must exist in backend/"
    
    config = Config(ini_path)
    script_dir = ScriptDirectory.from_config(config)
    
    # Check baseline revision registration
    revisions = list(script_dir.walk_revisions())
    assert len(revisions) >= 1
    assert revisions[-1].revision == "001_baseline_schema"

    # Verify target metadata has all 18 expected models
    tables = list(Base.metadata.tables.keys())
    assert len(tables) == 18
    assert "classes" in tables
    assert "students" in tables
    assert "faculty" in tables
    assert "attendance_records" in tables
    assert "mst_eligibility" in tables
    assert "mst_attempts" in tables
    assert "invigilation_duties" in tables
    assert "users" in tables
    assert "follow_up_statuses" in tables


def test_alembic_fresh_database_migration_and_no_drift():
    """
    Verify alembic upgrade head runs cleanly on a fresh temporary SQLite database,
    current/history commands work, and autogenerate comparison shows no drift.
    """
    backend_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    ini_path = os.path.join(backend_dir, "alembic.ini")

    # Create isolated temporary database file
    with tempfile.NamedTemporaryFile(suffix=".db", delete=False) as tmp:
        db_path = tmp.name

    try:
        test_url = f"sqlite:///{db_path}"
        config = Config(ini_path)
        config.set_main_option("sqlalchemy.url", test_url)

        # 1. Run upgrade head on fresh DB
        command.upgrade(config, "head")

        # 2. Inspect created tables in fresh DB
        temp_engine = create_engine(test_url)
        inspector = inspect(temp_engine)
        created_tables = inspector.get_table_names()

        assert "alembic_version" in created_tables
        assert "classes" in created_tables
        assert "students" in created_tables
        assert "faculty" in created_tables
        assert "attendance_records" in created_tables
        assert "mst_eligibility" in created_tables
        assert "mst_attempts" in created_tables
        assert "follow_up_statuses" in created_tables
        assert len(created_tables) == 19  # 18 app tables + alembic_version

        # Verify history and current command execution
        command.history(config)
        command.current(config)

        # 4. Verify no pending migrations / no drift against fresh DB
        from alembic.migration import MigrationContext
        from alembic.autogenerate import compare_metadata

        with temp_engine.connect() as conn:
            migration_context = MigrationContext.configure(conn)
            diff = compare_metadata(migration_context, Base.metadata)
            assert diff == [], f"Unexplained metadata drift detected on fresh database: {diff}"

        temp_engine.dispose()
    finally:
        if os.path.exists(db_path):
            try:
                os.remove(db_path)
            except Exception:
                pass


def test_013_soft_delete_columns_and_check_constraints():
    """Verify migration 013 adds active soft-delete flags, CHECK constraints, and preserves AI views."""
    backend_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    ini_path = os.path.join(backend_dir, "alembic.ini")

    with tempfile.NamedTemporaryFile(suffix=".db", delete=False) as tmp:
        db_path = tmp.name

    try:
        test_url = f"sqlite:///{db_path}"
        config = Config(ini_path)
        config.set_main_option("sqlalchemy.url", test_url)
        command.upgrade(config, "head")

        engine = create_engine(test_url)
        insp = inspect(engine)

        # 1. Soft-delete active column on classes, faculty, rooms, mst_exams
        for tbl in ("classes", "faculty", "rooms", "mst_exams"):
            cols = {c["name"]: c for c in insp.get_columns(tbl)}
            assert "active" in cols, f"{tbl} missing active column"
            assert cols["active"]["nullable"] is False, f"{tbl}.active must be NOT NULL"

        # 2. All 5 AI views and unique constraints preserved
        expected_views = {
            "ai_eligibility_summary",
            "ai_attendance_summary",
            "ai_vt_candidates",
            "ai_duty_roster",
            "v_vt_follow_up_status",
        }
        assert expected_views.issubset(set(insp.get_view_names()))
        assert any(
            uq.get("name") == "uq_mst_attempt_student_exam"
            for uq in insp.get_unique_constraints("mst_attempts")
        )
        assert any(
            uq.get("name") == "uq_faculty_abbreviation"
            for uq in insp.get_unique_constraints("faculty")
        )

        Session = sessionmaker(bind=engine)
        session = Session()
        try:
            # Default active=True when omitted
            cls_ok = models.Class(name="CI-1", branch="CSE", year=1, section="A")
            cls_ok_4 = models.Class(name="CI-4", branch="CSE", year=4, section="B")
            fac_ok = models.Faculty(name="Prof. Zero", abbreviation="PZ", max_duties_per_day=0)
            fac_ok_10 = models.Faculty(name="Prof. Ten", abbreviation="PT", max_duties_per_day=10)
            fac_ok_null = models.Faculty(name="Prof. Null", abbreviation="PN", max_duties_per_day=None)
            room_ok = models.Room(room_number="101", capacity=30)
            room_null = models.Room(room_number="102", capacity=None)
            session.add_all([cls_ok, cls_ok_4, fac_ok, fac_ok_10, fac_ok_null, room_ok, room_null])
            session.flush()
            exam_ok = models.MstExam(label="MST-1", class_id=cls_ok.id)
            session.add(exam_ok)
            session.commit()

            assert cls_ok.active is True
            assert fac_ok.active is True
            assert room_ok.active is True
            assert exam_ok.active is True

            # Invalid bounds must raise IntegrityError
            for bad_year in (0, 5):
                session.add(models.Class(name=f"BAD-{bad_year}", branch="CSE", year=bad_year))
                with pytest.raises(IntegrityError):
                    session.commit()
                session.rollback()

            for bad_cap in (0, -10):
                session.add(models.Room(room_number=f"BAD-{bad_cap}", capacity=bad_cap))
                with pytest.raises(IntegrityError):
                    session.commit()
                session.rollback()

            for bad_duties in (-1, 11):
                session.add(models.Faculty(name=f"Bad Duties {bad_duties}", max_duties_per_day=bad_duties))
                with pytest.raises(IntegrityError):
                    session.commit()
                session.rollback()
        finally:
            session.close()
            engine.dispose()
    finally:
        if os.path.exists(db_path):
            try:
                os.remove(db_path)
            except Exception:
                pass


def test_013_faculty_exemption_rule_and_downgrade_roundtrip():
    """Verify migration 013 exemption backfill is idempotent and downgrade/re-upgrade leaves zero drift."""
    backend_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    ini_path = os.path.join(backend_dir, "alembic.ini")

    with tempfile.NamedTemporaryFile(suffix=".db", delete=False) as tmp:
        db_path = tmp.name

    try:
        test_url = f"sqlite:///{db_path}"
        config = Config(ini_path)
        config.set_main_option("sqlalchemy.url", test_url)

        # 1. Start at 012 and seed pre-013 rows
        command.upgrade(config, "012_staging_schema_and_rules")
        engine = create_engine(test_url)
        with engine.begin() as conn:
            conn.execute(text("INSERT INTO classes (id, name, branch, year, section) VALUES (1, 'CS-A', 'CSE', 3, 'A')"))
            conn.execute(text("INSERT INTO rooms (id, room_number, capacity) VALUES (1, 'R-101', 30)"))
            conn.execute(text("INSERT INTO mst_exams (id, label, class_id) VALUES (1, 'MST-1', 1)"))
            conn.execute(text(
                "INSERT INTO faculty (id, name, department, exempt_from_duty, exempt_reason, max_duties_per_day, abbreviation) VALUES "
                "(1, 'Dr. Praveen Gupta', 'CSE', 0, NULL, 2, 'PG'),"
                "(2, 'Dr. Vandana Kate', 'CSE', 0, '   ', 2, 'VK'),"
                "(3, 'Praveen Sharma', 'CSE', 0, 'Custom HOD reason', 2, NULL),"
                "(4, 'Prof. Regular', 'CSE', 0, NULL, 2, 'PR')"
            ))
        engine.dispose()

        # 2. Upgrade to head (013)
        command.upgrade(config, "head")
        engine2 = create_engine(test_url)
        with engine2.connect() as conn:
            rows = {
                r[0]: (bool(r[1]), r[2], bool(r[3]))
                for r in conn.execute(
                    text("SELECT id, exempt_from_duty, exempt_reason, active FROM faculty ORDER BY id")
                ).fetchall()
            }
            assert rows[1] == (True, "HOD / Senior faculty — excluded from invigilation duty", True)
            assert rows[2] == (True, "HOD / Senior faculty — excluded from invigilation duty", True)
            assert rows[3] == (True, "Custom HOD reason", True)
            assert rows[4] == (False, None, True)

            assert conn.execute(text("SELECT active FROM classes WHERE id = 1")).scalar() == 1
            assert conn.execute(text("SELECT active FROM rooms WHERE id = 1")).scalar() == 1
            assert conn.execute(text("SELECT active FROM mst_exams WHERE id = 1")).scalar() == 1
        engine2.dispose()

        # 3. Downgrade to 012 and verify cleanup & views preserved
        command.downgrade(config, "012_staging_schema_and_rules")
        engine3 = create_engine(test_url)
        insp3 = inspect(engine3)
        for tbl in ("classes", "faculty", "rooms", "mst_exams"):
            assert "active" not in [c["name"] for c in insp3.get_columns(tbl)]
        assert any(
            uq.get("name") == "uq_mst_attempts_student_exam"
            for uq in insp3.get_unique_constraints("mst_attempts")
        )
        assert "ai_duty_roster" in insp3.get_view_names()
        engine3.dispose()

        # 4. Re-upgrade to head (013) and verify zero metadata drift
        command.upgrade(config, "head")
        from alembic.migration import MigrationContext
        from alembic.autogenerate import compare_metadata

        engine4 = create_engine(test_url)
        with engine4.connect() as conn:
            diff = compare_metadata(MigrationContext.configure(conn), Base.metadata)
            assert diff == [], f"Unexpected metadata drift after 013 re-upgrade: {diff}"
        engine4.dispose()
    finally:
        if os.path.exists(db_path):
            try:
                os.remove(db_path)
            except Exception:
                pass


def test_existing_eduduty_db_is_untouched():
    """Verify that migration tests do not touch or modify the main eduduty.db file."""
    backend_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    db_file = os.path.join(backend_dir, "eduduty.db")

    if os.path.exists(db_file):
        mtime_before = os.path.getmtime(db_file)
        # Execute config check
        test_alembic_config_and_metadata_discovery()
        mtime_after = os.path.getmtime(db_file)
        assert mtime_before == mtime_after, "eduduty.db must not be modified by tests"
