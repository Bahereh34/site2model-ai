import math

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


def test_every_tree_is_kept():
    t = Transformer.from_crs("EPSG:4326", "EPSG:32618", always_xy=True)
    lat, lon = UMD_CENTER
    x, y = t.transform(lon, lat)
    detected = [(i % 100 * 6 - 300, i // 100 * 6 - 300, 10) for i in range(10000)]
    assert len(main.parse_trees([], t, x, y, 500, detected)) == 10000


def test_road_dimensions():
    road = main.road_dimensions({"highway": "residential", "width": "30 ft", "sidewalk": "right", "sidewalk:right:width": "5'"})
    assert road["width_m"] == pytest.approx(9.144) and road["width_source"] == "osm_width"
    assert road["sidewalks"]["left"]["status"] == "absent"
    assert road["sidewalks"]["right"]["status"] == "attached" and road["sidewalks"]["right"]["width_m"] == pytest.approx(1.524)
    lanes = main.road_dimensions({"highway": "primary", "lanes": "4", "sidewalk:both": "separate"})
    assert lanes["width_m"] == pytest.approx(13.2) and lanes["width_source"] == "estimated_from_lanes"
    assert {side["status"] for side in lanes["sidewalks"].values()} == {"separate"}
    plain = main.road_dimensions({"highway": "service"})
    assert plain["width_source"] == "estimated_road_type" and plain["sidewalks"]["left"]["status"] == "unknown"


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
        scope="area", polygon=[[-20, -20], [20, -20], [20, 20], [-20, 20]],
    )
    result = main.analyze_focused(request)
    assert result["status"] == "completed"
    assert result["bounds_m"] == {"min_east": -20, "max_east": 20, "min_north": -20, "max_north": 20}


def test_simulation_without_weather_returns_json_status(monkeypatch):
    monkeypatch.setenv("WEATHER_EPWS_DIR", "definitely-missing-weather-folder")
    result = main.simulate(SimulationRequest(model={"location": {}, "buildings": []}))
    assert result["status"] == "unavailable"
    assert result["energyplus"]["status"] == "unavailable"


def test_clip_to_circle():
    assert main.clip_to_circle([(-20, 0), (20, 0)], 10) == [[[-10, 0], [10, 0]]]
    assert main.clip_to_circle([(-20, 11), (20, 11)], 10) == []
    # Leaves and comes back: two separate parts, not joined across the outside.
    parts = main.clip_to_circle([(0, 0), (20, 0), (20, 5), (0, 5)], 10)
    assert len(parts) == 2 and parts[0] == [[0, 0], [10, 0]] and parts[1][-1] == [0, 5]


def test_parse_transport():
    lat, lon, t, x, y = _umd_projection()
    point = lambda dlon, **tags: {"properties": tags, "geometry": {"type": "Point", "coordinates": [lon + dlon, lat]}}
    stops = main.parse_transport("stops", [
        point(0, stop_id="1", feed_id="a", stop_name="Main St", stop_type_text='"Bus"', location_type="0"),
        point(0, stop_id="2", feed_id="a", stop_name="Entrance", location_type="2"),
        point(0.1, stop_id="3", feed_id="a", stop_name="Far away"),
    ], t, x, y, 500)
    assert [(s["name"], s["mode"], s["position"]) for s in stops] == [("Main St", "Bus", [0, 0])]
    line = [[lon - 0.1, lat], [lon + 0.1, lat]]
    shape = lambda coords, **tags: {"properties": {"feed_id": "a", "route_id": "7", **tags}, "geometry": {"type": "LineString", "coordinates": coords}}
    routes = main.parse_transport("routes", [shape(line, route_short_name="7", route_color="FF0000"), shape(line)], t, x, y, 500)
    assert len(routes) == 1 and len(routes[0]["paths"]) == 1 and routes[0]["color"] == "#ff0000"
    assert all(math.hypot(*p) <= 500.01 for p in routes[0]["paths"][0])
    traffic = main.parse_transport("traffic", [shape(line, AADT=35500, F_SYSTEM=3)], t, x, y, 500)
    assert traffic[0]["vehicles_per_day"] == 35500 and traffic[0]["road_class"] == "Principal arterial"


def test_transport_layers_fail_independently_and_use_stale_cache(monkeypatch, tmp_path):
    monkeypatch.setattr(main, "OSM_CACHE_DIR", tmp_path)
    calls, down = [], {"rail"}

    def query(name, *args):
        calls.append(name)
        if name in down:
            raise main.httpx.ConnectError("offline")
        return [], False

    monkeypatch.setattr(main, "_query_ntad", query)
    request = main.TransportRequest(lat=UMD_CENTER[0], lon=UMD_CENTER[1])
    layers = main.transport(request)["layers"]
    assert layers["rail"]["status"] == "unavailable" and layers["stops"]["status"] == "available"
    main.transport(request)
    assert calls.count("stops") == 1 and calls.count("rail") == 2  # failures are not cached
    down.add("stops")
    monkeypatch.setattr(main, "OSM_CACHE_SECONDS", 0)
    assert main.transport(request)["layers"]["stops"]["status"] == "stale"


def test_ntad_errors_inside_http_200_are_failures(monkeypatch):
    real = main.httpx.Client
    reply = lambda request: main.httpx.Response(200, json={"error": {"code": 400}})
    monkeypatch.setattr(main.httpx, "Client", lambda **kw: real(transport=main.httpx.MockTransport(reply)))
    with pytest.raises(ValueError):
        main._query_ntad("stops", *UMD_CENTER, 500)


def test_pin_replaces_the_address(monkeypatch):
    monkeypatch.setattr(main, "GEOAPIFY_API_KEY", "")
    monkeypatch.setattr(main, "query_osm", lambda *args: [])
    monkeypatch.setattr(main, "site_hydrology", lambda *args: {})
    monkeypatch.setattr(main, "current_wind", lambda *args: {})
    request = GenerateRequest(lat=40.0, lon=-75.0, radius_m=457, trees=False, terrain=False, topography=False)
    location = main.generate(request)["location"]
    assert (location["lat"], location["lon"], location["radius_m"], location["source"]) == (40.0, -75.0, 457, "pin")
    assert location["address"] == "Pinned location (40.00000, -75.00000)"


def test_demo_fallback_never_uses_another_site(monkeypatch, tmp_path):
    monkeypatch.setattr(main, "OSM_CACHE_DIR", tmp_path)
    monkeypatch.setattr(main, "OSM_ALLOW_EMPTY_FALLBACK", True)

    def offline(*args, **kwargs):
        raise main.httpx.ConnectError("offline")

    monkeypatch.setattr(main.httpx.Client, "post", offline)
    monkeypatch.setattr(main.httpx.Client, "get", offline)
    way = lambda lat, lon: [{"id": 1, "tags": {"building": "yes"}, "geometry": [{"lat": lat, "lon": lon}]}]
    (tmp_path / "dc.json").write_text(main.json.dumps(way(38.8977, -77.0365)))
    assert main.query_osm(*UMD_CENTER, 500, True, True) == []
    (tmp_path / "umd.json").write_text(main.json.dumps(way(*UMD_CENTER)))
    assert main.query_osm(*UMD_CENTER, 500, True, True) == way(*UMD_CENTER)


def test_opening_date():
    assert [main.opening_date(v) for v in ("12/2027", "2027", "2027-12-01", "soon", None)] == ["2027-12", "2027", "2027-12", None, None]


def test_parse_access():
    lat, lon, t, x, y = _umd_projection()
    node = lambda i, **tags: {"type": "node", "id": i, "lat": lat, "lon": lon, "tags": {k.replace("__", ":"): v for k, v in tags.items()}}
    track = lambda i, **tags: {"type": "way", "id": i, "tags": tags, "geometry": [{"lat": lat, "lon": lon - 0.1}, {"lat": lat, "lon": lon + 0.1}]}
    result = main.parse_access([
        track(1, railway="light_rail", name="Purple Line", opening_date="12/2999"),
        track(2, railway="subway", tunnel="yes"), track(3, railway="abandoned"), track(4, railway="rail", service="yard"),
        {"type": "relation", "id": 9, "tags": {"route": "subway", "name": "Metro Red Line", "colour": "#BF0D3E"}, "members": [{"type": "way", "ref": 2}]},
        node(5, construction__railway="station", name="Campus Drive UMD"), node(6, public_transport="station", name="Campus Drive UMD"),
        node(7, highway="bus_stop", shelter="yes"), node(8, kerb="lowered"), node(10, kerb="raised"), node(11, entrance="main", wheelchair="yes"),
        {**node(12, highway="bus_stop"), "lat": lat + 1},
    ], t, x, y, 500)
    purple, metro = result["lines"]
    assert (purple["status"], purple["opens"], purple["color"]) == ("construction", "2999-12", "#75308b")
    assert (metro["name"], metro["status"], metro["color"], metro["underground"]) == ("Metro Red Line", "open", "#bf0d3e", True)
    assert [(s["kind"], s["status"]) for s in result["stops"]] == [("station", "construction"), ("bus", "open")]
    assert [f["kind"] for f in result["features"]] == ["curb_ramp", "entrance"]


def test_street_lamps(monkeypatch, tmp_path):
    monkeypatch.setattr(main, "OSM_CACHE_DIR", tmp_path)
    lat, lon = UMD_CENTER
    lamp = lambda i, dlat, **tags: {"type": "node", "id": i, "lat": lat + dlat, "lon": lon, "tags": {"highway": "street_lamp", **tags}}
    elements = [lamp(1, 0.001, height="5"), lamp(2, 0.1), {**lamp(3, 0), "tags": {"highway": "bus_stop"}}]
    monkeypatch.setattr(main, "_query_osm_features", lambda *args: elements)
    request = main.TransportRequest(lat=lat, lon=lon, radius_m=500)
    result = main.street_lamps(request)
    assert [item["id"] for item in result["lamps"]] == [1] and result["lamps"][0]["height_m"] == 5
    assert result["lamps"][0]["position"] == pytest.approx([0, 111], abs=3)
    monkeypatch.setattr(main, "_query_osm_features", lambda *args: pytest.fail("cache not used"))
    assert main.street_lamps(request) == result


def test_solar_climate_keeps_the_measured_energy():
    # Synthetic year: 50% of the sunlight above the atmosphere arrives as beam and 20% as diffuse.
    import math
    from datetime import datetime, timedelta
    lat, lon, total, diffuse = 39.0, -77.0, {}, {}
    for h in range(365 * 24):
        at = datetime(2023, 1, 1) + timedelta(hours=h)
        day = at.timetuple().tm_yday
        b = 2 * math.pi * (day - 81) / 365
        solar = at.hour + 0.5 + lon / 15 + (9.87 * math.sin(2 * b) - 7.53 * math.cos(b) - 1.5 * math.sin(b)) / 60
        outside = 1361 * (1 + 0.033 * math.cos(2 * math.pi * day / 365)) * sum(max(0, main.sun_height(lat, day, solar + s)) for s in (-0.4, -0.2, 0, 0.2, 0.4)) / 5
        total[at.strftime("%Y%m%d%H")], diffuse[at.strftime("%Y%m%d%H")] = outside * 0.7, outside * 0.2
    total["2023070112"] = -999  # missing hour
    series = {"ALLSKY_SFC_SW_DWN": total, "ALLSKY_SFC_SW_DIFF": diffuse, "CLRSKY_SFC_SW_DWN": total, "CLRSKY_SFC_SW_DIFF": diffuse}
    result = main.solar_climate(series, lat, lon)
    for month in range(12):
        assert result["typical"]["beam"][month] == pytest.approx([0.5] * 24, abs=0.001)
        assert result["typical"]["diffuse"][month] == pytest.approx([0.2] * 24, abs=0.001)


def test_wind_climate_counts_directions_by_season():
    speeds = {"2023010100": 4.0, "2023010101": 6.0, "2023070100": 2.0, "2023070101": 3.0, "2023070102": -999}
    directions = {"2023010100": 350.0, "2023010101": 5.0, "2023070100": 180.0, "2023070101": 270.0, "2023070102": 90.0}
    # Spring and fall need at least one hour each.
    speeds.update({"2023040100": 1.0, "2023100100": 1.0}); directions.update({"2023040100": 90.0, "2023100100": 90.0})
    roses = main.wind_climate(speeds, directions)
    assert roses["winter"][0] == {"share": 1.0, "mean_ms": 5.0, "strong_ms": 6.0, "hours": [0.0] * 8 + [0.5, 0.0, 0.0, 0.0, 0.5]}  # 350 and 5 degrees are both north
    assert roses["summer"][8]["share"] == roses["summer"][12]["share"] == 0.5
    assert roses["summer"][4] == {"share": 0.0, "mean_ms": None, "strong_ms": None, "hours": []}  # the missing hour is skipped


def _scan(np, year, plants=None):
    """A flat 10 m high site, 200 m wide, scanned at 1 m."""
    return {"surface": np.full((200, 200), 10.0), "ground": np.full((200, 200), 10.0), "plants": plants, "left": -100.0, "top": 100.0, "pixel": 1.0, "year": year}


def test_measure_buildings():
    np = pytest.importorskip("numpy")
    pytest.importorskip("rasterio")
    square = lambda e, **more: {"outline": [[e, 0], [e + 20, 0], [e + 20, 20], [e, 20]], "height_m": None, "height_source": "unknown", **more}
    year = main.time.gmtime().tm_year
    scan = _scan(np, year - 12)
    scan["surface"][80:100, 20:40] = 25  # 15 m roof ...
    scan["ground"][80:100, 20:40] = 25  # ... that the scan mistook for ground
    scan["surface"][85:88, 25:28] = 30  # with a small tower
    scan["surface"][80:100, 60:80] = 10 + np.random.default_rng(1).uniform(3, 20, (20, 20))  # trees
    scan["surface"][80:100, 140:160] = 16
    buildings = [square(-80), square(-40), square(0), square(40, height_m=30, height_source="osm_height"), square(90)]
    assert main.measure_buildings(buildings, scan, 0, 0) == 1
    assert (buildings[0]["height_m"], buildings[0]["height_top_m"], buildings[0]["height_source"]) == (15, 20, f"usgs_lidar_{year - 12}")
    assert [b["height_m"] for b in buildings[1:]] == [None, None, 30, None]  # trees, not built yet, rebuilt, outside
    scan["year"] = year - 1
    main.measure_buildings(buildings, scan, 0, 0)
    assert buildings[3]["height_m"] == 6  # a recent scan is trusted over the tag


def test_lidar_trees_measure_crowns():
    np = pytest.importorskip("numpy")
    plants = np.zeros((200, 200))
    rows, cols = np.mgrid[:200, :200]
    distance = np.hypot(rows - 60, cols - 120)
    plants[distance <= 5] = 12 - distance[distance <= 5] * 0.5
    plants[100:103, 100:103] = 9  # on a roof
    plants[150, 60] = 8  # a lamp post
    building = {"outline": [[-5, -10], [10, -10], [10, 5], [-5, 5]]}
    trees = main.lidar_trees(_scan(np, 2024, plants), 0, 0, 90, [building])
    assert len(trees) == 1
    east, north, height, crown = trees[0]
    assert (east, north) == pytest.approx((20.5, 39.5), abs=1) and height == 12 and 9 <= crown <= 12
    tree = main.parse_trees([], None, 0, 0, 90, trees, "usgs_lidar_2024")[0]
    assert tree["source"] == tree["height_source"] == "usgs_lidar_2024" and tree["crown_diameter_m"] == round(crown, 2)


def test_epw_solar(monkeypatch, tmp_path):
    import math
    from datetime import datetime, timedelta
    lat, lon, zone = 38.98, -76.92, -5
    lines = [f"LOCATION,College Park,MD,USA,TMYx,1,{lat},{lon},{zone},15"] + ["X"] * 7
    for h in range(8760):
        at = datetime(2001, 1, 1) + timedelta(hours=h)
        day = at.timetuple().tm_yday
        b = 2 * math.pi * (day - 81) / 365
        solar = at.hour + 0.5 + lon / 15 - zone + (9.87 * math.sin(2 * b) - 7.53 * math.cos(b) - 1.5 * math.sin(b)) / 60
        outside = 1361 * (1 + 0.033 * math.cos(2 * math.pi * day / 365)) * sum(max(0, main.sun_height(lat, day, solar + s)) for s in (-0.4, -0.2, 0, 0.2, 0.4)) / 5
        lines.append(f"2010,{at.month},{at.day},{at.hour + 1},0,x,0,0,0,0,0,0,0,{outside * 0.6},0,{outside * 0.2}")
    result = main.epw_solar("\n".join(lines))
    for month in range(12):
        assert result["beam"][month] == pytest.approx([0.4] * 24, abs=0.001)
        assert result["diffuse"][month] == pytest.approx([0.2] * 24, abs=0.001)
    monkeypatch.setattr(main, "_weather_directory", lambda: tmp_path)
    (tmp_path / "good.epw").write_text("\n".join(lines))
    (tmp_path / "short.epw").write_text("\n".join(lines[:500]))
    request = lambda name, at: main.WeatherSolarRequest(filename=name, lat=at, lon=lon)
    assert main.weather_solar(request("good.epw", lat))["distance_km"] == 0
    assert main.weather_solar(request("good.epw", lat + 1))["distance_km"] == pytest.approx(111, abs=1)
    with pytest.raises(HTTPException, match="full year"):
        main.weather_solar(request("short.epw", lat))
    with pytest.raises(HTTPException, match="not found"):
        main.weather_solar(request("none.epw", lat))


def test_nearest_epw_takes_the_newest_period(monkeypatch, tmp_path):
    mark = lambda name, lon: f"<Placemark><description><![CDATA[<td>URL https://x.org/{name}.zip</td>]]></description><Point><coordinates>{lon},38.98,15</coordinates></Point></Placemark>"
    catalog = mark("Far.TMYx.2011-2025", -80) + mark("Near.TMYx", -76.92) + mark("Near.TMYx.2011-2025", -76.92) + mark("Near.TMYx.2004-2018", -76.92)
    archive = main.io.BytesIO()
    with main.zipfile.ZipFile(archive, "w") as files:
        files.writestr("a.epw", "LOCATION,")
    asked = []

    class Client:
        def __init__(self, **_): pass
        def __enter__(self): return self
        def __exit__(self, *_): pass
        def get(self, url):
            asked.append(url)
            body = catalog.encode() if url.endswith(".kml") else archive.getvalue()
            return main.httpx.Response(200, content=body, request=main.httpx.Request("GET", url))

    monkeypatch.setattr(main.httpx, "Client", Client)
    monkeypatch.setattr(main, "OSM_CACHE_DIR", tmp_path)
    monkeypatch.setattr(main, "_weather_directory", lambda: tmp_path / "weather")
    monkeypatch.delenv("EPW_CATALOG_URL", raising=False)
    result = main._download_epw_nearest(38.99, -76.94, "site")
    assert result["status"] == "downloaded" and result["filename"] == "Near.TMYx.2011-2025.epw"
    assert asked[-1].endswith("Near.TMYx.2011-2025.zip") and (tmp_path / "weather" / result["filename"]).exists()
    assert main._download_epw_nearest(0, 0, "site")["status"] == "manual_required"


def test_local_lidar_map_is_used_first(monkeypatch, tmp_path):
    np = pytest.importorskip("numpy")
    rasterio = pytest.importorskip("rasterio")
    lat, lon = UMD_CENTER
    epsg, _, x, y = main.local_projection(lat, lon)
    bands = np.stack([np.full((600, 600), 30.0), np.full((600, 600), 20.0), np.full((600, 600), 7.0)]).astype("float32")
    for name, day in (("old", "2015-01-01"), ("new", "2023-12-12")):
        with rasterio.open(tmp_path / f"{name}.tif", "w", driver="GTiff", width=600, height=600, count=3, dtype="float32", crs=f"EPSG:{epsg}", transform=rasterio.transform.from_origin(x - 300, y + 300, 1, 1)) as out:
            out.write(bands)
            out.update_tags(last_day=day)
    monkeypatch.setattr(main, "LIDAR_DIR", tmp_path)
    lidar = main.fetch_lidar(lat, lon, 250, epsg)
    middle = lidar["surface"].shape[0] // 2
    assert lidar["year"] == 2023 and lidar["pixel"] == 1
    assert [lidar[k][middle, middle] for k in ("surface", "ground", "plants")] == [30, 20, 7]
    building = {"outline": [[0, 0], [5, 0], [5, 5], [0, 5]], "height_m": 2.4, "height_source": "osm_height"}
    assert main.measure_buildings([building], lidar, x, y) == 0  # covered by trees


def _plane_lidar(np, noise=0.0):
    """Ground at 50 m that drops 1 m per 20 m to the east and rises 1 m per 50 m to the north."""
    half, size = 300, 600
    east = -half + 0.5 + np.arange(size)
    north = half - 0.5 - np.arange(size)
    ground = 50 - east[None, :] / 20 + north[:, None] / 50
    ground = np.round(ground + np.random.default_rng(1).normal(0, noise, ground.shape), 1).astype("float32")
    return {"ground": ground, "left": 1000.0 - half, "top": 2000.0 + half, "pixel": 1.0, "year": 2024}


def test_site_topography_uses_measured_ground():
    np = pytest.importorskip("numpy")
    lidar = _plane_lidar(np, noise=0.05)
    lidar["ground"][290:293, 290:293] = np.nan  # a small gap is filled
    topo = main.site_topography([(-40, -30), (60, -30), (60, 50)], 100, lidar, None, 1000.0, 2000.0)
    z = np.array(topo["elevations_m"], dtype=float).reshape(topo["ny"], topo["nx"])
    east = topo["min_east"] + topo["step_m"] * np.arange(topo["nx"])
    north = topo["min_north"] + topo["step_m"] * np.arange(topo["ny"])
    assert topo["measured"] and topo["step_m"] == 1 and topo["min_east"] == -55
    assert np.abs(z - (50 - east[None, :] / 20 + north[:, None] / 50)).max() < 0.1


def test_site_topography_marks_interpolated_ground():
    np = pytest.importorskip("numpy")
    offsets = np.linspace(-100, 100, 21)
    terrain = {"status": "terrain_tiles", "n": 21, "radius_m": 100, "datum_min_m": 40.0, "elevations_m": (np.add.outer(offsets, offsets * 0) / 10 + 10).ravel().tolist()}
    topo = main.site_topography([(-40, -40), (40, -40), (0, 40)], 100, None, terrain, 0.0, 0.0)
    assert not topo["measured"] and "ESTIMATED" in topo["note"]
    z = np.array(topo["elevations_m"]).reshape(topo["ny"], topo["nx"])
    assert z[-1, 0] > z[0, 0]  # north is uphill, and row 0 is south
    assert main.site_topography([(-40, -40), (40, -40), (0, 40)], 100, None, {"status": "flat_fallback"}, 0.0, 0.0) is None


def test_site_topography_rejects_points_outside_the_study_area():
    with pytest.raises(HTTPException) as error:
        main.site_topography_endpoint(main.SiteTopographyRequest(lat=38.98, lon=-76.94, radius_m=250, polygon=[(0, 0), (900, 0), (0, 50)]))
    assert error.value.status_code == 422


def _flat_lidar(np):
    size = 200
    ground = np.full((size, size), 20.0, dtype="float32")
    return {"surface": ground.copy(), "ground": ground, "plants": np.zeros((size, size), dtype="float32"), "left": -100.0, "top": 100.0, "pixel": 1.0, "year": 2023}


def test_roof_levels_find_a_tower_but_not_a_pitched_roof():
    np = pytest.importorskip("numpy")
    lidar = _flat_lidar(np)
    lidar["surface"][60:90, 60:100] = 30  # 10 m hall, x -40..0, y 10..40
    lidar["surface"][70:80, 70:80] = 45  # 25 m tower
    lidar["surface"][120:140, 60:100] = 26 + 0.5 * np.minimum(np.arange(20), np.arange(20)[::-1])[:, None]
    hall = {"outline": [[-40, 10], [0, 10], [0, 40], [-40, 40]], "height_m": 10, "height_source": "usgs_lidar_2023"}
    gable = {"outline": [[-40, -40], [0, -40], [0, -20], [-40, -20]], "height_m": 8, "height_source": "usgs_lidar_2023"}
    assert main.roof_levels([hall, gable], lidar, 0, 0) == 1 and "parts" not in gable
    assert [(p["base_m"], p["top_m"]) for p in hall["parts"]] == [(0, 10), (10, 25)]
    assert hall["parts"][0]["outline"] == hall["outline"]
    xs = [p[0] for p in hall["parts"][1]["outline"]]
    assert abs(min(xs) + 30) <= 1.5 and abs(max(xs) + 20) <= 1.5


def test_stadium_is_not_a_solid_block():
    np = pytest.importorskip("numpy")
    lidar = _flat_lidar(np)
    lidar["surface"][40:160, 40:60] = 35  # one stand beside an open field
    stadium = {"outline": [[-60, -60], [60, -60], [60, 60], [-60, 60]], "height_m": 40, "height_source": "osm_height"}
    main.roof_levels([stadium], lidar, 0, 0)
    assert stadium["open_structure"] and stadium["height_m"] == 15
    assert all(max(p[0] for p in part["outline"]) < -35 for part in stadium["parts"])


def test_lidar_terrain_orientation():
    np = pytest.importorskip("numpy")
    terrain = main.lidar_terrain(_plane_lidar(np), 100, 1000.0, 2000.0)
    z, n = terrain["elevations_m"], terrain["n"]
    assert terrain["status"] == "usgs_lidar" and z[0] > z[n - 1] and z[-n] > z[0]  # falls east, rises north
    assert abs(terrain["datum_min_m"] - 43) < 0.1


def test_drainage_fills_dips_and_reaches_the_edge():
    np = pytest.importorskip("numpy")
    z = 50 - np.arange(30)[None, :] / 5 + np.zeros((20, 1))  # falls east
    z[8:12, 10:14] -= 5  # a pit
    z[0, 0] = np.nan
    d = np.array(list(main.drainage_directions(z))).astype(int).reshape(z.shape)
    assert d[0, 0] == 9 and d[5, 5] == 0
    steps = [(1, 0), (1, 1), (0, 1), (-1, 1), (-1, 0), (-1, -1), (0, -1), (1, -1)]
    for row in range(20):
        for col in range(30):
            r, c, count = row, col, 0
            while d[r, c] < 8:
                c, r, count = c + steps[d[r, c]][0], r + steps[d[r, c]][1], count + 1
                assert count < 200  # never circles


def test_road_access():
    assert main.road_access({"highway": "service"}) == {"oneway": 0, "cars": "open", "walkers": "open"}
    assert main.road_access({"highway": "service", "oneway": "-1", "access": "private", "foot": "yes"}) == {"oneway": -1, "cars": "limited", "walkers": "open"}
    assert main.road_access({"highway": "tertiary", "access": "no", "motor_vehicle": "yes"})["cars"] == "open"
    assert main.road_access({"highway": "tertiary", "junction": "roundabout"})["oneway"] == 1

def test_parse_plan_details():
    class Same:
        def transform(self, lon, lat):
            return lon, lat
    ring = [{"lon": x, "lat": y} for x, y in [(0, 0), (4, 0), (4, 4), (0, 0)]]
    result = main.parse_plan_details([
        {"type": "way", "tags": {"barrier": "retaining_wall"}, "geometry": ring[:2]},
        {"type": "way", "tags": {"amenity": "parking"}, "geometry": ring},
        {"type": "way", "tags": {"amenity": "parking", "parking": "underground"}, "geometry": ring},
        {"type": "node", "tags": {"entrance": "yes"}, "lon": 1, "lat": 2},
        {"type": "node", "tags": {"entrance": "no"}, "lon": 1, "lat": 2},
    ], Same(), 0, 0)
    assert result["lines"] == [{"kind": "wall", "points": [[0, 0], [4, 0]]}]
    assert result["areas"] == [{"kind": "parking", "points": [[0, 0], [4, 0], [4, 4]]}]
    assert result["entrances"] == [[1, 2]]
