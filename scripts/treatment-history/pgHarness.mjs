// Test-only: an in-memory Postgres (PGlite) plus a minimal PostgREST stand-in, so
// the real server code and the real SQL run against synthetic data. Never connects
// anywhere. PGLITE_MODULE may point at a PGlite entry file outside node_modules.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const FAKE_SUPABASE_URL = "http://supabase.test";

export const literal = (value) => `'${String(value).replace(/'/g, "''")}'`;

export async function startPostgres() {
  const external = process.env.PGLITE_MODULE;
  const { PGlite } = await import(external ? pathToFileURL(external).href : "@electric-sql/pglite");
  const db = new PGlite();

  /** First column of the last statement's rows, one per line (like psql -At). */
  const sql = async (text, { role } = {}) => {
    // One exec call is atomic here, and a failure also rolls the role change back.
    const results = await db.exec(role ? `set role ${role};\n${text}\nreset role;` : text);
    const last = results[results.length - (role ? 2 : 1)];
    return (last?.rows || [])
      .map((row) => Object.values(row)[0])
      .map((value) => (value && typeof value === "object" ? JSON.stringify(value) : String(value)))
      .join("\n");
  };

  const stop = () => db.close();

  // Supabase-like roles and default grants, then the repo's own SQL files.
  await sql(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  `);
  for (const file of [
    "schema.sql",
    "patient-profiles.sql",
    "weekly-schedule.sql",
    "pelecard-payments.sql",
    "appointment-email-delivery.sql",
    "multi-tenant.sql",
    "customer-self-service.sql",
    "security-lockdown-anon.sql",
    "treatment-sessions.sql",
    "treatment-sessions.sql", // must be safe to run twice
  ]) {
    try {
      // gen_random_uuid() is built in, so the pgcrypto extension is not needed here.
      const text = readFileSync(join(root, "supabase", file), "utf8");
      await sql(text.replace(/^create extension[^;]*;/gim, ""));
    } catch (error) {
      await stop();
      throw new Error(`${file}: ${error.message}`);
    }
  }

  // multi-tenant.sql's slot-conflict trigger declares a record named like its table
  // alias and fails on every insert. It is unrelated to treatment documentation.
  // KEEP_SLOT_TRIGGER=1 leaves it active, to show what it blocks.
  if (!process.env.KEEP_SLOT_TRIGGER) {
    await sql("drop trigger if exists trg_prevent_appointments_conflict on appointments;");
  }

  return { sql, stop };
}

const IDENT = /^[a-z_][a-z0-9_]*$/;
const ident = (name) => {
  if (!IDENT.test(name)) throw new Error(`fake PostgREST: unsupported identifier ${name}`);
  return `"${name}"`;
};

function condition(column, raw) {
  let expression = raw;
  let negate = "";
  if (expression.startsWith("not.")) {
    negate = "not ";
    expression = expression.slice(4);
  }
  const dot = expression.indexOf(".");
  const op = expression.slice(0, dot);
  const value = expression.slice(dot + 1);
  const operators = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" };
  if (operators[op]) return `${negate}(${ident(column)} ${operators[op]} ${literal(value)})`;
  if (op === "is" && value === "null") return `${negate}(${ident(column)} is null)`;
  if (op === "in") {
    const list = value.slice(1, -1).split(",").filter(Boolean).map(literal);
    return `${negate}(${list.length ? `${ident(column)} in (${list.join(",")})` : "false"})`;
  }
  throw new Error(`fake PostgREST: unsupported filter ${column}=${raw}`);
}

export function createFakePostgrest(sql, { anonKey } = {}) {
  return async function respond(url, options = {}) {
    const parsed = new URL(url);
    const table = ident(parsed.pathname.replace("/rest/v1/", ""));
    const method = (options.method || "GET").toUpperCase();
    const where = [];
    let select = "*";
    let order = "";
    let page = "";
    for (const [key, value] of parsed.searchParams) {
      if (key === "select") select = value === "*" ? "*" : value.split(",").map(ident).join(",");
      else if (key === "order") {
        order = ` order by ${value
          .split(",")
          .map((part) => {
            const [column, direction] = part.split(".");
            return `${ident(column)} ${direction === "desc" ? "desc" : "asc"}`;
          })
          .join(",")}`;
      } else if (key === "limit" || key === "offset") page += ` ${key} ${Number(value)}`;
      else where.push(condition(key, value));
    }
    const filter = where.length ? ` where ${where.join(" and ")}` : "";

    let statement;
    if (method === "GET") {
      statement = `select coalesce(json_agg(q), '[]') from (select ${select} from ${table}${filter}${order}${page}) q;`;
    } else {
      let write;
      if (method === "DELETE") {
        write = `delete from ${table}${filter} returning *`;
      } else {
        const body = JSON.parse(options.body);
        const columns = Object.keys(body).map(ident);
        const record = `jsonb_populate_record(null::${table}, ${literal(JSON.stringify(body))}::jsonb)`;
        write =
          method === "POST"
            ? `insert into ${table} (${columns.join(",")}) select ${columns.join(",")} from ${record} returning *`
            : `update ${table} set ${columns.map((c) => `${c} = r.${c}`).join(",")} from ${record} r${
                filter ? filter.replace(/"([a-z0-9_]+)"/g, `${table}."$1"`) : ""
              } returning ${table}.*`;
      }
      statement = `with q as (${write}) select coalesce(json_agg(q), '[]') from q;`;
    }

    try {
      const anon = anonKey && options.headers?.apikey === anonKey;
      const out = await sql(statement, { role: anon ? "anon" : "service_role" });
      return new Response(out || "[]", { status: 200 });
    } catch (error) {
      const code = error.code || "XX000";
      return new Response(JSON.stringify({ code, message: error.message }), { status: 400 });
    }
  };
}
