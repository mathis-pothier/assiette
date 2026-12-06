# Assiette — mes repas

Application web installable (PWA) pour composer des repas, calculer leurs calories
à partir de la Table Ciqual 2025 et les enregistrer sur le téléphone.
Aucun compte, aucun serveur de données : les repas restent sur l'iPhone.

## Contenu

```
docs/                        ← l'application (servie par GitHub Pages depuis /docs)
  index.html, app.js, styles.css
  sw.js                      ← fonctionnement hors ligne (cache)
  manifest.webmanifest, icons/
  data/aliments_ciqual_2025.json   ← données Ciqual (version allégée)
outils/preparer-donnees.mjs  ← régénère le fichier de données depuis le fichier Ciqual complet
```

## Fichier de données

`docs/data/aliments_ciqual_2025.json` est déjà prêt. C'est une copie allégée du fichier
fourni (385 Ko au lieu de 6,7 Mo) : pour chaque aliment, seuls `ciqual_id`, `name_fr`
et `energy_per_100g.kcal` sont gardés, **sans aucune modification de valeur**.

Pour le régénérer (nouvelle version Ciqual) — Node.js requis :

```
node outils/preparer-donnees.mjs "C:\chemin\vers\aliments_ciqual_2025.json"
```

On peut aussi copier directement le fichier Ciqual complet à la place de
`docs/data/aliments_ciqual_2025.json` : l'application lit le même format, il est
simplement plus lourd.

Après tout changement de fichier, augmenter `VERSION` dans `docs/sw.js`
(ex. `assiette-v2`) pour que l'iPhone récupère la nouvelle version.

## Installation sur iPhone

Une application web ne peut être installée sur iPhone que depuis une adresse **https**.
La solution gratuite et durable : GitHub Pages.

1. Le code est dans le dépôt GitHub `assiette` (application dans le dossier `docs/`).
2. Sur github.com, dans le dépôt : « Settings » → « Pages » → Source : « Deploy from a
   branch », branche `main`, dossier `/docs` → « Save ».
3. Après 1 à 2 minutes, l'adresse s'affiche : `https://<votre-pseudo>.github.io/assiette/`.
4. (Mises à jour) Chaque `git push` sur `main` republie l'application automatiquement.
5. Sur l'iPhone, ouvrir cette adresse **dans Safari**.
6. Bouton Partager (carré avec flèche) → « Sur l'écran d'accueil » → « Ajouter ».
7. Lancer « Assiette » depuis l'icône une première fois avec une connexion :
   l'application et les aliments sont alors mis en cache. Ensuite, elle fonctionne
   hors ligne (mode avion compris).

Le dépôt public ne contient que le code et les données Ciqual (licence ouverte) :
vos repas ne sont jamais envoyés en ligne.

## Sauvegarde des repas

- Les repas sont enregistrés dans le stockage local de l'application, sur l'iPhone.
  Ils restent après fermeture de l'application ou redémarrage du téléphone.
- Un repas en cours de saisie est aussi conservé automatiquement : si iOS ferme
  l'application, il est proposé à la reprise.
- Attention : **supprimer l'icône de l'écran d'accueil supprime aussi les repas**.
  L'application installée et Safari ont des stockages séparés : utilisez toujours l'icône.

## Calculs

- Calories d'un ingrédient = quantité (g) × kcal pour 100 g ÷ 100.
- Total = somme des calories des ingrédients, sans arrondi intermédiaire ; affichage
  à une décimale.
- Valeur kcal absente ou non numérique dans Ciqual (ex. vide, « traces ») : affichée
  « non disponible », jamais estimée, et exclue du total (le total est signalé partiel).
- Chaque ingrédient enregistré garde son identifiant Ciqual, une copie du nom et la
  valeur kcal/100 g utilisée au moment de l'enregistrement.

## Profils (version 2)

- Accueil → « Profils » : ajouter, modifier, supprimer un profil (nom + apport
  calorique quotidien en kcal, saisi par vous ; l'application ne le calcule pas).
- Le profil actif est choisi en touchant un profil, ou via la pastille du profil
  dans l'écran de création d'un repas.
- Pendant la création ou la modification d'un repas : carte « Repas | kcal restantes |
  Objectif du jour » avec anneau et barre de progression, et « Reste » dans la barre du
  bas. Calcul : reste = apport quotidien − total du repas, mis à jour à chaque ajout,
  retrait ou changement de quantité. Au-delà de l'objectif, la valeur passe en rouge
  (« kcal en trop »).
- Le détail d'un repas enregistré affiche le même bilan pour le profil actif.
- Les profils sont stockés sur le téléphone, comme les repas.

## Répartition par repas (version 3)

Chaque profil répartit son apport quotidien entre quatre repas, à titre informatif
(pas de conseil médical). Répartition par défaut, modifiable dans « Modifier »
(total obligatoire : 100 %) :

| Repas | Part | Exemple pour 2 000 kcal |
|---|---|---|
| Petit déjeuner | 25 % | 500 kcal |
| Déjeuner | 35 % | 700 kcal |
| Encas | 10 % | 200 kcal |
| Dîner | 30 % | 600 kcal |

Sources utilisées :
- Anses (2024), « Du petit-déjeuner au dîner, quelle répartition des prises
  alimentaires dans la journée ? » : alléger le dîner et les en-cas du soir, déplacer
  une partie des calories vers le petit déjeuner. Pas de pourcentages chiffrés.
- Vidal, « Comment bien composer un déjeuner et un dîner ? » : déjeuner un peu plus
  du tiers de l'apport du jour, dîner un peu moins.
- Repères courants (sites de santé, supports pédagogiques) : petit déjeuner 20 à 25 %,
  collation environ 10 %.

Dans l'écran du repas, choisir le type (Petit déj., Déjeuner, Encas, Dîner) : la carte
affiche la cible de ce repas et ce qu'il reste par rapport à elle (en rouge si
dépassement), ainsi que le reste sur la journée. Le type est enregistré avec le repas.

