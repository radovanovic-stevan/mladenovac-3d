# Mladenovac 3D

Browser explorer of Mladenovac town centre, built from OpenStreetMap.

**Play:** https://radovanovic-stevan.github.io/mladenovac-3d/

Walk (WASD + mouse, Shift to run, Space to jump), fly over the rooftops (F), or open the map (M) to jump to the church, the station, the market and other landmarks.

- `data/map.osm` – OSM export (bbox 44.4325,20.6840 → 44.4445,20.7040)
- `tools/build_data.py` – converts OSM + Terrarium elevation tiles → `web/city.json`
  (`python3 -I tools/build_data.py`)
- `data/overrides.json` – hand-tuned buildings keyed by OSM way id (heights, colours, shopfronts, balconies, roofs).
  Kralja Petra Prvog from the Vojvode Putnika corner to the park is dressed to match Street View reference:
  cobbles, red pavers, kerbs, street trees, café terraces, the 1912–1918 memorial, parked cars (`buildKraljaPetra` in `web/main.js`).
- `web/` – the game (Three.js 0.160 from jsDelivr). Run locally:
  `cd web && python3 -m http.server 8765` → http://localhost:8765
  `?shot=x,z,yaw,pitch,altitude` skips the intro (used for screenshots).

Refresh the map data: re-download with
`curl -A "osm-3d-explorer/0.1" "https://api.openstreetmap.org/api/0.6/map?bbox=20.6840,44.4325,20.7040,44.4445" -o data/map.osm`
then rerun the build script. Elevation tiles are cached in `data/terrarium/` (git-ignored) and downloaded on first run.

Pushing to `main` deploys `web/` to GitHub Pages via `.github/workflows/pages.yml`. Map data © OpenStreetMap contributors (ODbL).
