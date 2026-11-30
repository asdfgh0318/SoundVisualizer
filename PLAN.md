# Plan — SoundVisualizer refactor

Living plan. See [CLAUDE.md](CLAUDE.md) for project context and locked decisions. Original scope in [2.md](2.md).

## Architecture

```
┌──────────────────┐  HTTP/WS  ┌─────────────────────────────────────────┐
│  Laptop browser  │ ────────► │  Laptop (dev) → RPi 5 (production)       │
│  React + Vite    │           │  Python 3.12 + FastAPI + asyncio        │
│  Plotly.js + ZS  │           │  ├─ Tyto 1585 (Paweł's MSP serial)      │
└──────────────────┘           │  ├─ NOR-145 (Paweł's WS+FTP) [later]    │
                               │  ├─ 6× UMIK-2 (sounddevice + udev)      │
                               │  ├─ Cutoff watchdog                     │
                               │  ├─ Capture-run orchestrator            │
                               │  └─ Filesystem DB: JSON+WAV per meas    │
                               └─────────────────────────────────────────┘
```

## Data store

```
data/
  <motor>__<propeller>__<shroud>__<notes>/    # key dir, fields sluggified
    key.json                                  # {motor, propeller, shroud, notes}
    measurements/
      2026-05-12T09-39-48-105828__acoustic__top__mic-8100001/
        meta.json    # {type:"acoustic", t_start, t_end, mic_serial,
                     #  elevation_deg, azimuth_deg:null, sample_rate,
                     #  calibration_file_id, pwm_setpoint, half, bpf_hz}
        audio.wav
      2026-05-12T09-39-48-105828__performance/
        meta.json    # {type:"performance", t_start, t_end, pwm_setpoint}
        telemetry.csv
      2026-...__norsonic/             # later, when NOR arrives
        meta.json
        norsonic.txt
        norsonic.json   # parsed report
```

Each capture step writes one performance row + N acoustic rows (one per UMIK-2) + optionally one NOR row, sharing identical `t_start`/`t_end` so they're joinable. `azimuth_deg` is fixed `null` in MVP (slot reserved for future asymmetric-object work).

## Phases

Order chosen so the existing browser-only app kept working as a reference until phase 2 cut it over.

