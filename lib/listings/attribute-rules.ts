import type { RuleValue } from "@/lib/listings/attribute-options";
import { gpuBusBits, gpuMemoryType, gpuPort } from "@/lib/listings/gpu-facts";
import type { ProductFacts } from "@/lib/listings/product-facts";
import {
  normalizeMonitorPanel,
  normalizeMonitorResolution,
  normalizeOpticalDriveType,
  normalizePsuCertificate,
  normalizeSoundSystem,
  normalizeTvResolution,
  normalizeTvTechnology,
  normalizeWifiBand,
  normalizeWifiStandard,
} from "@/lib/listings/transform-spec";

type Rule = (f: ProductFacts) => RuleValue;

const constant =
  (value: string): Rule =>
  () =>
    value;

// --- zajednička čitanja -----------------------------------------------------

function cpuMaker(f: ProductFacts): string | null {
  const s = [f.str("cpufamily"), f.str("device_processor"), f.title]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  if (/\b(ryzen|athlon|epyc|threadripper|amd)\b/.test(s)) return "AMD";
  if (
    /\b(intel|celeron|pentium|xeon)\b|\bcore (i[3579]|ultra|[357])|\bi[3579]-?\d{4}|\bultra [579]\b/.test(
      s,
    )
  ) {
    return "Intel";
  }
  if (
    /\b(apple|macbook|imac|snapdragon|qualcomm|mediatek|nvidia grace)\b|mac (mini|studio)/.test(
      s,
    )
  ) {
    return "Ostalo";
  }
  return null;
}

function computerOs(f: ProductFacts): string | null {
  const spec = f.str("operating_system")?.toLowerCase() ?? "";
  const s = spec || f.t;
  if (/bez operativnog|freedos|\bdos\b|\bno ?os\b|without os|w\/o os/.test(s)) {
    return "Nema";
  }
  if (/macos|mac os|macbook|\bimac\b|mac mini|mac studio/.test(s)) return "Mac OS";
  if (/win(dows)?\s?-?11|\bw11/.test(s)) return "Win 11";
  if (/win(dows)?\s?-?10|\bw10/.test(s)) return "Win 10";
  if (/linux|ubuntu/.test(s)) return "Linux";
  return spec ? "Ostalo" : null;
}

function ghz(f: ProductFacts): number | null {
  const m = `${f.str("device_processor") ?? ""} ${f.title}`.match(
    /(\d[.,]\d{1,2})\s?ghz/i,
  );
  return m ? Number(m[1].replace(",", ".")) : null;
}

function gpuModel(f: ProductFacts): string | null {
  const spec = f.str("computer_graphics_chip");
  if (spec) return spec;
  const m = f.title.match(/\b(RTX|GTX|RX)\s?-?(\d{3,4})(\s?(?:Ti|Super|XT))?\b/i);
  return m ? `${m[1].toUpperCase()} ${m[2]}${m[3] ?? ""}` : null;
}

/** "Vivobook 15", "ThinkPad E16": nazivna veličina u približnu dijagonalu. */
function laptopInches(f: ProductFacts): RuleValue {
  const exact = f.num("screen_diagonal") ?? f.titleInches();
  if (exact != null && exact >= 7 && exact <= 21) return exact;
  const m = f.title.match(/(?:^|[\s-])[A-Z]{0,2}(1[1-8])(?=[\s,]|$|[A-Z]{2,4}\d)/);
  if (!m) return null;
  const nominal: Record<string, number> = { "13": 13.3, "15": 15.6, "17": 17.3 };
  return { approx: nominal[m[1]] ?? Number(m[1]) };
}

function phoneOs(f: ProductFacts): string | null {
  const s = f.str("operating_system")?.toLowerCase();
  if (s) {
    if (/ios/.test(s)) return "iOS";
    if (/android|hyperos/.test(s)) return "Android";
    return "Ostalo";
  }
  if (/\biphone\b/.test(f.t)) return "iOS";
  if (
    f.slug === "mobilni-telefoni" &&
    /\b(galaxy|redmi|poco|pixel|xiaomi|moto|realme|oneplus|honor|oppo|vivo|android)\b/.test(f.t)
  ) {
    return "Android";
  }
  return null;
}

/** Video rezolucija u klase koje koristi OLX za kamere i fotoaparate. */
function videoClass(f: ProductFacts): string | null {
  const s = (f.str("camera_video_resolution") ?? "").toLowerCase();
  if (/bez video/.test(s)) return "Nema";
  const px = s.match(/(\d{3,5})\s*x\s*(\d{3,4})/);
  if (px) {
    const w = Number(px[1]);
    if (w >= 7600) return "4320p (8K)";
    if (w >= 5000) return "2880p (5K)";
    if (w >= 3800) return "2160p (4K)";
    if (w >= 2400) return "1440p (2K)";
    if (w >= 1900) return "1080p (Full HD)";
    if (w >= 1000) return "720p (HD)";
    if (w >= 600) return "480p";
    return "Ostalo";
  }
  if (/\b8k\b/.test(f.t)) return "4320p (8K)";
  if (/\b5([.,]\d)?k\b/.test(f.t)) return "2880p (5K)";
  if (/\b4k\b/.test(f.t)) return "2160p (4K)";
  if (/full ?hd|\bfhd\b|1080p/.test(f.t)) return "1080p (Full HD)";
  return null;
}

function securityVideo(f: ProductFacts): RuleValue {
  const px = f.str("resolution")?.match(/(\d{3,5})\s*x\s*(\d{3,4})/);
  if (px) {
    const w = Number(px[1]);
    const h = Number(px[2]);
    if (w >= 7000) return "8K";
    if (w >= 3800) return "4K";
    if (w >= 1900 && w <= 2000 && h <= 1130) return "1080p";
    if (w >= 1200 && w <= 1300) return "720p";
    return "Ostalo";
  }
  const mp = f.num("megapixel") ?? f.titleNum(/(\d{1,2}(?:[.,]\d)?)\s?mp\b/);
  if (mp === 8) return "4K";
  if (mp === 2) return "1080p";
  if (mp === 1) return "720p";
  return mp != null ? "Ostalo" : null;
}

