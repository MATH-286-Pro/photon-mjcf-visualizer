"""Read a trusted local MJCF with MuJoCo. One isolated worker per preview."""
import base64
import json
from pathlib import Path
import sys
import xml.etree.ElementTree as ET

import mujoco as mj
import numpy as np


class PreviewError(ValueError):
    """Error key resolved in the preview's current language."""


def send(**message):
    print(json.dumps(obj=message, allow_nan=False, separators=(",", ":")), flush=True)


def packed(array, dtype):
    return base64.b64encode(np.asarray(array, dtype=dtype).tobytes()).decode("ascii")


def mesh_data(m, i):
    start = m.mesh_vertadr[i]
    points = m.mesh_vert[start:start + m.mesh_vertnum[i]]
    start = m.mesh_faceadr[i]
    faces = m.mesh_face[start:start + m.mesh_facenum[i]]
    # The contact surface may differ from the triangles in the visual mesh.
    hull = []
    if hasattr(m, "mesh_polynum"):
        for k in range(m.mesh_polyadr[i], m.mesh_polyadr[i] + m.mesh_polynum[i]):
            a = m.mesh_polyvertadr[k]
            polygon = m.mesh_polyvert[a:a + m.mesh_polyvertnum[k]]
            for j in range(2, len(polygon)):
                hull.append((polygon[0], polygon[j-1], polygon[j]))
    return dict(vertices=packed(points, "<f4"), faces=packed(faces, "<u4"),
                hull=packed(hull, "<u4") if hull else None)


def geom(m, i):
    g = m.geom(i)
    kind = mj.mjtGeom(m.geom_type[i]).name.removeprefix("mjGEOM_").lower()
    material = m.geom_matid[i]
    rgba = m.geom_rgba[i]
    if material >= 0 and np.allclose(rgba, [.5, .5, .5, 1]):
        rgba = m.mat_rgba[material]
    return dict(name=g.name or f"{kind} {i}", kind=kind, body=int(m.geom_bodyid[i]),
                mesh=int(m.geom_dataid[i]), size=g.size.tolist(), rgba=rgba.tolist(),
                pos=g.pos.tolist(), quat=g.quat.tolist(), group=int(m.geom_group[i]),
                collision=bool(m.geom_contype[i] or m.geom_conaffinity[i]))


def body(m, i):
    b = m.body(i)
    mass = float(m.body_mass[i])
    size = None
    if mass > 0:
        size = np.sqrt(np.maximum(0, 6 * (b.inertia.sum() - 2 * b.inertia) / mass)).tolist()
    return dict(name=b.name or f"body {i}", parent=int(m.body_parentid[i]), mass=mass,
                inertia=size, pos=b.ipos.tolist(), quat=b.iquat.tolist())


def scalar_joints(m):
    joints = {}
    for i in range(m.njnt):
        kind = mj.mjtJoint(m.jnt_type[i])
        if kind not in (mj.mjtJoint.mjJNT_HINGE, mj.mjtJoint.mjJNT_SLIDE):
            continue
        angle = kind == mj.mjtJoint.mjJNT_HINGE
        start = float(m.qpos0[m.jnt_qposadr[i]])
        span = np.pi if angle else max(.1, m.stat.extent / 2)
        bounds = m.jnt_range[i].tolist() if m.jnt_limited[i] else [start - span, start + span]
        joints[i] = dict(id=i, body=int(m.jnt_bodyid[i]), name=m.joint(i).name or f"joint {i}",
                         angle=bool(angle), start=start, bounds=bounds, axis=m.jnt_axis[i].tolist(),
                         anchor=m.jnt_pos[i].tolist())
    for k in range(m.neq):
        if m.eq_type[k] == mj.mjtEq.mjEQ_JOINT and m.eq_active0[k]:
            a, b = int(m.eq_obj1id[k]), int(m.eq_obj2id[k])
            if a in joints and (b in joints or b == -1):
                joints[a].update(driver=b, polynomial=m.eq_data[k, :5].tolist())
    return joints


def pose(m, data, joints, values, linked=True):
    mj.mj_resetData(m, data)
    done = set()

    def assign(i, visiting):
        joint = joints[i]
        addr = m.jnt_qposadr[i]
        if i in done:
            return data.qpos[addr]
        if i in visiting:
            raise PreviewError("cyclic")
        if linked and "driver" in joint:
            b = joint["driver"]
            x = 0 if b == -1 else assign(b, visiting | {i}) - joints[b]["start"]
            q = joint["start"] + np.polynomial.polynomial.polyval(x, joint["polynomial"])
        else:
            q = float(values.get(str(i), joint["start"]))
            if not np.isfinite(q):
                raise PreviewError("invalidPosition")
            q = np.clip(q, *joint["bounds"])
        data.qpos[addr] = q
        done.add(i)
        return q

    for i in joints:
        assign(i, set())
    mj.mj_forward(m, data)
    contacts = [dict(pair=c.geom.tolist(), pos=c.pos.tolist(), distance=float(c.dist))
                for c in data.contact if min(c.geom) >= 0]
    return dict(poses=np.column_stack((data.xpos, data.xquat)).tolist(),
                q={i: float(data.qpos[m.jnt_qposadr[i]]) for i in joints},
                contacts=sorted(contacts, key=lambda x: x["distance"])[:256], count=len(contacts))


def dependencies(path, seen):
    if path in seen:
        return
    seen.add(path)
    root = ET.parse(source=path).getroot()
    if len(seen) == 1 and root.tag != "mujoco":
        raise PreviewError("invalidRoot")
    if root.find(".//plugin") is not None:
        raise PreviewError("plugins")
    for node in root.iter("include"):
        dependencies((path.parent / node.attrib["file"]).resolve(strict=True), seen)


def main(path):
    files = set()
    dependencies(path, files)
    m = mj.MjModel.from_xml_path(str(path))
    data = mj.MjData(m)
    joints = scalar_joints(m)
    for i in range(m.nmesh):
        send(type="mesh", index=i, **mesh_data(m, i))
    send(type="model", files=[str(p) for p in files], version=mj.__version__,
         bodies=[body(m, i) for i in range(m.nbody)], joints=list(joints.values()),
         geoms=[geom(m, i) for i in range(m.ngeom)], loops=int(sum(
             mj.mjtEq(t) in (mj.mjtEq.mjEQ_CONNECT, mj.mjtEq.mjEQ_WELD) for t in m.eq_type)),
         **pose(m, data, joints, {}))
    for line in sys.stdin:
        request = json.loads(s=line)
        send(type="pose", **pose(m, data, joints, request["values"], request.get("linked", True)))


if __name__ == "__main__":
    try:
        main(Path(sys.argv[1]).resolve(strict=True))
    except PreviewError as exc:
        send(type="error", key=str(exc))
        sys.exit(1)
    except Exception as exc:
        send(type="error", message=str(exc))
        sys.exit(1)
