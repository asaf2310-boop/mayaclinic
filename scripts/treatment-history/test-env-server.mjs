// Local app against a Supabase TEST project, with real Google sign-in.
//   node --env-file=.env.treatment-test scripts/treatment-history/test-env-server.mjs
// Open http://localhost:5199/admin . Server fetches reach only the test database
// and Google sign-in; integration credentials are removed from the environment.
import { guardNetwork, loadTestEnvironment } from "./testEnv.mjs";
import { startLocalApp } from "./localApi.mjs";

const env = loadTestEnvironment();
for (const name of [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "ADMIN_SESSION_SECRET",
  "ADMIN_EMAILS",
  "TREATMENT_NOTES_EMAILS",
]) {
  if (!process.env[name]) throw new Error(`Missing ${name}`);
}
// The app builds the Google redirect address from this.
process.env.PUBLIC_SITE_URL = "http://localhost:5199";
guardNetwork(env.url, {
  allow: [
    "https://oauth2.googleapis.com/token",
    "https://www.googleapis.com/oauth2/v2/userinfo",
    "http://localhost:",
    "http://127.0.0.1:",
  ],
});
const { default: adminHandler } = await import("../../api/admin.js");
await startLocalApp({ adminHandler });
console.log("Test-environment app: http://localhost:5199/admin");
