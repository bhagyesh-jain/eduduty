# EduDuty — Mid-Semester Test (MST) Operations Portal

EduDuty is a full-stack academic operations portal designed to streamline institutional examination logistics, midterm invigilation scheduling, attendance eligibility compliance, dual-absence follow-ups, and AI-assisted academic reporting.

---

## 1. Project Purpose & Main Features

- **Role-Aware Dashboards:** Dedicated dashboards tailored to Exam Coordinators, Faculty Members, Super Admins, and Viewers.
- **Attendance & Eligibility Tracking:** Automated calculation of midterm eligibility thresholds with granular coordinator override capabilities.
- **Dual-Absence Follow-Up:** Identification and tracking of students absent for multiple consecutive examinations with follow-up status resolution.
- **Invigilation Duty Scheduling:** Assignment of faculty members to exam rooms and time slots, taking into account departmental roles and lecture commitments.
- **Exam Roll Call & Seating Arrangement:** Real-time attendance verification for invigilators during examination sessions.
- **AI-Powered Academic Insights:** Natural language querying of institutional attendance and duty rosters with server-side role enforcement and read/write separation.
- **Responsive Navigation:** Accessible slide-over drawer navigation on mobile viewports (< 768px) and sidebar on desktop viewports.

---

## 2. Architecture & Technology Stack

```mermaid
graph TD
    Client["Browser (Desktop / Mobile Viewport)"]
    Next["Next.js 14 Frontend (:3000)<br/>React 18 · TailwindCSS · Base-UI · Lucide"]
    FastAPI["FastAPI Backend (:8000)<br/>Python 3.11 · SQLAlchemy · Pydantic"]
    Supabase["Supabase PostgreSQL<br/>Row-Level Security & Trusted Identity"]

    Client -->|HTTP / React UI| Next
    Next -->|apiFetch Bearer JWT| FastAPI
    FastAPI -->|SQLAlchemy ORM| Supabase
```

### Technology Stack
- **Frontend:** Next.js 14 (App Router), React 18, TailwindCSS, Base-UI, Lucide React, TypeScript.
- **Backend:** FastAPI, Python 3.11, SQLAlchemy 2.0, Pydantic, Uvicorn.
- **Authentication:** Supabase Auth (Native Bearer JWT verification via JWKS / HMAC-SHA256). Demo login and local development auth fallbacks have been removed.
- **Database:**
  - Runtime & Production: Supabase PostgreSQL 16 with Row-Level Security (RLS) and HMAC-signed trusted identity context.
  - Automated Tests: Isolated temporary SQLite test databases and optional PostgreSQL RLS test container.

---

## 3. Prerequisites & Installation

### Prerequisites
- **Python:** 3.11+
- **Node.js:** v18+ with `npm`
- **PowerShell:** Windows PowerShell 5.1 or PowerShell 7+
- **Docker:** (Optional) Only required when running PostgreSQL RLS security test suites.

### Installation Steps

1. **Clone repository and navigate to root:**
   ```powershell
   cd d:\Code\eduduty
   ```

2. **Backend Setup:**
   ```powershell
   # Create and activate virtual environment (optional but recommended)
   python -m venv backend/.venv
   backend/.venv/Scripts/Activate.ps1

   # Install runtime + dev/test dependencies
   pip install -r backend/requirements-dev.txt
   # (Vercel runtime installs backend/requirements.txt only)

   # Create backend/.env from the example template
   Copy-Item backend/.env.example backend/.env
   # Or on macOS/Linux: cp backend/.env.example backend/.env
   ```

3. **Frontend Setup:**
   ```powershell
   cd frontend
   npm install
   cd ..
   ```

---

## 4. Environment Configuration

Environment files store configuration settings. **Never commit real credentials or production signing secrets to version control.**

Before starting the application, create `backend/.env` from `backend/.env.example`:
```powershell
Copy-Item backend/.env.example backend/.env
# On macOS / Linux:
# cp backend/.env.example backend/.env
```

`backend/.env`, `frontend/.env.local`, and any local `*.db` files are excluded from Git via `.gitignore`.

