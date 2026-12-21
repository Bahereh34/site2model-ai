# Site2Model AI — Geoapify + OSM + user-owned photo façade MVP

This is an updated version of the working image-and-address application. There is **no Google Maps API**.

## What works

1. **Address → 3D urban context:** Geoapify geocodes a non-demo address; OpenStreetMap Overpass supplies building footprints and roads; optional OpenTopoData SRTM supplies coarse terrain. The preconfigured University of Maryland anchor works without Geoapify.
   The **Trees** layer finds individual trees and their heights in the Meta/WRI Canopy Height Map v2 (about 1 m pixels, satellite-derived, free, no key) and adds OSM `natural=tree` points. Trees under 3 m and detections inside building footprints are skipped, and at most 8,000 trees are shown per site. Positions and heights are detected, not surveyed, the source imagery can be several years old, and crown widths are estimated from height. If the canopy map cannot be reached, the app uses OSM only and fills mapped tree rows and woods with representative trees. Canopy data is cached in `backend/.osm_cache/canopy/`. Trees do not affect the solar, shadow, wind, EnergyPlus or Radiance results.
   The **Topography** layer draws contour lines at real elevations, with every fifth line heavier and labeled; the interval can be changed. Elevation comes from AWS Terrain Tiles on a grid of about 10 m (USGS 3DEP in the US, SRTM and other sources elsewhere, no key), cached in `backend/.osm_cache/terrain/`. If the tiles cannot be reached, the app falls back to the coarse OpenTopoData grid. Near coasts the data can include the sea floor. Elevations are not survey-grade. Contours are exported to GLB as line objects.
   **Storm runoff** (in *Model summary*) estimates the volume of rain that runs off in a 24-hour storm with the USDA NRCS Curve Number method (TR-55). Inputs are looked up for the site: NOAA Atlas 14 rainfall, USDA SSURGO soil groups and the NLCD 2021 paved-surface map (about 30 m), combined with the model's roofs, roads and tree crowns. With a project site it compares before and after, including cleared trees and the proposed footprint. Both the storm and the soil group can be overridden. Assumptions: road widths are typical values by type; ground under trees is woods-grass and other unpaved ground is lawn, both in good condition; cleared buildings become lawn; "after" adds only the building footprint, so add paving yourself. It gives event volume, not peak flow, and is not a drainage design. Outside the US, set the rainfall and soil group by hand.
   **Project site:** after generating, use **Draw site boundary** and click the corners in the 3D view to mark where your design will go. The panel shows area and perimeter, and can clear existing buildings (those mostly inside) and trees from the site. Roads are not removed. The cleared site is used in the 3D view, GLB export and analyses; the JSON export keeps all original geometry and adds a `project_site` entry.
   **Building design:** choose *Simple massing* to fill the site boundary with a block set by setback, number of floors and floor height (shows total floor area, footprint, coverage and FAR), or *Upload my own model* to import an uncompressed `.glb` up to 100 MB from Rhino or Blender. Drag the imported model to move it; rotation, position, file units and up axis can be set in the panel. The file stays in the browser. Designs are included in GLB/JSON exports and in the analyses, where an imported model is simplified to its convex outline at full height. Floor areas are gross and do not check zoning rules.
2. **Select an OSM building:** Click a building in the 3D site viewer. Selected buildings appear orange.
3. **Add your own photographs:** Choose up to eight JPG/PNG/WebP images, each <=8 MB. Select one photograph for a façade preview.
4. **Visual façade attachment:** Use quick non-AI grayscale relief or optional local AI depth inference. The app positions a textured depth panel on the **longest edge** of the selected building's OSM footprint and retains the neighborhood model. Orbit and inspect; export GLB with the attached panel and a JSON with geospatial metadata.
5. **Standalone image relief** remains available as a separate tab.

**Crucial limitations:** Photographs are *not* automatically matched to the correct building edge or camera orientation. The panel has no metric depth calibration and its alignment is a visual assumption. Multiple photographs are accepted for manual selection, **not fused** into a calibrated multiview reconstruction. A complete building reconstruction would require camera calibration, overlapping coverage and photogrammetry or multi-view 3D AI, plus explicit alignment. This MVP does not claim to generate unseen façades or a watertight building. Avoid processing Google Street View screenshots for derivative geometry; use user-owned/authorized images.

