import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from main import _derive_class_identity

def test_derive_any_semester():
    assert _derive_class_identity("CI-1 IV.xlsx") == ("CI-1", 4, 2)
    assert _derive_class_identity("attendance-CY-semVI.xlsx") == ("CY", 6, 3)
    assert _derive_class_identity("ME-2 Sem 7.xlsx") == ("ME-2", 7, 4)
    assert _derive_class_identity("CS sem3.xlsx") == ("CS", 3, 2)
    assert _derive_class_identity("ECE-1 I.xlsx") == ("ECE-1", 1, 1)
    assert _derive_class_identity("attendance.xlsx")[1] is None

def test_semester_column_repair_idempotent():
    # Production never runs alembic; startup repair must add classes.semester
    # if missing and be a no-op when present (PR4 outage regression).
    from main import _ensure_dynamic_class_semester
    from database import engine
    from sqlalchemy import inspect
    _ensure_dynamic_class_semester()
    _ensure_dynamic_class_semester()
    cols = {c["name"] for c in inspect(engine).get_columns("classes")}
    assert "semester" in cols
