# Treatment history: tests, migration and operation

The patient profile (`/admin/patient/:patientKey`) shows a four-column treatment
history built from documentation records the clinic owner finalizes. Appointment
status alone never creates a row.

## Where things are

| Part | File |
|---|---|
| Migration | `supabase/treatment-sessions.sql` |
| API (`/api/admin?action=treatment-history \| treatment-save \| treatment-void`) | `server/treatmentHttp.js`, `server/treatmentSessions.js` |
| Access rule | `server/treatmentAccess.js` |
| "Has it started?" (Asia/Jerusalem, DST) | `server/treatmentTime.js` |
| UI | `src/components/admin/treatment/` |

The routes live inside `api/admin.js`, so no new serverless function is added.

## Tests (synthetic data only)

```
npm install
npm run test:treatment-history
```

The tests run the real handlers and SQL files on an in-memory Postgres
([PGlite](https://pglite.dev)) through a small PostgREST stand-in. Every other
network call fails. Limits: PGlite is a single connection, so concurrent requests
interleave between queries rather than running truly in parallel; real PostgREST
and a real Supabase project are not exercised.

Local UI preview with a fictional patient:
`node scripts/treatment-history/dev-server.mjs`, then open
`http://localhost:5199/__test-login` (add `?as=password` for a shared-password session).

## Validation on a Supabase test project

Use a separate project with synthetic data only. The scripts refuse the production
ref and the shared project listed in `testEnv.mjs`.

1. Build the schema, in this order: `schema.sql`, `patient-profiles.sql`,
   `weekly-schedule.sql`, `pelecard-payments.sql`, `gift-vouchers.sql`,
   `appointment-email-delivery.sql`, `multi-tenant.sql`,
   `customer-self-service.sql`, `security-lockdown-anon.sql`,
   `treatment-sessions.sql` (all in `supabase/`). This order is only exercised on
   PGlite, without `gift-vouchers.sql`; the repo has no single migration history.
2. Copy `scripts/treatment-history/env.treatment-test.example` to
   `.env.treatment-test` and fill it in.
3. Run the checks:
   `node --env-file=.env.treatment-test scripts/treatment-history/validate-supabase.mjs`
4. Real Google sign-in:
   `node --env-file=.env.treatment-test scripts/treatment-history/test-env-server.mjs`,
   then sign in at `http://localhost:5199/admin` with (a) the allowlisted account,
   (b) an admin account that is not allowlisted, (c) the shared password.

**Known blocker:** `trg_prevent_appointments_conflict` from `multi-tenant.sql`
fails on appointment inserts on PGlite (`record "existing" is not assigned yet`),
which blocks every check that needs an appointment. Report it if it also happens
on the test project; compare with the trigger production actually runs.

## Production rollout

Do these in order. Nothing here has been run against production.

1. **Confirm which Supabase project production uses.** In Vercel, project
   `mayaclinic`, Settings → Environment Variables (Production), check the *host*
   of `SUPABASE_URL` (the server prefers it) and `VITE_SUPABASE_URL`. Both should
   be the same project. The README and the public JavaScript of the live site
   point to ref `famjpsewerxnmihwgpgv`; the server-side variable still needs this
   check. Do not copy keys anywhere.
2. **Check the server key exists.** `SUPABASE_SERVICE_ROLE_KEY` must be set for
   Production. The new tables are not readable with the anon key.
3. **Back up** the database (Supabase → Database → Backups).
4. **Run** `supabase/treatment-sessions.sql` in that project's SQL editor. It only
   adds two tables, their indexes and triggers; it is safe to run twice.
5. **Verify** (expect two rows with `true`, then zero policies):
   ```sql
   select relname, relrowsecurity from pg_class
    where relname in ('treatment_sessions', 'treatment_session_audit');
   select * from pg_policies
    where tablename in ('treatment_sessions', 'treatment_session_audit');
   ```
6. **Set environment variables** in Vercel (Production):
   - `TREATMENT_NOTES_EMAILS` = Maya's personal `@gmail.com` address only.
     Empty or unset means nobody has access.
   - Make sure the same address is in `ADMIN_EMAILS`, otherwise she cannot sign in.
     If `ADMIN_EMAILS` is unset, the built-in default list applies; setting it
     replaces that list, so include every current admin.
   - Recommended: set `ADMIN_SESSION_SECRET` to a long random value if it is not
     set (this signs every admin out once).
7. **Merge and deploy**, then sign in with that Google account and open a patient.

If the code is deployed before step 4, the authorized user sees "the table is not
set up yet"; the rest of the admin keeps working.

## Rollback

Revert the deployment, or clear `TREATMENT_NOTES_EMAILS` to close access at once.
Leave the tables in place: they hold health records and the audit trail.

## Behaviour to know

- Numbers are computed on read (date, then appointment time, then finalization
  time), so documenting an older appointment renumbers later ones.
- The appointment snapshot is taken when a draft is created and refreshed once, at
  finalization. After that it is fixed.
- A repeated hour (autumn) counts from its second occurrence; a skipped time
  (spring) counts from one hour later on the clock.
- The database blocks deleting records, editing the audit table through the API,
  and changing a finalized record's date or snapshot.
- The audit table has no screen yet; read it in the Supabase SQL editor.
- Retention and deletion of health data on a patient's request still need a
  privacy-law decision before real use.

## Known limits

- Records are tied to the `phone|email` key at creation. If an appointment's phone
  or email is edited later, its record stays under the old key.
- A patient whose appointments were all deleted is not listed in the admin; the
  history is reachable only by the profile URL.
