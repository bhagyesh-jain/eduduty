"""
EduDuty — Safe Initial Super Admin Provisioning CLI
File: backend/provision_super_admin.py

Operator-invoked script for bootstrapping the first SUPER_ADMIN user in a clean
production/staging database and (optionally) syncing Supabase Auth app_metadata.role.

Self-contained: connects directly using DATABASE_URL (does not import database.py
or require AI_READER_DATABASE_URL), while keeping API startup strictly fail-closed.
Never invoked automatically at application startup. Contains no hardcoded credentials.
"""

import argparse
from dataclasses import dataclass
import os
import re
import sys

import httpx
from dotenv import load_dotenv
from sqlalchemy import create_engine, text
from sqlalchemy.pool import NullPool

load_dotenv()

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
SUPER_ADMIN_ROLE = "SUPER_ADMIN"


@dataclass
class ProvisionedUser:
    id: int
    supabase_uid: str | None
    name: str
    role: str
    email: str
    faculty_id: int | None


def _is_production_env() -> bool:
    app_env = os.getenv("APP_ENV", os.getenv("ENVIRONMENT", "development")).strip().lower()
    return app_env in ("production", "prod")


def _normalize_postgres_url(url: str) -> str:
    clean = (url or "").strip()
    if clean.startswith("postgres://"):
        clean = "postgresql://" + clean[len("postgres://"):]
    if clean.startswith("postgresql://"):
        try:
            import psycopg2  # noqa: F401
        except ImportError:
            clean = "postgresql+psycopg://" + clean[len("postgresql://"):]
    elif clean.startswith("postgresql+psycopg2://"):
        try:
            import psycopg2  # noqa: F401
        except ImportError:
            clean = "postgresql+psycopg://" + clean[len("postgresql+psycopg2://"):]

    if "supa=" in clean and "?" in clean:
        base, query = clean.split("?", 1)
        params = [p for p in query.split("&") if p and not p.startswith("supa=")]
        clean = f"{base}?{'&'.join(params)}" if params else base
    return clean


def _build_cli_engine():
    db_url = (os.getenv("DATABASE_URL") or "").strip()
    if not db_url:
        raise RuntimeError(
            "DATABASE_URL is required to run provision_super_admin.py. "
            "(AI_READER_DATABASE_URL is not required by this CLI.)"
        )
    if _is_production_env() and not (
        db_url.startswith("postgresql") or db_url.startswith("postgres://")
    ):
        raise RuntimeError(
            "Production Super Admin provisioning requires a PostgreSQL DATABASE_URL."
        )

    kwargs: dict = {}
    if db_url.startswith("postgres"):
        db_url = _normalize_postgres_url(db_url)
        kwargs["poolclass"] = NullPool
    return create_engine(db_url, **kwargs)


def _lookup_or_update_supabase_user(email: str, name: str, role: str) -> str:
    """
    Create or update a user in Supabase Auth Admin API with authoritative app_metadata.role.
    Requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the operator's shell environment.
    """
    supabase_url = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
    service_key = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    if not supabase_url or not service_key:
        raise RuntimeError(
            "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required when --supabase-uid is not supplied."
        )

    headers = {
        "apikey": service_key,
        "Authorization": f"Bearer {service_key}",
        "Content-Type": "application/json",
    }

    with httpx.Client(timeout=15.0) as client:
        # 1. Search existing users by email
        resp = client.get(
            f"{supabase_url}/auth/v1/admin/users",
            headers=headers,
            params={"filter": email},
        )
        resp.raise_for_status()
        users = resp.json().get("users", [])
        existing = next((u for u in users if (u.get("email") or "").lower() == email), None)

        if existing:
            uid = existing["id"]
            app_meta = dict(existing.get("app_metadata") or {})
            app_meta["role"] = role
            upd = client.put(
                f"{supabase_url}/auth/v1/admin/users/{uid}",
                headers=headers,
                json={"app_metadata": app_meta},
            )
            upd.raise_for_status()
            return uid

        # 2. Invite user via Supabase Auth Admin API (operator sets password via invite link)
        inv = client.post(
            f"{supabase_url}/auth/v1/invite",
            headers=headers,
            json={
                "email": email,
                "data": {"name": name},
                "app_metadata": {"role": role},
            },
        )
        if inv.status_code in (200, 201):
            return inv.json()["id"]
        inv.raise_for_status()
        return ""


