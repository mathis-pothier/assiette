"use strict";

/* =========================================================================
   Assiette — création et sauvegarde de repas (usage personnel, hors ligne)
   Données : Anses, Table Ciqual 2025 (energy_per_100g.kcal)
   Stockage : localStorage du téléphone (aucun serveur, aucun compte)
   ========================================================================= */

const DATA_URL = "data/aliments_ciqual_2025.json";
const MEALS_KEY = "assiette.repas.v1";
const DRAFT_KEY = "assiette.brouillon.v1";
const PROFILES_KEY = "assiette.profils.v1";
const ACTIVE_PROFILE_KEY = "assiette.profil-actif.v1";
const MAX_DAILY_KCAL = 20000;
const MAX_RESULTS = 50;

const state = {
  foods: [],
  foodsStatus: "loading", // loading | ready | error
  foodsError: "",
  meta: null,
  draft: null,
};

const $app = document.getElementById("app");
const $modalRoot = document.getElementById("modal-root");
const $toast = document.getElementById("toast");

/* ---------- Outils ---------- */

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

const nf1 = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const nfPer100 = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });
const nfGrams = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });
const fmtKcal = (n) => nf1.format(n);
const fmtPer100 = (n) => nfPer100.format(n);
const fmtGrams = (n) => nfGrams.format(n);
const fmtDate = (iso) => {
  try { return new Date(iso).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" }); }
  catch { return ""; }
};

function uid() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

function normalize(s) {
  return String(s)
    .toLowerCase()
    .replace(/œ/g, "oe").replace(/æ/g, "ae")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Valeur calorique utilisable : uniquement un nombre fini. Jamais d'estimation. */
function numericKcal(raw) {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
}

/** Libellé expliquant pourquoi la valeur n'est pas disponible (valeur publiée conservée). */
function unavailableNote(raw) {
  if (raw === null || raw === undefined || raw === "") return "non renseignée";
  if (typeof raw === "string") return `« ${raw} » (non chiffrée)`;
  if (typeof raw === "object" && raw && "value" in raw) return `${raw.qualifier || ""} ${raw.value} (valeur seuil)`.trim();
  return "non numérique";
}

/** Quantité saisie : accepte la virgule (clavier iPhone français). Renvoie un nombre, null (vide) ou NaN (invalide). */
function parseGrams(text) {
  const t = String(text ?? "").trim().replace(/\s/g, "").replace(",", ".");
  if (t === "") return null;
  if (!/^\d*\.?\d*$/.test(t) || t === ".") return NaN;
  const n = Number(t);
  return Number.isFinite(n) ? n : NaN;
}
const validGrams = (g) => typeof g === "number" && Number.isFinite(g) && g > 0;

/** calories = quantité (g) × kcal pour 100 g ÷ 100 — sans arrondi intermédiaire. */
function itemKcal(grams, kcalPer100) {
  if (!validGrams(grams) || kcalPer100 === null) return null;
  return (grams * kcalPer100) / 100;
}

function computeTotals(items) {
  let total = 0, missing = 0, invalid = 0, counted = 0;
  for (const it of items) {
    const g = "grams_text" in it ? draftItemGrams(it) : it.grams;
    if (it.kcal_per_100g === null) { missing++; continue; }
    if (!validGrams(g)) { invalid++; continue; }
    total += itemKcal(g, it.kcal_per_100g);
    counted++;
  }
  return { total, missing, invalid, counted };
}

/* ---------- Stockage local ---------- */

function loadMeals() {
  try {
    const arr = JSON.parse(localStorage.getItem(MEALS_KEY) || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}
function saveMeals(meals) {
  localStorage.setItem(MEALS_KEY, JSON.stringify(meals));
}
function getMeal(id) { return loadMeals().find((m) => m.id === id) || null; }

function loadDraft() {
  try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || "null"); } catch { return null; }
}
function persistDraft() {
  if (state.draft) {
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(state.draft)); } catch { /* ignore */ }
  }
}
function clearDraft() {
  state.draft = null;
  localStorage.removeItem(DRAFT_KEY);
}

/* ---------- Profils (apport calorique quotidien saisi par l'utilisateur) ---------- */

function loadProfiles() {
  try {
    const arr = JSON.parse(localStorage.getItem(PROFILES_KEY) || "[]");
    return Array.isArray(arr) ? arr.filter((p) => p && p.id && typeof p.daily_kcal === "number") : [];
  } catch { return []; }
}
function saveProfiles(list) { localStorage.setItem(PROFILES_KEY, JSON.stringify(list)); }
function getActiveProfile() {
  const list = loadProfiles();
  if (!list.length) return null;
  const id = localStorage.getItem(ACTIVE_PROFILE_KEY);
  return list.find((p) => p.id === id) || list[0];
}
function setActiveProfile(id) { localStorage.setItem(ACTIVE_PROFILE_KEY, id); }

/* ---------- Répartition des calories par repas ----------
   Repère indicatif (sans valeur médicale), construit à partir de sources publiques :
   - Anses (2024) : alléger le dîner et les en-cas du soir, redistribuer vers le petit-déjeuner ;
   - Vidal : déjeuner un peu plus du tiers de l'apport du jour, dîner un peu moins ;
   - repères courants : petit-déjeuner 20-25 %, collation environ 10 %.
   Les pourcentages sont modifiables pour chaque profil. */

const MEAL_TYPES = [
  { id: "petit-dejeuner", label: "Petit déjeuner", short: "Petit déj.", icon: "☀️", pct: 25 },
  { id: "dejeuner", label: "Déjeuner", short: "Déjeuner", icon: "🍽️", pct: 35 },
  { id: "encas", label: "Encas", short: "Encas", icon: "🍎", pct: 10 },
  { id: "diner", label: "Dîner", short: "Dîner", icon: "🌙", pct: 30 },
];
const DEFAULT_SPLIT = Object.fromEntries(MEAL_TYPES.map((t) => [t.id, t.pct]));
const mealType = (id) => MEAL_TYPES.find((t) => t.id === id) || null;

function profileSplit(profile) {
  const s = profile && profile.split;
  if (!s) return { ...DEFAULT_SPLIT };
  const ok = MEAL_TYPES.every((t) => typeof s[t.id] === "number" && s[t.id] >= 0);
  const sum = ok ? MEAL_TYPES.reduce((a, t) => a + s[t.id], 0) : 0;
  return ok && Math.abs(sum - 100) < 0.01 ? { ...s } : { ...DEFAULT_SPLIT };
}
/** Cible indicative d'un type de repas pour un profil (kcal). */
function mealTarget(profile, typeId) {
  if (!profile || !mealType(typeId)) return null;
  return (profile.daily_kcal * profileSplit(profile)[typeId]) / 100;
}

/** Bilan : par rapport à la cible du repas si un type est choisi, sinon par rapport à la journée. */
function profileBalance(profile, mealKcal, typeId) {
  if (!profile) return null;
  const target = mealTarget(profile, typeId);
  const ref = target !== null ? target : profile.daily_kcal;
  const remaining = ref - mealKcal;
  return {
    ref,
    byMeal: target !== null,
    remaining,
    over: remaining < 0,
    ratio: ref > 0 ? mealKcal / ref : 0,
    dayRemaining: profile.daily_kcal - mealKcal,
  };
}

/** Anneau de progression. */
function ringSvg(ratio, over) {
  const r = 52, c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(1, ratio));
  return `<svg class="ring" viewBox="0 0 120 120" aria-hidden="true">
    <circle cx="60" cy="60" r="${r}" class="ring-bg"/>
    <circle cx="60" cy="60" r="${r}" class="ring-fg ${over ? "over" : ""}" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${(c * (1 - p)).toFixed(2)}" transform="rotate(-90 60 60)"/>
  </svg>`;
}
const fmtPct = (r) => new Intl.NumberFormat("fr-FR", { style: "percent", maximumFractionDigits: 0 }).format(r);
const fmtInt = (n) => new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 }).format(n);