### Backend (`backend/.env`)
| Variable | Description | Default / Example |
|---|---|---|
| `DATABASE_URL` | SQLAlchemy PostgreSQL connection string (Supabase transaction pooler `:6543` for runtime, session pooler `:5432` for migrations). | `postgresql+psycopg2://...` |
| `AI_READER_DATABASE_URL` | Dedicated least-privilege read-only PostgreSQL URL for AI query execution (required in production). | `postgresql+psycopg2://...` |
| `APP_ENV` | Application environment gate. Set to `production` in production. | `development` |
| `SUPABASE_URL` | Supabase project URL for Auth JWKS verification. | `https://<project-ref>.supabase.co` |
| `SUPABASE_JWT_SECRET` | Optional legacy HS256 JWT secret (min 16 characters, if not using JWKS). | *(optional with JWKS)* |
| `SUPABASE_JWT_ISSUER` | Expected JWT issuer claim (`iss`). | `https://<project-ref>.supabase.co/auth/v1` |
| `SUPABASE_JWT_AUDIENCE`| Expected JWT audience claim (`aud`). | `authenticated` |
| `EDUDUTY_RLS_HMAC_SECRET` | HMAC secret used to sign trusted PostgreSQL RLS identity context (min 32 bytes hex). | *(generated via `secrets.token_hex(32)`)* |
| `GROQ_API_KEY` | Optional API key for Groq AI inference. | *(optional)* |
| `GEMINI_API_KEY` | Optional API key for Google Gemini AI inference. | *(optional)* |

### Frontend (`frontend/.env.local`)
| Variable | Description | Default / Example |
|---|---|---|
| `NEXT_PUBLIC_API_URL` | Base URL of the FastAPI backend. | `http://localhost:8000` |
| `NEXT_PUBLIC_SUPABASE_URL` | Public URL for Supabase project (required for login). | `https://<project-ref>.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase anon key (safe for public client exposure; required for login). | `<supabase-anon-key>` |

---

## 5. One-Command Development Startup

The repository includes a PowerShell startup script `start-dev.ps1` at the root.

### Starting Services
```powershell
.\start-dev.ps1
```

**What it does:**
1. Checks for port conflicts on `8000` and `3000` and reports actionable remediation if occupied.
2. Validates that `backend/.env` exists and defines `DATABASE_URL=`.
3. Detects Python runtime (virtual environment or system) and verifies required packages.
4. Checks Node.js runtime and validates `frontend/node_modules`.
5. Spawns two independent terminal windows for backend and frontend so logs remain visible.
6. Polls backend health (`http://127.0.0.1:8000/health`) and frontend readiness (`http://127.0.0.1:3000/login`) with bounded timeouts.
7. Prints a summary banner noting that sign-in requires a real Supabase Auth account.

### Stopping Services
```powershell
.\start-dev.ps1 -Stop
```
Or simply close the two spawned terminal windows.

---

## 6. Local URLs & Health Checks

| Service | URL | Expected Response |
|---|---|---|
| **Web Portal** | `http://127.0.0.1:3000/login` | HTTP 200 (Supabase email/password sign-in page) |
| **Backend Health** | `http://127.0.0.1:8000/health` | `{"status": "ok", "environment": "development"}` |
| **Auth Status** | `http://127.0.0.1:8000/auth/status` | `{"supabase_configured": true, "demo_auth_enabled": false, "demo_accounts": []}` |
| **Interactive API Docs** | `http://127.0.0.1:8000/docs` | Swagger UI with OpenAPI specification |

---

## 7. Authentication & Role Permissions

Sign-in requires a provisioned **Supabase Auth** account (`email` and `password`). Roles are read from Supabase `app_metadata.role` (and the linked PostgreSQL `users` table):

| Role | Key Capabilities |
|---|---|
| **`EXAM_COORDINATOR`** | Full exam status, eligibility overrides, duty scheduling, dual-absence alerts, attendance imports. |
| **`FACULTY`** | Personal invigilation duties, assigned teaching commitments, exam roll-call. (Upload Attendance and Settings hidden). |
| **`SUPER_ADMIN`** | System administration, AI & infrastructure metrics, global RBAC management. |
| **`VIEWER`** | Observational read-only mode, institutional metrics, class breakdowns. Mutation routes and action buttons omitted. |

