"""Exercise the installed worker protocol with an independently measured four-bar."""
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[1]
fourbar = (root / "examples/fourbar.xml").read_text()


def run(xml, requests):
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "assembly.xml"
        path.write_text(data=xml)
        job = subprocess.run(
            args=[os.environ.get("MJCF_PYTHON", sys.executable), "-I", "-B", str(root / "worker.py"), str(path)],
            input="".join(json.dumps(obj=r)+"\n" for r in requests),
            text=True, capture_output=True, timeout=45,
        )
    assert job.returncode == 0, (job.stdout[-500:], job.stderr[-500:])
    rows = [json.loads(s=line) for line in job.stdout.splitlines()]
    assert len(rows) == len(requests)+1 and rows[0]["type"] == "model"
    return rows


def drag(driver, value):
    return {"values": {str(driver): value}, "driver": driver}


def closed(frame):
    assert frame["closure"] == "closed", frame
    for pair in frame["anchors"]:
        assert math.dist(pair["a"], pair["b"]) <= 1e-7, pair
        assert (pair["angle"] or 0) < 3e-7, pair


# A planar parallelogram has the exact solution (theta, -theta, theta).
# Check the transmitted body transforms independently of the reported residual.
worst = 0.
for driver in range(3):
    requests = [drag(driver, math.radians(x)) for x in range(-75, 76)]
    model, *frames = run(fourbar, requests)
    closed(model)
    assert model["loops"][0]["bodies"] == [3, 4]
    for r, frame in zip(requests, frames, strict=True):
        closed(frame)
        theta = r["values"][str(driver)] * (-1 if driver == 1 else 1)
        for value, expected in zip(frame["q"].values(), (theta, -theta, theta), strict=True):
            assert abs(value-expected) < 5e-6, (driver, value, expected)
        bridge, rocker = frame["poses"][3:5]
        def tip(pose, dx, dz):
            x, y, z, w, _, s, _ = pose
            return (x+(1-2*s*s)*dx+2*w*s*dz, y, z-2*w*s*dx+(1-2*s*s)*dz)
        gap = math.dist(tip(bridge,.2,0),tip(rocker,0,.15))
        worst = max(gap, worst)
        assert gap <= 1e-7, (driver, theta, gap)
print(f"PASS four-bar 453 poses, worst gap {worst*1000:.8f} mm")

limited = fourbar.replace('name="output"', 'name="output" range="-10 10"')
initial, valid, failed, back = run(limited, [drag(0,.07), drag(0,.6), drag(0,-.1)])
assert failed["closure"] == "blocked" and failed["poses"] == valid["poses"]
closed(back)
assert abs(back["q"]["0"]+.1) < 1e-8
initial, opened, reset = run(fourbar, [dict(drag(0,.3), solve=False), {"values": {}}])
assert opened["closure"] == "off" and opened["anchors"][0]["gap"] > .04
closed(reset)
initial, inactive = run(fourbar.replace('<connect ', '<connect active="false" '), [drag(0,.4)])
assert not initial["loops"][0]["active"] and inactive["closure"] == "off"

sparse = fourbar.replace('<worldbody>', '<option jacobian="sparse"/><worldbody>')
coupled = sparse.replace('</equality>', '<joint joint1="output" joint2="input"/></equality>')
for robot in [sparse, coupled]:
    initial, frame = run(robot, [drag(0,.4)])
    closed(frame)
    assert abs(frame["q"]["1"]+.4)<1e-6

# Site constraints, slide actuation, multiple simultaneous loops and body welds.
sliders = """<mujoco><worldbody>
<body name="A"><joint type="slide"/><geom size=".01"/><site name="s1"/></body>
<body name="B"><joint type="slide"/><geom size=".01"/><site name="s2"/></body>
<body name="C"><joint type="slide"/><geom size=".01"/></body>
</worldbody><equality><connect site1="s1" site2="s2"/><weld body1="B" body2="C"/>
</equality></mujoco>"""
initial, frame = run(sliders, [drag(0,.015)])
assert initial["loops"][0]["bodies"] == [1,2]
closed(frame)
assert len(frame["anchors"])==2 and abs(frame["q"]["2"]-.015)<1e-7
hinges = sliders.replace('type="slide"', 'type="hinge"').replace('<connect site1=', '<weld site1=')
initial, frame = run(hinges, [drag(0,.45)])
closed(frame)
assert abs(frame["q"]["2"]-.45)<1e-6
print("PASS limits, rollback, disabled loops, sparse Jacobian, coupling, multiple loops, site and body welds")

# A slanted rocker breaks the parallelogram symmetry. A copied angle cannot close it.
unequal = fourbar.replace('name="rocker" pos=".1 ', 'name="rocker" pos=".13 ')
initial, *poses = run(unequal, [drag(0,a) for a in (.5,-.2,.35)])
for frame in poses:
    closed(frame)
    assert abs(frame["q"]["0"]-frame["q"]["2"]) > 1e-4
ball = """<mujoco><worldbody>
<body name="input"><joint/><geom size=".01"/></body>
<body name="follower"><joint type="ball"/><geom size=".01"/></body>
</worldbody><equality><weld body1="input" body2="follower" torquescale=".15"/></equality></mujoco>"""
initial, frame = run(ball, [drag(0,.45)])
closed(frame)
assert abs(frame["poses"][2][-1]-math.sin(.225))<1e-6
print("PASS asymmetric linkage and passive ball joint")
