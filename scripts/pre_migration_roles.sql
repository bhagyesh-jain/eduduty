-- ============================================================================
-- EduDuty Staging / Production: Pre-Migration Role & Extension Setup
-- File: scripts/pre_migration_roles.sql
-- ============================================================================
--
-- RUN ORDER:
--   1. Run THIS script FIRST (Supabase SQL Editor or psql as postgres).
--   2. Export EDUDUTY_RLS_HMAC_SECRET (min 32 chars) in your local shell and run:
--        cd backend
--        python -m alembic upgrade head
--   3. Run scripts/provision_ai_reader.sql (post-migration grants + EXECUTE restore).
--   4. Set login password for ai_reader via a secure operator command:
--        ALTER ROLE ai_reader WITH LOGIN PASSWORD '<STRONG_GENERATED_PASSWORD>';
--
-- NOTES:
--   - Pure standard SQL (no psql meta-commands): safe to paste directly into
--     the Supabase SQL Editor.
--   - Keeps both roles NOLOGIN, NOSUPERUSER, NOBYPASSRLS, NOCREATEDB,
--     NOCREATEROLE, NOINHERIT.
--   - Grants eduduty_rls_owner to CURRENT_USER so Alembic migrations 009 and 010
--     can transfer SECURITY DEFINER function ownership on managed Supabase
--     PostgreSQL (where postgres is not a superuser) without weakening RLS.
-- ============================================================================

BEGIN;

-- 1. Ensure pgcrypto is available (Supabase installs extensions into schema `extensions`)
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 2. Pre-create least-privilege ai_reader role (remains NOLOGIN until step 4)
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
        RAISE NOTICE 'Created role ai_reader (NOLOGIN, least-privilege).';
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

        RAISE NOTICE 'Verified existing role ai_reader has least-privilege attributes.';
    END IF;
END
$$;

-- 3. Pre-create NOLOGIN SECURITY DEFINER owner role for migrations 009-011
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'eduduty_rls_owner') THEN
        CREATE ROLE eduduty_rls_owner WITH
            NOLOGIN
            NOSUPERUSER
            NOCREATEDB
            NOCREATEROLE
            NOBYPASSRLS;
        RAISE NOTICE 'Created role eduduty_rls_owner (NOLOGIN).';
    END IF;
END
$$;

-- 4. Grant eduduty_rls_owner membership to CURRENT_USER (postgres on Supabase)
--    so migrations 009 and 010 can execute ALTER FUNCTION ... OWNER TO eduduty_rls_owner
DO $$
BEGIN
    EXECUTE format('GRANT eduduty_rls_owner TO %I;', CURRENT_USER);
    RAISE NOTICE 'Granted eduduty_rls_owner to %.', CURRENT_USER;
EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'Skipped GRANT eduduty_rls_owner TO % (insufficient privilege or already granted).', CURRENT_USER;
END
$$;

COMMIT;
