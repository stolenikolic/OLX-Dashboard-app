import assert from "node:assert/strict";
import test from "node:test";

import { renderDescription } from "../../lib/listings/description";
import {
  formatSpecValue,
  isSpecLine,
  renderSpecsBlock,
  specLines,
} from "../../lib/listings/description-shape";
import { SPEC_GROUPS, SPEC_LABELS } from "../../lib/listings/spec-labels";
import { STYLED_LABELS, specHeading } from "../../lib/listings/spec-style";

const PROFILE = "p";

test("specifikacije su na vrhu, a generički tekst ispod", () => {
  const html = renderDescription("Prodajni tekst", "Laptop X", { ram_capacity_gb: "16 GB" }, PROFILE);
  assert.match(html, /^📋 <b>DETALJNE SPECIFIKACIJE<\/b><br><br>\n⚡ <b>RAM:?<\/b>.*16 GB<br><br>\nProdajni tekst$/);
  assert.ok(!html.includes("Laptop X"));
});

test("bez specifikacija na vrhu stoji naziv", () => {
  assert.equal(
    renderDescription("Prodajni tekst", "Laptop X", {}, PROFILE),
    "Laptop X<br><br>\nProdajni tekst",
  );
});

test("šablon s oznakama određuje mjesto i nema dvostrukog bloka", () => {
  const html = renderDescription("A {{title}} B {{specs}} C", "N", { color: "Crna" }, PROFILE);
  assert.match(html, /^A N B [^]*Crna C$/);
  assert.equal(html.match(/Crna/g)?.length, 1);
});

test("znak $ i HTML iz feeda ostaju doslovan tekst", () => {
  const html = renderDescription("{{title}} {{specs}}", "Cijena $& $1 <b>", { material: "<script>" }, PROFILE);
  assert.ok(html.includes("Cijena $&amp; $1 &lt;b&gt;"));
  assert.ok(!html.includes("<script>"));
});

test("nepoznato, nula, objekti i interni ključevi ne ulaze u opis", () => {
  for (const v of [null, "", "-", "Ne", "Ostalo", "0", "0 kom", "0 Mbps", "Nem támogat", { a: 1 }]) {
    assert.equal(formatSpecValue(v), null, JSON.stringify(v));
  }
  assert.deepEqual(specLines({ __derived_x: "1", nepoznat_kljuc: "abc", hdmi: "0 kom" }), []);
});

test("vrijednosti su čitljive", () => {
  assert.equal(formatSpecValue("4 pcs"), "4");
  assert.equal(formatSpecValue("15.3 inch"), '15.3"');
  assert.equal(formatSpecValue("2000 mm"), "2 m");
  assert.equal(formatSpecValue("750watt"), "750 W");
  assert.equal(formatSpecValue(["HDMI", "USB"]), "HDMI, USB");
});

test("Da/Ne podaci idu u jedan red, samo potvrđeni", () => {
  assert.deepEqual(specLines({ bluetooth: "Da", nfc: "Ne", socket_am5: "Yes", socket_am4: "No" }), [
    ["Podržani socketi", "AM5"],
    ["Mogućnosti", "Bluetooth"],
  ]);
});

test("ključ se u spisku pojavljuje samo jednom", () => {
  const keys = SPEC_LABELS.map(([key]) => key);
  assert.equal(new Set(keys).size, keys.length);
});

test("naslov zavisi od kategorije, a mješovita ima opšti", () => {
  assert.equal(specHeading("laptopi"), "Detaljne specifikacije laptopa");
  assert.equal(specHeading("dodaci"), "Detaljne specifikacije");
});

test("ikonice su vezane samo za postojeće nazive", () => {
  const labels = new Set([
    ...SPEC_LABELS.map(([, label]) => label),
    ...SPEC_GROUPS.map(([label]) => label),
    "Mogućnosti",
  ]);
  assert.deepEqual(STYLED_LABELS.filter((label) => !labels.has(label)), []);
  assert.equal(new Set(STYLED_LABELS).size, STYLED_LABELS.length);
});

test("svaki red bloka se poslije prepoznaje kao sistemski", () => {
  const html = renderSpecsBlock(
    { device_processor: "Intel Core i5-1334U", cpufamily: "Intel Core i5", ssd_capacity_gb: "1000 GB", bluetooth: "Da" },
    PROFILE,
    "laptopi",
  );
  const lines = html.split(/<br>\n?/).filter(Boolean).map((l) => l.replace(/<[^>]*>/g, ""));
  assert.equal(lines.length, 4);
  assert.ok(lines.every(isSpecLine), lines.join("|"));
  assert.ok(html.includes("1 TB") && !html.includes("Familija"));
  assert.equal(isSpecLine("Zovite prije kupovine"), false);
});