function socket(f: ProductFacts): string | null {
  const s = (f.str("socket") ?? f.title).toUpperCase().replace(/[-_]/g, " ");
  const amd = s.match(/\b(AM[1-5]\+?|FM[12])(?![\w])/);
  if (amd) return `Socket ${amd[1]}`;
  const lga = s.match(/\bLGA ?(\d{3,4})\b/) ?? s.match(/\bS ?(1[78]\d\d|1[12]\d\d)\b/);
  if (lga) {
    const full: Record<string, string> = {
      "775": "LGA 775/Socket T",
      "771": "LGA 771/Socket J",
      "1366": "LGA 1366/Socket B",
      "1156": "LGA 1156/Socket H",
      "1155": "LGA 1155/Socket H2",
      "2011": "LGA 2011/Socket R",
    };
    return full[lga[1]] ?? `LGA ${lga[1]}`;
  }
  return f.str("socket") ? "Ostalo" : null;
}

function ddr(f: ProductFacts): string | null {
  const m = `${f.str("memory_type") ?? ""} ${f.title}`.match(/DDR([2-5])?(?!\d)/i);
  return m ? `DDR${m[1] ?? ""}` : null;
}

function inputConnector(wirelessLabel: string): Rule {
  return (f) => {
    if (f.flag("wireless") || f.flag("bluetooth")) return wirelessLabel;
    if (f.flag("ps2_port")) return "PS/2";
    if (f.flag("usb_connector")) return "USB";
    if (f.has(/wireless|bluetooth|vezeték nélküli|\bbt\b/)) return wirelessLabel;
    if (f.has(/ps\/2/)) return "PS/2";
    if (f.has(/\busb\b|wired/)) return "USB";
    return null;
  };
}

/** Port koji feed vodi kao broj ("2 pcs") ili kao Da/Ne. */
const portCount =
  (key: string): Rule =>
  (f) => {
    const flag = f.str(key) && /\d/.test(f.str(key)!) ? null : f.flag(key);
    if (flag != null) return flag ? 1 : 0;
    return f.count(key);
  };

const flagRule =
  (...keys: string[]): Rule =>
  (f) => {
    for (const k of keys) {
      const v = f.flag(k);
      if (v != null) return v;
    }
    return null;
  };

const numRule =
  (key: string): Rule =>
  (f) =>
    f.num(key);

const colorRule: Rule = (f) => f.color("color");

const hasWifi: Rule = (f) => {
  const s = f.str("wifi");
  if (s) return /wi-?fi/i.test(s) || f.flag("wifi") === true;
  return f.flag("wifi_connector");
};

const wattsRule: Rule = (f) => f.num("input_power_w") ?? f.titleWatts();

function lanMbps(f: ProductFacts): number | null {
  const g = f.titleNum(/(\d{1,3}(?:[.,]\d)?)\s?(?:gbps|gbit|gbe|gigabit)/);
  if (g) return g * 1000;
  const s = f.str("lan_speed");
  if (!s) return null;
  if (/10\/100/.test(s)) return 100;
  const n = f.num("lan_speed");
  return n && /giga/i.test(s) ? n * 1000 : null;
}

function laptopGraphics(f: ProductFacts): string | null {
  const s = `${f.str("computer_graphics_chip") ?? ""} ${f.title}`.toLowerCase();
  if (/\b(rtx|gtx)\b|geforce|\brx ?\d{3,4}|arc (a|b)?\d{3}m|quadro/.test(s)) {
    return "Zasebna";
  }
  if (
    /apple|macbook|intel (uhd|iris|hd|graphics|arc)|radeon/.test(s) ||
    /apple/i.test(f.str("cpufamily") ?? "")
  ) {
    return "Integrisana";
  }
  return null;
}

/** USB verzija iz polja ili naslova: "3.2", "2.0"… */
function usbVersion(f: ProductFacts): string | null {
  const s = `${f.str("usb_standard") ?? ""} ${f.title}`.toLowerCase();
  const m = s.match(/usb(?:-?[ac])?\s?-?(?:type.?[ac]\s?)?([123]\.[0-2])/);
  if (m) return m[1];
  if (/\busb ?3\b|superspeed/.test(s)) return "3.0";
  if (/\busb ?2\b/.test(s)) return "2.0";
  const loose = s.match(/\b(3\.[0-2]|2\.0)\b/);
  return loose && /usb|hub/.test(s) ? loose[1] : null;
}

function cableKind(f: ProductFacts): string | null {
  const kind = (raw: string | null): string | null => {
    const s = raw?.toLowerCase();
    if (!s) return null;
    if (/6 pin/.test(s)) return "6 pin";
    if (/molex/.test(s)) return "Molex";
    if (/sata/.test(s)) return "SATA";
    if (/pata|\bide\b/.test(s)) return "ATA";
    if (/\biec\b|schuko|power c|\b230v\b|atx|eps|napajanje|c13|c14/.test(s)) {
      return "Napojni";
    }
    if (/displayport/.test(s)) return "DisplayPort";
    if (/hdmi/.test(s)) return "HDMI";
    if (/dvi/.test(s)) return "DVI";
    if (/vga|d-sub/.test(s)) return "VGA";
    if (/rj-?45|\butp\b|\bftp\b|sfp|patch|network/.test(s)) return "Mrežni";
    if (/jack|rca|xlr|toslink|speaker|audio|optical/.test(s)) return "Audio";
    if (/usb|lightning|thunderbolt/.test(s)) return "USB";
    return null;
  };
  const a = f.str("cable_connector_a");
  const b = f.str("cable_connector_b");
  const ka = kind(a);
  const kb = kind(b);
  // USB-C na HDMI je video kabl; inače odlučuje prvi priključak.
  if (ka === "USB" && kb && kb !== "USB") return kb;
  return ka ?? kb ?? kind(f.title) ?? (a || b ? "Ostalo" : null);
}

