"""On-disk cache for computed psychoacoustic metrics — written next to audio.wav."""

from pathlib import Path

from pydantic import BaseModel, ValidationError

from server.core.psychoacoustics import PsychoacousticMetrics

# Bump whenever the computation changes meaning. v2 scales the audio to Pa before
# mosqito; every v1 file (unversioned, arbitrary scale) is wrong by a large
# nonlinear amount, so an unrecognised version is a cache miss, not a fallback.
CACHE_VERSION = 2


class _Envelope(BaseModel):
    version: int
    metrics: PsychoacousticMetrics


Band = tuple[float | None, float | None]


def cache_path(measurement_dir_path: Path, band: Band = (None, None)) -> Path:
    """Full-band metrics live in `psychoacoustics.json`; a band-limited computation gets its own
    file, e.g. `psychoacoustics_500-24000Hz.json` (an open edge is written as `0` / `nyq`)."""
    lo, hi = band
    if lo is None and hi is None:
        return measurement_dir_path / "psychoacoustics.json"
    lo_s = "0" if lo is None else f"{lo:g}"
    hi_s = "nyq" if hi is None else f"{hi:g}"
    return measurement_dir_path / f"psychoacoustics_{lo_s}-{hi_s}Hz.json"


def load(measurement_dir_path: Path, band: Band = (None, None)) -> PsychoacousticMetrics | None:
    p = cache_path(measurement_dir_path, band)
    if not p.exists():
        return None
    try:
        env = _Envelope.model_validate_json(p.read_text())
    except ValidationError:
        return None
    if env.version != CACHE_VERSION:
        return None
    return env.metrics


def save(measurement_dir_path: Path, metrics: PsychoacousticMetrics, band: Band = (None, None)) -> None:
    p = cache_path(measurement_dir_path, band)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(_Envelope(version=CACHE_VERSION, metrics=metrics).model_dump_json(indent=2))
