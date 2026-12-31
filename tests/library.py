"""Run the actual worker for each XML referenced by a v3 library."""
import json
from pathlib import Path
import subprocess
import sys

import yaml

worker = Path(__file__).resolve().parents[1] / "worker.py"
paths = []
for folder in ("environment/assets", "robot_description"):
    for p in (Path(sys.argv[1]) / folder).rglob("*asset.yaml"):
        doc = yaml.safe_load(stream=p.read_text())
        if doc["schema"] == "photon.asset/v3":
            paths.append(p.parent / doc["model"])
assert paths
for path in sorted(paths):
    job = subprocess.run(args=[sys.executable, "-I", "-B", str(worker), str(path)],
                         input='{"values":{}}\n', capture_output=True, text=True, timeout=60)
    lines = job.stdout.splitlines()
    assert job.returncode == 0, (path, job.stderr[-300:], job.stdout[-200:])
    model, pose = [json.loads(s=x) for x in lines[-2:]]
    assert model["type"] == "model" and pose["type"] == "pose"
    assert len(pose["poses"]) == len(model["bodies"])
    assert len(pose["q"]) == len(model["joints"])
    print(path.parent.name, path.name, len(model["geoms"]), len(model["joints"]), flush=True)
print(f"PASS {len(paths)} models")
