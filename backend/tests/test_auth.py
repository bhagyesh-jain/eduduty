import os
import time
import jwt
import pytest
import auth
from tests.conftest import TEST_JWT_SECRET


def make_test_token(
    uid: str = "uid-admin-123",
    email: str = "admin@eduduty.ac.in",
    role: str = "SUPER_ADMIN",
    secret: str = TEST_JWT_SECRET,
    alg: str = "HS256",
    iss: str = "https://test.supabase.co/auth/v1",
    aud: str = "authenticated",
    exp: int = None,
) -> str:
    if exp is None:
        exp = int(time.time()) + 3600
    payload = {
        "sub": uid,
        "email": email,
        "app_metadata": {"role": role},
        "user_metadata": {"role": role},
        "iss": iss,
        "aud": aud,
        "exp": exp,
    }
    return jwt.encode(payload, secret, algorithm=alg)


def test_auth_disabled_fails_on_non_local_env(monkeypatch):
    monkeypatch.setenv("ENV", "production")
    monkeypatch.setenv("AUTH_DISABLED", "true")
    with pytest.raises(RuntimeError, match="Security violation: AUTH_DISABLED=true is only allowed"):
        auth.validate_auth_startup()

    monkeypatch.setenv("ENV", "local")
    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.setenv("ENVIRONMENT", "development")
    monkeypatch.setenv("AUTH_DISABLED", "true")
    auth.validate_auth_startup()


def test_unauthenticated_request_rejected(client):
    """Requests without Authorization header must receive HTTP 401."""
    res = client.get("/eligibility/1")
    assert res.status_code == 401
    data = res.json()
    assert "error" in data["detail"]
    assert data["detail"]["error"]["code"] == "UNAUTHORIZED"


def test_invalid_token_rejected(client):
    """Requests with malformed JWT tokens must receive HTTP 401."""
    res = client.get("/eligibility/1", headers={"Authorization": "Bearer malformed.jwt.token"})
    assert res.status_code == 401
    data = res.json()
    assert "error" in data["detail"]
    assert data["detail"]["error"]["code"] == "INVALID_TOKEN"


def test_valid_token_authenticated(client):
    """Requests with valid JWT tokens must successfully authenticate."""
    valid_token = make_test_token()
    res = client.get("/eligibility/1", headers={"Authorization": f"Bearer {valid_token}"})
    assert res.status_code == 200


def test_forged_signature_rejected(client):
    """Tokens signed with a forged/incorrect secret key must be rejected with HTTP 401."""
    forged_token = make_test_token(secret="forged-secret-key-that-does-not-match-32-chars")
    res = client.get("/eligibility/1", headers={"Authorization": f"Bearer {forged_token}"})
    assert res.status_code == 401
    data = res.json()
    assert data["detail"]["error"]["code"] == "INVALID_TOKEN"
    assert "invalid token signature" in data["detail"]["error"]["message"].lower()


def test_expired_token_rejected(client):
    """Requests with expired JWT tokens must be rejected with HTTP 401."""
    expired_token = make_test_token(exp=int(time.time()) - 3600)
    res = client.get("/eligibility/1", headers={"Authorization": f"Bearer {expired_token}"})
    assert res.status_code == 401
    data = res.json()
    assert "expired" in data["detail"]["error"]["message"].lower()


def test_wrong_issuer_rejected(client):
    """Tokens with an unexpected issuer claim must be rejected with HTTP 401."""
    wrong_iss_token = make_test_token(iss="https://untrusted-issuer.com/auth/v1")
    res = client.get("/eligibility/1", headers={"Authorization": f"Bearer {wrong_iss_token}"})
    assert res.status_code == 401
    data = res.json()
    assert "invalid token issuer" in data["detail"]["error"]["message"].lower()


def test_wrong_audience_rejected(client):
    """Tokens with an unexpected audience claim must be rejected with HTTP 401."""
    wrong_aud_token = make_test_token(aud="untrusted-audience")
    res = client.get("/eligibility/1", headers={"Authorization": f"Bearer {wrong_aud_token}"})
    assert res.status_code == 401
    data = res.json()
    assert "invalid token audience" in data["detail"]["error"]["message"].lower()


