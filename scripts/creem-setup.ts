// Ensures the demo customer, two credits accounts and the pack product exist in the Creem test store,
// and records their ids in data/creem.json. Safe to run many times. Ids are not secrets.
// Run: npx tsx --env-file=.env.local scripts/creem-setup.ts

import { APP } from "../config/app";
import { CREEM, creemCall, describeCreemError, readState, stateExists, writeState, type CreemReply, type CreemState } from "../lib/creem";

function fail(what: string, r: CreemReply): never {
  const d = describeCreemError(r.body, r.status);
  throw new Error(`${what} failed: ${r.status} ${d.code}: ${d.message}`);
}

async function ensureCustomer(): Promise<string> {
  const find = () => creemCall("GET", `/v1/customers?email=${encodeURIComponent(APP.FLEET_EMAIL)}`);
  const found = await find();
  if (found.ok && typeof found.body?.id === "string") {
    console.log(`customer: found ${found.body.id}`);
    return found.body.id;
  }
  if (found.status !== 404) fail("Customer lookup", found);
  const made = await creemCall("POST", "/v1/customers", { email: APP.FLEET_EMAIL, name: APP.FLEET_NAME, external_id: APP.FLEET_ID });
  if (made.ok && typeof made.body?.id === "string") {
    console.log(`customer: created ${made.body.id}`);
    return made.body.id;
  }
  // Another run may have created it a moment ago.
  const again = await find();
  if (again.ok && typeof again.body?.id === "string") {
    console.log(`customer: found ${again.body.id}`);
    return again.body.id;
  }
  fail("Customer creation", made);
}

async function ensureAccount(customerId: string, name: string): Promise<string> {
  const made = await creemCall("POST", "/v1/customer-credits/accounts", { customer_id: customerId, name, unit_label: CREEM.UNIT_LABEL });
  if (made.ok && typeof made.body?.id === "string") {
    console.log(`account "${name}": created ${made.body.id}`);
    return made.body.id;
  }
  const d = describeCreemError(made.body, made.status);
  if (made.status !== 409 || d.code !== "account_name_conflict") fail(`Account "${name}" creation`, made);
  const list = await creemCall("GET", `/v1/customer-credits/accounts?limit=100&customer_id=${encodeURIComponent(customerId)}`);
  if (!list.ok) fail(`Account "${name}" lookup`, list);
  const hit = (Array.isArray(list.body?.data) ? list.body.data : []).find((a: { name?: string }) => a.name === name);
  if (!hit) throw new Error(`Account "${name}" exists according to Creem but is not in the customer's account list.`);
  console.log(`account "${name}": found ${hit.id}`);
  return hit.id;
}

function productBody() {
  return {
    name: APP.PACK.name,
    description: APP.PACK.description,
    price: APP.PACK.price_cents,
    currency: APP.PACK.currency,
    billing_type: "onetime",
    external_id: CREEM.PACK_EXTERNAL_ID,
    features: [
      {
        type: "customerCredits",
        description: `${APP.PACK.name}`,
        // bucket_name is the name of the customer's credits account the purchase pays into.
        customer_credits: { amount: String(APP.PACK.credits), unit_label: CREEM.UNIT_LABEL, bucket_name: CREEM.ACCOUNT_NAME },
      },
      {
        type: "licenseKey",
        description: "Fleet license key",
        license_key: { activation_limit: APP.PACK.license_activation_limit, expiry: CREEM.LICENSE_EXPIRY },
      },
    ],
  };
}

async function ensureProduct(): Promise<string> {
  const search = await creemCall("GET", `/v1/products/search?external_id=${encodeURIComponent(CREEM.PACK_EXTERNAL_ID)}`);
  if (!search.ok) fail("Product search", search);
  const existing = (Array.isArray(search.body?.items) ? search.body.items : [])[0];
  if (existing && typeof existing.id === "string") {
    const same =
      existing.name === APP.PACK.name &&
      existing.description === APP.PACK.description &&
      existing.price === APP.PACK.price_cents &&
      existing.currency === APP.PACK.currency;
    if (same) {
      console.log(`product: found ${existing.id} (matches config)`);
      return existing.id;
    }
    // Config changed (for example the price). With the same external_id this call updates only the fields sent.
    const upd = await creemCall("POST", "/v1/products", {
      name: APP.PACK.name,
      description: APP.PACK.description,
      price: APP.PACK.price_cents,
      currency: APP.PACK.currency,
      external_id: CREEM.PACK_EXTERNAL_ID,
    });
    if (!upd.ok) fail("Product update", upd);
    console.log(`product: found ${existing.id}, ${upd.body?.write_result?.result ?? "updated"} from config`);
    return existing.id;
  }
  const body = productBody();
  const dry = await creemCall("POST", "/v1/products?dry_run=true", body);
  if (!dry.ok) fail("Product dry run", dry);
  const made = await creemCall("POST", "/v1/products", body);
  if (!made.ok || typeof made.body?.id !== "string") fail("Product creation", made);
  console.log(`product: created ${made.body.id} (${made.body?.write_result?.result ?? "created"})`);
  return made.body.id;
}

async function main() {
  const customerId = await ensureCustomer();
  const accountId = await ensureAccount(customerId, CREEM.ACCOUNT_NAME);
  const raceAccountId = await ensureAccount(CREEM.RACE_CUSTOMER, CREEM.RACE_ACCOUNT_NAME);
  const productId = await ensureProduct();

  const prev: Partial<CreemState> = stateExists() ? readState() : {};
  const sameAccount = prev.account_id === accountId;
  const state: CreemState = {
    mode: "test",
    customer_id: customerId,
    account_id: accountId,
    // keep a switch made after a paid checkout, unless the base account itself changed
    active_account_id: sameAccount && prev.active_account_id ? prev.active_account_id : accountId,
    race_account_id: raceAccountId,
    product_id: productId,
    product_external_id: CREEM.PACK_EXTERNAL_ID,
    license_key: sameAccount ? prev.license_key : undefined,
    license_id: sameAccount ? prev.license_id : undefined,
    checkouts: sameAccount && prev.checkouts ? prev.checkouts : {},
    updated_at: new Date().toISOString(),
  };
  writeState(state);
  console.log("wrote data/creem.json");
  console.log(
    JSON.stringify(
      {
        customer_id: state.customer_id,
        account_id: state.account_id,
        active_account_id: state.active_account_id,
        race_account_id: state.race_account_id,
        product_id: state.product_id,
        product_external_id: state.product_external_id,
        license_key_stored: Boolean(state.license_key),
      },
      null,
      2,
    ),
  );
}

main().catch((e) => {
  console.error(`creem-setup failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
