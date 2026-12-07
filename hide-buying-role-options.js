/**
 * Hide selected options on the HubSpot contact property "Buying Role" (hs_buying_role).
 *
 * Usage:
 *   HUBSPOT_TOKEN=pat-xxx node hide-buying-role-options.js          -> dry run (no changes)
 *   HUBSPOT_TOKEN=pat-xxx node hide-buying-role-options.js --apply  -> sends the PATCH
 *
 * Scopes: crm.schemas.contacts.read, crm.schemas.contacts.write
 * Requires Node 18+ (built-in fetch). Run in a sandbox first.
 */

const TOKEN = process.env.HUBSPOT_TOKEN;
const APPLY = process.argv.includes("--apply");

const OBJECT = "contacts";
const PROPERTY = "hs_buying_role";
const URL = `https://api.hubapi.com/crm/v3/properties/${OBJECT}/${PROPERTY}`;

// Internal names of the options to hide (edit this list)
const TO_HIDE = ["BLOCKER", "CHAMPION", "END_USER", "INFLUENCER"];

if (!TOKEN) {
  console.error("Missing HUBSPOT_TOKEN env variable.");
  process.exit(1);
}

const headers = {
  Authorization: `Bearer ${TOKEN}`,
  "Content-Type": "application/json",
};

async function getProperty() {
  const res = await fetch(URL, { headers });
  const body = await res.json();
  if (!res.ok) throw new Error(`GET failed (${res.status}): ${JSON.stringify(body, null, 2)}`);
  return body;
}

function printOptions(title, options) {
  console.log(`\n${title}`);
  console.table(
    options.map((o) => ({ value: o.value, label: o.label, order: o.displayOrder, hidden: o.hidden }))
  );
}

async function main() {
  const prop = await getProperty();

  console.log("modificationMetadata:", JSON.stringify(prop.modificationMetadata, null, 2));
  printOptions("Current options:", prop.options);

  // Check every target exists before touching anything
  const existing = new Set(prop.options.map((o) => o.value));
  const missing = TO_HIDE.filter((v) => !existing.has(v));
  if (missing.length) throw new Error(`Options not found: ${missing.join(", ")}`);

  // PATCH replaces the whole options array, so send ALL options back,
  // changing only the hidden flag on the targets.
  const newOptions = prop.options.map((o) => ({
    label: o.label,
    value: o.value,
    displayOrder: o.displayOrder,
    description: o.description ?? "",
    hidden: TO_HIDE.includes(o.value) ? true : Boolean(o.hidden),
  }));

  printOptions("Options after change (planned):", newOptions);

  if (!APPLY) {
    console.log("\nDry run only. Re-run with --apply to send the PATCH.");
    return;
  }

  const res = await fetch(URL, {
    method: "PATCH",
    headers,
    body: JSON.stringify({ options: newOptions }),
  });
  const body = await res.json();

  if (!res.ok) {
    console.error(`\nPATCH rejected (${res.status}):`);
    console.error(JSON.stringify(body, null, 2));
    process.exit(1);
  }

  // Verify with a fresh GET: HubSpot may return 200 but silently ignore locked options
  const after = await getProperty();
  printOptions("Options after PATCH (from HubSpot):", after.options);

  const notHidden = after.options.filter((o) => TO_HIDE.includes(o.value) && !o.hidden);
  if (notHidden.length) {
    console.warn(
      `\nPATCH returned OK but these are still visible: ${notHidden.map((o) => o.value).join(", ")}`
    );
  } else {
    console.log(`\nAll ${TO_HIDE.length} options are now hidden.`);
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
