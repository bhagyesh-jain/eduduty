-- ============================================================================
-- EduDuty Phase 2: Post-Migration Least-Privileged AI Reader Grants
-- File: scripts/provision_ai_reader.sql
-- ============================================================================
--
-- RUN ORDER:
--   1. Run scripts/pre_migration_roles.sql FIRST (creates ai_reader &
--      eduduty_rls_owner as NOLOGIN before Alembic migrations 007-011).
--   2. Export EDUDUTY_RLS_HMAC_SECRET (min 32 chars) and run:
--        cd backend
--        python -m alembic upgrade head
--   3. Run THIS script in Supabase SQL Editor or psql as postgres.
--   4. Enable LOGIN with a strong generated password (never commit passwords):
--        ALTER ROLE ai_reader WITH LOGIN PASSWORD '<STRONG_GENERATED_PASSWORD>';
--
-- NOTES:
--   - Pure standard SQL (no psql-only \set meta-commands): runs cleanly in
--     both Supabase SQL Editor and psql.
--   - Explicitly grants EXECUTE on the three RLS helper functions AFTER
--     revoking broad routine privileges, because security_invoker = true views
--     evaluate RLS policies using ai_reader's privileges.
--   - Keeps ai_reader NOLOGIN until step 4 is run explicitly by an operator.
-- ============================================================================

BEGIN;

-- 1. Safe idempotent role creation or least-privilege attribute verification
--    (On managed Supabase PostgreSQL 17, non-superuser postgres cannot pass
--     NOSUPERUSER/NOBYPASSRLS in ALTER ROLE even when those flags are already false.)
DO $$
DECLARE
    role_rec RECORD;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ai_reader') THEN
        CREATE ROLE ai_reader WITH
            NOLOGIN
            NOSUPERUSER
            NOBYPASSRLS
            NOCREATEDB
            NOCREATEROLE
            NOINHERIT;
        RAISE NOTICE 'Role ai_reader created with least-privilege attributes (NOLOGIN).';
    ELSE
        SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolinherit
        INTO role_rec
        FROM pg_roles
        WHERE rolname = 'ai_reader';

        IF role_rec.rolsuper OR role_rec.rolbypassrls OR role_rec.rolcreatedb
           OR role_rec.rolcreaterole OR role_rec.rolinherit THEN
            RAISE EXCEPTION
                'SECURITY DEFECT: ai_reader has unsafe attributes (super=%, bypassrls=%, createdb=%, createrole=%, inherit=%). Manual remediation by a superuser is required.',
                role_rec.rolsuper, role_rec.rolbypassrls, role_rec.rolcreatedb,
                role_rec.rolcreaterole, role_rec.rolinherit;
        END IF;

        RAISE NOTICE 'Role ai_reader attributes verified least-privilege (no ALTER ROLE needed on PG17).';
    END IF;
END
$$;

-- 2. Strip any accidental role memberships
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT roleid::regrole::text AS rolename
        FROM pg_auth_members
        WHERE member = 'ai_reader'::regrole
    LOOP
        EXECUTE format('REVOKE %I FROM ai_reader;', r.rolename);
        RAISE NOTICE 'Revoked membership of role % from ai_reader.', r.rolename;
    END LOOP;
END
$$;

-- 3. Database connection and schema usage
DO $$
BEGIN
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO ai_reader;', current_database());
END
$$;

REVOKE ALL ON SCHEMA public FROM ai_reader;
GRANT USAGE ON SCHEMA public TO ai_reader;

-- 4. Revoke schema creation and any broad table/sequence/routine privileges
REVOKE CREATE ON SCHEMA public FROM ai_reader;
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM ai_reader;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM ai_reader;
REVOKE ALL PRIVILEGES ON ALL ROUTINES IN SCHEMA public FROM ai_reader;

-- 5. Revoke default privileges on future objects in schema public
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM ai_reader;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM ai_reader;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON ROUTINES FROM ai_reader;

-- 6. Re-grant EXECUTE on ONLY the 3 approved RLS policy helper functions
--    (required because security_invoker = true views invoke RLS policies as ai_reader)
GRANT EXECUTE ON FUNCTION public.can_current_user_access_class(int) TO ai_reader;
GRANT EXECUTE ON FUNCTION public.can_current_user_access_student(int) TO ai_reader;
GRANT EXECUTE ON FUNCTION public.can_current_user_access_duty_roster() TO ai_reader;

-- 7. Grant table-level SELECT exclusively on the 5 approved AI views
GRANT SELECT ON public.ai_duty_roster TO ai_reader;
GRANT SELECT ON public.ai_attendance_summary TO ai_reader;
GRANT SELECT ON public.ai_eligibility_summary TO ai_reader;
GRANT SELECT ON public.ai_vt_candidates TO ai_reader;
GRANT SELECT ON public.v_vt_follow_up_status TO ai_reader;

-- 8. Grant narrow column-level SELECT on base tables (required for security_invoker = true views)
GRANT SELECT (id, name) ON public.classes TO ai_reader;
GRANT SELECT (id, label, exam_date) ON public.mst_exams TO ai_reader;
GRANT SELECT (id, class_id, roll_number, name) ON public.students TO ai_reader;
GRANT SELECT (id, student_id, mst_exam_id, overall_pct, lowest_subject_pct, status) ON public.mst_eligibility TO ai_reader;
GRANT SELECT (student_id, mst_1_appeared, mst_2_appeared, mst_1_exam_id, mst_2_exam_id, calculated_status, final_status, override, override_reason, rule_version, updated_at) ON public.follow_up_statuses TO ai_reader;
GRANT SELECT (mst_exam_id, room_id, faculty_id, status) ON public.invigilation_duties TO ai_reader;
GRANT SELECT (id, room_number) ON public.rooms TO ai_reader;
GRANT SELECT (id, name) ON public.faculty TO ai_reader;

-- 9. Verify ai_reader does not own any objects in public schema
DO $$
DECLARE
    owned_count INT;
BEGIN
    SELECT COUNT(*) INTO owned_count
    FROM pg_class c
    JOIN pg_roles r ON r.oid = c.relowner
    WHERE r.rolname = 'ai_reader';

    IF owned_count > 0 THEN
        RAISE EXCEPTION 'SECURITY DEFECT: ai_reader owns % database objects!', owned_count;
    END IF;
END
$$;

COMMIT;