## Windows / VS Code quick start

Extract the ZIP. Open the nested `site2model-ai` folder in VS Code, **not the outer ZIP extraction folder**.

**Terminal 1** (from `site2model-ai`):

```powershell
cd backend
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe -m uvicorn main:app --reload --host 127.0.0.1 --port 8000
```

**Terminal 2** (from `site2model-ai`):

```powershell
cd frontend
npm.cmd install
npm.cmd run dev
```

Visit http://127.0.0.1:5173 (the Vite server listens at 127.0.0.1 by default).

To geocode arbitrary addresses, copy `backend/.env.example` to `backend/.env` and replace the blank value with your private key:

```dotenv
GEOAPIFY_API_KEY=your_private_key_here
```

The backend already loads this file. `.gitignore` prevents `.env` from being committed. **Do not add the Geoapify key to the frontend.**

Overpass building and road data uses several public mirrors. If all mirrors are temporarily unavailable, `OSM_ALLOW_EMPTY_FALLBACK=true` lets the geocoded site and terrain load without showing geometry from a different address; cached OSM data is still preferred whenever available. Set it to `false` if a hard failure is required.

### Optional AI depth mode (larger download)

Use a Python version supported by your PyTorch build (Python 3.11 or 3.12 generally recommended for this project), then in `backend`:

```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements-ai.txt
```

The model `depth-anything/Depth-Anything-V2-Small-hf` downloads on first request, which needs network connectivity. In quick relief mode the backend does not use an AI depth model. **Relative depth does not equal calibrated metric distance.**

## Deploy to Vercel

The repository deploys as one Vercel project with two services (see `vercel.json`):
the Vite frontend at `/` and the FastAPI backend at `/api` (and `/health`). The
frontend calls `/api/...` on the same domain, so no CORS setup or API URL is needed.

1. In Vercel, import the GitHub repository. Keep **Root Directory** `./` and the
   **Services** preset (Vercel reads `vercel.json`).
2. Add environment variables (Project → Settings → Environment Variables):
   - `GEOAPIFY_API_KEY`: needed to search any address (secret; never commit it).
   - `SITE2MODEL_USER_AGENT`: identifies the app to OpenStreetMap and other data services.
3. Deploy. Every push to `main` redeploys automatically.

Hosted limits to know:
- Each request can run for up to 300 s (Hobby plan); large 1,000 m sites take the longest.
- Request bodies are limited to 4.5 MB. Large photos are resized in the browser before
  upload; EPW weather files over 4.5 MB must be used locally.
- The data cache lives in `/tmp` and is cleared when the server restarts.
- EnergyPlus and Radiance are not available on Vercel; those runs report "unavailable".
  All in-browser analysis (solar, shadows, runoff, reports) works normally.

## Data ownership and export

Geoapify, OpenStreetMap and OpenTopoData provide geocoding and geographic context. Their respective usage, attribution, and data licenses apply. The browser sends only the chosen photograph to the local FastAPI server for the depth endpoint; this demo does not store photos persistently. The exported GLB includes your selected photo as a texture; only export photos for which you have sufficient rights.

The frontend proxies `/api` to the backend through Vite. **Do not publish the development backend without production safeguards** (authentication, HTTPS, request limits, privacy policy).

## Next stage: genuine multi-view reconstruction

A future reconstruction worker can take 15–50+ overlapping authorized photos, recover cameras via photogrammetry (such as COLMAP), generate a textured point cloud/mesh, then register it to the OSM footprint by control points. It should report scale and confidence, and leave missing or unverifiable geometry blank or visibly inferred. This workflow is not in the current MVP.


## Offline-resilient OSM cache (update)

Successful building/road data is saved in `backend/.osm_cache/`. Requests use cached data for 30 days by default (`OSM_CACHE_SECONDS=2592000`); if all public Overpass servers fail later, the backend uses the older saved response for exactly the same coordinates, radius, and building/road layer selection. Terrain still depends on its own live service. Do not delete `.osm_cache` if you want to reuse sites offline. The cache does not help with a site that has never downloaded successfully. The server logs a warning when stale data is used, and saved data may not reflect recent edits to OSM.
