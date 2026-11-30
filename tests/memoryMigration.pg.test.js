// Runs only against a scratch database whose name ends in _test, in its own
// schema so it never disturbs the other SQL tests.
const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");

const url = process.env.TEST_DB_URL;
const enabled = url && new URL(url).pathname.endsWith("_test");
const suite = enabled ? describe : describe.skip;

suite("Migration 016 (memory) against PostgreSQL", () => {
  const schema = "memory_migration_test";
  const workspace = "00000000-0000-4000-8000-0000000000a1";
  const sql = (name) =>
    fs.readFileSync(path.join(__dirname, "../migrations", name), "utf8");
  let pool;
  let seq = 0;

  const columns = async (table) =>
    (
      await pool.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = $2`,
        [schema, table],
      )
    ).rows.map((r) => r.column_name);

  const insertCall = async (fields) => {
    seq += 1;
    const row = {
      call_sid: `CA-outbound-test-${seq}`,
      workspace_id: workspace,
      from_number: "+12025550100",
      ...fields,
    };
    const keys = Object.keys(row);
    const { rows } = await pool.query(
      `INSERT INTO receptionist_calls (${keys.join(", ")})
       VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")})
       RETURNING *`,
      keys.map((k) => row[k]),
    );
    return rows[0];
  };

  beforeAll(async () => {
    const admin = new Pool({ connectionString: url });
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.end();
    pool = new Pool({
      connectionString: url,
      options: `-c search_path=${schema}`,
    });
    // 001 and 005 alter tables owned by iwd-backend (call_logs and others), so
    // stub just the tables 013 and 014 reference, as agentProfiles.pg.test does.
    await pool.query(`
      CREATE TABLE workspaces (id uuid PRIMARY KEY, name text);
      CREATE TABLE provider_connections (id uuid PRIMARY KEY, workspace_id uuid);
      CREATE TABLE connection_numbers (
        id uuid PRIMARY KEY, connection_id uuid, phone_number text);
    `);
    for (const file of [
      "007_receptionist_calls.sql",
      "013_agent_profiles.sql",
      "014_users.sql",
      "015_outbound_ai_calls.sql",
      "016_memory.sql",
      "016_memory.sql", // rerunnable
    ]) {
      await pool.query(sql(file));
    }
    await pool.query("INSERT INTO workspaces (id, name) VALUES ($1, 'a')", [
      workspace,
    ]);
  }, 30000);

  afterAll(async () => {
    if (pool) {
      await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await pool.end();
    }
  });

  test("016 adds outreach_context, memory_snapshot and line_number, rerunnable", async () => {
    expect(await columns("receptionist_calls")).toEqual(
      expect.arrayContaining([
        "memory_snapshot",
        "line_number",
        "caller_verified",
      ]),
    );
    expect(await columns("outreach_context")).toEqual(
      expect.arrayContaining([
        "workspace_id",
        "phone",
        "found",
        "ambiguous",
        "payload",
        "stage_fetched_at",
        "full_fetched_at",
      ]),
    );
    await pool.query(
      `INSERT INTO outreach_context (workspace_id, phone, found)
       VALUES ($1, '+12025550100', true)`,
      [workspace],
    );
    const { rows } = await pool.query("SELECT ambiguous FROM outreach_context");
    expect(rows[0].ambiguous).toBe(false);
    await expect(
      pool.query(
        `INSERT INTO outreach_context (workspace_id, phone, found)
         VALUES ($1, '+12025550100', false)`,
        [workspace],
      ),
    ).rejects.toThrow(/duplicate key/);
    const call = await insertCall({ memory_snapshot: "<history>x</history>" });
    expect(call.memory_snapshot).toBe("<history>x</history>");
    expect((await insertCall({})).memory_snapshot).toBeNull();
    const placed = await insertCall({
      direction: "outbound",
      line_number: "+12025550111",
    });
    expect(placed.line_number).toBe("+12025550111");
    expect((await insertCall({})).line_number).toBeNull();
    expect((await insertCall({ caller_verified: true })).caller_verified).toBe(
      true,
    );
    expect((await insertCall({})).caller_verified).toBeNull();
  });
});