| # | Phase | Status | Deliverable |
|---|-------|--------|-------------|
| 0 | Repo split | ✅ Done | `server/` directory scaffolding. Paweł's six modules copied verbatim into `server/vendor/pawel/`. |
| 1 | Server skeleton + DB | ✅ Done | FastAPI app, `data/` filesystem store, OpenAPI types, Pydantic schemas. |
| 4 | UMIK-2 capture | ✅ Done | `sounddevice` multi-stream, REW-format cal parser, server-side trigger-onset sync, udev rule generator. |
| 3 | Tyto integration | ✅ Done | Paweł's `msp.py`/`thrust_stand.py` wired up. Calibration constants moved to `config.toml`. **Cutoff watchdog** added (all 8 channels). Live telemetry over `/tyto/ws/telemetry`. |
| 2 | Frontend rebuild | ✅ Done | Legacy Web Audio + spinorama stripped. New Setup page: manual USB-path picker, mic list with add/delete, per-mic cal upload, cutoff-trigger config UI, live Tyto status, audio device list filtered to `(hw:…)` only. |
| 5 | Capture wizard | ✅ Done | Motor/propeller/shroud/notes form → PWM ramp with **live SVG visualization** → review → safety modal → **single-pass capture** (all mics record simultaneously) → done. Backend still accepts `half="top"`/`"bottom"` for two-pass clients (legacy data + future two-pass UI). **Recording duration is per-step** (`recording_ms`). The fake-capture button was removed 2026-09-11 (issue #17); `/dev/fake_capture` and `/dev/seed` remain as curl-only dev endpoints. |
| 7 | Results — FFT tab | ✅ Done | Per-PWM-point page with performance header strip + scrollable per-mic FFT rows. Inline bar for FFT size and overlap (the window is fixed Hann, shown as text). |
| 8 | Results — Polar tab | ✅ Done | SPL-vs-elevation polar plot. 180°/360° toggle. **Top+bottom merge** combines sibling captures at same PWM. Right rail: range + 1/3-octave + octave columns with snap-to. |
| 9 | Results — Custom tab | ✅ Done | Plotly port of Paweł's Bokeh viz. X/Y scatter with column pickers (PWM/thrust/torque/current/voltage/RPM/temp/SPL-in-band). Clicking a point snaps the FFT and Polar tabs to that PWM step via shared sidebar selection. |
| 6 | Norsonic | ⏳ Deferred | Waiting on NOR-145 delivery. Paweł's `norsonic*.py` already vendored, dormant. Setup page shows deferred placeholder. |
| 10 | RPi packaging | ✅ Done & deployed | Raspberry Pi **5** (delivered; replaced the planned RPi 4), running **Debian 13 Trixie** → **system Python 3.13**, so no pyenv/compile (all deps have aarch64 wheels). Native systemd + venv: `deploy/soundvis.service`, `python -m server` entrypoint reading `[server]` host/port from config, FastAPI-served prod bundle on :8000. Deploy from the laptop with `scripts/deploy_to_pi.sh <user>@<host>` (builds bundle locally + ships it → no Node on the Pi, good for small SD cards); `scripts/setup_rpi.sh` is the on-device installer (dist-aware). Live at `http://sound-viz.local:8000` (hostname `sound-viz`; the old `jama` identity died with the second SD card on 2026-07-22 and now survives only as a laptop SSH alias). Setup docs in `deploy/README.md`. The old VL805 firmware-bandwidth caveat is gone — the Pi 5's RP1 chip has real USB 3.0. 48 kHz stays (locked decision for the drone band, not a bandwidth workaround). |

## Post-MVP enhancements delivered

These were not in the original 2.md scope but came up during development:

- **Realistic drone-noise synthesis** for `/dev/seed` and `/dev/fake_capture`: BPF + 11 harmonics + LF spreaded hump (around BPF) + HF broadband (1.5–5 kHz center). Elevation-dependent directivity per component (strong on BPF/harmonics, medium on LF, weak on HF). Matches the standard propeller-noise spectrum textbook breakdown.
- **Fake capture** used to run through the wizard; the button was removed on 2026-09-11 (issue #17). `/dev/fake_capture` and `/dev/seed` remain as command-line dev endpoints.
- **Savable mic presets.** Setup → Microphones has a presets bar: server-stored named snapshots of the mic list (count + serials + top/bottom elevations + calibration assignments). USB device indices intentionally *not* in the preset since they shift per machine/boot. Endpoints `GET/POST/DELETE /setup-presets`. Stored as `data/setup-presets/<uuid>.json`.
- **PWM-point merge with compatibility check.** `/keys/{slug}/pwm_points` returns merged points grouped by PWM µs. Top + bottom captures at the same PWM collapse to one sidebar entry (chip `T+B`) when their performance summaries agree within the configured tolerances. Incompatible captures stay as separate entries with `TOP only` / `BOTTOM only` chips. Multiple compatible captures show explicit composition (`2T + 1B`). Sidebar cards expand to reveal underlying captures with timestamps; clicking one drills the FFT/Polar/Custom tabs into that single half. The merged `acoustic` list dedupes by elevation so the 0° mic doesn't appear twice — drill-down preserves the per-capture mic list. Tolerances live at `data/compat-tolerances.json` with sane per-channel absolute + relative defaults, editable on the Setup page. Endpoints `GET/PUT /compat-tolerances`.
- **Audio device filter** — only ALSA `(hw:…)` real devices shown (drops PulseAudio/PipeWire/SRC-plugin virtual entries). On macOS/Windows the filter is disabled (no equivalent virtual layer).
- **Refresh button** on the Results PWM-point sidebar to re-fetch from server after generating new data.
- **Idiot-proof Quick start in README** — step-by-step from `git clone` to fake-capture rendered in Results, with troubleshooting table for common gotchas.
- **Psychoacoustics tab** — per-mic table with loudness (sone), sharpness (acum), roughness (asper), fluctuation strength (vacil, currently 0 — see report), and Psychoacoustic Annoyance (PA) for the selected PWM point. Computed server-side via `mosqito` (ISO 532-1 loudness, DIN 45692 sharpness, Daniel-Weber roughness) with PA from the Zwicker formula. Results cached in `psychoacoustics.json` next to each `audio.wav` so first-render cost (~7 s of CPU per 2 s WAV) is amortized. **2026-11-30:** the computation runs in a process pool (one worker per core minus one), duplicate requests for the same WAV share one computation, and the Results page no longer requests the previous base's captures after a base change. Before that, opening an uncomputed point took ~160 s on one core and stalled every other request, so the app looked crashed. **Also 2026-11-30 (Adam):** a "PA by mic across series" mode — PA only, mics top to bottom, one column per compare series, computed on audio band-limited to 500–24000 Hz by default (adjustable), mean over repeats. Math reference: `docs/psychoacoustics_report.{tex,pdf}` (also PL translation in `psychoacoustics_report_pl.{tex,pdf}`).
- **Live per-mic input-level meter** (Setup) — a "🎤 Listen" toggle per mic row opens a WebSocket (`/devices/audio/{index}/level`) streaming RMS/peak dBFS at ~15 Hz, shown as a level bar with peak-hold. Lets you tap a mic and see which device responds — the only way to tell UMIK-2s apart since they all report USB serial `00000`. One listener at a time (a device can't be opened twice).
- **Compare-bases overlay (FFT + Polar)** — a transient cross-base series picker (base → ESC-signal point → add) builds a list of *data series* (each = one `(key, PWM point)`), shared across the FFT and Polar tabs (lifted to the Results level via `useCompareSeries`). **FFT**: rows stay per-mic-position; each row overlays one labelled, colored line per series, matched by elevation. **Polar**: each series becomes its own directivity curve, overlaid and color-matched. Both warn when mixing calibrated (dB SPL) and uncalibrated (dBFS) series. Custom overlay is the next increment; Psychoacoustics stays single-point.
- **Tone/broadband split (issue #12, 2026-09-09)** — `server/core/tones.py` reads the blade-passage frequency from each capture's spectrum (no RPM channel on the stand), reports per-harmonic tone levels and third-octave levels with every shaft harmonic notched; the FFT endpoint carries them, captures store `bpf_hz` in `meta.json`, `pwm_points` flags captures more than 3 % off the PWM's median BPF (`off_speed`, red chip in the sidebar), and the Polar tab has a level-source selector (mixed band / BPF harmonic / broadband; **removed from the UI 2026-11-30**, Adam: not needed — the polar plots the mixed band only). Trigger sync no longer crops captures of an already-running source (issue #13).
- **Tyto tare** — "Tare" button (Setup; was "Zero stand" until 2026-09-11) samples the at-rest load-cell baseline (`POST /tyto/zero`, idle-only) and subtracts it from thrust/torque/current in both live telemetry and the recorded `telemetry.csv`; clear restores raw. The load cell reads a non-zero resting offset (~4.6 N on our unit) that would otherwise contaminate every measurement.

- **Base labels and level-source help (2026-09-14)** — the overlay base picker was `w-56`, wide enough for "2004 · 6in" and nothing else, so every horizontal-arc base looked identical in the dropdown (reported by Przemysław Kornatowski). Both pickers now render through `src/components/results/keyLabel.ts` at `min-w-[24rem]`, and the label carries an arc-orientation mark from `src/content/arcOrientation.ts` (`[H]` / `[H F]` / `[H ?]`, unmarked = arc standing normally) so a flipped capture cannot be silently overlaid on an unflipped one. ⓘ toggles added on both Base labels and on the Polar level-source selector and BPF readout (`BASE_HELP`, `LEVEL_SOURCE_HELP`; the selector and BPF readout were removed 2026-11-30).
- **UI wording pass (issues #14–#20, 2026-09-11)** — Intro landing page with project/funding info (`src/content/projectInfo.ts`), RCbenchmark nomenclature (tare, ESC signal, safety cutoffs, capture), ⓘ parameter help toggles (`src/content/parameterHelp.ts`), "Key" → "Base", mic-arc schematic beside the polar, polar zoom hint + Reset view.

## Open questions

Raised by the arc validation (Sept 2026); current state in `docs/arc-rig-onepager.pdf` (the remedies report it came from was retired 2026-09-17, superseded by the loudspeaker campaign):

- **Rig geometry is only partly recorded** — ring diameter 1.68 m and the upward-blowing orientation are in `docs/mic_arc.md`; hub height, room size, foam thickness and what stands at the −90° end and near the ±36°/±54° mics are not. The image-source fit, far-field distance and floor comb dips need them.
- **Room or rotor at the blade-passage frequency?** The tone polar is ±8 dB while the broadband floor beside the tone is flat; narrow room modes and a non-axisymmetric inflow (stand, wall) both fit. Decided by a loudspeaker at the hub (sweep for the room transfer function, tones at 216/238/258 Hz) plus a reversed-rotation run.
- **Done 2026-09-09 (issue #12):** BPF from the audio in `meta.json`, per-harmonic tone levels and tone-notched third-octaves in the FFT response, off-speed flags in `pwm_points`, level-source selector on the Polar tab (removed 2026-11-30). Still open: a low-voltage flag from the telemetry (the compat grouping already splits prop7 by voltage), and a per-band tone/broadband view in the Custom tab.
- **Capture bookkeeping:** the short PWM-1800 WAVs were the trigger sync cropping an already-running source to a late trigger (issue #13, fixed 2026-09-09); PWM 1200 never spins up a tone (motor near idle); prop18's PWM-2000 step did not spin up (1.9 A at 11.9 V, cause unknown); prop7's different speed was the supply current-limiting at 8 V.
- **Next campaign** (report §15): geometry → loudspeaker session (arc flat) → speed ladder of 12–15 PWM steps with a cyclic mic rotation across runs → treat/move what the sweep names → loudspeaker session (arc vertical) → calibrator session for the eleven UMIK-2s (capture tool built: `calibrator/`, 2026-09-15).

## Resolved

- **Multi-mic udev naming** — UMIK-2s report USB serial `00000`, so serial-based udev rules collided. `scripts/generate_udev.py` now falls back to USB **port-path** rules (`KERNELS=="3-1.4.1"` → `ATTR{id}="umik_3_1_4_1"`) when serials aren't unique, and `/devices/audio` surfaces each device's `alsa_card_id` so the Setup picker shows the stable port-id per mic. Verified on the Pi with 4 UMIKs. The live level meter remains the physical-identify tool (tap a mic, watch its bar).

## Notes

- **Don't reimplement Paweł's Tyto protocol from scratch** — license is granted, his `msp.py` is the reference implementation. Calibration constants are *overridden at runtime* (see `server/core/calibration_override.py`) rather than edited in the vendored module.
- **Trigger-onset sync moves server-side** — UMIK-2s cannot be hardware-clock-locked. JS implementation was the reference for the Python port; legacy JS file is gone now.
- **Calibration constants** in `thrust_stand.py` (`HINGE_DISTANCE`, `CAL_POLES`, `CAL_*`) are correct for this user's specific 1585 unit. Exposed via `config.toml` for per-host overrides.
