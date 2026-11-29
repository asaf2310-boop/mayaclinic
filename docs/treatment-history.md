# Treatment history: tests, migration and operation

The patient profile (`/admin/patient/:patientKey`) shows a four-column treatment
history built from documentation records the clinic owner finalizes. Appointment
status alone never creates a row.

## Access

Treatment notes need two things: a normal admin session (shared password or Google,
unchanged) **and** an unlock with a dedicated password,
`TREATMENT_ACCESS_PASSWORD`, that only Maya knows. The shared admin password never
opens them, because every admin has it.

- The patient page shows a password field in place of the history. A correct entry
  sets an `HttpOnly`, `SameSite=Strict` cookie, tied to that admin login.
- The unlock ends after 30 minutes without use, on "נעילת התיעוד", on logout or a
  new admin login, and when the password changes.
- Access is disabled when the password is unset, shorter than 12 characters, or
  equal to `ADMIN_ACCESS_PASSWORD` / `ADMIN_ACCESS_PASSWORD_2`.
- Every `treatment-*` action is checked on the server: 401 without an admin session,
  403 without the unlock or from another host. Eight wrong passwords from one
  address block further attempts for 15 minutes.
- Writes are recorded as `maya-treatment-password`, followed by the Google address
  when the admin session was a Google one. This identifies the credential, not the
  person: anyone who learns the password is recorded the same way.

## Where things are

| Part | File |
|---|---|
| Migration | `supabase/treatment-sessions.sql` |
| API (`/api/admin?action=treatment-history \| treatment-save \| treatment-void \| treatment-unlock \| treatment-lock`) | `server/treatmentHttp.js`, `server/treatmentSessions.js` |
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
`http://localhost:5199/__test-login` and unlock with the synthetic
`TREATMENT_ACCESS_PASSWORD` defined in that script.

## Optional: run the checks against a Supabase test project

Not part of this release's testing, and never run so far. If a separate project
with synthetic data becomes available:

1. Build the schema, in this order: `schema.sql`, `patient-profiles.sql`,
   `weekly-schedule.sql`, `pelecard-payments.sql`, `gift-vouchers.sql`,
   `appointment-email-delivery.sql`, `multi-tenant.sql`,
   `customer-self-service.sql`, `security-lockdown-anon.sql`,
   `treatment-sessions.sql` (all in `supabase/`). This order is only exercised on
   PGlite, without `gift-vouchers.sql`; the repo has no single migration history.
2. Copy `scripts/treatment-history/env.treatment-test.example` to
   `.env.treatment-test` and fill it in.
3. Run
   `node --env-file=.env.treatment-test scripts/treatment-history/validate-supabase.mjs`.
   The script refuses the production ref and the shared project in `testEnv.mjs`.

## Slot-conflict trigger (unverified)

`trg_prevent_appointments_conflict`, as written in `multi-tenant.sql`, fails on
appointment inserts on PGlite (`record "existing" is not assigned yet`). The tests
drop it (`KEEP_SLOT_TRIGGER=1` keeps it). The trigger production actually runs has
not been inspected. To read it, run this in the production SQL editor (read-only):

```sql
select pg_get_functiondef(p.oid)
  from pg_trigger t join pg_proc p on p.oid = t.tgfoid
 where t.tgrelid = 'public.appointments'::regclass and not t.tgisinternal;
```

This feature never writes to `appointments`, so the trigger does not run on
treatment saves.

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
   - `TREATMENT_ACCESS_PASSWORD`: a new random password of at least 12 characters,
     different from the admin passwords. Give it to Maya only, not through a channel
     other admins read. Empty or unset means nobody has access.
   - `ADMIN_SESSION_SECRET` (recommended): signs the cookies. Without it the unlock
     cookie falls back to the service role key; setting it signs every admin out once.
7. **Merge and deploy**, then log in to the admin as usual, open a patient and
   unlock the history.

If the code is deployed before step 4, the authorized user sees "the table is not
set up yet"; the rest of the admin keeps working.

## Rollback

Revert the deployment. To only close access, remove `TREATMENT_ACCESS_PASSWORD` and
redeploy. To end all unlocks after a suspected leak, change it and redeploy.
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
- The wrong-password limit is held in memory per server instance, so it slows
  guessing but is not a hard global limit. Use a long random password.
- On a shared computer, lock the history when done; otherwise it stays open for up
  to 30 minutes after the last use by that admin login.
