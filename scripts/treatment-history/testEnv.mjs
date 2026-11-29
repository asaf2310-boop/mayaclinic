// Loads a NON-PRODUCTION Supabase test environment and refuses anything else.
// Values come from .env.treatment-test (git-ignored); nothing here prints them.

// Projects that hold real data: production, and a project shared with live apps.
const FORBIDDEN_REFS = ["famjpsewerxnmihwgpgv", "furrjspvtmyvjikynkfj"];

export function loadTestEnvironment() {
  const need = (name) => {
    const value = String(process.env[name] || "").trim();
    if (!value) throw new Error(`Missing ${name} (see env.treatment-test.example)`);
    return value;
  };
  const url = new URL(need("TEST_SUPABASE_URL"));
  const ref = need("TEST_SUPABASE_REF");
  if (FORBIDDEN_REFS.some((bad) => ref === bad || url.hostname.includes(bad))) {
    throw new Error("Refusing to run against a project that holds real data");
  }
  if (url.protocol !== "https:" || url.hostname !== `${ref}.supabase.co`) {
    throw new Error("TEST_SUPABASE_URL must be https://<TEST_SUPABASE_REF>.supabase.co");
  }
  const env = {
    url: url.origin,
    anonKey: need("TEST_SUPABASE_ANON_KEY"),
    serviceKey: need("TEST_SUPABASE_SERVICE_ROLE_KEY"),
  };
  isolateProcessEnv(env);
  return env;
}

/** Points the app at the test database and removes every integration credential. */
export function isolateProcessEnv({ url, anonKey, serviceKey }) {
  const integration =
    /^(GMAIL|SMTP|IMAP|SMS|PELECARD|INVOICE4U|GOOGLE_CALENDAR|GOOGLE_SERVICE|CRON|MERIDIAN|PAYBOX)/;
  for (const name of Object.keys(process.env)) {
    if (integration.test(name)) delete process.env[name];
  }
  Object.assign(process.env, {
    SUPABASE_URL: url,
    SUPABASE_SERVICE_ROLE_KEY: serviceKey,
    VITE_SUPABASE_URL: url,
    VITE_SUPABASE_ANON_KEY: anonKey,
    VITE_CLINIC_TENANT_ID: "maya",
  });
}

/** Lets fetch reach only the test database (and any extra allowed prefixes). */
export function guardNetwork(origin, { transport = globalThis.fetch, allow = [] } = {}) {
  const calls = [];
  globalThis.fetch = (input, options = {}) => {
    const target = String(input);
    const allowed =
      target.startsWith(`${origin}/`) || allow.some((prefix) => target.startsWith(prefix));
    calls.push({ method: (options.method || "GET").toUpperCase(), url: target, allowed });
    return allowed
      ? transport(input, options)
      : Promise.reject(new Error("outside calls are disabled in this test run"));
  };
  return calls;
}
