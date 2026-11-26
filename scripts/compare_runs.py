"""Compare two sets of capture runs: OLD vs NEW, level and current per step.

Usage: .venv/bin/python scripts/compare_runs.py OLD_DIR [OLD_DIR ...] -- NEW_DIR [NEW_DIR ...]
Each DIR is a base's measurements/ folder (or a base folder). Several dirs on one side are pooled,
so two runs of 3 repeats count as 6 repeats. Comparing a set with itself shows its repeat spread.

Levels are uncalibrated dBFS: valid as differences only, and only while the same physical mic
sits at each position in both sets. The band summary averages -90..+54 deg; +72 and +90 scatter
1.5-4.6 dB between repeats in the whole-cage runs, so they are shown but left out of it.
"""
import csv
import json
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np
from scipy.io import wavfile
from scipy.signal import welch

BANDS = [(500, 1000), (1000, 2000), (2000, 4000), (4000, 8000), (8000, 20000)]
NOISY = ("pos+72", "pos+90")


def load(dirs):
    acoustic, perf = defaultdict(list), defaultdict(list)
    for d in dirs:
        d = Path(d)
        if (d / "measurements").is_dir():
            d = d / "measurements"
        for m in sorted(d.iterdir()):
            meta = json.loads((m / "meta.json").read_text())
            pwm = meta["pwm_setpoint"]
            if meta["type"] == "performance":
                rows = list(csv.DictReader(open(m / "telemetry.csv")))
                perf[pwm].append({k: np.mean([float(r[k]) for r in rows]) for k in ("current_a", "voltage_v")})
                continue
            sr, x = wavfile.read(m / "audio.wav")
            f, p = welch(x.astype(np.float64), sr, nperseg=8192)
            df = f[1] - f[0]
            lv = {"overall": 10 * np.log10(p[(f >= 500) & (f <= 20000)].sum() * df + 1e-20)}
            for lo, hi in BANDS:
                lv[f"{lo}-{hi}"] = 10 * np.log10(p[(f >= lo) & (f < hi)].sum() * df + 1e-20)
            acoustic[(pwm, meta["mic_serial"])].append(lv)
    return acoustic, perf


def mean(lst, k):
    return float(np.mean([d[k] for d in lst])) if lst else float("nan")


def spread(lst, k):
    return float(np.ptp([d[k] for d in lst])) if len(lst) > 1 else 0.0


def main(argv):
    if "--" not in argv:
        sys.exit(__doc__)
    i = argv.index("--")
    old_a, old_p = load(argv[:i])
    new_a, new_p = load(argv[i + 1:])
    pwms = sorted(set(old_p) & set(new_p))

    print("== Current and voltage (mean over repeats; old -> new) ==")
    for pwm in pwms:
        o, n = old_p[pwm], new_p[pwm]
        print(f"{pwm:>5}  current {mean(o,'current_a'):6.2f} -> {mean(n,'current_a'):6.2f} A   "
              f"voltage {mean(o,'voltage_v'):6.2f} -> {mean(n,'voltage_v'):6.2f} V   repeats {len(o)}/{len(n)}")

    positions = sorted({p for _, p in new_a}, key=lambda s: float(s.replace("pos", "")))
    print("\n== Overall level 500 Hz-20 kHz, new - old [dB]  [repeat spread of NEW] ==")
    print("   pos  " + "".join(f"{p:>13}" for p in pwms))
    for pos in positions:
        cells = []
        for pwm in pwms:
            o, n = old_a.get((pwm, pos), []), new_a.get((pwm, pos), [])
            cells.append(f"{mean(n,'overall')-mean(o,'overall'):+6.1f} [{spread(n,'overall'):3.1f}]" if o and n else "-")
        print(f"{pos:>7} " + "".join(f"{c:>13}" for c in cells))

    core = [p for p in positions if p not in NOISY]
    print("\n== Band levels, new - old, averaged over -90..+54 [dB] ==")
    print("  band        " + "".join(f"{p:>8}" for p in pwms))
    for lo, hi in BANDS:
        k = f"{lo}-{hi}"
        row = []
        for w in pwms:
            d = [mean(new_a[(w, p)], k) - mean(old_a[(w, p)], k)
                 for p in core if old_a.get((w, p)) and new_a.get((w, p))]
            row.append(f"{np.mean(d):+8.1f}" if d else f"{'-':>8}")
        print(f"  {k:<12}" + "".join(row))


if __name__ == "__main__":
    main(sys.argv[1:])