def provision_super_admin(
    email: str,
    name: str,
    supabase_uid: str | None = None,
) -> ProvisionedUser:
    """Idempotently provision or promote a SUPER_ADMIN record in public.users."""
    email_clean = (email or "").strip().lower()
    if not EMAIL_RE.match(email_clean):
        raise ValueError(f"Invalid email address: '{email}'")
    if email_clean.endswith("@eduduty.ac.in") or email_clean.endswith("@eduduty.internal"):
        raise ValueError("Refusing to provision reserved demo/internal email domain in production.")

    uid = (supabase_uid or "").strip() or None
    if not uid:
        uid = _lookup_or_update_supabase_user(email_clean, name.strip(), SUPER_ADMIN_ROLE)

    eng = _build_cli_engine()
    table = "public.users" if eng.dialect.name == "postgresql" else "users"
    try:
        with eng.begin() as conn:
            row = conn.execute(
                text(
                    f"SELECT id, supabase_uid, name, role, email, faculty_id "
                    f"FROM {table} WHERE supabase_uid = :uid LIMIT 1"
                ),
                {"uid": uid},
            ).mappings().first()

            if not row:
                row = conn.execute(
                    text(
                        f"SELECT id, supabase_uid, name, role, email, faculty_id "
                        f"FROM {table} WHERE email = :email LIMIT 1"
                    ),
                    {"email": email_clean},
                ).mappings().first()

            if row:
                conn.execute(
                    text(
                        f"UPDATE {table} "
                        f"SET supabase_uid = :uid, name = :name, role = :role, email = :email "
                        f"WHERE id = :id"
                    ),
                    {
                        "uid": uid,
                        "name": name.strip(),
                        "role": SUPER_ADMIN_ROLE,
                        "email": email_clean,
                        "id": row["id"],
                    },
                )
                return ProvisionedUser(
                    id=row["id"],
                    supabase_uid=uid,
                    name=name.strip(),
                    role=SUPER_ADMIN_ROLE,
                    email=email_clean,
                    faculty_id=row["faculty_id"],
                )

            if eng.dialect.name == "postgresql":
                inserted = conn.execute(
                    text(
                        f"INSERT INTO {table} (supabase_uid, name, role, email, faculty_id) "
                        f"VALUES (:uid, :name, :role, :email, NULL) "
                        f"RETURNING id, supabase_uid, name, role, email, faculty_id"
                    ),
                    {
                        "uid": uid,
                        "name": name.strip(),
                        "role": SUPER_ADMIN_ROLE,
                        "email": email_clean,
                    },
                ).mappings().first()
                user_id = inserted["id"]
            else:
                res = conn.execute(
                    text(
                        f"INSERT INTO {table} (supabase_uid, name, role, email, faculty_id) "
                        f"VALUES (:uid, :name, :role, :email, NULL)"
                    ),
                    {
                        "uid": uid,
                        "name": name.strip(),
                        "role": SUPER_ADMIN_ROLE,
                        "email": email_clean,
                    },
                )
                user_id = res.lastrowid

            return ProvisionedUser(
                id=user_id,
                supabase_uid=uid,
                name=name.strip(),
                role=SUPER_ADMIN_ROLE,
                email=email_clean,
                faculty_id=None,
            )
    finally:
        eng.dispose()


def main() -> None:
    parser = argparse.ArgumentParser(description="Provision initial EduDuty SUPER_ADMIN user")
    parser.add_argument("--email", required=True, help="Institutional email of the initial Super Admin")
    parser.add_argument("--name", required=True, help="Display name of the initial Super Admin")
    parser.add_argument(
        "--supabase-uid",
        default=None,
        help="Existing Supabase Auth user UUID (if omitted, uses SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY)",
    )
    args = parser.parse_args()

    try:
        user = provision_super_admin(args.email, args.name, args.supabase_uid)
        print(
            f"[OK] Provisioned SUPER_ADMIN id={user.id} email={user.email} supabase_uid={user.supabase_uid}"
        )
        print(
            'Ensure Supabase Auth user app_metadata contains {"role": "SUPER_ADMIN"}.'
        )
    except Exception as exc:
        print(f"[ERROR] {exc}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
