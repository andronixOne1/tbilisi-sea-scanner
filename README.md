# Tbilisi Sea Scanner — C-MAP Genesis Bathymetric & Live Habitat Cloud Mapper

Interactive static web app modeling **Tbilisi Sea (Tbilisi Reservoir)** predatory fish habitat using:
- **OpenStreetMap Shoreline & Metric Bathymetry (`0–45 m`)** with Marching Squares depth contours and the **15–50 m perimeter weed belt** (`40–50 m` outside edge).
- **Live + 30-Day Weather & Wind History** via Open-Meteo (`temperature_2m`, `wind_speed_10m`, `wind_direction_10m`, `shortwave_radiation`, `cloud_cover`, `surface_pressure`), driving a physical thermal-inertia water temperature, wind-mixing, and oxythermal stratification model.
- **Variable-Opacity Fish Concentration Clouds** & **Live Fishing Area Suggestions** for **Large Pike (75+ cm)**, **Small/Med Pike (45–65 cm)**, **European Perch**, and **Zander**.
- **Click-on-Map Spot Depth & Cold Wind-Current Probe** computing local bottom depth, thermocline tilt (windward downwelling / leeward upwelling), cold wind-current chill, dissolved oxygen, and exact recommended fishing depth band.

## Deploy on Render
Includes `render.yaml` configured as a zero-build Static Site (`staticPublishPath: .`).
