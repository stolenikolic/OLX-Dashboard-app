import type { ProductFacts } from "@/lib/listings/product-facts";

type Gpu = { re: RegExp; bus: number; memory: string; port: string };

const PCIE3 = "PCI E x16 3.0";
const PCIE4 = "PCI E x16 4.0";
const PCIE5 = "PCIe 5.0 x16";

/** Samo modeli koji postoje u feedu; redoslijed je bitan (Ti/XT prije osnovnog). */
const GPUS: Gpu[] = [
  { re: /rtx ?5090/, bus: 512, memory: "GDDR7", port: PCIE5 },
  { re: /rtx ?5080|rtx ?5070 ?ti/, bus: 256, memory: "GDDR7", port: PCIE5 },
  { re: /rtx ?5070/, bus: 192, memory: "GDDR7", port: PCIE5 },
  { re: /rtx ?5060/, bus: 128, memory: "GDDR7", port: PCIE5 },
  { re: /rtx ?5050/, bus: 128, memory: "GDDR6", port: PCIE5 },
  { re: /rtx ?4060/, bus: 128, memory: "GDDR6", port: PCIE4 },
  { re: /gtx ?1650/, bus: 128, memory: "GDDR6", port: PCIE3 },
  { re: /gt ?1030/, bus: 64, memory: "GDDR5", port: PCIE3 },
  { re: /gt ?7[13]0/, bus: 64, memory: "GDDR3", port: "PCI E x16" },
  { re: /rx ?9070 ?gre/, bus: 192, memory: "GDDR6", port: PCIE5 },
  { re: /rx ?9070|r9700/, bus: 256, memory: "GDDR6", port: PCIE5 },
  { re: /rx ?9060/, bus: 128, memory: "GDDR6", port: PCIE5 },
  { re: /rx ?7600|w7[56]00/, bus: 128, memory: "GDDR6", port: PCIE4 },
  { re: /w7800/, bus: 256, memory: "GDDR6", port: PCIE4 },
  { re: /rx ?580/, bus: 256, memory: "GDDR5", port: PCIE3 },
  { re: /rx ?550|wx ?3200/, bus: 128, memory: "GDDR5", port: PCIE3 },
  { re: /rtx pro 6000/, bus: 512, memory: "GDDR7", port: PCIE5 },
  { re: /rtx pro 5000/, bus: 384, memory: "GDDR7", port: PCIE5 },
  { re: /rtx pro 4500/, bus: 256, memory: "GDDR7", port: PCIE5 },
  { re: /rtx pro 4000/, bus: 192, memory: "GDDR7", port: PCIE5 },
  { re: /rtx pro 2000/, bus: 128, memory: "GDDR7", port: PCIE5 },
  { re: /rtx ?a4000/, bus: 256, memory: "GDDR6", port: PCIE4 },
  { re: /rtx ?a2000/, bus: 192, memory: "GDDR6", port: PCIE4 },
  { re: /rtx ?a1000/, bus: 128, memory: "GDDR6", port: PCIE4 },
  { re: /rtx ?a400/, bus: 64, memory: "GDDR6", port: PCIE4 },
];

function model(f: ProductFacts): Gpu | null {
  const s = `${f.str("video_chipset") ?? ""} ${f.title}`.toLowerCase();
  return GPUS.find((g) => g.re.test(s)) ?? null;
}

export function gpuBusBits(f: ProductFacts): number | null {
  return f.num("gpu_memory_bus_bit") ?? model(f)?.bus ?? null;
}

export function gpuPort(f: ProductFacts): string | null {
  const gen = f.num("gpu_pcie_generation");
  if (gen === 5) return PCIE5;
  if (gen === 4) return PCIE4;
  if (gen === 3) return PCIE3;
  if (gen != null) return "PCI E x16";
  return model(f)?.port ?? null;
}

export function gpuMemoryType(f: ProductFacts): string | null {
  const m = `${f.str("memory_type") ?? ""} ${f.title}`.match(/G?DDR([1-7])(X)?/i);
  // Feed za starije kartice piše DDR3/DDR4; OLX ima samo GDDR oznake.
  if (m) return `GDDR${m[1]}${m[2] ? "X" : ""}`;
  return model(f)?.memory ?? null;
}
