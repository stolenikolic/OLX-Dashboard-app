/** Izgled specifikacija u opisu: naslov po kategoriji i ikonica ispred reda. */

export const HEADING = "Detaljne specifikacije";

/** Genitiv za naslov. Mješovite kategorije se izostavljaju i dobijaju opšti naslov. */
const HEADING_SUBJECT: Readonly<Record<string, string>> = {
  "access-point": "access pointa",
  "action-kamere": "action kamere",
  antene: "antene",
  "aparati-za-brijanje": "aparata za brijanje",
  "audio-interfejsi": "audio interfejsa",
  "audio-miksete": "audio miksete",
  "audio-pojacala": "audio pojačala",
  "baby-monitori": "baby monitora",
  "barebone-sistemi": "barebone sistema",
  "bluetooth-adapteri": "bluetooth adaptera",
  "bluetooth-zvucnici": "bluetooth zvučnika",
  "desktop-racunari": "računara",
  "digitalne-table": "digitalne table",
  "digitalni-fotoaparati": "fotoaparata",
  dronovi: "drona",
  "e-citaci": "e-čitača",
  "eksterni-hard-diskovi": "eksternog hard diska",
  "eksterni-ssd": "eksternog SSD-a",
  "elektricne-cetkice-za-zube": "električne četkice",
  "elektricne-izdajalice": "izdajalice",
  "elektricni-masazeri": "masažera",
  epilatori: "epilatora",
  "fenovi-za-kosu": "fena",
  "gaming-kontroleri": "kontrolera",
  "gaming-konzole": "konzole",
  "gaming-stolice": "gaming stolice",
  "gaming-stolovi": "gaming stola",
  "graficke-kartice": "grafičke kartice",
  "hard-diskovi": "hard diska",
  "hi-fi-i-studijske-slusalice": "slušalica",
  "hi-fi-sistemi": "Hi-Fi sistema",
  igre: "igre",
  inhalatori: "inhalatora",
  "klasicni-telefoni": "telefona",
  kucista: "kućišta",
  laptopi: "laptopa",
  "maticne-ploce": "matične ploče",
  "memorijske-kartice": "memorijske kartice",
  "mesh-sistemi": "mesh sistema",
  mikrofoni: "mikrofona",
  "mini-racunari": "mini računara",
  misevi: "miša",
  "mobilni-modemi": "modema",
  "mobilni-telefoni": "telefona",
  monitori: "monitora",
  "mp3-plejeri": "MP3 plejera",
  "nadzorne-kamere": "kamere",
  napajanja: "napajanja",
  "nas-uredjaji": "NAS uređaja",
  "osobne-vage": "vage",
  "pegle-za-kosu": "pegle za kosu",
  "platna-za-projektore": "platna za projektor",
  "podloge-za-mis": "podloge za miš",
  powerbank: "powerbanka",
  procesori: "procesora",
  "profesionalni-displeji": "displeja",
  projektori: "projektora",
  "punjaci-za-telefone-i-tablete": "punjača",
  ram: "RAM memorije",
  ruteri: "rutera",
  "serverski-hard-diskovi": "hard diska",
  "serverski-ssd-diskovi": "SSD diska",
  "set-mis-tastatura": "seta miš i tastatura",
  skeneri: "skenera",
  slusalice: "slušalica",
  ssd: "SSD diska",
  stampaci: "štampača",
  switchevi: "switcha",
  tableti: "tableta",
  tastature: "tastature",
  televizori: "televizora",
  "termalne-paste": "termalne paste",
  tlakomjeri: "tlakomjera",
  toplomjeri: "toplomjera",
  "torbe-za-laptop": "torbe za laptop",
  transceiveri: "transceivera",
  "usb-memorije": "USB memorije",
  "vazudsna-hladjenja": "hladnjaka",
  "ventilatori-za-kucista": "ventilatora",
  "video-kamere": "video kamere",
  "vodena-hladjenja": "vodenog hlađenja",
  "web-kamere": "web kamere",
  "zvucne-kartice": "zvučne kartice",
  zvucnici: "zvučnika",
};

export function specHeading(slug?: string | null): string {
  const subject = slug ? HEADING_SUBJECT[slug] : undefined;
  return subject ? `${HEADING} ${subject}` : HEADING;
}

