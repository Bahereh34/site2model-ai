from pyproj import Transformer
from fastapi import HTTPException
import pytest

import main
from main import height_for, parse_osm, UMD_CENTER, GenerateRequest, FocusAnalysisRequest, SimulationRequest


def test_heights():
    assert height_for({"height": "12m"}) == (12, "osm_height")
    assert height_for({"height": "10 ft"}) == (3.048, "osm_height")
    assert height_for({"building:levels": "3"}) == (9.600000000000001, "estimated_from_levels")
    assert height_for({}) == (None, "unknown")


def test_osm_parsing():
    t = Transformer.from_crs("EPSG:4326", "EPSG:32618", always_xy=True)
    lat, lon = UMD_CENTER
    x, y = t.transform(lon, lat)
    poly = [
        {"lat": lat, "lon": lon}, {"lat": lat, "lon": lon + 0.0001},
        {"lat": lat + 0.0001, "lon": lon + 0.0001},
        {"lat": lat + 0.0001, "lon": lon}, {"lat": lat, "lon": lon},
    ]
    bs, rs = parse_osm([{"id": 1, "tags": {"building": "yes"}, "geometry": poly}], t, x, y)
    assert len(bs) == 1 and len(rs) == 0
    assert len(bs[0]["outline"]) == 4


def test_tree_parsing():
    t = Transformer.from_crs("EPSG:4326", "EPSG:32618", always_xy=True)
    lat, lon = UMD_CENTER
    x, y = t.transform(lon, lat)

    def at(dlat, dlon):
        return {"lat": lat + dlat, "lon": lon + dlon}

    wood = [at(0.001, 0.001), at(0.001, 0.002), at(0.002, 0.002), at(0.002, 0.001), at(0.001, 0.001)]
    elements = [
        {"type": "node", "id": 1, "tags": {"natural": "tree", "height": "15 m", "leaf_type": "needleleaved"}, **at(0, 0)},
        {"type": "node", "id": 2, "tags": {"natural": "tree"}, **at(0.1, 0)},  # outside the radius
        {"type": "way", "id": 3, "tags": {"natural": "tree_row"}, "geometry": [at(0, 0), at(0, 0.001)]},
        {"type": "way", "id": 4, "tags": {"natural": "wood"}, "geometry": wood},
    ]
    trees = main.parse_trees(elements, t, x, y, 500)
    mapped = [tree for tree in trees if tree["source"] == "osm_tree"]
    assert len(mapped) == 1 and mapped[0]["height_m"] == 15 and mapped[0]["height_source"] == "osm_height"
    row = [tree for tree in trees if tree["source"] == "estimated_tree_row"]
    assert len(row) == 9  # ~87 m at 9 m spacing, minus the one on the mapped tree
    woodland = [tree for tree in trees if tree["source"] == "estimated_woodland"]
    assert len(woodland) > 50 and all(tree["height_source"] == "assumed" for tree in woodland)
    assert trees == main.parse_trees(elements, t, x, y, 500)


def test_detect_tree_tops():
    np = pytest.importorskip("numpy")
    rows, cols = np.mgrid[0:60, 0:60]
    bump = lambda r, c, h: h * np.exp(-((rows - r) ** 2 + (cols - c) ** 2) / 18)
    heights = np.maximum(np.maximum(bump(15, 15, 12), bump(40, 45, 18)), bump(50, 10, 2)).round().astype("uint8")
    tops = main.detect_tree_tops(heights, 1.0)
    assert len(tops) == 2  # the 2 m shrub is ignored
    (r1, c1, h1), (r2, c2, h2) = tops
    assert (h1, h2) == (18, 12)
    assert abs(r1 - 40.5) <= 1 and abs(c1 - 45.5) <= 1 and abs(r2 - 15.5) <= 1 and abs(c2 - 15.5) <= 1