/** Carte « bilan » : Repas | anneau « reste » | Cible. */
function balanceCardHtml(profile, mealKcal, typeId) {
  if (!profile) {
    return `<div class="card balance-empty" id="balance">
      <div><strong>Aucun profil</strong><br>Créez un profil avec son apport calorique quotidien pour voir ce qu'il reste après ce repas.</div>
      <button class="btn secondary" data-action="new-profile">Créer un profil</button>
    </div>`;
  }
  const b = profileBalance(profile, mealKcal, typeId);
  const t = mealType(typeId);
  const pct = t ? profileSplit(profile)[t.id] : null;
  return `<div class="card balance" id="balance">
    <div class="balance-head">
      <button class="profile-chip" data-action="switch-profile" aria-label="Changer de profil">
        <span class="avatar">${esc(profile.name.trim().charAt(0).toUpperCase() || "?")}</span>
        <span class="pname">${esc(profile.name)}</span><span class="caret">▾</span>
      </button>
      <span class="balance-title">${t ? `${t.icon} ${esc(t.label)} · ${fmtInt(pct)} %` : "Journée entière"}</span>
    </div>
    <div class="balance-row">
      <div class="bcol"><div class="bv">${fmtKcal(mealKcal)}</div><div class="bl">Ce repas</div></div>
      <div class="ring-wrap">
        ${ringSvg(b.ratio, b.over)}
        <div class="ring-center">
          <div class="rv ${b.over ? "over" : ""}">${fmtKcal(Math.abs(b.remaining))}</div>
          <div class="rl">${b.over ? "kcal en trop" : "kcal restantes"}</div>
        </div>
      </div>
      <div class="bcol"><div class="bv">${fmtKcal(b.ref)}</div><div class="bl">${t ? `Cible ${esc(t.short.toLowerCase())}` : "Objectif du jour"}</div></div>
    </div>
    <div class="bar"><div class="bar-fill ${b.over ? "over" : ""}" style="width:${Math.min(100, b.ratio * 100).toFixed(1)}%"></div></div>
    <div class="bar-l">${t
      ? `${fmtPct(b.ratio)} de la cible du ${esc(t.label.toLowerCase())} · journée : ${b.dayRemaining < 0 ? `${fmtKcal(-b.dayRemaining)} kcal en trop` : `reste ${fmtKcal(b.dayRemaining)} kcal`} sur ${fmtKcal(profile.daily_kcal)}`
      : `${fmtPct(b.ratio)} de l'apport quotidien · choisissez le type de repas pour voir sa cible`}</div>
  </div>`;
}

/** Met à jour la carte bilan (saisie en direct). */
function updateBalanceCard(mealKcal, typeId) {
  const card = document.getElementById("balance");
  if (!card) return;
  const tpl = document.createElement("template");
  tpl.innerHTML = balanceCardHtml(getActiveProfile(), mealKcal, typeId).trim();
  const next = tpl.content.firstElementChild;
  // Même type de carte : mise à jour sur place pour que l'anneau et la barre s'animent.
  if (card.classList.contains("balance") && next.classList.contains("balance")) {
    const q = (root, s) => root.querySelector(s);
    q(card, ".balance-title").innerHTML = q(next, ".balance-title").innerHTML;
    const oldCols = card.querySelectorAll(".bcol"), newCols = next.querySelectorAll(".bcol");
    oldCols.forEach((c, i) => { c.innerHTML = newCols[i].innerHTML; });
    const fg = q(card, ".ring-fg"), nfg = q(next, ".ring-fg");
    fg.setAttribute("stroke-dashoffset", nfg.getAttribute("stroke-dashoffset"));
    fg.setAttribute("class", nfg.getAttribute("class"));
    q(card, ".ring-center").innerHTML = q(next, ".ring-center").innerHTML;
    const bar = q(card, ".bar-fill"), nbar = q(next, ".bar-fill");
    bar.className = nbar.className;
    bar.style.width = nbar.style.width;
    q(card, ".bar-l").innerHTML = q(next, ".bar-l").innerHTML;
  } else {
    card.replaceWith(next);
  }
}

/** Sélecteur du type de repas (éditeur). */
function mealTypePickerHtml(selected) {
  const profile = getActiveProfile();
  return `<div class="type-picker" role="radiogroup" aria-label="Type de repas">
    ${MEAL_TYPES.map((t) => {
      const target = mealTarget(profile, t.id);
      return `<button class="type-opt ${selected === t.id ? "on" : ""}" role="radio" aria-checked="${selected === t.id}" data-action="set-type" data-type="${t.id}">
        <span class="ti">${t.icon}</span><span class="tl">${esc(t.short)}</span>${target !== null ? `<span class="tk">${fmtInt(target)} kcal</span>` : ""}
      </button>`;
    }).join("")}
  </div>`;
}

/** Tableau de répartition d'un profil. */
function splitTableHtml(profile) {
  const s = profileSplit(profile);
  return `<div class="split">${MEAL_TYPES.map((t) => `
    <div class="split-row">
      <span class="si">${t.icon}</span><span class="sl">${esc(t.label)}</span>
      <span class="sp">${fmtInt(s[t.id])} %</span><span class="sk">${fmtInt((profile.daily_kcal * s[t.id]) / 100)} kcal</span>
    </div>`).join("")}</div>`;
}

function chooseProfile(after) {
  const list = loadProfiles();
  const active = getActiveProfile();
  showModal({
    title: "Choisir un profil",
    text: "",
    html: `<div class="list">${list.map((p) => `
      <button class="meal-row ${active && p.id === active.id ? "selected" : ""}" data-pick-profile="${esc(p.id)}">
        <div class="info"><div class="n">${esc(p.name)}</div><div class="m">${fmtKcal(p.daily_kcal)} kcal / jour</div></div>
        ${active && p.id === active.id ? `<span class="check">✓</span>` : ""}
      </button>`).join("")}</div>`,
    buttons: [
      { label: "Gérer les profils", cls: "btn secondary", onClick: () => go("#/profils") },
      { label: "Fermer", cls: "btn secondary", onClick: () => {} },
    ],
    onExtraClick: (e) => {
      const b = e.target.closest("[data-pick-profile]");
      if (!b) return false;
      setActiveProfile(b.dataset.pickProfile);
      closeModal();
      if (after) after();
      return true;
    },
  });
}

/** Formulaire de création / modification d'un profil (avec répartition par repas). */
function profileForm(profile, after) {
  const split = profileSplit(profile);
  showModal({
    title: profile ? "Modifier le profil" : "Nouveau profil",
    text: "",
    html: `<label class="field-label" for="pf-name">Nom</label>
      <input id="pf-name" class="text-input" type="text" maxlength="40" autocomplete="off" placeholder="Ex. : Moi" value="${esc(profile ? profile.name : "")}">
      <div class="field-error" id="pf-name-err" hidden>Indiquez un nom.</div>
      <label class="field-label" for="pf-kcal" style="margin-top:14px">Apport calorique quotidien (kcal)</label>
      <input id="pf-kcal" class="text-input" type="text" inputmode="decimal" autocomplete="off" placeholder="Ex. : 2000" value="${profile ? esc(String(profile.daily_kcal).replace(".", ",")) : ""}">
      <div class="field-error" id="pf-kcal-err" hidden>Indiquez un nombre de kcal supérieur à 0.</div>
      <div class="field-label" style="margin-top:16px">Répartition par repas (%)</div>
      <div class="split-form">${MEAL_TYPES.map((t) => `
        <label class="split-field"><span>${t.icon} ${esc(t.short)}</span>
          <span class="pfx"><input type="text" inputmode="numeric" data-split="${t.id}" value="${esc(String(split[t.id]).replace(".", ","))}"><b>%</b></span>
          <small data-split-k="${t.id}"></small>
        </label>`).join("")}</div>
      <div class="split-sum" id="pf-sum"></div>
      <button type="button" class="link-btn small-link" id="pf-reset">Rétablir la répartition conseillée (25 / 35 / 10 / 30)</button>
      <div style="height:10px"></div>`,
    buttons: [
      { label: "Enregistrer", cls: "btn", keepOpen: true, onClick: () => {
        const nameEl = document.getElementById("pf-name");
        const kcalEl = document.getElementById("pf-kcal");
        const name = nameEl.value.trim();
        const kcal = parseGrams(kcalEl.value);
        const okName = !!name;
        const okKcal = typeof kcal === "number" && Number.isFinite(kcal) && kcal > 0 && kcal <= MAX_DAILY_KCAL;
        const s = readSplitForm();
        nameEl.classList.toggle("invalid", !okName);
        kcalEl.classList.toggle("invalid", !okKcal);
        document.getElementById("pf-name-err").hidden = okName;
        document.getElementById("pf-kcal-err").hidden = okKcal;
        if (!okName || !okKcal || !s.ok) { if (!s.ok) toast("La répartition doit totaliser 100 %"); return false; }
        const list = loadProfiles();
        let id;
        if (profile) {
          const p = list.find((x) => x.id === profile.id);
          if (p) { p.name = name; p.daily_kcal = kcal; p.split = s.split; id = p.id; }
        } else {
          id = uid();
          list.push({ id, name, daily_kcal: kcal, split: s.split });
        }
        saveProfiles(list);
        if (!profile) setActiveProfile(id);
        closeModal();
        toast(profile ? "Profil modifié" : "Profil créé");
        if (after) after();
        return true;
      } },
      { label: "Annuler", cls: "btn secondary", onClick: () => {} },
    ],
  });

  const refresh = () => {
    const kcal = parseGrams(document.getElementById("pf-kcal").value);
    const s = readSplitForm();
    for (const t of MEAL_TYPES) {
      const v = s.values[t.id];
      const el = $modalRoot.querySelector(`[data-split-k="${t.id}"]`);
      el.textContent = validGrams(kcal) && Number.isFinite(v) ? `${fmtInt((kcal * v) / 100)} kcal` : "";
      $modalRoot.querySelector(`[data-split="${t.id}"]`).classList.toggle("invalid", !Number.isFinite(v));
    }
    const sumEl = document.getElementById("pf-sum");
    sumEl.textContent = `Total : ${fmtInt(s.sum)} %${s.ok ? " ✓" : " — doit faire 100 %"}`;
    sumEl.classList.toggle("bad", !s.ok);
  };
  $modalRoot.oninput = refresh;
  document.getElementById("pf-reset").addEventListener("click", () => {
    for (const t of MEAL_TYPES) $modalRoot.querySelector(`[data-split="${t.id}"]`).value = String(DEFAULT_SPLIT[t.id]);
    refresh();
  });
  refresh();
  setTimeout(() => document.getElementById(profile ? "pf-kcal" : "pf-name")?.focus(), 50);
}

function readSplitForm() {
  const values = {};
  let sum = 0, valid = true;
  for (const t of MEAL_TYPES) {
    const v = parseGrams($modalRoot.querySelector(`[data-split="${t.id}"]`).value);
    const n = typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100 ? v : NaN;
    values[t.id] = n;
    if (Number.isNaN(n)) valid = false; else sum += n;
  }
  const ok = valid && Math.abs(sum - 100) < 0.01;
  return { ok, sum, values, split: ok ? values : null };
}

/* ---------- Écran : Profils ---------- */

function renderProfiles() {
  const list = loadProfiles();
  const active = getActiveProfile();
  const body = list.length
    ? `<div class="list">${list.map((p) => `
        <div class="profile-row ${active && p.id === active.id ? "selected" : ""}">
          <button class="profile-main" data-action="activate-profile" data-id="${esc(p.id)}">
            <span class="avatar">${esc(p.name.trim().charAt(0).toUpperCase() || "?")}</span>
            <span class="info"><span class="n">${esc(p.name)}</span><span class="m">${fmtKcal(p.daily_kcal)} kcal / jour</span></span>
            ${active && p.id === active.id ? `<span class="badge">Actif</span>` : ""}
          </button>
          ${splitTableHtml(p)}
          <div class="profile-actions">
            <button class="link-btn" data-action="edit-profile" data-id="${esc(p.id)}">Modifier</button>
            <button class="link-btn danger-link" data-action="delete-profile" data-id="${esc(p.id)}">Supprimer</button>
          </div>
        </div>`).join("")}</div>
      <p class="hint small">Touchez un profil pour le rendre actif. Le profil actif sert au calcul des calories restantes.</p>
      <button class="btn secondary add-btn" data-action="new-profile"><span class="icon">＋</span> Ajouter un profil</button>
      ${splitInfoHtml()}`
    : `<div class="empty"><strong>Aucun profil</strong>Créez un profil et indiquez son apport calorique quotidien pour voir, pendant la création d'un repas, combien de calories il lui reste.
        <button class="btn" data-action="new-profile"><span class="icon">＋</span> Créer un profil</button></div>`;
  $app.innerHTML = `<div class="screen">
    ${topbar("Profils", `<button class="link-btn" data-action="back">‹ Retour</button>`)}
    <main class="content">${body}</main>
  </div>`;
}

function splitInfoHtml() {
  return `<details class="info-box">
    <summary>D'où vient la répartition 25 / 35 / 10 / 30 ?</summary>
    <p>C'est un repère indicatif, à titre d'information, pas un conseil médical. Il reprend les grandes lignes de sources publiques :</p>
    <ul>
      <li><b>Anses (2024)</b> : dîner plutôt léger et pris tôt, en déplaçant une partie des calories du soir vers le petit déjeuner.</li>
      <li><b>Vidal</b> : déjeuner un peu plus du tiers de l'apport du jour, dîner un peu moins.</li>
      <li>Repères courants : petit déjeuner autour de 20 à 25 %, collation autour de 10 %.</li>
    </ul>
    <p>Vous pouvez ajuster ces pourcentages dans « Modifier » ; leur total doit faire 100 %.</p>
  </details>`;
}

function deleteProfile(id) {
  const p = loadProfiles().find((x) => x.id === id);
  if (!p) return;
  showModal({
    title: `Supprimer le profil « ${esc(p.name)} » ?`,
    text: "Les repas enregistrés ne sont pas supprimés.",
    buttons: [
      { label: "Supprimer", cls: "btn danger-solid", onClick: () => {
        saveProfiles(loadProfiles().filter((x) => x.id !== id));
        if (localStorage.getItem(ACTIVE_PROFILE_KEY) === id) localStorage.removeItem(ACTIVE_PROFILE_KEY);
        renderProfiles();
        toast("Profil supprimé");
      } },
      { label: "Annuler", cls: "btn secondary", onClick: () => {} },
    ],
  });
}

/* ---------- Unités « à la pièce » ----------
   Le fichier Ciqual ne contient aucun poids unitaire. Les poids ci-dessous sont des
   repères indicatifs, sourcés, modifiables ; chacun peut aussi définir son propre
   poids par pièce pour n'importe quel aliment. Le calcul reste toujours :
   grammes = nombre × poids d'une pièce, puis grammes × kcal/100 g ÷ 100.

   Œufs : calibres de commercialisation UE (S < 53 g, M 53–63 g, L 63–73 g, XL ≥ 73 g,
   poids avec coquille) ; la coquille représente environ 10 % du poids (INRAE).
   Valeur retenue = milieu du calibre × 0,9 (partie consommée), arrondie.
   Yaourts : format de pot courant de 125 g (à vérifier sur l'emballage). */

const UNITS_KEY = "assiette.unites.v1";

const EGG_IDS = ["22000", "22010", "22011", "22014", "22505"]; // œuf cru, dur, poché, à la coque, au plat sans MG
const EGG_UNITS = [
  { id: "oeuf-s", label: "œuf petit (S)", grams: 43, note: "calibre S, moins de 53 g avec coquille" },
  { id: "oeuf-m", label: "œuf moyen (M)", grams: 52, note: "calibre M, 53 à 63 g avec coquille" },
  { id: "oeuf-l", label: "œuf gros (L)", grams: 61, note: "calibre L, 63 à 73 g avec coquille" },
  { id: "oeuf-xl", label: "œuf très gros (XL)", grams: 68, note: "calibre XL, 73 g ou plus avec coquille" },
];
const YOGURT_UNITS = [
  { id: "pot-125", label: "pot de 125 g", grams: 125, note: "format courant, vérifiez l'emballage" },
];

/** Infos liquide d'un aliment (masse volumique estimée), depuis l'aliment ou sa copie. */
function liquidOf(food) {
  if (food.liquid && validGrams(food.liquid.g_per_ml)) return food.liquid;
  const id = String(food.ciqual_id ?? food.id ?? "");
  const f = state.foods.find((x) => x.id === id);
  return f && f.liquid ? f.liquid : null;
}
function clUnit(liquid) {
  return { id: "cl", label: "cl", grams: 10 * liquid.g_per_ml, volume: true, g_per_ml: liquid.g_per_ml,
    note: liquid.method === "composition" ? "masse volumique estimée d'après sa composition Ciqual" : "masse volumique estimée d'après sa catégorie Ciqual" };
}

/** Cuillère à soupe : 15 ml (cuillerée métrique) × masse volumique estimée. */
function spoonUnit(liquid) {
  return { id: "cas", label: "c. à soupe", grams: 15 * liquid.g_per_ml, ml: 15, g_per_ml: liquid.g_per_ml,
    note: "cuillère à soupe de 15 ml (mesure rase)" };
}

function builtinUnits(food) {
  if (!food) return [];
  const liquid = liquidOf(food);
  // huiles : cuillère à soupe (15 ml, cuillerée métrique) en premier, puis cl
  if (liquid && /^huile/.test(normalize(food.name))) return [spoonUnit(liquid), clUnit(liquid)];
  if (liquid) return [clUnit(liquid)];
  if (EGG_IDS.includes(String(food.ciqual_id))) return EGG_UNITS;
  if (/^yaourt/.test(normalize(food.name))) return YOGURT_UNITS;
  return [];
}

function loadCustomUnits() {
  try { const o = JSON.parse(localStorage.getItem(UNITS_KEY) || "{}"); return o && typeof o === "object" ? o : {}; }
  catch { return {}; }
}
function customUnit(ciqualId) {
  const u = loadCustomUnits()[String(ciqualId)];
  return u && validGrams(u.grams) && u.label ? { id: "perso", label: u.label, grams: u.grams, note: "votre poids", custom: true } : null;
}
function saveCustomUnit(ciqualId, label, grams) {
  const all = loadCustomUnits();
  all[String(ciqualId)] = { label, grams };
  localStorage.setItem(UNITS_KEY, JSON.stringify(all));
}
function deleteCustomUnit(ciqualId) {
  const all = loadCustomUnits();
  delete all[String(ciqualId)];
  localStorage.setItem(UNITS_KEY, JSON.stringify(all));
}

/** Unités disponibles pour un aliment (poids personnel en premier). */
function unitsFor(food) {
  const c = customUnit(food.ciqual_id);
  const b = builtinUnits(food);
  // liquides : cl en premier
  return b.some((u) => u.volume) ? [...b, ...(c ? [c] : [])] : [...(c ? [c] : []), ...b];
}
const unitSnapshot = (u) => (u ? { id: u.id, label: u.label, grams: u.grams, ...(u.volume ? { volume: true, g_per_ml: u.g_per_ml } : {}), ...(u.ml ? { ml: u.ml, g_per_ml: u.g_per_ml } : {}) } : null);

/** Grammes effectifs d'un ingrédient du brouillon (pièces converties en grammes). */
function draftItemGrams(it) {
  const q = parseGrams(it.grams_text);
  if (!it.unit) return q;
  if (!validGrams(q)) return q;
  return q * it.unit.grams;
}

function fmtCount(n) { return new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 }).format(n); }
function unitPhrase(count, unit) { return unit.volume ? `${fmtCount(count)} cl` : `${fmtCount(count)} × ${unit.label}`; }
const fmtRho = (r) => new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 3 }).format(r);
/** kcal pour 10 cl d'un liquide (affichage). */
function per10cl(kcal100g, liquid) { return kcal100g === null || !liquid ? null : (kcal100g * 10 * liquid.g_per_ml * 10) / 100; }

/** Formulaire « mon poids par pièce » pour un aliment. */
function unitForm(item, after) {
  const existing = customUnit(item.ciqual_id);
  showModal({
    title: existing ? "Modifier mon poids par pièce" : "Définir un poids par pièce",
    text: `Pour « ${esc(item.name)} ». Pesez une pièce une fois (ou lisez l'emballage) : l'application s'en souviendra.`,
    html: `<label class="field-label" for="uf-label">Nom de la pièce</label>
      <input id="uf-label" class="text-input" type="text" maxlength="30" autocomplete="off" placeholder="Ex. : tranche, pièce, carré" value="${esc(existing ? existing.label : "pièce")}">
      <div class="field-error" id="uf-label-err" hidden>Indiquez un nom.</div>
      <label class="field-label" for="uf-grams" style="margin-top:14px">Poids d'une pièce (g, partie mangée)</label>
      <input id="uf-grams" class="text-input" type="text" inputmode="decimal" autocomplete="off" placeholder="Ex. : 25" value="${existing ? esc(String(existing.grams).replace(".", ",")) : ""}">
      <div class="field-error" id="uf-grams-err" hidden>Indiquez un poids supérieur à 0.</div>
      <div style="height:18px"></div>`,
    buttons: [
      { label: "Enregistrer", cls: "btn", keepOpen: true, onClick: () => {
        const labelEl = document.getElementById("uf-label");
        const gramsEl = document.getElementById("uf-grams");
        const label = labelEl.value.trim();
        const grams = parseGrams(gramsEl.value);
        const okL = !!label, okG = validGrams(grams) && grams <= 5000;
        labelEl.classList.toggle("invalid", !okL);
        gramsEl.classList.toggle("invalid", !okG);
        document.getElementById("uf-label-err").hidden = okL;
        document.getElementById("uf-grams-err").hidden = okG;
        if (!okL || !okG) return false;
        saveCustomUnit(item.ciqual_id, label, grams);
        closeModal();
        toast("Poids par pièce enregistré");
        after(customUnit(item.ciqual_id));
        return true;
      } },
      ...(existing ? [{ label: "Supprimer mon poids", cls: "btn danger", onClick: () => { deleteCustomUnit(item.ciqual_id); toast("Poids par pièce supprimé"); after(null); } }] : []),
      { label: "Annuler", cls: "btn secondary", onClick: () => after(undefined) },
    ],
  });
  setTimeout(() => document.getElementById("uf-grams")?.focus(), 50);
}