function gamePlatform(f: ProductFacts): string | null {
  const s = `${f.str("game_platform") ?? ""} ${f.title}`.toLowerCase();
  if (/switch 2|\bns2\b/.test(s)) return "Ostalo";
  if (/playstation 5|\bps5\b/.test(s)) return "PS5";
  if (/playstation 4|\bps4\b/.test(s)) return "PS4";
  if (/playstation 3|\bps3\b/.test(s)) return "PS3";
  if (/xbox series/.test(s)) return "Xbox Series";
  if (/xbox one/.test(s)) return "Xbox One";
  if (/xbox 360/.test(s)) return "Xbox 360";
  if (/xbox/.test(s)) return "Xbox Series";
  if (/3ds/.test(s)) return "Nintendo 3DS";
  if (/switch/.test(s)) return "Nintendo Switch";
  if (/\bpc\b/.test(s)) return "PC";
  return f.str("game_platform") ? "Ostalo" : null;
}

function consolePlatform(f: ProductFacts): string | null {
  const s = `${f.str("console_platform") ?? ""} ${f.title}`.toLowerCase();
  if (/playstation 5|\bps5\b/.test(s)) return "Sony Playstation 5";
  if (/playstation 4|\bps4\b/.test(s)) return "Sony Playstation 4";
  if (/xbox series/.test(s)) return "Xbox Series";
  if (/nintendo switch 2/.test(s)) return "Nintendo Switch 2";
  if (/nintendo switch/.test(s)) return "Nintendo Switch";
  return f.str("console_platform") ? "Ostalo" : null;
}

function consoleControllers(f: ProductFacts): string | number | null {
  const n = f.titleNum(/(\d)\s?(?:db |x |pcs )?(?:wireless )?(?:controllers|dualsense|gamepads)/);
  if (n) return n;
  if (!/playstation [45]|\bps[45]\b|xbox series/.test(f.t)) return null;
  return /\+[^+]*(controller|dualsense|gamepad)/.test(f.t) ? 2 : 1;
}

function printerKind(f: ProductFacts): string | null {
  const tech = (f.str("print_technology") ?? "").toLowerCase();
  const s = tech || f.t;
  if (/ink ?jet|ink ?tank|deskjet|ecotank|pixma|officejet/.test(s)) return "Ink jet";
  if (/laser/.test(s)) {
    const color = f.flag("color_printing") ?? (/\bcolou?r\b/.test(f.t) ? true : null);
    if (color == null) return "Ostalo";
    return color ? "Laserski (u boji)" : "Laserski (crno bijelo)";
  }
  if (/matri/.test(s)) return "Matrični";
  if (/term|thermal|label printer/.test(s)) return "Termalni";
  return tech ? "Ostalo" : null;
}

const INK_COLOR = /cyan|magenta|yellow|tri-?colou?r|three-colou?r|multipack|cmyk|\bcolou?r\b/;

function tonerKind(f: ProductFacts): string | null {
  const type = (f.str("print_consumable_type") ?? "").toLowerCase();
  if (/toner/.test(type)) return "Laserski";
  if (type) return "Ostalo";
  if (/\bdrum\b|ribbon|maintenance/.test(f.t)) return "Ostalo";
  if (f.num("ink_volume_ml") || /\bink\b|cartridge|patron/.test(f.t)) return "Inkjet";
  if (/toner/.test(f.t)) return "Laserski";
  return null;
}

function headphoneFit(f: ProductFacts): string | null {
  if (/in[- ]ear|ear ?buds?|\bbuds?\b|\btws\b|airpods|ear ?pods|earphone/.test(f.t)) {
    return "U uho";
  }
  if (/over[- ]?(the[- ])?(ear|head)|around[- ]ear/.test(f.t)) return "Oko uha";
  if (/on[- ]ear/.test(f.t)) return "Na uho";
  return null;
}

function chargerPlug(f: ProductFacts): string | null {
  if (/lightning/.test(f.t)) return "Lightning (8 pin)";
  if (/micro[- ]?usb/.test(f.t)) return "Micro USB";
  if ((f.num("usb_c_port_count") ?? 0) > 0 || /usb[- ]?c\b|type[- ]?c/.test(f.t)) {
    return "USB Type C";
  }
  if ((f.num("usb_a_port_count") ?? 0) > 0 || /\busb\b/.test(f.t)) return "USB";
  return null;
}

function chargerKind(f: ProductFacts): string | null {
  if (/\bcar\b|autós|szivargyújtó|cigarette|vehicle/.test(f.t)) return "Automobilski";
  if (/solar/.test(f.t)) return "Solarni";
  if (/wireless|\bqi2?\b|magsafe|magnetic|mágneses/.test(f.t)) return "Ostalo";
  if (/wall|network|hálózati|\bgan\b|desktop|\bac\b|adapter|plug/.test(f.t)) {
    return "Strujni (šuko)";
  }
  return null;
}

function focal(f: ProductFacts): { min: number; max: number } | null {
  const m = f.t.match(/(\d{1,3})(?:\s?-\s?(\d{2,3}))?\s?mm/);
  if (!m) return null;
  const min = Number(m[1]);
  return { min, max: m[2] ? Number(m[2]) : min };
}

function filterKind(f: ProductFacts): string | null {
  if (/\bc-?pl\b|cir-?pl|polari[sz]/.test(f.t)) return "Cirkularni polarizator";
  if (/\bnd ?\d|\bnd\b|neutral density|\bgnd/.test(f.t)) return "ND (Neutral density)";
  if (/\bmc-?uv|\buv\b/.test(f.t)) return "UV";
  if (/infrared|\bir\b/.test(f.t)) return "IR (Infracrveni)";
  if (/close-?up|macro/.test(f.t)) return "Macro (Close up)";
  return null;
}

function tripodKind(f: ProductFacts): string | null {
  if (/monopod/.test(f.t)) return "Monopod";
  if (/tripod|three-legged|\bstand\b|állvány/.test(f.t)) {
    return /head|\+/.test(f.t) ? "Tripod s glavom" : "Tripod";
  }
  if (/ball ?head|\bhead\b/.test(f.t)) return "Glava";
  return null;
}

