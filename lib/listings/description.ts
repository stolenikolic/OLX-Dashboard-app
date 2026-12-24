import { escapeHtml, renderSpecsBlock } from "@/lib/listings/description-shape";

const BREAK = "<br><br>\n";

/**
 * Naziv, specifikacije i prodajni tekst profila. Šablon može sam odrediti
 * mjesto oznakama {{title}} i {{specs}}; bez njih blok ide na početak.
 */
export function renderDescription(
  template: string | null | undefined,
  title: string,
  specs: Record<string, unknown>,
  profileId: string,
): string {
  const values: Record<string, string> = {
    title: escapeHtml(title.trim()),
    specs: renderSpecsBlock(specs, profileId),
  };
  const tpl = template?.trim() ?? "";
  const missing = ["title", "specs"].filter((k) => !tpl.includes(`{{${k}}}`));
  // Zamjena funkcijom: "$" u nazivu se inače tumači kao naredba.
  const body = tpl.replace(/\{\{(title|specs)\}\}/g, (_, key: string) => values[key]!);
  return [...missing.map((k) => values[k]!), body]
    .filter((part) => part.trim() !== "")
    .join(BREAK)
    .trim();
}