const DEFAULT_ICON = "🔹";

const ICONS: ReadonlyArray<readonly [icon: string, labels: readonly string[]]> = [
  ["🧠", ["Procesor", "Familija procesora", "Socket", "Čipset", "Broj jezgri", "P-jezgre", "E-jezgre", "Broj niti", "Podržani socketi"]],
  ["🚀", ["Osnovni takt", "Turbo takt", "Frekvencija", "Brzina čitanja", "Brzina pisanja", "Brzina", "Brzina mreže", "Brzina WAN porta", "Vrijeme odziva", "Osvježavanje"]],
  ["⚡", ["RAM", "Tip memorije", "Podržana memorija", "RAM slotovi", "Maksimalno RAM-a", "Kapacitet memorije", "L2 keš", "L3 keš", "Keš", "Latencija (CL)"]],
  ["💾", ["SSD", "Interna memorija", "Kapacitet", "M.2 slotovi", "SATA III priključci", "Ležišta za diskove", "Vrsta kartice", "Format diska", "Interfejs diska"]],
  ["🎮", ["Grafika", "Grafički čip", "Integrisana grafika", "Platforma", "Žanr", "Radi sa"]],
  ["🖥️", ["Dijagonala ekrana", "Rezolucija", "Panel", "Tehnologija ekrana", "Format slike", "Ekran (inč)", "Oblik ekrana", "Dijagonala platna"]],
  ["💡", ["Osvjetljenje", "Jačina svjetla", "Kontrast", "HDR"]],
  ["⚙️", ["Operativni sistem"]],
  ["⌨️", ["Lokalizacija tastature", "Raspored tastature", "Prekidači"]],
  ["🖱️", ["Senzor", "Broj tipki"]],
  ["📷", ["Glavna kamera", "Prednja kamera", "Vrsta kamere", "Vrsta aparata", "Rezolucija kamere", "Video", "Objektiv", "Optički zum (x)", "Ugao snimanja (°)"]],
  ["📶", ["Wi-Fi", "Maksimalna Wi-Fi brzina", "Mreža", "Mobilna mreža", "Bluetooth verzija", "Domet"]],
  ["🔌", ["Interfejs", "Priključci", "Konektor A", "Konektor B", "USB standard", "HDMI priključci", "DisplayPort priključci", "USB-C portovi", "USB-A portovi", "USB portovi", "Thunderbolt portovi", "LAN portovi", "LAN portovi 100 Mbps", "LAN portovi 1 Gbps", "LAN portovi 2,5 Gbps", "LAN portovi 10 Gbps", "SFP portovi", "Konektor ventilatora", "Napajanje", "Snaga", "Izlazna snaga", "Preporučeno napajanje", "TDP", "Maksimalni TDP"]],
  ["🔋", ["Kapacitet baterije", "Format baterije", "Vrijeme rada", "Vrijeme leta"]],
  ["❄️", ["Ugrađeni ventilatori", "Radijator (mm)", "Veličina ventilatora", "Broj ventilatora", "Broj obrtaja", "Visina hladnjaka"]],
  ["🔊", ["Nivo buke", "Sistem", "Kanali"]],
  ["🖨️", ["Tehnologija štampe", "Rezolucija štampe", "Format papira", "Boja štampe"]],
  ["📏", ["Dimenzije", "Širina", "Dubina", "Visina", "Dužina", "Format", "Format (inč)", "Oblik", "Maksimalna dužina grafičke", "Maksimalna visina hladnjaka", "Visina sjedišta", "Za laptope do", "VESA"]],
  ["⚖️", ["Težina", "Nosivost", "Gramaža"]],
  ["🎨", ["Boja"]],
  ["🏅", ["Certifikat"]],
  ["🛡️", ["Zaštita"]],
  ["✅", ["Mogućnosti", "Kompatibilno sa", "Podržane ploče"]],
];

const ICON_BY_LABEL = new Map(
  ICONS.flatMap(([icon, labels]) => labels.map((label) => [label, icon] as const)),
);

export function specIcon(label: string): string {
  return ICON_BY_LABEL.get(label) ?? DEFAULT_ICON;
}

export const STYLED_LABELS = [...ICON_BY_LABEL.keys()];
