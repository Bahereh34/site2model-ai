"""Turn the newest USGS lidar scan of a site into a small height map the app reads.

    python -m pip install -r requirements-lidar.txt
    python lidar_heights.py 38.9869 -76.9426 --radius 1020

The scan files are large (often 1-2 GB per site) and are deleted afterwards unless --laz
points to a folder of files you already have. The result, a few MB, goes to lidar/.
"""
from __future__ import annotations

import argparse
import re
import tempfile
from pathlib import Path

import httpx
import laspy
import numpy as np
import rasterio
from pyproj import CRS, Transformer
from rasterio.fill import fillnodata
from rasterio.transform import from_origin

CATALOG = "https://tnmaccess.nationalmap.gov/api/v1/products"
FOLDER = Path(__file__).resolve().parent / "lidar"
NOISE = [7, 14, 15, 17, 18]  # noise, wires, towers, bridge decks


def newest_scan(lat: float, lon: float, radius: float) -> tuple[str, list[str]]:
    dlat, dlon = radius / 111_320, radius / (111_320 * np.cos(np.radians(lat)))
    response = httpx.get(CATALOG, params={"datasets": "Lidar Point Cloud (LPC)", "max": 200, "bbox": f"{lon - dlon},{lat - dlat},{lon + dlon},{lat + dlat}"}, timeout=60)
    response.raise_for_status()
    items = response.json()["items"]
    if not items:
        raise SystemExit("USGS has no lidar scan for this site.")
    project = lambda item: re.search(r"/Projects/([^/]+)/", item["downloadURL"])[1]
    newest = project(max(items, key=lambda item: item["publicationDate"]))
    return newest, sorted({item["downloadURL"] for item in items if project(item) == newest})


def height_map(files: list[Path], lat: float, lon: float, radius: float) -> tuple[np.ndarray, rasterio.Affine, str, tuple[str, str]]:
    """Three bands in meters, 1 m cells: surface and ground elevation, and vegetation height."""
    epsg = f"EPSG:{(32600 if lat >= 0 else 32700) + int((lon + 180) // 6) + 1}"
    cx, cy = Transformer.from_crs("EPSG:4326", epsg, always_xy=True).transform(lon, lat)
    size, left, top = int(2 * radius), round(cx - radius), round(cy + radius)
    ground_sum, ground_count = np.zeros(size * size), np.zeros(size * size)
    surface = np.full(size * size, -np.inf)
    plants, returns = np.zeros(size * size), np.zeros(size * size)
    first_day, last_day = np.inf, -np.inf
    for file in files:
        with laspy.open(file) as reader:
            crs = CRS(reader.header.parse_crs())
            parts = crs.sub_crs_list if crs.is_compound else [crs]
            unit = parts[-1].axis_info[-1].unit_conversion_factor if crs.is_compound else parts[0].axis_info[0].unit_conversion_factor
            into = Transformer.from_crs(parts[0].to_2d(), epsg, always_xy=True)
            back = Transformer.from_crs(epsg, parts[0].to_2d(), always_xy=True)
            corners = np.array([back.transform(cx + i * radius * 1.02, cy + j * radius * 1.02) for i in (-1, 1) for j in (-1, 1)])
            (x0, y0), (x1, y1) = corners.min(0), corners.max(0)
            for points in reader.chunk_iterator(4_000_000):
                x, y = np.asarray(points.x), np.asarray(points.y)
                kind = np.asarray(points.classification)
                keep = (x >= x0) & (x <= x1) & (y >= y0) & (y <= y1) & ~np.isin(kind, NOISE)
                if not keep.any():
                    continue
                x, y = into.transform(x[keep], y[keep])
                col, row = np.floor(x - left).astype(int), np.floor(top - y).astype(int)
                inside = (col >= 0) & (col < size) & (row >= 0) & (row < size)
                cell = (row * size + col)[inside]
                z, kind = np.asarray(points.z)[keep][inside] * unit, kind[keep][inside]
                number, count = np.asarray(points.return_number)[keep][inside], np.asarray(points.number_of_returns)[keep][inside]
                on_ground = kind == 2
                ground_sum += np.bincount(cell[on_ground], z[on_ground], size * size)
                ground_count += np.bincount(cell[on_ground], minlength=size * size)
                np.maximum.at(surface, cell[number == 1], z[number == 1])
                # Laser pulses pass through leaves and twigs, but not through roofs.
                returns += np.bincount(cell, minlength=size * size)
                plants += np.bincount(cell[(count > 1) | ((kind >= 3) & (kind <= 5))], minlength=size * size)
                times = np.asarray(points.gps_time)[keep][inside]
                if len(times):
                    first_day, last_day = min(first_day, times.min()), max(last_day, times.max())
        print("read", file.name, flush=True)
    grid = lambda values: values.reshape(size, size)
    known = ground_count > 0
    ground = np.where(known, ground_sum / np.maximum(ground_count, 1), 0).astype("float32")
    ground = fillnodata(grid(ground), mask=grid(known).astype("uint8"), max_search_distance=200)
    surface = np.where(np.isfinite(grid(surface)), grid(surface), ground)
    above = (surface - ground).clip(0, 400)
    share = grid(plants / np.maximum(returns, 1))
    padded = np.pad(share, 1, mode="edge")
    share = sum(padded[1 + i:size + 1 + i, 1 + j:size + 1 + j] for i in (-1, 0, 1) for j in (-1, 0, 1)) / 9
    bands = np.stack([surface, ground, np.where(share > 0.35, above, 0)])
    # GPS time is stored as seconds since 1980-01-06, minus one billion.
    date = lambda t: str(np.datetime64("1980-01-06") + np.timedelta64(int((t + 1e9) // 86400), "D"))
    return np.round(bands, 1).astype("float32"), from_origin(left, top, 1, 1), epsg, (date(first_day), date(last_day))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("lat", type=float)
    parser.add_argument("lon", type=float)
    parser.add_argument("--radius", type=float, default=1020, help="meters")
    parser.add_argument("--laz", type=Path, help="folder with the scan's .laz files, if already downloaded")
    args = parser.parse_args()
    project, urls = newest_scan(args.lat, args.lon, args.radius)
    print(f"Newest scan: {project}, {len(urls)} files")
    with tempfile.TemporaryDirectory() as temporary:
        folder = args.laz or Path(temporary)
        files = []
        for url in urls:
            path = folder / url.rsplit("/", 1)[1]
            if not path.exists():
                print("downloading", path.name, flush=True)
                with httpx.stream("GET", url, timeout=120, follow_redirects=True) as response, path.open("wb") as out:
                    response.raise_for_status()
                    for block in response.iter_bytes():
                        out.write(block)
            files.append(path)
        bands, transform, epsg, days = height_map(files, args.lat, args.lon, args.radius)
    FOLDER.mkdir(exist_ok=True)
    target = FOLDER / f"{project}_{args.lat:.4f}_{args.lon:.4f}.tif"
    with rasterio.open(target, "w", driver="GTiff", width=bands.shape[2], height=bands.shape[1], count=3, dtype="float32", crs=epsg, transform=transform, compress="deflate", predictor=3, tiled=True) as out:
        out.write(bands)
        out.update_tags(project=project, first_day=days[0], last_day=days[1], units="meters")
    print(f"Saved {target} ({target.stat().st_size / 1e6:.1f} MB), flown {days[0]} to {days[1]}")


if __name__ == "__main__":
    main()
