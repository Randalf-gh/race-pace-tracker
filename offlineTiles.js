/**
 * Race Pace Tracker - Cartes hors ligne
 * Fichier : offlineTiles.js
 *
 * Permet de télécharger à l'avance les tuiles de carte couvrant le parcours
 * (stockées dans IndexedDB) puis d'afficher la carte sans connexion réseau.
 * Doit être chargé après leaflet.js et avant app.js.
 */

// --- Configuration ---
window.TILE_URL_TEMPLATE = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const TILE_SIZE = 256;
const TILE_DB_NAME = 'race-pace-tracker-tiles';
const TILE_DB_STORE = 'tiles';
const OFFLINE_MIN_ZOOM = 12;
const OFFLINE_MAX_ZOOM_LIMIT = 18;
const OFFLINE_DEFAULT_MAX_ZOOM = 17;
const OFFLINE_MARGIN_METERS = 250;
const MAX_OFFLINE_TILES = 3000;
const DOWNLOAD_CONCURRENCY = 5;
const AVERAGE_TILE_BYTES = 15 * 1024;

// --- Stockage des tuiles (IndexedDB) ---

const tileStore = {
    _dbPromise: null,
    _available: 'indexedDB' in window,

    isAvailable() {
        return this._available;
    },

    _open() {
        if (!this._dbPromise) {
            this._dbPromise = new Promise((resolve, reject) => {
                const request = indexedDB.open(TILE_DB_NAME, 1);
                request.onupgradeneeded = function () {
                    request.result.createObjectStore(TILE_DB_STORE);
                };
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            }).catch((error) => {
                this._available = false;
                throw error;
            });
        }
        return this._dbPromise;
    },

    async get(url) {
        const db = await this._open();
        return new Promise((resolve, reject) => {
            const request = db.transaction(TILE_DB_STORE, 'readonly')
                .objectStore(TILE_DB_STORE)
                .get(url);
            request.onsuccess = () => resolve(request.result || null);
            request.onerror = () => reject(request.error);
        });
    },

    async put(url, blob) {
        const db = await this._open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(TILE_DB_STORE, 'readwrite');
            tx.objectStore(TILE_DB_STORE).put(blob, url);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    },

    async keys() {
        const db = await this._open();
        return new Promise((resolve, reject) => {
            const keys = [];
            const request = db.transaction(TILE_DB_STORE, 'readonly')
                .objectStore(TILE_DB_STORE)
                .openKeyCursor();
            request.onsuccess = function (event) {
                const cursor = event.target.result;
                if (cursor) {
                    keys.push(cursor.key);
                    cursor.continue();
                } else {
                    resolve(keys);
                }
            };
            request.onerror = () => reject(request.error);
        });
    },

    async clear() {
        const db = await this._open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(TILE_DB_STORE, 'readwrite');
            tx.objectStore(TILE_DB_STORE).clear();
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    },

    async summary() {
        if (!this._available) return { count: 0, bytes: 0 };
        const db = await this._open();
        return new Promise((resolve, reject) => {
            let count = 0;
            let bytes = 0;
            const request = db.transaction(TILE_DB_STORE, 'readonly')
                .objectStore(TILE_DB_STORE)
                .openCursor();
            request.onsuccess = function (event) {
                const cursor = event.target.result;
                if (cursor) {
                    count++;
                    if (cursor.value && cursor.value.size) bytes += cursor.value.size;
                    cursor.continue();
                } else {
                    resolve({ count: count, bytes: bytes });
                }
            };
            request.onerror = () => reject(request.error);
        });
    }
};

// --- Calcul des tuiles couvrant le parcours ---