/* ---------- Données Ciqual ---------- */

async function loadFoods() {
  try {
    const res = await fetch(DATA_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const d = await res.json();
    if (!Array.isArray(d.foods)) throw new Error("clé « foods » absente");
    state.meta = d;
    state.foods = d.foods
      .filter((f) => f && f.ciqual_id != null && f.name_fr)
      .map((f) => {
        const raw = f.energy_per_100g ? f.energy_per_100g.kcal : null;
        const kcal = numericKcal(raw);
        return {
          id: String(f.ciqual_id),
          name: f.name_fr,
          kcal,
          note: kcal === null ? unavailableNote(raw) : "",
          norm: normalize(f.name_fr),
          liquid: f.liquid && validGrams(f.liquid.g_per_ml) ? { g_per_ml: f.liquid.g_per_ml, method: f.liquid.method } : null,
        };
      });
    state.foodsStatus = "ready";
  } catch (e) {
    state.foodsStatus = "error";
    state.foodsError = String(e && e.message ? e.message : e);
  }
  refreshSearchResults();
  if (currentRoute().name === "home") render();
}

function searchFoods(query) {
  const words = normalize(query).split(" ").filter(Boolean);
  if (!words.length) return { list: [], more: false };
  const hits = [];
  for (const f of state.foods) {
    let ok = true;
    for (const w of words) if (!f.norm.includes(w)) { ok = false; break; }
    if (!ok) continue;
    let score = 2;
    if (f.norm.startsWith(words[0])) score = 0;
    else if (f.norm.includes(" " + words[0])) score = 1;
    hits.push({ f, score });
  }
  hits.sort((a, b) => a.score - b.score || a.f.name.length - b.f.name.length || a.f.name.localeCompare(b.f.name, "fr"));
  return { list: hits.slice(0, MAX_RESULTS).map((h) => h.f), more: hits.length > MAX_RESULTS, count: hits.length };
}

/* ---------- Navigation ---------- */

function currentRoute() {
  const h = location.hash.replace(/^#\/?/, "");
  if (h === "" ) return { name: "home" };
  if (h === "editer") return { name: "editor" };
  if (h === "repas") return { name: "list" };
  if (h === "profils") return { name: "profiles" };
  const m = h.match(/^repas\/(.+)$/);
  if (m) return { name: "detail", id: decodeURIComponent(m[1]) };
  return { name: "home" };
}
function go(hash, replace = false) {
  if (replace) location.replace(hash); else location.hash = hash;
}

function render() {
  closeModal();
  closeSearch();
  const r = currentRoute();
  if (r.name === "home") renderHome();
  else if (r.name === "editor") renderEditor();
  else if (r.name === "list") renderList();
  else if (r.name === "detail") renderDetail(r.id);
  else if (r.name === "profiles") renderProfiles();
  // Animation d'entrée (uniquement lors d'un changement d'écran).
  const screen = $app.querySelector(".screen");
  if (screen) {
    screen.classList.add("enter");
    setTimeout(() => screen.classList.remove("enter"), 900);
  }
  window.scrollTo(0, 0);
}

/** Ré-affiche l'écran courant sans revenir en haut de page (après un changement de profil). */
function rerenderInPlace() {
  const y = window.scrollY;
  const r = currentRoute();
  if (r.name === "editor") renderEditor();
  else if (r.name === "detail") renderDetail(r.id);
  else if (r.name === "profiles") renderProfiles();
  else if (r.name === "home") renderHome();
  window.scrollTo(0, y);
}
window.addEventListener("hashchange", render);

function topbar(title, left = "", right = "") {
  return `<header class="topbar">
    <div class="side">${left}</div>
    <h1>${esc(title)}</h1>
    <div class="side right">${right}</div>
  </header>`;
}

/* ---------- Écran : Accueil ---------- */

function renderHome() {
  const n = loadMeals().length;
  const active = getActiveProfile();
  const meta = state.meta;
  const credit = meta
    ? `Données : ${esc(meta.publisher || "Anses")}, ${esc(meta.dataset || "Table Ciqual")}${meta.version ? " (version du " + esc(meta.version) + ")" : ""} — ${esc(meta.license || "")}`
    : state.foodsStatus === "error"
      ? `<span class="na">Fichier d'aliments introuvable (${esc(DATA_URL)}).</span>`
      : "Chargement des aliments…";
  $app.innerHTML = `<div class="screen home">
    <div class="hero">
      <div class="logo"><span></span></div>
      <h1>Assiette</h1>
      <p>Composez vos repas, voyez leurs calories.</p>
    </div>
    <div class="actions">
      <button class="btn" data-action="create"><span class="icon">＋</span> Créer un repas</button>
      <button class="btn secondary" data-action="list">Mes repas enregistrés${n ? ` (${n})` : ""}</button>
      <button class="btn secondary" data-action="profiles">${active ? `Profil : ${esc(active.name)} · ${fmtKcal(active.daily_kcal)} kcal/j` : "Profils"}</button>
    </div>
    <div class="credits">${credit}</div>
  </div>`;
}

/* ---------- Brouillon (repas en cours de création / modification) ---------- */

function draftHasContent(d) {
  return d && (d.dirty || (!d.id && ((d.name || "").trim() || (d.items || []).length)));
}

function newDraftFromMeal(meal, asCopy) {
  return {
    id: asCopy ? null : meal.id,
    name: asCopy ? `${meal.name} (copie)` : meal.name,
    meal_type: mealType(meal.meal_type) ? meal.meal_type : null,
    dirty: false,
    items: meal.items.map((it) => ({
      key: uid(),
      ciqual_id: it.ciqual_id,
      name: it.name,
      kcal_per_100g: numericKcal(it.kcal_per_100g),
      kcal_note: it.kcal_note || "",
      liquid: it.liquid || null,
      unit: it.unit && validGrams(it.unit.grams) && validGrams(it.count) ? unitSnapshot(it.unit) : null,
      grams_text: it.unit && validGrams(it.unit.grams) && validGrams(it.count)
        ? String(it.count).replace(".", ",")
        : validGrams(it.grams) ? String(it.grams).replace(".", ",") : "",
    })),
  };
}

/** Ouvre l'éditeur avec un nouveau brouillon, en demandant si un autre brouillon non enregistré existe. */
function startDraft(draft) {
  const existing = loadDraft();
  const open = (d) => { state.draft = d; persistDraft(); go("#/editer"); if (currentRoute().name === "editor") renderEditor(); };
  if (existing && draftHasContent(existing)) {
    const label = (existing.name || "").trim() ? `« ${existing.name.trim()} »` : "sans nom";
    showModal({
      title: "Un repas n'a pas été enregistré",
      text: `Le repas ${esc(label)} est en cours ${existing.id ? "de modification" : "de création"}.`,
      buttons: [
        { label: "Le reprendre", cls: "btn", onClick: () => open(existing) },
        { label: "L'abandonner", cls: "btn danger", onClick: () => open(draft) },
      ],
    });
  } else {
    open(draft);
  }
}

/* ---------- Écran : Création / modification ---------- */

function ensureDraft() {
  if (!state.draft) state.draft = loadDraft() || { id: null, name: "", items: [], dirty: false };
  return state.draft;
}

function renderEditor() {
  const d = ensureDraft();
  persistDraft();
  const itemsHtml = d.items.length
    ? `<div class="list" id="items">${d.items.map(itemHtml).join("")}</div>`
    : `<div class="empty"><strong>Aucun ingrédient pour l'instant</strong>Ajoutez un premier aliment pour commencer à composer le repas.</div>`;

  $app.innerHTML = `<div class="screen">
    ${topbar(d.id ? "Modifier le repas" : "Nouveau repas", `<button class="link-btn" data-action="cancel-edit">Annuler</button>`)}
    <main class="content with-bar">
      <div class="card">
        <label class="field-label" for="meal-name">Nom du repas</label>
        <input id="meal-name" class="text-input" type="text" placeholder="Ex. : Pâtes au poulet" value="${esc(d.name)}" autocomplete="off" enterkeyhint="done" maxlength="120">
        <div class="field-error" id="name-error" hidden>Donnez un nom au repas.</div>
      </div>
      <div class="section-title">Type de repas</div>
      <div id="type-picker">${mealTypePickerHtml(d.meal_type)}</div>
      ${balanceCardHtml(getActiveProfile(), computeTotals(d.items).total, d.meal_type)}
      <div class="section-title">Ingrédients</div>
      ${itemsHtml}
      <div id="missing-notice"></div>
      <button class="btn secondary add-btn" data-action="open-search"><span class="icon">＋</span> Ajouter un ingrédient</button>
    </main>
    <div class="bottombar"><div class="inner">
      <div class="sum"><div class="l">Total du repas</div><div class="v" id="total-v"></div></div>
      ${getActiveProfile() ? `<div class="sum rest"><div class="l" id="rest-l">Reste</div><div class="v" id="rest-v"></div></div>` : ""}
      <button class="btn" data-action="save">Enregistrer</button>
    </div></div>
  </div>`;
  updateEditorTotals();
}

/** Sélecteur d'unité d'un ingrédient (g ou pièces). */
function unitSelectHtml(it) {
  const units = unitsFor(it);
  const list = [...units];
  if (it.unit && !list.some((u) => u.id === it.unit.id && u.grams === it.unit.grams)) {
    list.unshift({ ...it.unit, id: "__snap", label: `${it.unit.label} (${fmtGrams(it.unit.grams)} g, enregistré)` });
  }
  const sel = it.unit ? (list.find((u) => u.id === it.unit.id && u.grams === it.unit.grams) || list[0]).id : "g";
  const hasCustom = units.some((u) => u.custom);
  return `<select class="unit-select" data-unit="${esc(it.key)}" aria-label="Unité">
    <option value="g" ${sel === "g" ? "selected" : ""}>g</option>
    ${list.map((u) => `<option value="${esc(u.id)}" ${sel === u.id ? "selected" : ""}>${esc(u.label)}${u.id === "__snap" || u.volume ? "" : u.ml ? ` · ${u.ml} ml` : ` · ${fmtGrams(u.grams)} g`}</option>`).join("")}
    <option value="__define">${hasCustom ? "✎ Modifier mon poids par pièce…" : "＋ Mon poids par pièce…"}</option>
  </select>`;
}

function setItemUnit(it, unit) {
  const before = draftItemGrams(it);
  if (!unit) {
    if (it.unit) it.grams_text = validGrams(before) ? String(Math.round(before * 10) / 10).replace(".", ",") : "100";
    it.unit = null;
  } else {
    // même quantité conservée : conversion via les grammes (arrondie au dixième)
    const conv = validGrams(before) ? Math.round((before / unit.grams) * 10) / 10 : 0;
    it.grams_text = conv > 0 ? String(conv).replace(".", ",") : unit.volume ? "10" : "1";
    it.unit = unitSnapshot(unit);
  }
}

function onUnitChange(sel) {
  const d = state.draft;
  const it = d && d.items.find((x) => x.key === sel.dataset.unit);
  if (!it) return;
  const y = window.scrollY;
  const done = () => { markDirty(); renderEditor(); window.scrollTo(0, y); };
  const v = sel.value;
  if (v === "__define") {
    unitForm(it, (u) => {
      if (u) setItemUnit(it, u);
      else if (u === null && it.unit && it.unit.id === "perso") setItemUnit(it, null);
      done();
    });
    return;
  }
  if (v === "g") setItemUnit(it, null);
  else if (v !== "__snap") setItemUnit(it, unitsFor(it).find((u) => u.id === v));
  done();
}

$app.addEventListener("change", (e) => {
  if (e.target.dataset && e.target.dataset.unit) onUnitChange(e.target);
});

function itemHtml(it) {
  const per100 = it.kcal_per_100g !== null
    ? `${fmtPer100(it.kcal_per_100g)} kcal / 100 g${liquidOf(it) ? ` · ≈ ${fmtKcal(per10cl(it.kcal_per_100g, liquidOf(it)))} kcal / 10 cl` : ""}`
    : `Valeur calorique non disponible : ${esc(it.kcal_note || "non renseignée")}`;
  const g = parseGrams(it.grams_text);
  const invalid = it.grams_text.trim() !== "" && !validGrams(g);
  return `<div class="ingredient" data-key="${esc(it.key)}">
    <div class="row1">
      <div style="flex:1;min-width:0">
        <div class="name">${esc(it.name)}</div>
        <div class="per100 ${it.kcal_per_100g === null ? "na" : ""}">${per100}</div>
      </div>
      <button class="remove-btn" data-action="remove-item" data-key="${esc(it.key)}" aria-label="Retirer ${esc(it.name)}">×</button>
    </div>
    <div class="row2">
      <label class="qty">
        <input type="text" inputmode="decimal" enterkeyhint="done" autocomplete="off" data-qty="${esc(it.key)}" value="${esc(it.grams_text)}" class="${invalid ? "invalid" : ""}" aria-label="Quantité de ${esc(it.name)} (${it.unit ? "nombre de pièces" : "grammes"})" placeholder="0">
      </label>
      ${unitSelectHtml(it)}
      <div class="item-kcal" data-kcal="${esc(it.key)}"></div>
    </div>
    <div class="conv" data-conv="${esc(it.key)}"></div>
  </div>`;
}

function updateEditorTotals() {
  const d = state.draft;
  if (!d) return;
  for (const it of d.items) {
    const el = $app.querySelector(`[data-kcal="${CSS.escape(it.key)}"]`);
    if (!el) continue;
    const g = draftItemGrams(it);
    const conv = $app.querySelector(`[data-conv="${CSS.escape(it.key)}"]`);
    if (conv) conv.textContent = it.unit
      ? (it.unit.volume
        ? (validGrams(g) ? `${unitPhrase(parseGrams(it.grams_text), it.unit)} × 10 ml × ${fmtRho(it.unit.g_per_ml)} g/ml = ${fmtGrams(g)} g` : `1 cl ≈ ${fmtGrams(it.unit.grams)} g (masse volumique estimée ${fmtRho(it.unit.g_per_ml)} g/ml)`)
        : it.unit.ml
          ? (validGrams(g) ? `${unitPhrase(parseGrams(it.grams_text), it.unit)} (${it.unit.ml} ml × ${fmtRho(it.unit.g_per_ml)} g/ml = ${fmtGrams(it.unit.grams)} g) = ${fmtGrams(g)} g` : `1 ${it.unit.label} = ${it.unit.ml} ml ≈ ${fmtGrams(it.unit.grams)} g`)
          : (validGrams(g) ? `${unitPhrase(parseGrams(it.grams_text), it.unit)} (${fmtGrams(it.unit.grams)} g) = ${fmtGrams(g)} g` : `1 ${it.unit.label} = ${fmtGrams(it.unit.grams)} g`))
      : "";
    if (it.kcal_per_100g === null) {
      el.className = "item-kcal na"; el.textContent = "non comptée";
    } else if (!validGrams(g)) {
      el.className = "item-kcal na"; el.textContent = g === null ? "quantité ?" : "quantité invalide";
    } else {
      el.className = "item-kcal";
      el.innerHTML = `${fmtKcal(itemKcal(g, it.kcal_per_100g))}<small>kcal</small>`;
    }
  }
  const t = computeTotals(d.items);
  const tv = document.getElementById("total-v");
  if (tv) {
    const txt = `${fmtKcal(t.total)} kcal`;
    if (tv.textContent !== txt) {
      tv.textContent = txt;
      tv.classList.remove("bump"); void tv.offsetWidth; tv.classList.add("bump");
    }
  }
  const profile = getActiveProfile();
  const rv = document.getElementById("rest-v");
  if (profile && rv) {
    const b = profileBalance(profile, t.total, d.meal_type);
    const tl = mealType(d.meal_type);
    rv.textContent = `${b.over ? "−" : ""}${fmtKcal(Math.abs(b.remaining))} kcal`;
    rv.classList.toggle("over", b.over);
    document.getElementById("rest-l").textContent = tl ? (b.over ? `En trop · ${tl.short.toLowerCase()}` : `Reste · ${tl.short.toLowerCase()}`) : (b.over ? `Dépassement · jour` : `Reste · jour`);
  }
  updateBalanceCard(t.total, d.meal_type);
  const notice = document.getElementById("missing-notice");
  if (notice) {
    const msgs = [];
    if (t.missing) msgs.push(`${t.missing} ingrédient${t.missing > 1 ? "s" : ""} sans valeur calorique disponible dans le fichier Ciqual : non compté${t.missing > 1 ? "s" : ""} dans le total.`);
    if (t.invalid) msgs.push(`${t.invalid} quantité${t.invalid > 1 ? "s" : ""} à compléter ou corriger (nombre supérieur à 0).`);
    notice.innerHTML = msgs.length ? `<div class="notice">${msgs.map(esc).join("<br>")}</div>` : "";
  }
}

function markDirty() { state.draft.dirty = true; persistDraft(); }

$app.addEventListener("input", (e) => {
  const t = e.target;
  if (!state.draft || currentRoute().name !== "editor") return;
  if (t.id === "meal-name") {
    state.draft.name = t.value;
    t.classList.remove("invalid");
    document.getElementById("name-error").hidden = true;
    markDirty();
  } else if (t.dataset.qty) {
    const it = state.draft.items.find((x) => x.key === t.dataset.qty);
    if (!it) return;
    it.grams_text = t.value;
    const g = parseGrams(t.value);
    t.classList.toggle("invalid", t.value.trim() !== "" && !validGrams(g));
    markDirty();
    updateEditorTotals();
  }
});

$app.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.target.id === "meal-name" || e.target.dataset.qty)) e.target.blur();
});