## Saisie à la pièce (version 4)

Le fichier Ciqual ne donne que des valeurs pour 100 g, sans poids unitaire. À côté de
chaque quantité, un menu permet de choisir « g » ou une pièce ; l'application convertit
en grammes (nombre × poids d'une pièce) puis applique la formule habituelle. La
conversion est affichée sous l'ingrédient (ex. « 2 × œuf moyen (M) (52 g) = 104 g »).

Poids pré-remplis (indicatifs) :

| Aliment | Pièce | Poids retenu |
|---|---|---|
| Œuf cru, dur, poché, à la coque, au plat | œuf S / M / L / XL | 43 / 52 / 61 / 68 g |
| Yaourts | pot | 125 g |

- Œufs : calibres de commercialisation UE (S < 53 g, M 53–63 g, L 63–73 g, XL ≥ 73 g,
  poids avec coquille) ; coquille ≈ 10 % du poids (INRAE). Valeur = milieu du calibre
  × 0,9. Le calibre est écrit sur la boîte.
- Yaourts : format courant de 125 g, à vérifier sur l'emballage.
- Fruits et autres : les sources trouvées se contredisent (ex. pomme « moyenne » à
  150 g vs « petite pomme » pour une portion de 80–100 g), donc rien n'est imposé.

Pour tout aliment : menu de l'unité → « ＋ Mon poids par pièce… » (nom de la pièce et
poids en grammes, partie mangée). Il est mémorisé pour cet aliment et proposé en
premier ensuite ; « ✎ Modifier mon poids par pièce… » pour le changer ou le supprimer.

Chaque repas enregistré garde le nombre de pièces et une copie du poids par pièce
utilisé : modifier un poids plus tard ne change pas les repas déjà enregistrés.

## Liquides en cl (version 5)

Ciqual donne les kcal pour 100 g et ne fournit pas de masse volumique. Pour saisir
les liquides en cl, `outils/preparer-donnees.mjs` estime la masse volumique (g/ml) de
chacun à partir de **sa composition publiée dans le fichier** (eau, alcool, lipides,
protéines, glucides, fibres, polyols, acides organiques, cendres), avec le volume
spécifique de chaque constituant :

| Constituant | Volume (ml/g) |
|---|---|
| Eau | 1 / 0,998 |
| Alcool | 1 / 0,85 (1 / 0,79 au-delà de 60 g/100 g) |
| Lipides | 1 / 0,92 |
| Protéines | 0,73 |
| Glucides, fibres, polyols, acides organiques | 0,62 |
| Cendres (minéraux) | 0,40 |

Contrôles sur des valeurs connues : eau 0,998 · lait entier 1,028 (≈ 1,03) · cola 1,038 ·
jus d'orange 1,044 · bière 1,005-1,009 · vin rouge 0,985 (≈ 0,99) · whisky 0,94 ·
huile d'olive 0,921 (≈ 0,92) · crème 30 % 0,996 · alcool pur 0,799.

- 407 liquides concernés : boissons (eaux, jus, sodas, alcools, cafés/thés prêts à
  boire, boissons végétales…), laits liquides, crèmes fluides, huiles, soupes.
  Les poudres et produits à reconstituer sont exclus.
- 390 estimés d'après leur propre composition. Si l'eau n'est pas renseignée, elle est
  déduite (100 g − autres constituants) quand les constituants majeurs sont connus.
- 17 à la composition incomplète reçoivent la médiane de leur sous-catégorie Ciqual.
- Résultat stocké dans `liquid.g_per_ml` (valeur estimée, arrondie au millième) ; les
  valeurs Ciqual d'origine ne sont pas modifiées.

Dans l'application, un liquide ajouté est en cl par défaut (10 cl) ; la conversion
est affichée (« 25 cl × 10 ml × 1,044 g/ml = 261 g ») et la recherche indique
≈ kcal / 10 cl. On peut toujours repasser en g. La masse volumique utilisée est
enregistrée avec le repas.

## Cuillère à soupe pour les huiles (version 6)

Les huiles (aliments liquides dont le nom commence par « Huile ») proposent en premier
l'unité « c. à soupe », puis « cl » et « g ».
- 1 cuillère à soupe = 15 ml (cuillerée métrique, mesure rase).
- Poids = 15 ml × masse volumique estimée de l'huile (≈ 0,92 g/ml), soit ≈ 13,8 g
  pour l'huile d'olive ; la conversion est affichée sous l'ingrédient.
- Une cuillère de table réelle peut contenir plus ou moins que 15 ml ; pour plus de
  précision, utiliser une cuillère doseuse ou peser.

Changer d'unité conserve désormais la même quantité (conversion via les grammes,
arrondie au dixième) : 2 c. à soupe → 3 cl → 27,6 g.

## Mettre à jour l'application sur l'iPhone

1. Modifier les fichiers de `docs/`, augmenter `VERSION` dans `docs/sw.js`, puis
   `git commit` et `git push` : GitHub Pages republie en 1 à 2 minutes.
2. Ouvrir l'application depuis l'icône avec une connexion.
3. Si l'ancienne version s'affiche encore, fermer complètement l'application (balayer
   vers le haut) et la rouvrir. Les repas déjà enregistrés sont conservés.
