`libexpat.so.1` is the unmodified library from Ubuntu 22.04 (package libexpat1 2.4.7-1ubuntu0.14, amd64, MIT license).
rasterio needs it on Linux but does not bring it along, and small cloud servers such as Vercel do not have it.
`main.py` loads this copy only when the system has none. Windows and Mac do not use it.