$app.addEventListener("focusin", (e) => {
  if (e.target.dataset && e.target.dataset.qty) setTimeout(() => e.target.select(), 0);
});

function addFood(f) {
  const d = ensureDraft();
  const item = {
    key: uid(),
    ciqual_id: f.id,
    name: f.name,
    kcal_per_100g: f.kcal,
    kcal_note: f.note,
    liquid: f.liquid,
    grams_text: "100",
    unit: null,
  };
  const units = unitsFor({ ciqual_id: f.id, name: f.name });
  if (units.length) {
    const def = units.find((u) => u.id === "oeuf-m") || units[0];
    item.unit = unitSnapshot(def);
    item.grams_text = def.volume ? "10" : "1";
  }
  d.items.push(item);
  markDirty();
  closeSearch();
  renderEditor();
  const input = $app.querySelector(`[data-qty="${CSS.escape(item.key)}"]`);
  if (input) {
    const card = input.closest(".ingredient");
    card.classList.add("just-added");
    card.scrollIntoView({ block: "center" });
    input.focus();
    input.select();
  }
  toast(`${f.name} ajouté — saisissez la quantité`);
}

function removeItem(key) {
  const d = state.draft;
  d.items = d.items.filter((x) => x.key !== key);
  markDirty();
  renderEditor();
}