function haversineMeters(lat1, lon1, lat2, lon2) {
    const R = 6371e3;
    const φ1 = lat1 * Math.PI / 180;
    const φ2 = lat2 * Math.PI / 180;
    const Δφ = (lat2 - lat1) * Math.PI / 180;
    const Δλ = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(Δφ/2) * Math.sin(Δφ/2) +
              Math.cos(φ1) * Math.cos(φ2) *
              Math.sin(Δλ/2) * Math.sin(Δλ/2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

/**
 * Insère des points intermédiaires pour qu'aucun écart entre deux points
 * du parcours ne dépasse stepMeters (les tuiles suivent alors la trace).
 */
function densifyTrack(track, stepMeters) {
    const result = [];
    for (let i = 0; i < track.length; i++) {
        const a = track[i];
        result.push(a);
        if (i + 1 >= track.length) continue;
        const b = track[i + 1];
        const distance = haversineMeters(a.lat, a.lon, b.lat, b.lon);
        const steps = Math.ceil(distance / stepMeters) - 1;
        for (let s = 1; s <= steps; s++) {
            const t = s / (steps + 1);
            result.push({
                lat: a.lat + (b.lat - a.lat) * t,
                lon: a.lon + (b.lon - a.lon) * t
            });
        }
    }
    return result;
}

function projectToPixels(lat, lon, zoom) {
    const scale = TILE_SIZE * Math.pow(2, zoom);
    const x = ((lon + 180) / 360) * scale;
    const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
    const sin = Math.sin(clampedLat * Math.PI / 180);
    const y = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale;
    return { x: x, y: y };
}

function metersPerPixel(lat, zoom) {
    return 40075016.686 * Math.cos(lat * Math.PI / 180) / (TILE_SIZE * Math.pow(2, zoom));
}

function tileUrl(z, x, y) {
    return window.TILE_URL_TEMPLATE
        .replace('{z}', z)
        .replace('{x}', x)
        .replace('{y}', y);
}

/**
 * Calcule la liste des URLs de tuiles couvrant le parcours
 * (de minZoom à maxZoom, avec une marge autour de la trace).
 */
function computeTrackTileUrls(track, minZoom, maxZoom, marginMeters) {
    if (!track || track.length === 0) return [];
    const dense = densifyTrack(track, marginMeters);
    const urls = new Set();
    const centerLat = track.reduce((sum, pt) => sum + pt.lat, 0) / track.length;

    for (let zoom = minZoom; zoom <= maxZoom; zoom++) {
        const maxIndex = Math.pow(2, zoom) - 1;
        const marginPx = marginMeters / metersPerPixel(centerLat, zoom);
        for (const pt of dense) {
            const p = projectToPixels(pt.lat, pt.lon, zoom);
            const x0 = Math.max(0, Math.floor((p.x - marginPx) / TILE_SIZE));
            const x1 = Math.min(maxIndex, Math.floor((p.x + marginPx) / TILE_SIZE));
            const y0 = Math.max(0, Math.floor((p.y - marginPx) / TILE_SIZE));
            const y1 = Math.min(maxIndex, Math.floor((p.y + marginPx) / TILE_SIZE));
            for (let x = x0; x <= x1; x++) {
                for (let y = y0; y <= y1; y++) {
                    urls.add(tileUrl(zoom, x, y));
                }
            }
        }
    }
    return Array.from(urls);
}

// --- Téléchargement des tuiles ---

let offlineDownloadCancelled = false;

/**
 * Télécharge les tuiles en parallèle et les stocke.
 * @param onProgress(done, total, downloaded, failed)
 */
async function downloadTiles(urls, onProgress) {
    offlineDownloadCancelled = false;
    let downloaded = 0;
    let failed = 0;
    let skipped = 0;

    if (tileStore.isAvailable()) {
        let cachedKeys;
        try {
            cachedKeys = new Set(await tileStore.keys());
        } catch (error) {
            cachedKeys = new Set();
        }
        urls = urls.filter(function (url) {
            if (cachedKeys.has(url)) {
                skipped++;
                return false;
            }
            return true;
        });
    }

    const total = urls.length + skipped;
    let next = 0;

    if (onProgress) onProgress(skipped, total, downloaded, failed);

    const worker = async function () {
        while (!offlineDownloadCancelled) {
            const index = next++;
            if (index >= urls.length) break;
            const url = urls[index];
            try {
                const response = await fetch(url);
                if (!response.ok) throw new Error('HTTP ' + response.status);
                const blob = await response.blob();
                await tileStore.put(url, blob);
                downloaded++;
            } catch (error) {
                failed++;
            }
            if (onProgress) onProgress(downloaded + failed + skipped, total, downloaded, failed);
        }
    };

    const workers = [];
    for (let i = 0; i < DOWNLOAD_CONCURRENCY; i++) workers.push(worker());
    await Promise.all(workers);

    return { downloaded: downloaded, failed: failed, skipped: skipped, cancelled: offlineDownloadCancelled };
}

// --- Couche Leaflet avec cache ---

/**
 * Couche de tuiles qui lit d'abord le cache hors ligne, puis le réseau.
 * Les tuiles chargées depuis le réseau sont automatiquement mises en cache.
 */
if (typeof L !== 'undefined' && L.TileLayer) {

const OfflineTileLayer = L.TileLayer.extend({
    createTile: function (coords, done) {
        const tile = document.createElement('img');

        L.DomEvent.on(tile, 'load', L.bind(this._tileOnLoad, this, done, tile));
        L.DomEvent.on(tile, 'error', L.bind(this._tileOnError, this, done, tile));
        tile.alt = '';
        tile.setAttribute('role', 'presentation');

        this._setTileSource(tile, this.getTileUrl(coords));
        return tile;
    },

    _setTileSource: function (tile, url) {
        if (!tileStore.isAvailable()) {
            tile.src = url;
            return;
        }

        const showBlob = function (blob) {
            const objectUrl = URL.createObjectURL(blob);
            const revoke = () => URL.revokeObjectURL(objectUrl);
            tile.addEventListener('load', revoke, { once: true });
            tile.addEventListener('error', revoke, { once: true });
            tile.src = objectUrl;
        };

        tileStore.get(url).then((cached) => {
            if (cached) {
                showBlob(cached);
                return null;
            }
            return fetch(url).then((response) => {
                if (!response.ok) throw new Error('HTTP ' + response.status);
                return response.blob();
            }).then((blob) => {
                tileStore.put(url, blob).catch(() => {});
                showBlob(blob);
            });
        }).catch(() => {
            tile.src = url;
        });
    }
});

L.offlineTileLayer = function (url, options) {
    return new OfflineTileLayer(url, options);
};

}

// --- Interface utilisateur ---

const OfflineMaps = {
    setTrack(track) {
        currentTrack = track || [];
        const section = document.getElementById('offlineMaps');
        const estimateDiv = document.getElementById('offlineEstimate');
        if (section) section.classList.remove('hide');
        if (estimateDiv) updateEstimate();
        updateOfflineStatus(currentTrack.length > 0
            ? 'Parcours chargé : vous pouvez télécharger les cartes.'
            : '');
    }
};
window.OfflineMaps = OfflineMaps;

let currentTrack = [];

function getSelectedMaxZoom() {
    const select = document.getElementById('offlineMaxZoom');
    const zoom = select ? parseInt(select.value, 10) : OFFLINE_DEFAULT_MAX_ZOOM;
    return isNaN(zoom) ? OFFLINE_DEFAULT_MAX_ZOOM : zoom;
}

function updateEstimate() {
    const estimateDiv = document.getElementById('offlineEstimate');
    const downloadBtn = document.getElementById('downloadTilesBtn');
    if (!estimateDiv || !downloadBtn) return;

    if (currentTrack.length === 0) {
        estimateDiv.textContent = "Chargez un fichier GPX pour préparer les cartes.";
        downloadBtn.disabled = true;
        return;
    }

    const urls = computeTrackTileUrls(currentTrack, OFFLINE_MIN_ZOOM, getSelectedMaxZoom(), OFFLINE_MARGIN_METERS);
    if (urls.length > MAX_OFFLINE_TILES) {
        estimateDiv.textContent = `Trop de tuiles pour cette zone (${urls.length} > ${MAX_OFFLINE_TILES}). Réduisez le zoom maximum.`;
        downloadBtn.disabled = true;
        return;
    }
    const sizeMb = (urls.length * AVERAGE_TILE_BYTES / (1024 * 1024)).toFixed(1);
    estimateDiv.textContent = `${urls.length} tuiles à télécharger (zoom ${OFFLINE_MIN_ZOOM} à ${getSelectedMaxZoom()}, ≈ ${sizeMb} Mo).`;
    downloadBtn.disabled = false;
}

function updateOfflineStatus(message) {
    const statusDiv = document.getElementById('offlineStatus');
    if (statusDiv) statusDiv.textContent = message;
}

function updateNetworkState() {
    const stateSpan = document.getElementById('offlineNetworkState');
    if (!stateSpan) return;
    stateSpan.textContent = navigator.onLine
        ? 'Connecté'
        : 'Hors ligne (cartes en cache uniquement)';
}

function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} o`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
}

async function refreshSummary() {
    const summarySpan = document.getElementById('offlineSummary');
    const clearBtn = document.getElementById('clearTilesBtn');
    let summary = { count: 0, bytes: 0 };
    try {
        summary = await tileStore.summary();
    } catch (error) {
        if (summarySpan) summarySpan.textContent = 'Stockage hors ligne indisponible.';
        return;
    }
    if (summarySpan) {
        summarySpan.textContent = summary.count > 0
            ? `Cache : ${summary.count} tuiles (${formatBytes(summary.bytes)})`
            : 'Cache : vide';
    }
    if (clearBtn) clearBtn.disabled = summary.count === 0;
}

function setOfflineControlsDisabled(disabled) {
    const downloadBtn = document.getElementById('downloadTilesBtn');
    const clearBtn = document.getElementById('clearTilesBtn');
    const maxZoomSelect = document.getElementById('offlineMaxZoom');
    if (downloadBtn) downloadBtn.disabled = disabled || currentTrack.length === 0;
    if (clearBtn) clearBtn.disabled = disabled;
    if (maxZoomSelect) maxZoomSelect.disabled = disabled;
}

async function startOfflineDownload() {
    const progressContainer = document.getElementById('offlineProgressContainer');
    const progressBar = document.getElementById('offlineProgressBar');
    const progressText = document.getElementById('offlineProgressText');
    const cancelBtn = document.getElementById('cancelDownloadBtn');

    const urls = computeTrackTileUrls(currentTrack, OFFLINE_MIN_ZOOM, getSelectedMaxZoom(), OFFLINE_MARGIN_METERS);
    if (urls.length === 0 || urls.length > MAX_OFFLINE_TILES) {
        updateOfflineStatus(`Trop de tuiles pour cette zone (${urls.length} > ${MAX_OFFLINE_TILES}). Réduisez le zoom maximum.`);
        return;
    }

    setOfflineControlsDisabled(true);
    if (progressContainer) progressContainer.classList.remove('hide');
    if (progressBar) progressBar.max = urls.length;
    if (cancelBtn) cancelBtn.disabled = false;
    updateOfflineStatus('Téléchargement en cours...');

    const result = await downloadTiles(urls, (done, total, downloaded, failed) => {
        if (progressBar) progressBar.value = done;
        if (progressText) {
            progressText.textContent = failed > 0
                ? `${done} / ${total} tuiles (${failed} échecs)`
                : `${done} / ${total} tuiles`;
        }
    });

    if (progressContainer) progressContainer.classList.add('hide');
    if (cancelBtn) cancelBtn.disabled = true;
    setOfflineControlsDisabled(false);

    if (result.cancelled) {
        updateOfflineStatus(`Téléchargement annulé : ${result.downloaded} tuile(s) ajoutée(s).`);
    } else if (result.failed > 0) {
        updateOfflineStatus(`Terminé avec ${result.failed} échec(s) sur ${urls.length} tuiles. Relancez pour compléter.`);
    } else if (result.downloaded === 0) {
        updateOfflineStatus('Cartes déjà à jour : toutes les tuiles étaient déjà en cache.');
    } else {
        updateOfflineStatus(`Cartes hors ligne prêtes : ${result.downloaded} tuile(s) ajoutée(s).`);
    }
    refreshSummary();
}

document.addEventListener('DOMContentLoaded', function () {
    const section = document.getElementById('offlineMaps');
    if (!section) return;

    const maxZoomSelect = document.getElementById('offlineMaxZoom');
    if (maxZoomSelect) {
        for (let zoom = OFFLINE_MIN_ZOOM + 1; zoom <= OFFLINE_MAX_ZOOM_LIMIT; zoom++) {
            const option = document.createElement('option');
            option.value = zoom;
            option.textContent = zoom;
            if (zoom === OFFLINE_DEFAULT_MAX_ZOOM) option.selected = true;
            maxZoomSelect.appendChild(option);
        }
        maxZoomSelect.addEventListener('change', updateEstimate);
    }

    const downloadBtn = document.getElementById('downloadTilesBtn');
    if (downloadBtn) downloadBtn.addEventListener('click', startOfflineDownload);

    const clearBtn = document.getElementById('clearTilesBtn');
    if (clearBtn) {
        clearBtn.addEventListener('click', async function () {
            if (!confirm('Supprimer toutes les cartes hors ligne enregistrées ?')) return;
            try {
                await tileStore.clear();
                updateOfflineStatus('Cartes hors ligne supprimées.');
            } catch (error) {
                updateOfflineStatus('Impossible de supprimer les cartes.');
            }
            refreshSummary();
        });
    }

    const cancelBtn = document.getElementById('cancelDownloadBtn');
    if (cancelBtn) {
        cancelBtn.addEventListener('click', function () {
            offlineDownloadCancelled = true;
            cancelBtn.disabled = true;
        });
    }

    if (navigator.storage && navigator.storage.persist) {
        navigator.storage.persist().catch(() => {});
    }

    window.addEventListener('online', updateNetworkState);
    window.addEventListener('offline', updateNetworkState);
    updateNetworkState();
    updateEstimate();
    refreshSummary();
});