function routerKind(f: ProductFacts): string | null {
  if (f.slug === "mesh-sistemi" || /\bmesh\b|\bdeco\b/.test(f.t)) return "Mesh sistemi";
  if (f.str("router_mobile_generation") || /\blte\b|\b[345]g\b(?!hz)/.test(f.t)) {
    return "3G/4G/5G router";
  }
  if (/\b(v?dsl|adsl|modem)\b/.test(f.t)) return "Modem router";
  if (/outdoor|\bvpn\b|omada|industrial|rackmount/.test(f.t)) {
    return "Poslovni i outdoor router";
  }
  if (f.str("wifi") || /wi-?fi|wireless|\ba[cx]\d{3,5}|\bbe\d{4,5}|\bn300\b/.test(f.t)) {
    return "WiFi router";
  }
  return null;
}

function coolerPurpose(f: ProductFacts): string | null {
  const type = (f.str("type") ?? "").toLowerCase();
  if (/m\.2/.test(type) || /\bm\.2\b|\bssd\b/.test(f.t)) return "Za M.2 SSD";
  if (/\b(gpu|vga|graphics card)\b/.test(f.t)) return "Za grafičku";
  if (f.slug === "pribor-za-laptop") return "Za laptop";
  if (f.slug === "ventilatori-za-kucista") return "Za kuciste";
  if (f.slug === "vazudsna-hladjenja" || f.slug === "vodena-hladjenja") {
    return "Za procesor";
  }
  return /cpu/.test(type) || /\bcpu\b/.test(f.t) ? "Za procesor" : null;
}

function coolerKind(f: ProductFacts): string | null {
  if (f.slug === "vodena-hladjenja" || f.slug === "dodaci-za-vodena-hladjenja") {
    return "Vodeno";
  }
  if (f.slug === "ventilatori-za-kucista") return "Aktivni";
  if (f.slug === "vazudsna-hladjenja") {
    if (f.num("fan_count") || f.num("fan_size")) return "Aktivni";
    return f.count("fan_count") === 0 || /passive|fanless/.test(f.t) ? "Pasivni" : null;
  }
  return null;
}

function caseShape(f: ProductFacts): string | null {
  if (/full[- ]?tower|big[- ]?tower/.test(f.t)) return "Full ATX";
  if (/mid(i)?[- ]?tower|\bmidi\b/.test(f.t)) return "Midi ATX";
  if (/micro[- ]?atx|[µm]-?atx|micro[- ]?tower/.test(f.t)) return "Micro ATX";
  if (/mini[- ]?tower|mini[- ]?atx/.test(f.t)) return "Mini ATX";
  // Kućište čija je najveća ploča Micro ATX zaista je Micro ATX kućište.
  return /^micro atx/i.test(f.str("size_standard") ?? "") ? "Micro ATX" : null;
}

function driveInterface(f: ProductFacts): string | null {
  const s = `${f.str("connection") ?? ""} ${f.str("drive_interface") ?? ""} ${f.title}`.toLowerCase();
  if (/\bsas\b/.test(s)) return "SAS";
  if (/sata/.test(s)) return "SATA III";
  if (/scsi/.test(s)) return "SCSI";
  return null;
}

function externalPort(f: ProductFacts): string | null {
  const s = `${f.str("connection") ?? ""}`.toLowerCase() || f.t;
  if (/usb ?3\.[12]/.test(s)) return "USB 3.1/3.2";
  if (/usb ?3(\.0)?\b/.test(s)) return "USB 3.0";
  if (/usb ?2/.test(s)) return "USB 2.0";
  if (/usb[- ]c|type[- ]c/.test(s)) return "USB-C";
  if (/thunderbolt/.test(s)) return "Thunderbolt";
  return null;
}

function cardKind(f: ProductFacts): string | null {
  const s = `${f.str("memory_card_type") ?? ""} ${f.title}`.toLowerCase();
  if (/compact ?flash|cfexpress|cfast|\bsxs\b|\bxqd\b/.test(s)) return "Ostalo";
  if (/micro ?sd/.test(s)) return "microSD";
  if (/mini ?sd/.test(s)) return "miniSD";
  if (/\bsd(hc|xc)?\b/.test(s)) return "SD";
  return null;
}

function cardClass(f: ProductFacts): string | null {
  if (/\bu3\b|uhs[- ]?3|\bv(30|60|90)\b/.test(f.t)) return "UHS 3";
  if (/\bu1\b|uhs[- ]?(1|i)\b/.test(f.t)) return "UHS 1";
  const m = f.t.match(/class ?(10|[2468])\b/) ?? f.t.match(/\bcl(10|[46])\b/);
  return m ? `Class ${m[1]}` : null;
}

function controllerFor(f: ProductFacts): string | null {
  if (/playstation|\bps[345]\b|dualsense|dualshock/.test(f.t)) return "Za PlayStation";
  if (/xbox/.test(f.t)) return "Za xBox";
  if (/switch|nintendo/.test(f.t)) return "Ostalo";
  return /\bpc\b/.test(f.t) ? "Za PC" : null;
}

function wiredOrWireless(wired: string, wireless: string): Rule {
  return (f) => {
    if (f.flag("wireless") || /wireless|bluetooth|\bbt\b|dualsense|2\.4 ?ghz/.test(f.t)) {
      return wireless;
    }
    if (f.flag("wireless") === false || /\bwired\b|\busb\b|\bxlr\b|vezetékes/.test(f.t)) {
      return wired;
    }
    return null;
  };
}

function droneAccessory(f: ProductFacts): string | null {
  const type = (f.str("drone_accessory_type") ?? "").toLowerCase();
  if (/bater/.test(type)) return "Baterija";
  if (/propeler/.test(type)) return "Propeleri";
  if (/filter/.test(type)) return "Filteri";
  if (type) return /\bpropell?er\b/.test(f.t) && /rezervni/.test(type) ? "Propeleri" : "Ostalo";
  if (/\bfilters?\b/.test(f.t)) return "Filteri";
  if (/propell?er/.test(f.t)) return "Propeleri";
  return /battery|akku/.test(f.t) && !/charger/.test(f.t) ? "Baterija" : null;
}

