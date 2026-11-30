// Runs only against a scratch database whose name ends in _test, in its own
// schema so it never disturbs the other SQL tests.
const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");

const url = process.env.TEST_DB_URL;
const enabled = url && new URL(url).pathname.endsWith("_test");
const suite = enabled ? describe : describe.skip;

suite("Migration 015 (outbound AI calls) against PostgreSQL", () => {
  const schema = "outbound_migration_test";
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
      "015_outbound_ai_calls.sql", // rerunnable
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

  test("015 adds the outbound columns and outcomes", async () => {
    const cols = await columns("receptionist_calls");
    expect(cols).toEqual(
      expect.arrayContaining([
        "direction",
        "brief",
        "caller_notes_snapshot",
        "placed_by",
        "answered_by",
        "owner_notes",
      ]),
    );
    expect(await columns("agent_profiles")).toEqual(
      expect.arrayContaining([
        "shared_instructions",
        "outbound_instructions",
        "outbound_ai_disclosure",
      ]),
    );
    await insertCall({ outcome: "voicemail" });
    await insertCall({ outcome: "not_interested" });
    await insertCall({ outcome: "no_answer" });
    await insertCall({ outcome: "prospect" }); // 013 outcomes survive
    await expect(insertCall({ outcome: "bogus" })).rejects.toThrow(
      /outcome_check/,
    );
    await expect(insertCall({ direction: "sideways" })).rejects.toThrow(
      /direction/,
    );
    expect((await insertCall({})).direction).toBe("inbound");
  });

  test("outbound disclosure defaults to the greeting and is checked", async () => {
    await pool.query(
      `INSERT INTO agent_profiles (id, workspace_id, kind, name, persona_name,
         company_name, greeting, daily_limit)
       VALUES ('00000000-0000-4000-8000-0000000000b1', $1, 'receptionist',
         'n', 'p', 'c', 'hi', 10)`,
      [workspace],
    );
    const { rows } = await pool.query(
      `SELECT shared_instructions, outbound_instructions, outbound_ai_disclosure
       FROM agent_profiles`,
    );
    expect(rows[0]).toEqual({
      shared_instructions: "",
      outbound_instructions: "",
      outbound_ai_disclosure: "in_greeting",
    });
    await expect(
      pool.query("UPDATE agent_profiles SET outbound_ai_disclosure = 'never'"),
    ).rejects.toThrow(/outbound_ai_disclosure/);
  });
});