function cancelEdit() {
  const d = state.draft;
  const leave = () => { const id = d && d.id; clearDraft(); go(id && getMeal(id) ? `#/repas/${encodeURIComponent(id)}` : "#/", true); };
  if (d && d.dirty) {
    showModal({
      title: "Abandonner les modifications ?",
      text: "Les changements non enregistrés seront perdus.",
      buttons: [
        { label: "Abandonner", cls: "btn danger-solid", onClick: leave },
        { label: "Continuer l'édition", cls: "btn secondary", onClick: () => {} },
      ],
    });
  } else leave();
}

function saveDraft() {
  const d = state.draft;
  const name = (d.name || "").trim();
  if (!name) {
    const input = document.getElementById("meal-name");
    input.classList.add("invalid");
    document.getElementById("name-error").hidden = false;
    input.scrollIntoView({ block: "center" });
    input.focus();
    toast("Donnez un nom au repas");
    return;
  }
  if (!d.items.length) { toast("Ajoutez au moins un ingrédient"); return; }
  const bad = d.items.find((it) => !validGrams(parseGrams(it.grams_text)));
  if (bad) {
    const input = $app.querySelector(`[data-qty="${CSS.escape(bad.key)}"]`);
    if (input) { input.classList.add("invalid"); input.closest(".ingredient").scrollIntoView({ block: "center" }); input.focus(); }
    toast("Indiquez une quantité en grammes (supérieure à 0) pour chaque ingrédient");
    return;
  }

  const items = d.items.map((it) => {
    const grams = draftItemGrams(it);
    const count = it.unit ? parseGrams(it.grams_text) : null;
    return {
      ciqual_id: it.ciqual_id,             // identifiant Ciqual
      name: it.name,                       // copie du nom au moment de l'enregistrement
      kcal_per_100g: it.kcal_per_100g,     // copie de la valeur utilisée (null si indisponible)
      kcal_note: it.kcal_per_100g === null ? (it.kcal_note || "non renseignée") : "",
      liquid: liquidOf(it),                 // masse volumique estimée utilisée (liquides)
      grams,                               // grammes effectifs utilisés pour le calcul
      unit: it.unit ? unitSnapshot(it.unit) : null, // copie du poids par pièce utilisé
      count,                               // nombre de pièces (null si saisi en grammes)
      kcal: itemKcal(grams, it.kcal_per_100g), // non arrondi
    };
  });
  const totals = computeTotals(items);
  const now = new Date().toISOString();
  const meals = loadMeals();
  let meal = d.id ? meals.find((m) => m.id === d.id) : null;
  if (meal) {
    Object.assign(meal, { name, meal_type: d.meal_type || null, items, total_kcal: totals.total, missing_kcal_count: totals.missing, updatedAt: now });
  } else {
    meal = { id: uid(), name, meal_type: d.meal_type || null, items, total_kcal: totals.total, missing_kcal_count: totals.missing, createdAt: now, updatedAt: now };
    meals.push(meal);
  }
  try {
    saveMeals(meals);
  } catch (e) {
    toast("Impossible d'enregistrer : stockage du téléphone indisponible");
    return;
  }
  clearDraft();
  go(`#/repas/${encodeURIComponent(meal.id)}`, true);
  toast("Repas enregistré");
}