def test_missing_verification_config_fails_closed(client, monkeypatch):
    """When JWT verification secret is unconfigured/missing, requests fail closed with HTTP 401."""
    monkeypatch.delenv("SUPABASE_JWT_SECRET", raising=False)
    monkeypatch.delenv("SUPABASE_JWT_PUBLIC_KEY", raising=False)
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    monkeypatch.delenv("SUPABASE_JWKS_URL", raising=False)
    monkeypatch.setenv("SUPABASE_JWT_ISSUER", "https://test.supabase.co/auth/v1")
    valid_token = make_test_token()
    res = client.get("/eligibility/1", headers={"Authorization": f"Bearer {valid_token}"})
    assert res.status_code == 401
    data = res.json()
    assert "configuration missing" in data["detail"]["error"]["message"].lower()


def test_unsupported_algorithm_rejected(client):
    """Tokens with unsupported algorithms (e.g. HS512 or none) must be rejected with HTTP 401."""
    token_hs512 = make_test_token(alg="HS512")
    res = client.get("/eligibility/1", headers={"Authorization": f"Bearer {token_hs512}"})
    assert res.status_code == 401
    data = res.json()
    assert "unsupported jwt algorithm" in data["detail"]["error"]["message"].lower()


def test_unknown_role_defaults_to_viewer(client):
    """Unknown or unmapped roles default to VIEWER (minimal read-only) and receive HTTP 403 on protected routes."""
    unknown_role_token = make_test_token(uid="uid-unknown-999", email="unknown@eduduty.ac.in", role="UNKNOWN_HACKER_ROLE")
    res_read = client.get("/eligibility/1", headers={"Authorization": f"Bearer {unknown_role_token}"})
    assert res_read.status_code == 200

    res_seating = client.post(
        "/mst/seating/generate",
        json={"mst_exam_id": 1, "room_ids": [1]},
        headers={"Authorization": f"Bearer {unknown_role_token}"}
    )
    assert res_seating.status_code == 403
    data = res_seating.json()
    assert data["detail"]["error"]["code"] == "FORBIDDEN"
    assert "role 'viewer' is not authorized" in data["detail"]["error"]["message"].lower()


def test_demo_login_and_legacy_routes_removed(client, monkeypatch):
    """Removed demo and reset endpoints must return 404 or 405 regardless of env flags."""
    monkeypatch.setenv("ENABLE_DEV_DEMO_AUTH", "true")
    monkeypatch.setenv("APP_ENV", "development")

    res_demo = client.post("/auth/demo-login", json={"email": "coord@eduduty.ac.in"})
    assert res_demo.status_code in (403, 404, 405)

    res_legacy_login = client.post("/auth/login", json={"email": "coord@eduduty.ac.in", "role": "SUPER_ADMIN"})
    assert res_legacy_login.status_code in (403, 404, 405)

    res_reset = client.post("/data/reset")
    assert res_reset.status_code in (403, 404, 405)


def test_legacy_auth_get_current_user_always_rejects_missing_token(monkeypatch):
    """Legacy auth.get_current_user must never fall back to dev@eduduty.local even if AUTH_DISABLED=true."""
    from fastapi import HTTPException
    monkeypatch.setenv("ENV", "local")
    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.setenv("AUTH_DISABLED", "true")
    with pytest.raises(HTTPException) as exc_info:
        auth.get_current_user(credentials=None, db=None)
    assert exc_info.value.status_code == 401


def test_auth_status_endpoint_always_reports_demo_disabled(client, monkeypatch):
    """GET /auth/status always reports demo auth disabled without leaking secrets."""
    monkeypatch.setenv("ENABLE_DEV_DEMO_AUTH", "true")
    monkeypatch.setenv("APP_ENV", "development")
    res = client.get("/auth/status")
    assert res.status_code == 200
    data = res.json()
    assert data["demo_auth_enabled"] is False
    assert data["demo_accounts"] == []
    assert "secret" not in str(data).lower()
    assert "access_token" not in str(data)
