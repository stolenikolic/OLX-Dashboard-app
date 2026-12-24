import assert from "node:assert/strict";
import test from "node:test";

import catalog from "../../lib/listings/olx-attribute-catalog.json";
import { getOlxAttributeProfile } from "../../lib/listings/attribute-catalog";
import { listRuleKeys } from "../../lib/listings/attribute-rules";
import { buildAttributes } from "../../lib/listings/map-attributes";
import { assessReadiness } from "../../lib/listings/readiness";
import { resolveAttributes, safeAttributes } from "../../lib/listings/resolve-attributes";

function values(
  olxId: number,
  title: string,
  specs: Record<string, unknown> = {},
  slug = "",
) {
  const attrs = resolveAttributes(olxId, { slug, title, specs }) ?? [];
  return Object.fromEntries(attrs.map((a) => [a.id, a.value]));
}

const profileIds = Object.keys(catalog.profiles).map(Number);

test("artikal bez ijednog podatka dobija sve obavezne atribute u svakoj kategoriji", () => {
  for (const id of profileIds) {
    const product = { slug: "", title: "", specs: {} };
    for (const attrs of [resolveAttributes(id, product) ?? [], safeAttributes(id, product)]) {
      for (const attr of getOlxAttributeProfile(id) ?? []) {
        const hit = attrs.find((a) => a.id === attr.id);
        if (attr.required) assert.ok(hit?.value, `#${id}/${attr.id} ${attr.name}`);
        if (hit && attr.options?.length) {
          assert.ok(attr.options.includes(hit.value), `#${id}/${attr.id}: ${hit.value}`);
        }
      }
    }
  }
});

test("svako pravilo pripada atributu iz kataloga", () => {
  for (const key of listRuleKeys()) {
    const [cat, attr] = key.split("/").map(Number);
    assert.ok(getOlxAttributeProfile(cat!)?.some((a) => a.id === attr), key);
  }
});

test("telefon 3/32 GB ne dobija 8/128 ni Android bez podatka", () => {
  const v = values(31, "Telefon X", { ram_capacity_gb: "3", internal_storage_gb: "32" });
  assert.match(v[2302]!, /^3\s?GB$/);
  assert.match(v[2270]!, /^32\s?GB$/);
  const empty = values(31, "Telefon X");
  assert.equal(empty[2302], "Ostalo");
  assert.equal(empty[2270], "Ostalo");
  assert.equal(empty[2079], "Ostalo");
});

test("powerbank šalje stvarni kapacitet, pa naslov, pa rezervu", () => {
  assert.equal(values(2154, "Powerbank", { battery_capacity_mah: "20000" })[5259], "20000");
  assert.equal(values(2154, "XIAOMI Power Bank 5000mAh")[5259], "5000");
  assert.equal(values(2154, "Powerbank")[5259], "10000");
});

test("dron koristi najbližu klasu dometa i leta", () => {
  const v = values(2115, "Dron", { drone_range_m: "6000", flight_time_min: "46" });
  assert.match(v[7304]!, /5000/);
  assert.match(v[7305]!, /35/);
  assert.match(v[7304]!, /^Vi/);
});

test("monitor: 100 Hz nije 120, a 15,3 inča laptopa je filter 15.4", () => {
  const hz = getOlxAttributeProfile(163)!.find((a) => /Hz|osvje/i.test(a.name));
  assert.ok(hz);
  const v = values(163, "Monitor", { refresh_rate: "100 Hz" })[hz.id];
  assert.notEqual(v, hz.options?.find((o) => o.startsWith("120")));
  assert.equal(values(39, "Laptop", { screen_diagonal: "15.3" })[265], "15.4");
});

test("laptop bez sistema: FreeDOS ide kao Nema, Apple procesor nije Intel", () => {
  assert.equal(values(39, "Laptop", { operating_system: "FreeDOS" })[261], "Nema");
  assert.equal(values(39, "Apple MacBook Air M3", { cpufamily: "Apple M3" })[262], "Ostalo");
});

test("broj modela procesora nije takt", () => {
  assert.equal(values(38, "HP Pro Tower i7-14700 16GB/512GB")[1156], "2.5");
});

test("printer i skener dijele odredište, ali ne i tip", () => {
  assert.equal(values(166, "HP LaserJet", {}, "stampaci")[7522], "Printer");
  assert.equal(values(166, "EPSON V39", {}, "skeneri")[7522], "Skener");
});

test("odredište bez profila koristi samo ručna mapiranja i ne baca grešku", () => {
  assert.equal(resolveAttributes(999999, { slug: "", title: "", specs: {} }), null);
  const row = { olx_attribute_id: 1, required: true, fallback_value: null, attribute_value_mappings: [] };
  const input = { slug: "", title: "", specs: { a: "x" }, olxCategoryId: 999999 };
  assert.deepEqual(
    buildAttributes(input, [{ ...row, spec_key: "a" }, { ...row, spec_key: "b" }]).map((a) => a.value),
    ["x"],
  );
});

test("status zaustavlja samo slika, ponuda ili isključena kategorija", () => {
  const base = {
    slug: "mobilni-telefoni", title: "Telefon", specs: {}, baseOlxCategoryId: 31,
    mappings: [], hasImage: true, hasOffer: true,
  };
  assert.equal(assessReadiness(base).status, "READY_APPROX");
  assert.deepEqual(assessReadiness({ ...base, hasImage: false }).reasons, ["nema slike"]);
  assert.equal(assessReadiness({ ...base, hasOffer: false }).status, "CANNOT_POST");
  assert.equal(assessReadiness({ ...base, slug: "serveri" }).status, "EXCLUDED");
});