To provision an initial Super Admin account after running Alembic migrations, create the user in Supabase Auth and run `backend/provision_super_admin.py` with the user's Supabase UID, email, and name.

---

## 8. Running Tests & Validation

### Backend Regression Tests
To run the automated test suite against the SQLite database:
```powershell
cd backend
python -m pytest tests/ -v -k "not postgres"
```
*Current test result: 95 passed, 8 skipped, 82 deselected.*

### PostgreSQL-Gated Security Tests
*Note: Requires Docker container `eduduty_pg_b4_test` running on port 5433.*
```powershell
cd backend
$pgPass = (docker exec eduduty_pg_b4_test printenv POSTGRES_PASSWORD)
$env:EDUDUTY_REQUIRE_POSTGRES_TESTS = "1"
$env:POSTGRES_TEST_DATABASE_URL = "postgresql+pg8000://postgres:${pgPass}@127.0.0.1:5433/eduduty_test_db"
python -m pytest tests/test_postgres_rls_b42b.py tests/test_postgres_rls_b42b2_remediation.py tests/test_postgres_rls_b42b4_ownership.py tests/test_postgres_rls_b42b5_lifecycle.py tests/test_postgres_connection_b412.py tests/test_alembic_b42a_ai_reader.py -v
```

### Frontend Lint & Build
```powershell
cd frontend

# Run ESLint checks
npm run lint

# Run Next.js production compilation
npm run build
```

---

## 9. Database Policy

- **Production & Active Environments:** Use **Supabase PostgreSQL** with schema managed exclusively by Alembic migrations (`cd backend; python -m alembic upgrade head`).
- **No Demo Databases or Auto-Seeding:** Demo databases (`eduduty_demo.db`), demo seed scripts, and destructive reset endpoints (`/data/reset`) have been removed from the repository.
- **No SQLite Migration to Production:** Do not track or commit `*.db` files in Git and never import local institutional SQLite copies into Supabase production.

---

## 10. Troubleshooting

- **Port 8000 or 3000 Already in Use:**
  Run `.\start-dev.ps1 -Stop` to terminate orphaned processes. Alternatively, in PowerShell:
  `Stop-Process -Id (Get-NetTCPConnection -LocalPort 8000 -State Listen).OwningProcess -Force`
- **Missing Python Packages:**
  Ensure your virtual environment is active or run:
  `pip install -r backend/requirements.txt`
- **Missing Frontend Packages:**
  Run `cd frontend; npm install`.
- **Login Fails or Supabase Not Configured:**
  Demo authentication has been removed. Confirm `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` are set in `frontend/.env.local`, `SUPABASE_URL` is set in `backend/.env`, and the user exists in Supabase Auth.
- **Missing Backend Environment Configuration:**
  If `backend/.env` is missing, copy the template before launching:
  `Copy-Item backend/.env.example backend/.env`
- **Database Connection Error:**
  Verify that `backend/.env` contains a valid PostgreSQL `DATABASE_URL` (use port `:6543` for Supabase transaction pooler at runtime and port `:5432` for Alembic migrations).

---

## 11. Current Limitations & Production Deployment Cautions

1. **No Demo Auth / Fail-Closed Production:**
   Demo authentication and `/data/reset` have been removed. Production deployments must set `APP_ENV=production` and must not set `ENABLE_DEV_DEMO_AUTH=true` (startup fails closed if enabled).
2. **Secret Management:**
   Ensure `EDUDUTY_RLS_HMAC_SECRET`, database credentials, and Supabase configuration are stored only in deployment environment variables. Never commit `.env` files containing real secrets.
3. **Multi-Institution Tenancy:**
   EduDuty is currently configured for single-institution deployment. Multi-tenant partitioning requires institutional tenant scoping.
4. **Teaching vs. Exam Schedule Overlap Badges:**
   Teaching timetables and invigilation duties are displayed side-by-side on the Faculty dashboard; automated visual warning badges for overlapping time intervals can be expanded in future versions.
