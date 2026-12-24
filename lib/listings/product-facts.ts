import { extractNumber, isTruthyFlag, normalizeOlxColor } from "@/lib/listings/transform-spec";

/** Ulaz za atribute i odabir OLX kategorije. */
export type ProductInput = {
  slug: string;
  title: string;
  specs: Record<string, unknown>;
};

/** Čita podatke iz specs i naslova. Nula i prazno znače nepoznato. */
export class ProductFacts {
  readonly slug: string;
  readonly title: string;
  /** Naslov malim slovima. */
  readonly t: string;
  private readonly specs: Record<string, unknown>;

  constructor(input: ProductInput) {
    this.slug = input.slug;
    this.title = input.title ?? "";
    this.t = this.title.toLowerCase();
    this.specs = input.specs ?? {};
  }

  str(key: string): string | null {
    const v = this.specs[key];
    if (v == null || typeof v === "object") return null;
    const s = String(v).trim();
    return s && s !== "-" ? s : null;
  }

  /** Broj uključujući nulu, npr. broj HDMI priključaka. */
  count(key: string): number | null {
    const s = this.str(key);
    const n = s ? extractNumber(s.replace(",", ".")) : null;
    if (n == null) return null;
    const v = Number(n);
    return Number.isFinite(v) ? v : null;
  }

  num(key: string): number | null {
    const n = this.count(key);
    return n != null && n > 0 ? n : null;
  }

  flag(key: string): boolean | null {
    const s = this.str(key);
    if (!s) return null;
    if (isTruthyFlag(s)) return true;
    return /^(ne|no|false|0)$/i.test(s) ? false : null;
  }

  /** Memorija u GB; "1TB", "0.064 GB", "500GB". */
  gb(key: string): { gb: number } | null {
    const s = this.str(key);
    if (!s) return null;
    const n = Number(extractNumber(s.replace(",", ".")));
    if (!Number.isFinite(n) || n <= 0) return null;
    if (/tb/i.test(s)) return { gb: n * 1000 };
    if (/mb/i.test(s)) return { gb: n / 1000 };
    return { gb: n };
  }

  has(re: RegExp): boolean {
    return re.test(this.t);
  }

  /** Prvi broj iz naslova koji hvata grupa 1. */
  titleNum(re: RegExp): number | null {
    const m = this.t.match(re);
    if (!m) return null;
    const n = Number(m[1].replace(",", "."));
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  titleInches(): number | null {
    const n = this.titleNum(
      /(\d{1,3}(?:[.,]\d{1,2})?)\s?-?(?:"|”|″|''|’’|inch|in\b|col\b|colos)/,
    );
    return n != null && n >= 1 && n <= 120 ? n : null;
  }

  titleWatts(): number | null {
    return this.titleNum(/(?:^|[^\d.,a-z])(\d{1,4}(?:[.,]\d)?)\s?(?:w|watt)\b/);
  }

  titleMillimeters(): number | null {
    return this.titleNum(/(?:^|[^\d.,x-])(\d{1,3}(?:[.,]\d)?)\s?mm\b/);
  }

  private titleMemoryTokens(): number[] {
    return [...this.t.matchAll(/(\d+(?:[.,]\d+)?)\s?(tb|gb|mb)\b/g)].map((m) => {
      const n = Number(m[1].replace(",", "."));
      return m[2] === "tb" ? n * 1000 : m[2] === "mb" ? n / 1000 : n;
    });
  }

  /**
   * "8/256GB", "16GB/1TB", "16GB 512GB SSD". Kad je u naslovu samo jedna
   * veličina, `single` kaže šta je ona za tu vrstu uređaja.
   */
  titleMemory(single: "ram" | "storage"): {
    ram: { gb: number } | null;
    storage: { gb: number } | null;
  } {
    const pair = this.t.match(
      /(\d{1,3})\s?(?:gb)?\s?[/+]\s?(\d{1,4})\s?(tb|gb)\b/,
    );
    if (pair) {
      const ram = Number(pair[1]);
      const storage = Number(pair[2]) * (pair[3] === "tb" ? 1000 : 1);
      if (ram > 0 && ram <= 256 && storage > ram) {
        return { ram: { gb: ram }, storage: { gb: storage } };
      }
    }
    const found = this.titleMemoryTokens().filter((n) => n > 0);
    if (found.length >= 2) {
      const [a, b] = found;
      if (a <= 256 && b > a) return { ram: { gb: a }, storage: { gb: b } };
      return { ram: null, storage: { gb: Math.max(a, b) } };
    }
    if (found.length === 1) {
      const only = { gb: found[0] };
      if (single === "storage" || only.gb >= 120) {
        return { ram: null, storage: only };
      }
      return { ram: only, storage: null };
    }
    return { ram: null, storage: null };
  }

  /** Kapacitet diska, kartice ili sticka. */
  capacity(...keys: string[]): { gb: number } | null {
    for (const key of keys) {
      const v = this.gb(key);
      if (v) return v;
    }
    const found = this.titleMemoryTokens().filter((n) => n > 0);
    return found.length > 0 ? { gb: found[0] } : null;
  }

  color(...keys: string[]): string | null {
    for (const key of keys) {
      const s = this.str(key);
      const c = s ? normalizeOlxColor(s) : null;
      if (c) return c;
    }
    const words = this.t.match(
      /\b(black|white|gr[ea]y|silver|red|blue|green|yellow|orange|purple|pink|gold|brown|beige|fekete|fehér|szürke)\b/g,
    );
    return words ? normalizeOlxColor(words[words.length - 1]) : null;
  }
}
