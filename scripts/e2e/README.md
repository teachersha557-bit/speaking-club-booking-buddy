# End-to-end check (optional developer tool)

Runs the real booking engine code against a real PostgreSQL database through PostgREST,
with **fake** BCL, Google Calendar and Gmail (nothing leaves your computer).
It is how the cohort rules, emails and referral credit were verified.

Needs: PostgreSQL, a PostgREST binary, the migrations in `drizzle/migrations` applied, and a service-role JWT.
Run: `E2E_JWT_FILE=path/to/jwt npx vitest run --config scripts/e2e/vitest.config.ts`
(`E2E_SUPABASE_URL` defaults to `http://127.0.0.1:3001`, a proxy that strips `/rest/v1` in front of PostgREST.)
It is not part of `npm test` and is not needed for deployment.
