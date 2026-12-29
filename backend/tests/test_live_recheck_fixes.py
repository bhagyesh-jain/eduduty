"""Live-recheck fixes: AI write proposals validate targets before Confirm."""
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import ai_service
import models
from database import Base


def _db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine)()


def test_override_proposal_for_missing_student_is_rejected():
    db = _db()
    err = ai_service.validate_write_proposal(
        {"operation": "override_eligibility", "roll_number": "241001", "mst_label": "MST-1", "reason": "medical leave"}, db)
    assert err and "not found" in err


def test_override_proposal_for_existing_student_passes():
    db = _db()
    cls = models.Class(name="CI-TEST", branch="CSIT", year=3); db.add(cls); db.flush()
    student = models.Student(roll_number="241001", name="Test", class_id=cls.id); db.add(student); db.flush()
    exam = models.MstExam(label="MST-1", class_id=cls.id); db.add(exam); db.flush()
    db.add(models.MstEligibility(student_id=student.id, mst_exam_id=exam.id, status="not_eligible")); db.commit()
    assert ai_service.validate_write_proposal(
        {"operation": "override_eligibility", "roll_number": "241001", "mst_label": "MST-1", "reason": "medical leave"}, db) is None