function opticalMedia(f: ProductFacts): string | null {
  const s = `${f.str("optical_media_format") ?? ""} ${f.title}`.toLowerCase();
  if (/blu-?ray|\bbd-/.test(s)) return "BluRay";
  if (/dvd[-+]?rw/.test(s)) return "DVD RW";
  if (/dvd/.test(s)) return "DVD R";
  if (/cd-?rw/.test(s)) return "CD RW";
  return /cd-?r/.test(s) ? "CD R" : null;
}

function tvTechnology(f: ProductFacts): string | null {
  const s = f.str("tv_technology");
  // RGB/Micro LED nema svoju opciju; najbliži je MINI LED.
  if (s && /rgb|micro led/i.test(s)) return "MINI LED";
  if (s) return normalizeTvTechnology(s);
  const m = f.t.match(/neo qled|qned|qled|oled|nanocell|mini[- ]led/);
  return m ? normalizeTvTechnology(m[0]) : null;
}

function tvInches(f: ProductFacts): number | null {
  return f.num("screen_diagonal") ?? f.titleInches();
}

function smartwatchOs(f: ProductFacts): string | null {
  if (/apple watch/.test(f.t)) return "iOS";
  return /galaxy watch|pixel watch/.test(f.t) ? "Android" : null;
}

// --- pravila po OLX kategoriji / atributu -----------------------------------

