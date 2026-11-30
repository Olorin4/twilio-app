require("dotenv").config({ quiet: true });
const fs = require("fs");
const path = require("path");
const pool = require("../src/db");
async function main() {
  if (!process.env.DB_URL) throw new Error("DB_URL is required.");
  await pool.query(
    fs.readFileSync(
      path.join(__dirname, "../migrations/016_memory.sql"),
      "utf8",
    ),
  );
  console.log("Memory schema is ready.");
}
main()
  .catch((error) => {
    console.error("Memory migration failed:", error.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
