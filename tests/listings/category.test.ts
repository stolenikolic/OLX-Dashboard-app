import assert from "node:assert/strict";
import test from "node:test";

import { matchableOlxCategoryIds } from "../../lib/listings/import-from-olx";
import { buildTitleIndex, findProductForOlxListing } from "../../lib/listings/match-title";
import {
  PRODUCT_CATEGORY_SELECT,
  resolveOlxCategory,
  resolveProductCategory,
} from "../../lib/listings/resolve-category";
import { findCompetitorMin, type CompetitorIndex } from "../../lib/pricing/competitor/match";

const resolve = (
  slug: string,
  title: string,
  specs: Record<string, unknown> = {},
  base: number | null = null,
) => resolveOlxCategory({ slug, title, specs, baseOlxCategoryId: base });

test("jedno odredište: baza ima prednost, bez nje prijedlog koji nije uključen", () => {
  assert.deepEqual(resolve("misevi", "Miš", {}, 162), {
    olxCategoryId: 162, mapped: true, excluded: false, approximate: false,
  });
  const proposal = resolve("toneri-i-tinte", "Toner");
  assert.equal(proposal.olxCategoryId, 924);
  assert.equal(proposal.mapped, false);
});

test("serveri ostaju isključeni", () => {
  assert.equal(resolve("serveri", "Server", {}, 75).excluded, true);
});

test("široke grupe se razvrstavaju, a nejasno ide na rezervno odredište", () => {
  const cases: Array<[string, string, Record<string, unknown>, number]> = [
    ["foto-i-video-pribor", "HOYA UV 58mm", { photo_accessory_type: "Filter" }, 1070],
    ["mrezni-kablovi-i-konektori", "Patch 2m", { network_component_type: "Kabel", length: "2000" }, 196],
    ["mrezni-kablovi-i-konektori", "LANBERG UTP CAT7 Patch Cable Grey 20m", {}, 196],
    ["mrezni-kablovi-i-konektori", "RJ45", { network_component_type: "Konektor" }, 198],
    ["usb-adapteri", "ASUS USB-C2500 UTP Converter 2.5Gbps", {}, 193],
    ["usb-hubovi-i-docking-stanice", "USB 3.0 Hub 7-Port", {}, 1516],
    ["pribor-za-laptop", "ThinkPad USB4 Dock", {}, 2595],
    ["pribor-za-laptop", "Docking Station Cable Lock", {}, 894],
    ["mini-racunari", "RASPBERRY PI 5 - 4GB", {}, 894],
    ["barebone-sistemi", "ASUS MiniPC PB63 i7-14700", {}, 894],
  ];
  for (const [slug, title, specs, expected] of cases) {
    assert.equal(resolve(slug, title, specs).olxCategoryId, expected, `${slug}: ${title}`);
  }
  const unclear = resolve("dodaci", "Nešto");
  assert.equal(unclear.olxCategoryId, 250);
  assert.equal(unclear.approximate, true);
});

test("red s cijelim specs i red s izdvojenim ključevima daju isto odredište", () => {
  const categories = { internal_slug: "foto-i-video-pribor", olx_category_id: 1077 };
  const full = { title: "X 58mm", specs: { photo_accessory_type: "Filter" }, categories };
  const slim = { title: "X 58mm", photo_accessory_type: "Filter", categories };
  assert.equal(resolveProductCategory(full).olxCategoryId, 1070);
  assert.deepEqual(resolveProductCategory(slim), resolveProductCategory(full));
  assert.match(PRODUCT_CATEGORY_SELECT, /photo_accessory_type:specs->>photo_accessory_type/);
});

test("stari oglas na rezervnom i novi na riješenom odredištu se oba uparuju", () => {
  const row = {
    title: "ASUS USB Wi-Fi adapter AX1800",
    categories: { internal_slug: "usb-adapteri", olx_category_id: 151 },
  };
  assert.deepEqual(matchableOlxCategoryIds(row), [193, 151]);
  const { index, byCategory } = buildTitleIndex([
    { id: "a", feed_uuid: "a", title: row.title, olxCategoryIds: [193, 151] },
    { id: "b", feed_uuid: "b", title: row.title, olxCategoryIds: [] },
  ]);
  for (const id of [151, 193]) {
    assert.equal(findProductForOlxListing(index, row.title, id, byCategory)?.id, "a");
  }
  assert.deepEqual(
    matchableOlxCategoryIds({ ...row, categories: { internal_slug: "dodaci", olx_category_id: null } }),
    [],
  );
});

test("konkurent se traži samo u riješenoj kategoriji", () => {
  const entry = (categoryId: number, discounted: number) => ({
    title: "RAZER Kraken V3", norm: "razer kraken v3", discounted,
    sellerId: 1, sellerName: null, categoryId,
  });
  const index: CompetitorIndex = new Map([
    [250, [entry(250, 10)]],
    [1499, [entry(1499, 150)]],
  ]);
  assert.equal(findCompetitorMin(index, "RAZER Kraken V3", 1499)?.price, 150);
  assert.equal(findCompetitorMin(index, "RAZER Kraken V3", null), null);
});