const RULES: Record<string, Rule> = {
  // Mobiteli
  "31/2079": phoneOs,
  "31/2270": (f) => f.gb("internal_storage_gb") ?? f.titleMemory("storage").storage,
  "31/2302": (f) => f.gb("ram_capacity_gb") ?? f.titleMemory("storage").ram,

  // Desktop računari
  "38/245": cpuMaker,
  "38/1156": ghz,
  "38/238": computerOs,
  "38/246": (f) => f.gb("ram_capacity_gb") ?? f.titleMemory("ram").ram,
  "38/5180": (f) => f.str("device_processor"),
  "38/4785": (f) => f.gb("ssd_capacity_gb") ?? f.titleMemory("ram").storage,
  "38/249": gpuModel,

  // Laptopi
  "39/265": laptopInches,
  "39/261": computerOs,
  "39/262": cpuMaker,
  "39/264": (f) => f.gb("ram_capacity_gb") ?? f.titleMemory("ram").ram,
  "39/3872": laptopGraphics,
  "39/5252": (f) => f.str("resolution"),
  "39/7948": colorRule,
  "39/4784": (f) => f.gb("ssd_capacity_gb") ?? f.titleMemory("ram").storage,
  "39/267": gpuModel,
  "39/5054": (f) => f.str("device_processor"),

  // MP3
  "47/3425": (f) => {
    if (/\bcd player\b|discman/.test(f.t)) return 0;
    return f.capacity("internal_storage_gb", "capacity");
  },
  "47/3426": (f) => {
    const video = f.flag("player_video");
    if (video != null) return video ? "Audio + Video" : "Audio";
    return /\bcd\b|music|audio/.test(f.t) ? "Audio" : null;
  },

  // NAS (#75): sistem proizvođača je zasnovan na Linuxu
  "75/475": (f) => (/synology|qnap|asustor|terramaster/.test(f.t) ? "Linux" : null),
  "75/3418": cpuMaker,
  "75/3420": (f) => f.gb("ram_capacity_gb") ?? f.titleMemory("ram").ram,
  "75/3421": (f) => {
    const tb = f.titleNum(/(\d{1,3})\s?tb\b/);
    return tb;
  },

  // Fotoaparati, akcione i video kamere
  "112/527": (f) => f.num("megapixel") ?? f.titleNum(/(\d{1,2}(?:[.,]\d)?)\s?mp\b/),
  "112/2401": (f) => {
    if (/\bdslr\b/.test(f.t)) return "DSLR";
    return f.str("digital_camera_type") ? "Ostali" : null;
  },
  "112/3431": videoClass,
  "2352/7843": videoClass,

  // Adapteri
  "151/2063": (f) => (/laptop|notebook|macbook/.test(f.t) ? "Laptop" : null),

  // Hladnjaci
  "152/3057": coolerPurpose,
  "152/3058": coolerKind,
  "152/2309": numRule("fan_size"),

  // Grafičke kartice
  "154/1745": gpuPort,
  "154/1740": (f) => f.gb("memory_size") ?? f.capacity(),
  "154/1741": gpuMemoryType,
  "154/3885": gpuBusBits,
  "154/2422": portCount("hdmi"),
  "154/2329": portCount("vgad_sub"),
  "154/2330": portCount("dvi"),
  "154/6877": portCount("displayport"),

  // SSD
  "155/320": (f) => f.capacity("capacity"),
  "155/2315": numRule("writespeed"),
  "155/2314": numRule("readspeed"),

  "156/331": cableKind,
  "159/2316": caseShape,

  // Matične ploče
  "160/3074": numRule("memory_sockets"),
  "160/2209": (f) => {
    if (f.num("pcie_16x_slot")) return "PCI E x16";
    return f.num("pcie_1x_slot") ? "PCI E x1" : null;
  },
  "160/3071": (f) => {
    const s = f.str("chipseet_manufacturer") ?? f.str("chipset_manufacturer") ?? "";
    if (/amd/i.test(s)) return "AMD";
    if (/intel/i.test(s)) return "Intel";
    const sock = socket(f);
    if (sock?.startsWith("Socket AM")) return "AMD";
    if (sock?.startsWith("LGA")) return "Intel";
    if (/\b[abx][3-8][2-7]0[me]?\b/.test(f.t)) return "AMD";
    return /\b[hbz][4-9][1-9]0m?\b/.test(f.t) ? "Intel" : null;
  },
  "160/2060": socket,
  "160/4786": (f) => (/supermicro|server|\bepyc\b|\bxeon\b/.test(f.t) ? "Server" : "Desktop PC"),
  "160/2317": numRule("sata3_connector"),
  "160/3073": ddr,

  // RAM
  "161/3077": (f) => f.gb("memory_size") ?? f.capacity(),
  "161/2071": ddr,
  "161/2437": (f) => {
    const s = `${f.str("memory_type") ?? ""} ${f.title}`.toLowerCase();
    if (/notebook|so-?dimm/.test(s)) return "Laptop";
    if (/rdimm|registered|\breg\b|server/.test(s)) return "Server";
    return f.str("memory_type") ? "Desktop PC" : null;
  },

  // Periferija
  "162/2339": inputConnector("Wireless (bežični)"),
  "162/2318": (f) => /optical|blue|dark/i.test(f.str("sensor") ?? ""),
  "170/2170": inputConnector("Wireless"),
  "170/5269": flagRule("mechanical"),
  "1521/3191": inputConnector("Wireless"),
  "2148/7960": colorRule,

  // Monitori i displeji
  "163/1143": (f) => f.num("screen_diagonal") ?? f.titleInches(),
  "163/369": (f) => {
    const s = f.str("panel_type") ?? f.t.match(/\b(qd-?oled|oled|ips|va|tn)\b/)?.[0];
    return s ? normalizeMonitorPanel(s) : null;
  },
  "163/1164": (f) => {
    const s = f.str("resolution");
    return s ? normalizeMonitorResolution(s) : null;
  },
  "163/5197": (f) => f.num("refresh_rate") ?? f.titleNum(/(\d{2,3})\s?hz\b/),

  // Optički uređaji i mediji
  "165/381": (f) => normalizeOpticalDriveType(f.str("optical_drive_type") ?? f.title),
  "165/2062": (f) => {
    const s = `${f.str("optical_drive_type") ?? ""} ${f.title}`.toLowerCase();
    if (/ekstern|external|\busb\b|outer/.test(s)) return "Eksterni";
    if (/slim|notebook/.test(s)) return "Laptop";
    return /intern/.test(s) ? "Desktop" : null;
  },
  "1501/3186": opticalMedia,

  // Štampači, skeneri, toneri
  "166/7522": (f) => (f.slug === "skeneri" ? "Skener" : "Printer"),
  "166/4788": (f) => (f.slug === "skeneri" ? null : printerKind(f)),
  "166/1120": flagRule("color_printing"),
  "166/3088": hasWifi,
  "924/1832": () => null,
  "924/3124": tonerKind,
  "924/1833": (f) => {
    const s = f.str("print_ink_color");
    if (s) return !/^(crna|foto crna|mat crna|siva|sredstvo za sjaj)$/i.test(s);
    return INK_COLOR.test(f.t) ? true : null;
  },
  "924/3120": (f) => {
    const s = f.str("print_ink_color");
    if (s) return /crna/i.test(s);
    return /\bblack\b/.test(f.t) ? true : null;
  },
  "924/3125": (f) => {
    if (/compatible|kompatibil/.test(f.t)) return false;
    return /\boriginal\b/.test(f.t) ? true : null;
  },

  // Procesori
  "167/2337": socket,
  "167/403": numRule("clock_speed"),
  "167/3096": numRule("tdp"),
  "167/402": (f) => f.str("cpufamily"),
  "167/3091": flagRule("cpu_cooler_included"),

  // Mreža
  "190/3402": (f) => {
    const s = `${f.str("wifi") ?? ""} ${/dual|single|tri/.exec(f.t)?.[0] ?? ""}`.trim();
    const band = s ? normalizeWifiBand(s) : null;
    return band ? { approx: band } : null;
  },
  "190/3401": (f) =>
    f.num("wifi_max_speed") ?? f.titleNum(/\b(?:n|ac|ax|be)(\d{3,5})\b/),
  "190/3400": (f) => {
    const s = f.str("wifi");
    return s ? normalizeWifiStandard(s) : null;
  },
  "190/7643": (f) => {
    const poe = f.flag("poe");
    return poe == null ? null : poe ? "PoE" : "DC Adapter";
  },
  "193/3403": (f) => (f.slug === "usb-adapteri" ? "Eksterna" : "Interna"),
  "193/446": (f) => f.num("wifi_max_speed") ?? lanMbps(f),
  "194/8038": routerKind,
  "194/3408": numRule("number_of_lan_ports"),
  "194/3409": numRule("wifi_max_speed"),
  "196/3411": (f) => {
    const mm = f.num("length");
    return mm ? mm / 1000 : f.titleNum(/(\d{1,3}(?:[.,]\d{1,2})?)\s?m\b/);
  },
  "892/2345": () => null,
  "1876/3416": (f) =>
    f.num("number_of_lan_ports") ??
    f.titleNum(/(\d{1,2})[- ]?(?:port|x ?(?:ge|gbe|gigabit))/) ??
    f.num("sfp_port_count"),

  // Projektori
  "248/7521": (f) => {
    if (f.slug === "projektori") return "Projektori";
    if (f.slug === "platna-za-projektore") return "Platna";
    return /presenter/.test(f.t) ? "Prezenteri" : null;
  },
  "248/7126": constant("Prodaja"),
  "248/2342": (f) => f.str("resolution"),

  // Punjači i baterije
  "254/2989": chargerPlug,
  "254/2987": chargerKind,
  "254/2986": (f) => {
    if (/\beu\b/.test(f.t)) return "EU";
    return /\bus plug\b/.test(f.t) ? "Amerika" : null;
  },
  "1874/3198": (f) => {
    if (/\bcar\b|auto/.test(f.t)) return "Automobilski";
    return /charger|adapter|\bac\b/.test(f.t) ? "Strujni (šuko)" : null;
  },
  "2154/5259": (f) => f.num("battery_capacity_mah") ?? f.titleNum(/(\d{4,6})\s?mah/),
  "2575/6935": (f) => {
    if (/charger|töltő|punjač/.test(f.t)) return "Punjač";
    if (f.str("battery_cell_format") || /batter|akku|\bcell\b|\bcr\d{4}|\blr\d+/.test(f.t)) {
      return "Baterija";
    }
    return null;
  },
  "2143/5244": (f) => {
    const aa = /\baa\b/.test(f.t);
    const aaa = /\baaa\b/.test(f.t);
    return aa && aaa ? "AA i AAA" : aaa ? "AAA" : aa ? "AA" : null;
  },

  // Memorija
  "271/1052": (f) => f.capacity("capacity"),
  "271/2998": cardClass,
  "271/3000": cardKind,
  "1064/3132": (f) => f.capacity("capacity"),
  "427/1157": (f) => (f.slug === "eksterni-hard-diskovi" ? "Hard Disk" : null),
  "427/2343": externalPort,
  "427/1158": (f) => f.capacity("capacity"),
  "1681/2219": (f) => f.capacity("capacity"),
  "1681/3192": driveInterface,
  "1681/2221": (f) => {
    if (f.slug === "serverski-hard-diskovi") return null;
    const inch = f.num("size_inch") ?? f.titleInches();
    return inch === 3.5 ? "Desktop" : inch === 2.5 ? "Laptop" : null;
  },
  "1681/2220": numRule("rpm"),
  "1681/3193": numRule("buffer"),
  "1681/5183": (f) => f.num("size_inch") ?? f.titleInches(),

  // Igre i konzole
  "290/1059": gamePlatform,
  "290/5176": (f) => {
    if (/digital (code|edition|key)|download/.test(f.t)) return "Digitalni oblik";
    const p = gamePlatform(f);
    return p && !/amiibo/i.test(f.str("game_platform") ?? "") ? "Fizički medij" : null;
  },
  "292/7099": constant("Prodaja"),
  "292/4835": consoleControllers,
  "292/1056": consolePlatform,
  "879/7111": constant("Prodaja"),
  "879/7976": colorRule,
  "2051/4961": wiredOrWireless("Sa kablovima (žičani)", "Bežični (Wi Fi)"),
  "2051/7457": controllerFor,

  // Kamere
  "816/7445": securityVideo,
  "816/7446": hasWifi,
  "816/7450": flagRule("infra_vision"),
  "895/3117": wiredOrWireless("Žično", "Bežično"),
  "895/3116": flagRule("built_in_microphone"),

  // Napajanja
  "1042/3126": (f) => f.num("output_performance") ?? f.titleNum(/(\d{3,4})\s?w(?:att)?\b/),
  "1042/3131": (f) => {
    const s = f.str("certificate") ?? (/80 ?(plus|\+)/.test(f.t) ? f.title : null);
    return s ? normalizePsuCertificate(s) : null;
  },
  "1042/3130": flagRule("modular"),

  // Foto pribor
  "1069/3582": (f) => f.titleNum(/\bgn ?(\d{2})\b/),
  "1070/3594": filterKind,
  "1070/3592": (f) => f.titleMillimeters(),
  "1071/3595": () => null,
  "1072/3599": (f) => {
    const mm = focal(f);
    if (!mm) return null;
    if (mm.max <= 35) return "Široki ugao";
    if (mm.min >= 80) return "Teleobjektiv";
    return mm.min >= 36 && mm.max <= 79 ? "Normalni" : "Ostalo";
  },
  "1072/3598": (f) => {
    const m = f.t.match(/canon|nikon|olympus|pentax|sony|panasonic/);
    if (m) return m[0][0].toUpperCase() + m[0].slice(1);
    return /fuji|leica|m42|hasselblad|\bmft\b/.test(f.t) ? "Ostali" : null;
  },
  "1072/3600": (f) => {
    const mm = focal(f);
    return mm ? mm.max > mm.min : null;
  },
  "1072/3601": (f) => {
    const mm = focal(f);
    if (!mm) return null;
    return mm.max > mm.min ? `${mm.min}-${mm.max}` : String(mm.min);
  },
  "1073/3605": (f) => {
    if (/carbon|karbon/.test(f.t)) return "Ostalo";
    if (/\balu/.test(f.t)) return "Aluminij";
    return /plastic/.test(f.t) ? "Plastika" : null;
  },
  "1073/3603": tripodKind,
  "1075/3607": (f) => f.titleWatts(),

  // Mikrofoni
  "1076/7685": (f) => {
    if (/shotgun/.test(f.t)) return "Shotgun";
    if (/lavalier|clip-?on|smartlav/.test(f.t)) return "Lavalier (Bubica)";
    if (/wireless/.test(f.t)) return "Bežični";
    if (/stereo/.test(f.t)) return "Stereo";
    return /\busb\b/.test(f.t) ? "USB" : null;
  },
  "1875/3200": wiredOrWireless("Žični", "Bežični"),
  "1228/4994": (f) => f.titleNum(/(\d{1,2})[- ]?(?:channel|csatorn|ch\b|track)/),

  // Zdravlje i njega
  "1218/7137": constant("Prodaja"),
  "1220/3650": (f) => {
    if (/aneroid|sphygmomanometer|mechanical/.test(f.t)) return "Aneroidni (pumpa)";
    return /blood pressure|upper-?arm|wrist|digital/.test(f.t) ? "Digitalni" : null;
  },
  "2011/4498": (f) =>
    /contactless|non-contact|infrared|digital|\bir\b|ear thermometer/.test(f.t)
      ? "Digitalni"
      : null,
  "1377/7284": (f) => (f.slug === "ipl-uredaji" ? "IPL" : "Epilator"),
  "1400/3519": wattsRule,
  "1401/5095": wattsRule,
  "1401/5097": (f) => f.titleNum(/(\d)[- ]speed/),
  "1401/5100": flagRule("hair_cool_air"),
  "2669/7356": wattsRule,
  "1403/3526": (f) => {
    const s = f.str("device_power_source");
    if (s) return !/^mrežno$/i.test(s);
    if (/cordless|wireless|rechargeable/.test(f.t)) return true;
    return /\bcorded\b/.test(f.t) ? false : null;
  },
  "1403/3527": (f) => f.slug !== "aparati-za-brijanje" || /trimmer/.test(f.t),
  "2682/7404": constant("Električna"),

  // Torbe za laptop
  "1493/3158": (f) => {
    const inch = f.num("laptop_bag_diagonal") ?? f.titleInches();
    return inch != null && inch >= 7 && inch <= 21 ? inch : null;
  },
  "1493/3159": (f) => {
    const s = (f.str("bag_type") ?? "").toLowerCase();
    if (/ranac/.test(s)) return "Ruksak";
    if (s) return "Torba";
    if (/backpack|hátizsák|rucksack/.test(f.t)) return "Ruksak";
    if (/trolley|suitcase|roller/.test(f.t)) return "Kofer";
    return /\bbag\b|sleeve|\bcase\b|toploader|briefcase|\btáska/.test(f.t) ? "Torba" : null;
  },
  "1493/7992": colorRule,

  // Tableti
  "1495/2305": (f) => f.num("screen_diagonal") ?? f.titleInches(),
  "1495/2298": (f) => f.gb("internal_storage_gb") ?? f.titleMemory("storage").storage,
  "1495/2303": (f) => f.gb("ram_capacity_gb") ?? f.titleMemory("storage").ram,
  "1495/2279": (f) => {
    const s = (f.str("operating_system") ?? f.title).toLowerCase();
    if (/ipados|ipad|\bios\b/.test(s)) return "iOS";
    if (/android|hyperos|galaxy tab/.test(s)) return "Android";
    if (/windows|surface pro/.test(s)) return "Windows";
    return f.str("operating_system") ? "Ostalo" : null;
  },

  // Zvuk
  "1496/3164": (f) => {
    const s = f.str("sound_system") ?? f.t.match(/\b(2\.0|2\.1|5\.1|7\.1)\b/)?.[1];
    return s ? normalizeSoundSystem(s) : null;
  },
  "1496/3163": numRule("sound_power"),
  "1496/3165": flagRule("woofer"),
  "1498/3171": (f) => {
    const s = `${f.str("connection") ?? ""} ${f.title}`.toLowerCase();
    if (/pci/.test(s)) return "Interna";
    return /\busb\b/.test(s) ? "Eksterna" : null;
  },
  "1498/3173": (f) => f.str("audio_channel"),
  "1499/3178": headphoneFit,
  "1499/3180": flagRule("wireless", "bluetooth"),
  "2392/7675": (f) => f.num("sound_power") ?? f.titleWatts(),

  // USB hubovi, čitači, bluetooth
  "1516/3137": (f) => {
    const v = usbVersion(f);
    return v ? `USB ${v}` : null;
  },
  "1516/3138": (f) =>
    f.num("usb_port_count") ?? f.titleNum(/(\d{1,2})[- ]?(?:ports?\b|in-?1)/),
  "1517/3143": (f) => {
    const v = usbVersion(f);
    if (v) return v === "3.1" || v === "3.2" ? "USB 3.1/3.2" : `USB ${v}`;
    return /usb-?c|type-?c/.test(f.t) ? "USB-C" : null;
  },
  "1518/3146": (f) => f.str("bluetooth_version"),

  // TV
  "1748/7525": tvTechnology,
  "1748/3457": tvInches,
  "1748/3459": (f) => {
    const s = f.str("resolution") ?? f.t.match(/\b(8k|4k|full hd)\b/)?.[0];
    const known = s ? normalizeTvResolution(s) : null;
    if (known) return known;
    const inch = tvInches(f);
    return inch != null && inch < 43 ? { approx: "1080p (full HD)" } : null;
  },
  "1748/3470": portCount("hdmi"),
  "1764/7530": constant("Ostala oprema za TV"),
  "1764/3424": () => null,
  "2093/5111": (f) => {
    if (/blu-?ray/.test(f.t)) return "Blu Ray player";
    return /\bdvd\b/.test(f.t) ? "DVD player" : null;
  },
  "2096/5114": (f) => (f.flag("support_4k") || /\b4k\b/.test(f.t) ? "4K" : null),
  "2096/5122": (f) => f.flag("hdmi_connector") ?? (f.num("hdmi") ? true : null),
  "2096/5120": flagRule("mobile_app"),
  "2096/5123": hasWifi,

  // Diktafoni
  "1922/3972": (f) => (f.num("internal_storage_gb") || /digital|\bai\b/.test(f.t) ? "Digitalni" : null),
  "1922/3974": () => null,
  "1922/3975": (f) => {
    if (!f.num("internal_storage_gb")) return null;
    return f.str("memory_card_type") ? "Interna + kartica" : "Interna memorija";
  },
  "1979/4519": () => null,

  // Satovi, dronovi, table, 3D
  "2076/5060": smartwatchOs,
  "2076/5058": (f) => {
    const c = f.color("color");
    return c ? { approx: c } : null;
  },
  "2115/7304": numRule("drone_range_m"),
  "2115/7305": numRule("flight_time_min"),
  "2662/7308": droneAccessory,
  "2602/6961": (f) => {
    const m = f.str("active_size")?.match(/([\d.]+)\s*x\s*([\d.]+)\s*mm/i);
    if (m) return Math.hypot(Number(m[1]), Number(m[2])) / 25.4;
    return f.titleInches();
  },
  "2602/6962": (f) => (/usb-?c|type-?c/.test(f.t) ? "C priključak" : null),
  "2602/8004": colorRule,
  "2568/6921": (f) =>
    f.str("printing_3d_material_type") || /filament|resin|\bpla\b|petg/.test(f.t)
      ? "Oprema"
      : null,
};

export function getAttributeRule(
  olxCategoryId: number,
  attributeId: number,
): Rule | null {
  return RULES[`${olxCategoryId}/${attributeId}`] ?? null;
}

export function listRuleKeys(): string[] {
  return Object.keys(RULES);
}
