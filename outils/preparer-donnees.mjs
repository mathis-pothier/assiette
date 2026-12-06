// Prépare une version allégée du fichier Ciqual pour l'application.
// Conserve, pour chaque aliment, l'identifiant Ciqual, le nom et la valeur
// energy_per_100g.kcal TELLE QUE PUBLIÉE (nombre, null ou texte) : rien n'est
// recalculé ni estimé. Les autres nutriments, inutiles ici, sont retirés.
//
// Usage :  node outils/preparer-donnees.mjs <chemin/aliments_ciqual_2025.json>
// Sortie : docs/data/aliments_ciqual_2025.json

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const source = process.argv[2];
if (!source) {
  console.error("Usage : node outils/preparer-donnees.mjs <aliments_ciqual_2025.json>");
  process.exit(1);
}

const d = JSON.parse(readFileSync(source, "utf8"));
if (!Array.isArray(d.foods)) {
  console.error("Fichier inattendu : la clé « foods » est absente.");
  process.exit(1);
}

/* ---------- Liquides : masse volumique estimée (g/ml) ----------
   Ciqual donne tout pour 100 g, sans masse volumique. Pour saisir les liquides en cl,
   on estime la masse volumique à partir de la composition publiée dans le fichier :
   volume (ml pour 100 g) = somme des masses des constituants × leur volume spécifique
     eau 1/0,998 · alcool 1/0,85 · lipides 1/0,92 · protéines 0,73
     glucides, fibres, polyols, acides organiques 0,62 · cendres 0,40   (ml/g)
   masse volumique = masse totale des constituants ÷ volume.
   Contrôles : eau 0,998 · lait entier 1,028 · cola 1,038 · jus d'orange 1,044 ·
   bière 1,005-1,009 · vin rouge 0,985 · whisky 0,94 · huile d'olive 0,921 · crème 30 % 0,996.
   Eau non renseignée : déduite (100 g − autres) si alcool, lipides, protéines et glucides
   sont renseignés. Sinon, ou si la somme sort de 97-103 g, on prend la médiane des liquides estimés de la même sous-catégorie Ciqual. */

const NUM = (v) => (typeof v === "number" ? v : v === "traces" || (v && typeof v === "object" && "value" in v) ? 0 : null);
const PARTS = [
  ["Eau (g 100 g)", 1 / 0.998],
  ["Alcool (éthanol) (g 100 g)", 1 / 0.85],
  ["Lipides (g 100 g)", 1 / 0.92],
  ["Protéines, N x facteur de Jones (g 100 g)", 0.73],
  ["Glucides (g 100 g)", 0.62],
  ["Fibres alimentaires (g 100 g)", 0.62],
  ["Polyols totaux (g 100 g)", 0.62],
  ["Acides organiques (g 100 g)", 0.62],
  ["Cendres (g 100 g)", 0.40],
];

