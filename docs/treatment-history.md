# Treatment history: tests, migration and operation

The patient profile (`/admin/patient/:patientKey`) shows a four-column treatment
history built from documentation records the clinic owner finalizes. Appointment
status alone never creates a row.

## Access

Treatment history uses the existing clinic admin login. Any valid admin session
(the admin password, or an allowed Google account) opens it. There is no second
password.

- Every `treatment-*` action is checked on the server: 401 without a valid admin
  session, 403 from a host that is not this clinic's. Records and appointments are
  then limited to the clinic and the patient in the request.
- **Everyone who has the admin password can read, write and void health notes.**
  To end someone's access, change the admin password; sessions already signed in
  stay valid for up to 12 hours.
- Writes from a password session are recorded as `shared-admin-password`. That
  names the credential, not a person. Google sessions are recorded as
  `google-admin:<address>`.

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
`http://localhost:5199/__test-login`.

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

## Slot-conflict trigger

`trg_prevent_appointments_conflict`, as written in `multi-tenant.sql`, fails on
appointment inserts on PGlite (`record "existing" is not assigned yet`), so the
tests drop it (`KEEP_SLOT_TRIGGER=1` keeps it). Production does not have that
trigger; it runs `trg_prevent_holistic_appointments_conflict`, which the repo SQL
used by the tests does not include. This feature never writes to `appointments`.

## Production rollout

The migration was applied to project `famjpsewerxnmihwgpgv` on 29 Nov 2026, after
checking that day's physical backup. Both tables have RLS on, no policies and no
`anon` / `authenticated` privileges. Leave them in place.

Deploying the code needs no new environment variable. The server reads
`VITE_SUPABASE_URL` (no `SUPABASE_URL` is set) and `SUPABASE_SERVICE_ROLE_KEY`.
If `TREATMENT_ACCESS_PASSWORD` was added in Vercel earlier, nothing reads it and
it can be removed.

For another environment: back up, run `supabase/treatment-sessions.sql` (safe to
run twice), then deploy.

## Rollback

Revert the deployment. Leave the tables in place: they hold health records and the
audit trail.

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