def test_canopy_trees_replace_estimates_and_skip_buildings():
    np = pytest.importorskip("numpy")
    lat, lon = UMD_CENTER
    t = Transformer.from_crs("EPSG:4326", "EPSG:32618", always_xy=True)
    x, y = t.transform(lon, lat)
    mx, my = Transformer.from_crs("EPSG:4326", "EPSG:3857", always_xy=True).transform(lon, lat)
    heights = np.zeros((200, 200), dtype="uint8")
    heights[100, 100] = heights[100, 160] = heights[40, 100] = 40  # center, east, north
    canopy = (heights, mx - 100.5, my + 100.5, 1.0)
    building = {"outline": [[40, -8], [55, -8], [55, 8], [40, 8]]}
    found = main.canopy_trees(canopy, t, x, y, lat, 500, [building])
    assert len(found) == 2  # the eastern top is inside the building
    assert any(abs(e) < 1 and abs(n) < 1 for e, n, _ in found)
    assert any(abs(e) < 2 and 44 < n < 49 for e, n, _ in found)
    elements = [
        {"type": "node", "id": 1, "tags": {"natural": "tree"}, "lat": lat, "lon": lon},
        {"type": "way", "id": 3, "tags": {"natural": "tree_row"}, "geometry": [{"lat": lat, "lon": lon}, {"lat": lat, "lon": lon + 0.001}]},
    ]
    trees = main.parse_trees(elements, t, x, y, 500, found)
    assert [tree["source"] for tree in trees] == ["osm_tree", "canopy_map"]
    assert trees[0]["height_m"] == 40 and trees[0]["height_source"] == "canopy_map"


def test_tree_cap(monkeypatch):
    monkeypatch.setattr(main, "MAX_TREES", 5)
    t = Transformer.from_crs("EPSG:4326", "EPSG:32618", always_xy=True)
    lat, lon = UMD_CENTER
    x, y = t.transform(lon, lat)
    row = {"id": 1, "tags": {"natural": "tree_row"}, "geometry": [{"lat": lat, "lon": lon}, {"lat": lat, "lon": lon + 0.003}]}
    assert len(main.parse_trees([row], t, x, y, 500)) == 5


def _umd_projection():
    t = Transformer.from_crs("EPSG:4326", "EPSG:32618", always_xy=True)
    lat, lon = UMD_CENTER
    return lat, lon, t, *t.transform(lon, lat)


def test_detailed_terrain_orientation_and_cache(monkeypatch, tmp_path):
    np = pytest.importorskip("numpy")
    monkeypatch.setattr(main, "OSM_CACHE_DIR", tmp_path)
    lat, lon, t, x, y = _umd_projection()
    base_y = 12500 * 256
    calls = []

    def tile(client, zoom, tx, ty):
        calls.append((tx, ty))
        cols, rows = np.meshgrid(np.arange(256) + tx * 256, np.arange(256) + ty * 256)
        return (cols - 2400000) * 0.01 - (rows - base_y) * 0.1  # rises east and, faster, north

    monkeypatch.setattr(main, "_terrain_tile", tile)
    grid = main.terrain_grid(lat, lon, 250, t, x, y)
    n, h = grid["n"], grid["elevations_m"]
    assert grid["status"] == "terrain_tiles" and n == 51 and len(h) == n * n and min(h) == 0
    south_west, south_east, north_west = h[0], h[n - 1], h[n * (n - 1)]
    assert south_west < south_east < north_west
    count = len(calls)
    assert main.terrain_grid(lat, lon, 250, t, x, y) == grid and len(calls) == count


def test_terrain_falls_back_when_offline(monkeypatch, tmp_path):
    monkeypatch.setattr(main, "OSM_CACHE_DIR", tmp_path)

    def offline(*args, **kwargs):
        raise main.httpx.ConnectError("offline")

    monkeypatch.setattr(main, "_terrain_tile", offline)
    monkeypatch.setattr(main.httpx.Client, "post", offline)
    lat, lon, t, x, y = _umd_projection()
    grid = main.terrain_grid(lat, lon, 250, t, x, y)
    assert grid["status"] == "flat_fallback" and len(grid["elevations_m"]) == grid["n"] ** 2
    assert not (tmp_path / "terrain").exists()


