require("dotenv").config({ quiet: true });
const fs = require("fs");
const path = require("path");
const pool = require("../src/db");
async function main() {
  if (!process.env.DB_URL) throw new Error("DB_URL is required.");
  await pool.query(
    fs.readFileSync(
      path.join(__dirname, "../migrations/015_outbound_ai_calls.sql"),
      "utf8",
    ),
  );
  console.log("Outbound AI calls schema is ready.");
}
main()
  .catch((error) => {
    console.error("Outbound AI calls migration failed:", error.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