/* ---------- Recherche d'ingrédients (plein écran) ---------- */

let searchEl = null;

function openSearch() {
  closeSearch();
  searchEl = document.createElement("div");
  searchEl.className = "search-sheet";
  searchEl.innerHTML = `
    <div class="search-head">
      <div class="top"><strong>Ajouter un ingrédient</strong><button class="link-btn" data-action="close-search">Fermer</button></div>
      <div class="search-box">
        <span class="mag">⌕</span>
        <input class="text-input" id="search-input" type="search" placeholder="Rechercher un aliment" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="search">
      </div>
    </div>
    <div class="results" id="results"></div>`;
  document.body.appendChild(searchEl);
  document.body.style.overflow = "hidden";
  const input = searchEl.querySelector("#search-input");
  input.addEventListener("input", refreshSearchResults);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") input.blur(); });
  searchEl.addEventListener("click", (e) => {
    const b = e.target.closest("[data-action]");
    if (!b) return;
    if (b.dataset.action === "close-search") closeSearch();
    if (b.dataset.action === "pick") {
      const f = state.foods.find((x) => x.id === b.dataset.id);
      if (f) addFood(f);
    }
  });
  refreshSearchResults();
  input.focus();
}

function closeSearch() {
  if (searchEl) { searchEl.remove(); searchEl = null; document.body.style.overflow = ""; }
}