def test_parse_atlas14():
    text = "Point precipitation frequency estimates (millimeters)\nby duration for ARI (years):, 1,2,10\n60-min:, 30,37,54\n24-hr:, 67,81,124\n"
    assert main.parse_atlas14(text) == {"1": 67, "2": 81, "10": 124}
    with pytest.raises(ValueError):
        main.parse_atlas14("Error: location not covered")


def test_soil_group_shares():
    areas = [["1", "3.0"], ["2", "1.0"], ["3", "5.0"]]
    components = [["1", "Sassafras", "60", "B"], ["1", "Urban land", "30", "D"], ["1", "Unknown", "10", None],
                  ["2", "Issue", "50", "B/D"], ["2", "Downer", "50", "A"], ["3", "Urban land", "100", "D"]]
    assert main.soil_group_shares(areas, components) == {"A": 0.125, "B": 0.75, "C": 0, "D": 0.125}
    with pytest.raises(ValueError):
        main.soil_group_shares([["3", "5.0"]], components)


def test_hydrology_is_optional_and_cached(monkeypatch, tmp_path):
    monkeypatch.setattr(main, "OSM_CACHE_DIR", tmp_path)
    calls = []

    def soil(*args):
        calls.append(1)
        return {"group_shares": {"A": 0, "B": 1, "C": 0, "D": 0}, "source": "test"}

    def offline(*args):
        raise main.httpx.ConnectError("offline")

    monkeypatch.setattr(main, "_fetch_soil", soil)
    monkeypatch.setattr(main, "_fetch_rainfall", offline)
    monkeypatch.setattr(main, "_fetch_impervious", offline)
    for _ in range(2):
        result = main.site_hydrology(*UMD_CENTER, 500, 32618, 0, 0)
        assert result["rainfall"] is None and result["impervious"] is None and result["soil"]["group_shares"]["B"] == 1
    assert len(calls) == 1
    assert main.site_hydrology(48.85, 2.29, 500, 32631, 0, 0) == {"rainfall": None, "soil": None, "impervious": None}


def test_request_defaults():
    req = GenerateRequest()
    assert req.radius_m == 500 and req.buildings and req.roads and req.terrain and req.trees and req.topography


def test_umd_preset_does_not_require_geoapify_key(monkeypatch):
    monkeypatch.setattr(main, "GEOAPIFY_API_KEY", "")
    assert main.geocode("University of Maryland, College Park")[0:2] == UMD_CENTER


def test_arbitrary_address_requires_geoapify_key(monkeypatch):
    monkeypatch.setattr(main, "GEOAPIFY_API_KEY", "")
    with pytest.raises(HTTPException, match="GEOAPIFY_API_KEY"):
        main.geocode("1600 Pennsylvania Avenue NW, Washington, DC")


def test_focused_polygon_analysis(monkeypatch):
    monkeypatch.setattr(main, "current_wind", lambda lat, lon: {"status": "available", "direction_deg": 180, "speed_kmh": 5})
    request = FocusAnalysisRequest(
        model={"location": {"lat": UMD_CENTER[0], "lon": UMD_CENTER[1], "radius_m": 500}, "buildings": []},
        scope="area", polygon=[[-20, -20], [20, -20], [20, 20], [-20, 20]], grid_size=8,
    )
    result = main.analyze_focused(request)
    assert result["status"] == "completed" and len(result["solar"]["cells"]) == 64


def test_simulation_without_weather_returns_json_status(monkeypatch):
    monkeypatch.setenv("WEATHER_EPWS_DIR", "definitely-missing-weather-folder")
    result = main.simulate(SimulationRequest(model={"location": {}, "buildings": []}))
    assert result["status"] == "unavailable"
    assert result["energyplus"]["status"] == "unavailable"
