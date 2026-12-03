# Flight Path Analyser

A laptop app for ArduPilot drones. Plug in the drone's SD card, load a flight
log, and see the full flight path on a satellite map. Every point shows
lat/long and a 10-figure MGRS grid reference (1 m precision).

Designed by Marvels87.

## Features

- **Load a flight**: one click, drag-and-drop, or (desktop app) automatic
  SD card detection. The app watches for a card with `APM/LOGS/*.BIN` and
  offers to load the newest log.
- **Download from the drone by USB** (desktop app): plug the flight
  controller into the laptop, click **Download from drone…**, pick a flight.
  It uses the standard MAVLink log-download protocol (the same as Mission
  Planner / QGroundControl). A copy of each download is saved to
  `Documents/Flight Logs` so it doesn't need downloading again.
- **Import photos & videos** (desktop app): one button copies every photo
  and video from a camera SD card (or a camera that shows up as a drive) to
  `Documents/Flight Media/<date>_<card>`, keeping the card's folders.
  Already-imported files are skipped and nothing on the card is deleted.
  (On most ArduPilot drones the photos are on the camera's card, not the
  flight controller's.)
- **Formats**: ArduPilot DataFlash logs (`.bin`, from the SD card) and
  MAVLink telemetry logs (`.tlog`, from Mission Planner / QGroundControl).
- **Map**: Esri World Imagery satellite map (free, no API key), with optional
  place labels and a street map. The path is coloured by altitude or speed,
  with markers for Start (S), End (E) and Home (H).
- **Point details**: hover or click any point to see UTC/local time, decimal
  and DMS lat/long, the 10-figure grid ref (copy button), altitude
  (above home and MSL), speed, climb rate, heading, battery, satellites and
  flight mode.
- **Flight summary**: date, duration, distance, max altitude, max speed,
  max distance from home, lowest battery voltage and flight modes used.
- **Playback**: timeline slider and play button (1×–50×). Keyboard: Space
  plays/pauses, ← → step through points.
- **Export**: PDF report (map, summary and a waypoint table with grid refs),
  KML/KMZ for Google Earth, GPX, and CSV of every point.

## Running it

**Quickest (any browser):** open `app/index.html` in Chrome, Edge or Safari.
No install is needed. Click **Try sample flight** to see a demo.

**Desktop app (adds photo/video import, USB download from the drone, SD card auto-detection and
native save dialogs):**

```bash
npm install
npm start
```

**Build a macOS app / Windows installer:**

```bash
npm run dist:mac   # run on a Mac → dist/*.dmg
npm run dist:win   # → dist/*.exe
```

## Project layout

| Path | What |
|---|---|
| `app/index.html`, `app/css`, `app/js/app.js` | User interface |
| `app/js/parsers.js` | ArduPilot `.bin` (DataFlash) and `.tlog` (MAVLink) parsers |
| `app/js/flight.js` | Builds the track and summary; GPS time → UTC; flight-mode names |
| `app/js/geo.js` | Lat/long → UTM → MGRS (10-figure), DMS, distances |
| `app/js/exporters.js` | CSV, GPX, KML, KMZ, PDF |
| `electron/main.js` | Desktop shell, SD card watcher, USB download wiring |
| `electron/media-import.js` | Finds and copies photos/videos from SD cards |
| `electron/mavlink-logs.js` | MAVLink log download over USB serial (with gap recovery) |
| `tools/make_sample_logs.py` | Generates a synthetic ArduCopter flight (`.bin` + `.tlog`) |
| `tests/test_parsers.js` | Cross-checks the parsers against `pymavlink` |
| `tests/mock_vehicle.py` | Simulated ArduPilot flight controller on a virtual serial port (pymavlink) |
| `tests/test_usb_download.js` | USB download test against the simulated flight controller |
| `tests/test_media_import.js` | Photo/video import test with a fake camera card |
| `tests/mgrs_ref.py` | Reference MGRS values from the Python `mgrs` library |

## Tests

```bash
pip install pymavlink mgrs
npm run samples   # regenerate sample logs
npm test
```

## Notes

- Grid references are truncated, not rounded (MGRS convention), so a
  10-figure reference names the 1 m square that contains the point. They
  were checked against the Python `mgrs` library on 20,000 random points
  worldwide.
- Altitude "above home" comes from the EKF (`POS.RelHomeAlt`), falling back
  to barometer altitude, then GPS altitude minus home altitude.
- USB download has been tested against a simulated flight controller
  (pymavlink), including 20% packet loss, but not yet on a real drone.
  Real-world speed depends on the flight controller; large logs (tens of MB)
  can take several minutes over USB, same as in Mission Planner. Taking the
  SD card out is faster for big logs.
- The sample flight is synthetic. It has not been recorded on a real drone.
- Map tiles need an internet connection. Offline tile caching is planned.
