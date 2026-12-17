# My Journal — offline Android PWA

A mobile-first personal journal and life tracker. The app has no account, analytics, external API, CDN, remote font, or cloud sync. Its journal database is stored in IndexedDB in the browser profile on the device.

## Features

- Daily free writing and six guided reflection prompts, with automatic saving.
- Daily mood log with seven options and a monthly calendar.
- Daily goals and progress dashboard.
- Study sessions for D.El.Ed., DU SOL Mathematics, SSC CGL, and DSSSB preparation; topic completion and weak-topic flags.
- Fitness and health records for steps, running/cycling and other activity, minutes, distance, weight, and sleep.
- Personal achievements, lessons, goals, and reflections.
- Expense log with category and month totals.
- Weekly and monthly reviews calculated from saved entries only.
- JSON backup and restore.
- Optional PIN lock. Enabling it encrypts the local IndexedDB data using AES-GCM with a key derived from the PIN via PBKDF2.
- Light and dark themes.
- Offline app shell cached by a service worker.

## Project files

```text
my-journal-pwa/
├── index.html
├── style.css
├── app.js
├── manifest.json
├── service-worker.js
├── README.md
└── assets/
    ├── icon.svg
    ├── icon-192.png
    └── icon-512.png
```

## Deploy securely for first installation

A service worker does not work from an arbitrary `file://` URL. Serve the project from HTTPS, or use `localhost` for development. Keep the directory structure intact and upload the complete folder.

### Option A — GitHub Pages

1. Create a GitHub repository and upload the *contents* of this project folder (so `index.html` is at the published root).
2. In the repository, open **Settings → Pages**.
3. Choose the branch and root folder, then save. Wait for GitHub Pages to publish the HTTPS site.
4. Open the published `https://…github.io/…/` URL in Chrome on your OnePlus Nord 3.
5. Load the app once while online. Keep the default relative paths intact; the app is designed to work from a repository subpath.

### Option B — another static HTTPS host

Upload the entire project folder to any static host that serves HTTPS. Ensure `index.html`, `manifest.json`, `service-worker.js`, `style.css`, `app.js`, and `assets/` are all reachable at the same relative paths.

### Local development

From this directory, run a static server such as:

```bash
python -m http.server 8000
```

Then open `http://localhost:8000/` on the same computer. `localhost` is treated as a secure context for development. This does not automatically make the app reachable from your phone; use an HTTPS deployment for the phone's first installation unless you have configured a secure local development route.

## Install on OnePlus Nord 3 (Android / Chrome)

1. Open the deployed HTTPS URL in Google Chrome on your phone.
2. Let the first page load completely while online so the service worker can cache the app shell and icons.
3. Open Chrome's three-dot menu. Choose **Install app** or **Add to Home screen** (wording depends on Chrome/Android version).
4. Confirm the installation. Check for the **My Journal** icon on the home screen or app drawer.
5. Tap the icon. It should open in standalone display mode without the usual Chrome address bar.
6. Open the app once after installation, then enable Airplane mode and reopen it from the app icon. The shell and app data should still load offline.

## Data, privacy, and backups

- Normal journal data is stored in the browser's IndexedDB database named `my-journal-local`.
- When PIN lock is enabled, the saved database payload is encrypted with AES-GCM; the PIN itself is not stored. The PIN must be remembered. There is no PIN recovery mechanism. Losing the PIN means the encrypted data cannot be decrypted.
- Removing the PIN saves the data locally without encryption.
- **JSON backups are plain JSON.** They are not encrypted by the app. Keep exported backups in a private location and do not share them casually.
- Use **Settings → Export JSON backup** regularly. To recover, open **Settings → Restore from JSON** and choose a previously exported backup. Restore replaces the current local data.
- Clearing Chrome site data, uninstalling/resetting the browser profile, or deleting the app's storage can erase the local database. A PWA install is not a substitute for backups.

## Updating the app

Change the `CACHE_NAME` in `service-worker.js` when publishing a new app-shell version (for example, `my-journal-shell-v2`). The new worker will install without deleting IndexedDB. When an update is waiting, the app displays an update banner; tap **Refresh** to activate it and reload the page. The service worker only removes older caches with the `my-journal-shell-` prefix. It never deletes the journal database.

## Notes about offline mode

The service worker pre-caches all local application files. Once the first online load and service-worker installation are complete, navigation and local assets are served from cache when offline. The first installation still requires a secure origin and an initial online load. Browser storage is local to that Chrome profile; it is not shared automatically with other browsers or devices.
