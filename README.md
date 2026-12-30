# Site2Model AI — Geoapify + OSM + user-owned photo façade MVP

This is an updated version of the working image-and-address application. There is **no Google Maps API**.

## What works

1. **Address → 3D urban context:** Geoapify geocodes a non-demo address; OpenStreetMap Overpass supplies building footprints and roads; optional OpenTopoData SRTM supplies coarse terrain. The preconfigured University of Maryland anchor works without Geoapify.
   The **Trees** layer finds individual trees and their heights in the Meta/WRI Canopy Height Map v2 (about 1 m pixels, satellite-derived, free, no key) and adds OSM `natural=tree` points. Trees under 3 m and detections inside building footprints are skipped. Every tree is shown: trees near the camera are drawn in detail, distant ones with simpler crowns. The canopy map needs `rasterio` (in `requirements.txt`); without it only trees mapped in OSM appear. Positions and heights are detected, not surveyed, the source imagery can be several years old, and crown widths are estimated from height. If the canopy map cannot be reached, the app uses OSM only and fills mapped tree rows and woods with representative trees. Canopy data is cached in `backend/.osm_cache/canopy/`. Trees shade the in-app solar map; they do not affect the wind, EnergyPlus or Radiance results.
   The **Topography** layer draws contour lines at real elevations, with every fifth line heavier and labeled; the interval can be changed (1 to 500 ft). Elevation comes from AWS Terrain Tiles on a grid of about 33 ft (USGS 3DEP in the US, SRTM and other sources elsewhere, no key), cached in `backend/.osm_cache/terrain/`. If the tiles cannot be reached, the app falls back to the coarse OpenTopoData grid. Near coasts the data can include the sea floor. Elevations are not survey-grade. Contours are exported to GLB as line objects.
   **Accessibility** (in *Model layers*) shows how people reach the site, from OpenStreetMap: rail lines and stations, bus stops, curb ramps (lowered curbs) and step-free entrances. Dashed lines and white icons are under construction, such as the Purple Line at the University of Maryland; short dashes are underground. Click an item for details and its straight-line distance to the site center. It is on screen and in the JSON export, not in the GLB. Coverage depends on volunteers, so it is not an ADA survey.
   **Measured heights:** building heights come from USGS airborne lidar where a scan exists (free, no key; most of the US). The app reads 2 m surface and ground models from the Microsoft Planetary Computer and uses the typical (median) roof height above the ground around each footprint; the highest part is stored as `height_top_m`. Buildings the scan does not show, usually ones built later, keep their OSM height or stay unknown. The selection card names the source and scan year. Check that year: the online scan of UMD is from 2014, while the UMD height map included in `backend/lidar/` was flown in December 2023 (published by USGS as 2024) and covers a 1,000 m radius. For a newer scan, run `python lidar_heights.py LAT LON` in `backend/` (after `pip install -r requirements-lidar.txt`). It downloads the newest USGS point cloud, often 1-2 GB, and saves a small height map in `backend/lidar/` that the app then prefers. Such a map also supplies tree positions, heights and crown widths when the scan is at most 6 years old. Results are cached in `backend/.osm_cache/lidar/`. Google Earth imagery is not used: it has no height values, and its terms restrict extracting data.
   **Solar radiation** (Analysis tab) maps sunlight on the ground at one time, over a day or over a year, for typical weather or a clear sky. Sunlight comes from ten years of hourly NASA POWER satellite data (free, no key, about 1° resolution, cached in `backend/.osm_cache/solar/`), split into direct and diffuse light and shaded by terrain, buildings and trees. Deciduous and unidentified trees are bare from November to mid-April. An uploaded or downloaded EPW can be used instead (*Your EPW*): its global and diffuse radiation are averaged by hour for each month. The app warns when the station is over 60 miles away. Not included: roofs, façades, light bounced off buildings, and buildings outside the study area. Results depend on the building heights, many of which are assumed. Hours are solar time. If NASA cannot be reached, a clear-sky formula is used and labeled.
   **Night lamps**: warm lamps stand at positions mapped in OpenStreetMap. Blue lamps are estimated, evenly spaced along roads and paths with no lamp mapped within 40 m; roads and paths tagged `lit=no` get none. Lit windows and moonlight are decorative.
   **Transportation GIS** (Site tab, after generating) overlays public US DOT data from the National Transportation Atlas Database: transit stops and routes (National Transit Map), annual average vehicles per day (FHWA HPMS) and rail lines (North American Rail Network). No key is needed. Data is requested only when a layer is switched on, clipped to the study radius, and cached in `backend/.osm_cache/transport/`. Click a stop or line for its name, details and data year. US only. Traffic counts exist only for roads that states report, many local roads have none, and underground transit lines are drawn on the surface. The overlay is on screen and in the JSON export (once loaded), not in the GLB. Set `NTAD_URL` to use another copy of the service.
   **Roads** are drawn curb to curb. The width comes from OSM when recorded; otherwise it is estimated from the number of lanes (10.8 ft each) or the road type. Sidewalks are drawn beside the curb where OSM tags them, or in their own mapped position; if OSM does not record a sidewalk, none is drawn. Click a road to see its width and where the number comes from. Estimated widths are not survey data.
   **Units:** the app shows US customary units: feet, square feet (and acres for the site), cubic feet, inches of rain, miles for long distances, mph for wind and Btu for solar energy. Calculations, the API and exports stay metric: GLB is defined in meters, and JSON field names end in `_m`, `_m2`, `_m3` or `_mm`. `contour_interval_ft` is also exported.
   **Storm runoff** (in *Model summary*) estimates the volume of rain that runs off in a 24-hour storm with the USDA NRCS Curve Number method (TR-55). Inputs are looked up for the site: NOAA Atlas 14 rainfall, USDA SSURGO soil groups and the NLCD 2021 paved-surface map (about 30 m), combined with the model's roofs, roads and tree crowns. With a project site it compares before and after, including cleared trees and the proposed footprint. Both the storm and the soil group can be overridden. Assumptions: road widths are typical values by type; ground under trees is woods-grass and other unpaved ground is lawn, both in good condition; cleared buildings become lawn; "after" adds only the building footprint, so add paving yourself. It gives event volume, not peak flow, and is not a drainage design. Outside the US, set the rainfall and soil group by hand.
   **Project site:** after generating, use **Draw site boundary** and click the corners in the 3D view to mark where your design will go. The panel shows area and perimeter, and can clear existing buildings (those mostly inside) and trees from the site. Roads are not removed. The cleared site is used in the 3D view, GLB export and analyses; the JSON export keeps all original geometry and adds a `project_site` entry.
   **Building design:** choose *Simple massing* to fill the site boundary with a block set by setback, number of floors and floor height (shows total floor area, footprint, coverage and FAR), or *Upload my own model* to import an uncompressed `.glb` up to 100 MB from Rhino or Blender. Drag the imported model to move it; rotation, position, file units and up axis can be set in the panel. The file stays in the browser. Designs are included in GLB/JSON exports and in the analyses, where an imported model is simplified to its convex outline at full height. Floor areas are gross and do not check zoning rules.
   **Explore and drop a pin:** the toolbar over the 3D view switches left-drag between *Orbit* and *Pan* (right-drag always does the other). A live OpenStreetMap street map on real elevation surrounds the site, so you can pan past its edge in any direction; *Back to site* returns. Choose *Drop pin*, click anywhere (this also works before a first site is generated), set a radius from 350 to 3,250 ft and press *Generate site here*. The new site replaces the current one, so export first if you want to keep it. The surrounding map is for orientation only and is not exported. Map tiles come from the public OpenStreetMap server, which is meant for light use; for many users set `VITE_MAP_TILE_URL` to your own tile provider.
   **Big sections** (button over the 3D view) has its own area, separate from the site boundary: click where the two cuts should cross, set their length (up to about 1,310 ft) and open them on their own page. No boundary is needed; if one is drawn, it is only marked on the drawings. The Site analysis page still has sections of the drawn site.
   **3D section for Rhino** (*Big sections* page; Site analysis page, *Section cut* and *Big sections*): saves the model with everything in front of the cut really removed, as a native `.3dm` for Rhino 7 or newer. Buildings are capped solids, the ground is a closed mesh, and *Cut lines* holds the outlines at the cut. Units are feet, X = east, Y = north of the study center, Z = real elevation, the same as the topography DXF. An imported design is exported as its simplified outline, as in the analyses. Tunnels and mapped plaza outlines without a width are left out.
   **Watershed areas A to G:** on the 3D model, *Analysis* and tick *Watersheds and storm runoff*; on the Site analysis page, the *Watersheds* tab, with acres, storm runoff and PNG or SVG download. Areas are lettered by size, up to eight; underground storm drains are not included.  
   **Site plan drawing** (Site analysis page): a black and white line plan of the site and about 180 ft around it, with buildings, doors, streets, paths, steps, walls, fences, trees at crown width and contours. Download as `.3dm` (flat, on named layers), SVG or PNG. Walls, doors, lawns and parking come from OpenStreetMap through `/api/plan-details` and are cached in `backend/.osm_cache/plan/`. It is not a land survey: only mapped items appear, many widths are estimated, corners are rounded by a typical radius and step counts are illustrative.
2. **Select an OSM building:** Click a building in the 3D site viewer. Selected buildings appear orange. Press *Center site on this building* to rebuild the site around it, using the current study radius; it stays selected and becomes the target of the focused analysis.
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
