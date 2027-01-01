"""Dynamic classes: classes.semester (1-8), backfilled from class name.

Revision ID: 014_dynamic_class_semester
Revises: 013_repair_soft_del_exemptions
"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = "014_dynamic_class_semester"
down_revision: Union[str, None] = "013_repair_soft_del_exemptions"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

def upgrade() -> None:
    op.add_column("classes", sa.Column("semester", sa.SmallInteger(), nullable=True))
    if op.get_bind().dialect.name == "postgresql":
        op.create_check_constraint("ck_classes_semester_range", "classes",
            "semester IS NULL OR (semester >= 1 AND semester <= 8)")
    # Backfill from names like 'CI-1 Sem VI' / 'CY Sem III'; year = ceil(sem/2)
    if op.get_bind().dialect.name != "postgresql":
        return
    for roman, sem in [("VIII",8),("VII",7),("VI",6),("IV",4),("III",3),("II",2),("I",1),("V",5)]:
        op.execute(sa.text(
            "UPDATE classes SET semester=:sem, year=:yr WHERE semester IS NULL "
            "AND upper(name) ~ ('\\m' || :roman || '\\M')"
        ).bindparams(sem=sem, yr=(sem+1)//2, roman=roman))

def downgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        op.drop_constraint("ck_classes_semester_range", "classes", type_="check")
    op.drop_column("classes", "semester")
