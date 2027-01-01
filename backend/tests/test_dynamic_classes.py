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
