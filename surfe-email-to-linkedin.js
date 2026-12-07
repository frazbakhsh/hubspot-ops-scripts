// Look up LinkedIn profiles from email addresses using Surfe's API.
// Requires Node 18+ (built-in fetch). No npm installs needed.
//
// Usage:
//   SURFE_API_KEY=... node surfe-email-to-linkedin.js jane@example.com john@example.com
//   (PowerShell: $env:SURFE_API_KEY="..."; node surfe-email-to-linkedin.js jane@example.com)
//
// Output: prints a table and writes linkedin-results.csv
// Cost: 10 Surfe search credits per successful match; refunded on no match.

const fs = require("fs");

const API_KEY = process.env.SURFE_API_KEY;
const BASE = "https://api.surfe.com/v2/people";

if (!API_KEY) {
  console.error("SURFE_API_KEY is not set. Set it in your terminal first.");
  process.exit(1);
}

// Emails to look up, passed on the command line
const emails = process.argv.slice(2);
if (!emails.length) {
  console.error("Pass one or more email addresses, e.g. node surfe-email-to-linkedin.js jane@example.com");
  process.exit(1);
}

const headers = {
  Authorization: `Bearer ${API_KEY}`,
  "Content-Type": "application/json",
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const csv = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;

async function main() {
  // Step 1: start the enrichment
  const start = await fetch(`${BASE}/find-by-email`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      people: emails.map((email) => ({ email, externalID: email })),
    }),
  });
  if (!start.ok) {
    throw new Error(`Start failed: ${start.status} ${await start.text()}`);
  }
  const { enrichmentID } = await start.json();
  console.log(`Started enrichment ${enrichmentID} for ${emails.length} email(s)`);

  // Step 2: poll until complete (max ~4 minutes)
  let result;
  for (let i = 0; i < 120; i++) {
    await sleep(2000);
    const poll = await fetch(`${BASE}/enrich/${enrichmentID}`, { headers });
    if (!poll.ok) {
      throw new Error(`Poll failed: ${poll.status} ${await poll.text()}`);
    }
    result = await poll.json();
    process.stdout.write(`\r${result.percentCompleted ?? 0}% complete`);
    if (result.status === "COMPLETED") break;
  }
  console.log();
  if (result?.status !== "COMPLETED") {
    throw new Error(`Timed out. Check later with enrichment ID ${enrichmentID}`);
  }

  // Step 3: output results
  const rows = (result.people || []).map((p) => ({
    email: p.externalID ?? p.email ?? "",
    name: [p.firstName, p.lastName].filter(Boolean).join(" "),
    jobTitle: p.jobTitle ?? "",
    company: p.companyName ?? "",
    linkedInUrl: p.linkedInUrl ?? "NOT FOUND",
  }));

  console.table(rows);

  const header = ["email", "name", "jobTitle", "company", "linkedInUrl"];
  const lines = [header.join(",")].concat(
    rows.map((r) => header.map((k) => csv(r[k])).join(","))
  );
  fs.writeFileSync("linkedin-results.csv", lines.join("\n"));
  console.log("Saved linkedin-results.csv");
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
