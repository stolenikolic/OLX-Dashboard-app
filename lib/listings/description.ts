import { escapeHtml, renderSpecsBlock } from "@/lib/listings/description-shape";

const BREAK = "<br><br>\n";

/**
 * Specifikacije na vrhu, ispod njih prodajni tekst profila. Naziv ide na vrh
 * samo kad artikal nema nijednu specifikaciju, jer ga oglas ionako ima u naslovu.
 * Šablon može sam odrediti mjesto oznakama {{title}} i {{specs}}.
 */
export function renderDescription(
  template: string | null | undefined,
  title: string,
  specs: Record<string, unknown>,
  profileId: string,
  slug?: string | null,
): string {
  const values: Record<string, string> = {
    title: escapeHtml(title.trim()),
    specs: renderSpecsBlock(specs, profileId, slug),
  };
  const tpl = template?.trim() ?? "";
  const lead = values.specs ? "specs" : "title";
  const missing = tpl.includes(`{{${lead}}}`) ? [] : [lead];
  // Zamjena funkcijom: "$" u nazivu se inače tumači kao naredba.
  const body = tpl.replace(/\{\{(title|specs)\}\}/g, (_, key: string) => values[key]!);
  return [...missing.map((k) => values[k]!), body]
    .filter((part) => part.trim() !== "")
    .join(BREAK)
    .trim();
}