function refreshSearchResults() {
  if (!searchEl) return;
  const box = searchEl.querySelector("#results");
  const q = searchEl.querySelector("#search-input").value;
  if (state.foodsStatus === "loading") { box.innerHTML = `<div class="hint">Chargement des aliments…</div>`; return; }
  if (state.foodsStatus === "error") {
    box.innerHTML = `<div class="hint"><span class="na">Impossible de lire le fichier d'aliments</span><br>(${esc(DATA_URL)} — ${esc(state.foodsError)})</div>`;
    return;
  }
  if (!q.trim()) {
    box.innerHTML = `<div class="hint">Tapez le nom d'un aliment, par exemple « riz », « poulet » ou « tomate ».<br><br>${state.foods.length} aliments disponibles.</div>`;
    return;
  }
  const { list, more, count } = searchFoods(q);
  if (!list.length) { box.innerHTML = `<div class="hint">Aucun aliment trouvé pour « ${esc(q.trim())} ».<br>Essayez un autre mot ou une orthographe plus simple.</div>`; return; }
  box.innerHTML = list.map((f) => `
    <button class="result" data-action="pick" data-id="${esc(f.id)}">
      <div class="info">
        <div class="n">${esc(f.name)}</div>
        <div class="k ${f.kcal === null ? "na" : ""}">${f.kcal !== null ? `${fmtPer100(f.kcal)} kcal / 100 g` : `kcal non disponible (${esc(f.note)})`}${f.liquid && f.kcal !== null ? ` · ≈ ${fmtKcal(per10cl(f.kcal, f.liquid))} kcal / 10 cl` : ""}${f.liquid ? ` · <span class="piece-tag">${/^huile/.test(f.norm) ? "en c. à soupe ou cl" : "en cl"}</span>` : unitsFor({ ciqual_id: f.id, name: f.name }).length ? ` · <span class="piece-tag">à la pièce</span>` : ""}</div>
      </div>
      <span class="plus" aria-hidden="true">+</span>
    </button>`).join("") +
    (more ? `<div class="hint small">${MAX_RESULTS} premiers résultats sur ${count} — précisez la recherche.</div>` : "");
  box.scrollTop = 0;
}

/* ---------- Écran : Mes repas ---------- */

function renderList() {
  const meals = loadMeals().sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
  const body = meals.length
    ? `<div class="list">${meals.map((m) => {
        const t = computeTotals(m.items || []);
        const nb = (m.items || []).length;
        return `<button class="meal-row" data-action="open-meal" data-id="${esc(m.id)}">
          <div class="info">
            <div class="n">${esc(m.name)}</div>
            <div class="m">${mealType(m.meal_type) ? `${mealType(m.meal_type).icon} ${esc(mealType(m.meal_type).label)} · ` : ""}${nb} ingrédient${nb > 1 ? "s" : ""}${t.missing ? ` · <span class="na">total partiel</span>` : ""} · ${esc(fmtDate(m.updatedAt))}</div>
          </div>
          <div class="k">${fmtKcal(t.total)} kcal</div>
          <span class="chev">›</span>
        </button>`;
      }).join("")}</div>`
    : `<div class="empty"><strong>Aucun repas enregistré</strong>Les repas que vous enregistrez apparaîtront ici.
        <button class="btn" data-action="create"><span class="icon">＋</span> Créer un repas</button></div>`;
  $app.innerHTML = `<div class="screen">
    ${topbar("Mes repas", `<button class="link-btn" data-action="home">‹ Accueil</button>`, meals.length ? `<button class="link-btn" data-action="create" aria-label="Créer un repas">＋</button>` : "")}
    <main class="content">${body}</main>
  </div>`;
}

