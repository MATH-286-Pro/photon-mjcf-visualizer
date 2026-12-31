"""Run the bundled example without Photon, a browser or external meshes."""
import json
import math
import os
from pathlib import Path
import subprocess
import sys

root = Path(__file__).resolve().parents[1]
python = os.environ.get("MJCF_PYTHON") or sys.executable
proc = subprocess.run(
    args=[python, "-I", "-B", str(root / "worker.py"), str(root / "examples" / "arm.xml")],
    input='{"values":{"0":0.5}}\n', text=True, capture_output=True, timeout=30,
)
assert proc.returncode == 0, proc.stderr or proc.stdout[-300:]
model, pose = map(json.loads, proc.stdout.splitlines()[-2:])
assert model["type"] == "model" and pose["type"] == "pose"
assert len(model["joints"]) == 4
assert math.isclose(pose["q"]["0"], 0.5)
assert model["poses"][-1] != pose["poses"][-1]
print("PASS MJCF loading and kinematics")
