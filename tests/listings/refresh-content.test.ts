import assert from "node:assert/strict";
import test from "node:test";

import { renderDescription } from "@/lib/listings/description";
import {
  canReplaceDescription,
  mergeAttributes,
  readDescription,
} from "@/lib/listings/refresh-content";

const template = "<p>Garancija 24 mjeseca.</p><p>Dostava &amp; preuzimanje</p>";
const next = renderDescription(template, "Kabal X", { length: "2000 mm" }, "p1");

test("prazan, stari šablonski i već novi opis se smiju zamijeniti", () => {
  assert.equal(canReplaceDescription("", template, next), true);
  assert.equal(canReplaceDescription(template, template, next), true);
  assert.equal(
    canReplaceDescription("Garancija 24 mjeseca.\nDostava & preuzimanje", template, next),
    true,
  );
  assert.equal(canReplaceDescription(next, template, next), true);
});

test("ručno mijenjan opis ostaje", () => {
  assert.equal(canReplaceDescription(`${template}<p>Akcija do petka</p>`, template, next), false);
  assert.equal(canReplaceDescription("Moj tekst", template, next), false);
  assert.equal(canReplaceDescription("Moj tekst", null, next), false);
});

test("opis se čita iz additional, a nepročitan opis nije prazan", () => {
  const base = { id: 1, title: "x", price: 1, status: "active" };
  assert.equal(readDescription({ ...base, additional: { description: "Moj" } }), "Moj");
  assert.equal(readDescription({ ...base, additional: { description: null } }), "");
  assert.equal(readDescription(base), null);
});

test("na ručnom oglasu rezerva ne briše postojeću vrijednost", () => {
  const current = [
    { id: 1, value: "Samsung" },
    { id: 2, value: "128 GB" },
    { id: 3, value: "Da" },
  ];
  const resolved = [
    { id: 1, value: "Ostalo", quality: "fallback" as const },
    { id: 2, value: "512 GB", quality: "exact" as const },
  ];
  assert.deepEqual(mergeAttributes(current, resolved, true), [
    { id: 1, value: "Samsung" },
    { id: 2, value: "512 GB" },
    { id: 3, value: "Da" },
  ]);
  assert.deepEqual(mergeAttributes(current, resolved, false), [
    { id: 1, value: "Ostalo" },
    { id: 2, value: "512 GB" },
  ]);
});

test("raniji sistemski opis se prepoznaje i kad su se specifikacije promijenile", () => {
  const old = (lines: string) => `${lines}<br><br>\n${template}`;
  const can = (text: string) => canReplaceDescription(text, template, next, ["Kabal X 2\""]);
  assert.equal(can(old('Kabal X 2"')), true);
  assert.equal(can(old('Kabal X 2"<br><br>\nRAM - 8 GB<br>\nBoja - Crna')), true);
  assert.equal(can(old("• RAM: 8 GB")), true);
  assert.equal(can(old('Kabal X 2"<br>\nZovite prije kupovine')), false);
  assert.equal(can('Kabal X 2"<br>\nRAM - 8 GB'), false);
});