function norm(s) {
  return String(s).toLowerCase().replace(/œ/g, "oe").normalize("NFD").replace(/[̀-ͯ]/g, "");
}
function isLiquid(f) {
  const c = f.category || [];
  const n = norm(f.name_fr);
  if (/poudre|moulu|feuille|en grains|deshydrate(?! reconstitue)|lyophilis/.test(n)) return false;
  if (c[0] === "eaux et autres boissons") return true;
  if (c[1] === "laits") return !/concentre|poudre/.test(n);
  if (c[1] === "laits et boissons infantiles") return /pret a consommer|liquide|^boisson/.test(n);
  if (c[1] === "crèmes et spécialités à base de crème") return /fluide|liquide/.test(n);
  if (c[1] === "huiles et graisses végétales") return /^huile/.test(n) && !/graisse|beurre|solide/.test(n);
  if (c[1] === "soupes") return true;
  return false;
}
function estimate(f) {
  const n = f.nutrients_per_100g || {};
  // Eau non renseignée : déduite (100 g − autres constituants) seulement si les
  // constituants majeurs sont tous renseignés ; sinon, pas d'estimation directe.
  let water = NUM(n["Eau (g 100 g)"]);
  if (water === null) {
    const major = ["Alcool (éthanol) (g 100 g)", "Lipides (g 100 g)", "Protéines, N x facteur de Jones (g 100 g)", "Glucides (g 100 g)"];
    if (major.some((k) => NUM(n[k]) === null)) return null;
    const others = PARTS.slice(1).reduce((a, [k]) => a + (NUM(n[k]) ?? 0), 0);
    if (others > 100) return null;
    water = 100 - others;
  }
  let mass = water, vol = water * PARTS[0][1];
  for (const [k, sv0] of PARTS.slice(1)) {
    const v = NUM(n[k]) ?? 0;
    // alcool très concentré (> 60 g/100 g) : volume proche de l'éthanol pur (0,79 g/ml)
    const sv = k.startsWith("Alcool") && v > 60 ? 1 / 0.79 : sv0;
    mass += v; vol += v * sv;
  }
  if (mass < 97 || mass > 103 || vol <= 0) return null;
  return mass / vol;
}

const liquidInfo = new Map();
const bySub = new Map();
for (const f of d.foods) {
  if (!isLiquid(f)) continue;
  const rho = estimate(f);
  const sub = (f.category || []).join(" > ");
  liquidInfo.set(f.ciqual_id, { rho, sub });
  if (rho !== null) { if (!bySub.has(sub)) bySub.set(sub, []); bySub.get(sub).push(rho); }
}
const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

const foods = d.foods.map((f) => {
  const out = {
    ciqual_id: f.ciqual_id,
    name_fr: f.name_fr,
    energy_per_100g: { kcal: f.energy_per_100g ? f.energy_per_100g.kcal ?? null : null },
  };
  const li = liquidInfo.get(f.ciqual_id);
  if (li) {
    if (li.rho !== null) out.liquid = { g_per_ml: Math.round(li.rho * 1000) / 1000, method: "composition" };
    else if (bySub.has(li.sub)) out.liquid = { g_per_ml: Math.round(median(bySub.get(li.sub)) * 1000) / 1000, method: "categorie" };
  }
  return out;
});

const out = {
  dataset: d.dataset,
  publisher: d.publisher,
  version: d.version,
  source_url: d.source_url,
  license: d.license,
  attribution: d.attribution,
  count: foods.length,
  calorie_field: d.calorie_field,
  note: "Version allégée : ciqual_id, name_fr et energy_per_100g.kcal sont conservés sans modification. Champ ajouté pour les liquides : liquid.g_per_ml, masse volumique ESTIMÉE (voir outils/preparer-donnees.mjs), method = composition ou categorie.",
  foods,
};

const here = dirname(fileURLToPath(import.meta.url));
const dest = resolve(here, "../docs/data/aliments_ciqual_2025.json");
mkdirSync(dirname(dest), { recursive: true });
writeFileSync(dest, JSON.stringify(out));

const types = {};
for (const f of foods) {
  const k = f.energy_per_100g.kcal;
  const t = k === null ? "null" : typeof k;
  types[t] = (types[t] || 0) + 1;
}
console.log(`${foods.length} aliments écrits dans ${dest}`);
console.log("Types de valeurs kcal :", types);
const liq = foods.filter((f) => f.liquid);
const byMethod = {};
for (const f of liq) byMethod[f.liquid.method] = (byMethod[f.liquid.method] || 0) + 1;
console.log(`Liquides avec masse volumique : ${liq.length}`, byMethod, `| liquides sans estimation : ${[...liquidInfo.keys()].length - liq.length}`);
const rhos = liq.map((f) => f.liquid.g_per_ml).sort((a, b) => a - b);
console.log("Masse volumique min / max :", rhos[0], rhos[rhos.length - 1]);