/* ---------- Écran : Détail d'un repas ---------- */

function renderDetail(id) {
  const m = getMeal(id);
  if (!m) {
    $app.innerHTML = `<div class="screen">${topbar("Repas", `<button class="link-btn" data-action="list">‹ Retour</button>`)}
      <main class="content"><div class="empty"><strong>Repas introuvable</strong>Il a peut-être été supprimé.</div></main></div>`;
    return;
  }
  const t = computeTotals(m.items);
  const rows = m.items.length
    ? m.items.map((it) => {
        const k = itemKcal(it.grams, it.kcal_per_100g);
        const per100 = it.kcal_per_100g !== null
          ? `${fmtPer100(it.kcal_per_100g)} kcal / 100 g`
          : `<span class="na">kcal non disponible (${esc(it.kcal_note || "non renseignée")})</span>`;
        return `<div class="comp-row">
          <div class="l"><div class="n">${esc(it.name)}</div><div class="s">${it.unit && validGrams(it.count) ? `${esc(unitPhrase(it.count, it.unit))} = ` : ""}${fmtGrams(it.grams)} g · ${per100}</div></div>
          <div class="r">${k !== null ? `${fmtKcal(k)} <small>kcal</small>` : `<span class="na"><small>non comptée</small></span>`}</div>
        </div>`;
      }).join("")
    : `<div class="hint">Ce repas ne contient aucun ingrédient.</div>`;

  $app.innerHTML = `<div class="screen">
    ${topbar("Détail du repas", `<button class="link-btn" data-action="list">‹ Retour</button>`)}
    <main class="content">
      <div class="detail-name">${esc(m.name)}</div>
      ${mealType(m.meal_type) ? `<div class="type-tag">${mealType(m.meal_type).icon} ${esc(mealType(m.meal_type).label)}</div>` : ""}
      <div class="card total-card">
        <div class="label">Total du repas</div>
        <div class="value">${fmtKcal(t.total)}<small>kcal</small></div>
        <div class="sub">${m.items.length} ingrédient${m.items.length > 1 ? "s" : ""}</div>
        ${t.missing ? `<div class="notice">${t.missing} ingrédient${t.missing > 1 ? "s" : ""} sans valeur calorique disponible : non compté${t.missing > 1 ? "s" : ""} dans le total.</div>` : ""}
      </div>
      ${getActiveProfile() ? balanceCardHtml(getActiveProfile(), t.total, m.meal_type) : ""}
      <div class="section-title">Composition</div>
      <div class="card comp">${rows}</div>
      <div class="detail-actions">
        <button class="btn" data-action="reuse" data-id="${esc(m.id)}">Réutiliser (nouvelle copie)</button>
        <button class="btn secondary" data-action="edit" data-id="${esc(m.id)}">Modifier</button>
        <button class="btn danger" data-action="delete" data-id="${esc(m.id)}">Supprimer</button>
      </div>
      <div class="meta">Créé le ${esc(fmtDate(m.createdAt))}${m.updatedAt !== m.createdAt ? ` · modifié le ${esc(fmtDate(m.updatedAt))}` : ""}</div>
    </main>
  </div>`;
}

function deleteMeal(id) {
  const m = getMeal(id);
  if (!m) return;
  showModal({
    title: `Supprimer « ${esc(m.name)} » ?`,
    text: "Le repas sera définitivement supprimé de ce téléphone.",
    buttons: [
      { label: "Supprimer", cls: "btn danger-solid", onClick: () => {
        saveMeals(loadMeals().filter((x) => x.id !== id));
        const dr = loadDraft();
        if (dr && dr.id === id) clearDraft();
        go("#/repas", true);
        toast("Repas supprimé");
      } },
      { label: "Annuler", cls: "btn secondary", onClick: () => {} },
    ],
  });
}

/* ---------- Actions (délégation) ---------- */

$app.addEventListener("click", (e) => {
  const b = e.target.closest("[data-action]");
  if (!b) return;
  const id = b.dataset.id;
  switch (b.dataset.action) {
    case "home": go("#/"); break;
    case "list": go("#/repas"); break;
    case "create": startDraft({ id: null, name: "", items: [], dirty: false }); break;
    case "open-meal": go(`#/repas/${encodeURIComponent(id)}`); break;
    case "open-search": openSearch(); break;
    case "remove-item": removeItem(b.dataset.key); break;
    case "cancel-edit": cancelEdit(); break;
    case "save": saveDraft(); break;
    case "edit": { const m = getMeal(id); if (m) startDraft(newDraftFromMeal(m, false)); break; }
    case "reuse": { const m = getMeal(id); if (m) startDraft(newDraftFromMeal(m, true)); break; }
    case "delete": deleteMeal(id); break;
    case "set-type": {
      const d = ensureDraft();
      d.meal_type = d.meal_type === b.dataset.type ? null : b.dataset.type;
      markDirty();
      document.getElementById("type-picker").innerHTML = mealTypePickerHtml(d.meal_type);
      updateEditorTotals();
      break;
    }
    case "profiles": go("#/profils"); break;
    case "back": if (history.length > 1) history.back(); else go("#/"); break;
    case "new-profile": profileForm(null, rerenderInPlace); break;
    case "switch-profile": chooseProfile(rerenderInPlace); break;
    case "activate-profile": setActiveProfile(id); renderProfiles(); break;
    case "edit-profile": { const p = loadProfiles().find((x) => x.id === id); if (p) profileForm(p, rerenderInPlace); break; }
    case "delete-profile": deleteProfile(id); break;
  }
});

/* ---------- Fenêtre modale et messages ---------- */

function showModal({ title, text, html = "", buttons, onExtraClick }) {
  closeModal();
  $modalRoot.innerHTML = `<div class="modal-backdrop" data-backdrop>
    <div class="modal" role="dialog" aria-modal="true">
      <h2>${title}</h2>
      ${text ? `<p>${text}</p>` : ""}
      ${html}
      ${buttons.map((b, i) => `<button class="${b.cls}" data-i="${i}">${esc(b.label)}</button>`).join("")}
    </div>
  </div>`;
  $modalRoot.onclick = (e) => {
    const btn = e.target.closest("[data-i]");
    if (btn) {
      const b = buttons[+btn.dataset.i];
      if (b.keepOpen) b.onClick(); // le bouton ferme lui-même la fenêtre si tout est valide
      else { closeModal(); b.onClick(); }
    } else if (onExtraClick && onExtraClick(e)) {
      /* géré */
    } else if (e.target.hasAttribute("data-backdrop")) closeModal();
  };
  $modalRoot.onkeydown = (e) => {
    if (e.key === "Enter" && e.target.tagName === "INPUT") {
      const primary = buttons.findIndex((b) => b.keepOpen);
      if (primary >= 0) { e.preventDefault(); buttons[primary].onClick(); }
    }
  };
}
function closeModal() { $modalRoot.innerHTML = ""; $modalRoot.onclick = null; $modalRoot.oninput = null; }

let toastTimer = null;
function toast(msg) {
  $toast.textContent = msg;
  $toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $toast.classList.remove("show"), 2600);
}

/* ---------- Démarrage ---------- */

if ("serviceWorker" in navigator) {
  // Quand une nouvelle version est installée, recharger une fois pour l'afficher.
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (hadController && !reloaded) { reloaded = true; location.reload(); }
  });
  window.addEventListener("load", () => navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).catch(() => {}));
}
if (navigator.storage && navigator.storage.persist) {
  navigator.storage.persist().catch(() => {});
}

render();
loadFoods();
