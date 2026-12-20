# Parcours SPM

Carte des trois parcours et des postes (signaleurs, motos, barrières, ravitaillements...). Pas de base de données ni de compte : chaque jour est un fichier dans `public/parcours/`.

## Préparer un jour

1. « Modifier », puis « Importer un fichier » : le tracé du jour. Le début du GPX est le départ fictif. Les altitudes et les villages traversés sont cherchés tout seuls (il faut Internet).
2. « Ajouter des points » : choisir le type, cliquer sur la carte. Le numéro est donné automatiquement.
   Un GPM ou un sprint sur une boucle prend un numéro par passage (`GPM2`, `GPM3`...) avec un seul repère sur la carte. On choisit les passages et les numéros dans sa fiche.
3. Placer `START` (départ réel, kilomètre 0) et `FINISH`.
4. « Villages et horaires » : heure de départ (premier et dernier départ pour un contre-la-montre), vitesses, nombre de tours si le GPX ne contient qu'un tour, lieux à retirer ou à ajouter.

Réimporter un GPX change le tracé mais ne déplace et ne supprime aucun point. Un poste peut être à l'écart du tracé, il est alors noté « hors parcours ».

## Fiches par village

« Exporter », puis « Fiche village » : un PDF par commune avec, pour chaque jour, les heures de passage (tous les tours compris), une carte de tous les points, un zoom sur la partie habitée et les points avec leur position et le nombre de personnes.

Les villages sont ceux du tableau « Villages et horaires », et eux seuls : y ajouter ou retirer un village change aussi le rattachement des points. Un point va :

1. au village traversé de sa commune, le plus proche s'il y en a plusieurs (une ancienne commune dont l'IGN a gardé les limites compte à part) ;
2. si la course n'y traverse aucun village, au village traversé le plus proche ; le point est alors « à vérifier ».

Pour choisir un autre village, ou en saisir un qui n'est pas dans la liste (« Autre, à saisir... »), passer par « Modifier » dans la fiche du point.

La commune et la position de chaque point (« Croisement D722 / D122 ») sont trouvées avec les limites et les routes de l'IGN. À moins de 50 m d'une limite, le point est signalé « à vérifier » : choisir le village dans sa fiche règle la question. La position se corrige au même endroit.

## Enregistrer et publier

**En local** (`npm run dev`), chaque changement est écrit directement dans `public/parcours/`. Il reste à envoyer le projet sur GitHub, et Vercel republie le site.

**Depuis le site en ligne**, les changements restent dans le navigateur. Une explication s'affiche à la première modification et demande d'envoyer le fichier par mail à l'adresse `contact` de `src/config.js`. Pour intégrer un fichier reçu : en local, « Importer », le jour est reconnu tout seul et le contenu est remplacé. Sinon :

1. « Télécharger samedi.json » (ou prologue, dimanche).
2. Remplacer le fichier du même nom dans `public/parcours/` sur GitHub. Vercel republie le site.

## Références

| Point | Référence |
|---|---|
| Départ réel, arrivée | `START`, `FINISH` (un par jour) |
| Signaleur, moto, barrière | `POI_S #001`, `POI_M #001`, `POI_B #001` |
| Vigilance | `POI_V #001` |
| Sprint, GPM | `POI_SP #001`, `POI_GPM #001` |
| Ravitaillement début, fin | `POI_RD #001`, `POI_RF #001` |
| Zone poubelle début, fin | `POI_PD #001`, `POI_PF #001` |

Une référence ne sert qu'une fois sur les trois jours. Dans la recherche, `S12` suffit.

Chaque point a un nombre de personnes attendues (1 par défaut pour un signaleur ou une moto).

Les KML ou KMZ de Google Earth s'importent avec le même bouton. Les repères nommés ainsi gardent leur référence, « x2 » donne le nombre de personnes, et le reste du nom devient la consigne. Un repère sans numéro (« Barrière », « Sig x2 ») en reçoit un. On peut réimporter le même KML : les points déjà présents sont mis à jour. Un repère sans numéro déplacé entre-temps dans Google Earth sera ajouté en double.

## Réglages

Titre, dates, couleurs et types de points : `src/config.js`.

## Lancer en local

    npm install
    npm run dev

Pour mettre en ligne : importer le dépôt dans Vercel, sans réglage particulier.
