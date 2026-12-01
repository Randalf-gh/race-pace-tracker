# Race Pace Tracker

Un outil pour suivre vos entraînements de course en temps réel, avec comparaison des temps intermédiaires par rapport à des temps de référence (fichier GPX).

## Fonctionnalités
- Chargement d'un parcours GPX avec waypoints et temps de référence.
- Suivi GPS en temps réel (toutes les 3 secondes).
- Affichage des écarts par rapport aux temps de référence.
- Carte interactive avec position et waypoints.
- Cartes hors ligne : téléchargement à l'avance des tuiles couvrant le parcours.
- La carte suit la position GPS ; après un déplacement ou zoom manuel, elle attend 5 secondes avant de recentrer.
- Affichage en gros caractères au-dessus de la carte : temps depuis le départ et distance jusqu'au prochain point.

## Cartes hors ligne

L'application fonctionne sans connexion réseau pendant l'entraînement :

1. Chargez votre fichier GPX (connecté à Internet).
2. Dans la section **2. Cartes hors ligne**, choisissez le zoom maximum (17 recommandé) puis cliquez sur **Télécharger les cartes**.
3. Les tuiles OpenStreetMap couvrant le parcours (avec une marge de 250 m autour de la trace) sont enregistrées dans le navigateur (IndexedDB).
4. Sur le terrain, sans réseau, la carte s'affiche depuis ce cache. Les tuiles consultées en ligne sont aussi mises en cache automatiquement.

Notes :
- Leaflet est servi localement (dossier `lib/`), la page se charge donc également sans réseau.
- Les tuiles restent en cache jusqu'à ce que vous cliquiez sur **Supprimer les cartes**.
- Le téléchargement reste volontairement limité (~3000 tuiles max) par respect de la [politique d'utilisation des tuiles OSM](https://operations.osmfoundation.org/policies/tiles/).

## Comment l'utiliser ?
1. Téléchargez les fichiers du projet (`index.html`, `app.js`, `offlineTiles.js`, `styles.css`, `lib/`).
2. Servez-les via un serveur local (ex: `python -m http.server 8000`).
3. Ouvrez la page dans Chrome sur votre téléphone.
4. Chargez un fichier GPX avec vos waypoints et temps de référence.
5. Téléchargez les cartes hors ligne (voir section dédiée).
6. Démarrez l'entraînement et courez !

## Exemple de fichier GPX
```xml
<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1">
    <wpt lat="46.519653" lon="6.632273">
        <name>Départ</name>
        <extensions>
            <timeOffset>0</timeOffset> <!-- Temps en secondes -->
        </extensions>
    </wpt>
    <wpt lat="46.520123" lon="6.633456">
        <name>Waypoint 1</name>
        <extensions>
            <timeOffset>330</timeOffset> <!-- 5 min 30 s -->
        </extensions>
    </wpt>
</gpx>
```

Le temps de référence peut aussi être donné :
- dans `<cmt>` au format `hh:mm:ss` (fichiers générés par [GpxSwK](https://gpx.tybern.fr), voir `demo.gpx`) ;
- directement en nom de waypoint (ancien format) : `<name>330</name>` équivaut à un timeOffset de 330 secondes.

Les points de trace sans nom ni temps ne servent qu'à dessiner le parcours sur la carte.
