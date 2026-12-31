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


# Positions in metres, weld residuals in half-angle sine units. These are
# kinematic tolerances, independent of MuJoCo's dynamic constraint softness.
TOLERANCE = 1e-7


class LoopProjector:
    """Project a requested scalar coordinate onto the nearby assembly branch."""

    def __init__(self, *, m, joints):
        self.m, self.joints = m, joints
        self.links = []
        self.sites = {}
        self.last_good = None
        self.disabled = bool(m.opt.disableflags & (mj.mjtDisableBit.mjDSBL_CONSTRAINT |
                                                   mj.mjtDisableBit.mjDSBL_EQUALITY))
        for k, kind in enumerate(m.eq_type):
            kind = mj.mjtEq(kind)
            if kind not in (mj.mjtEq.mjEQ_CONNECT, mj.mjtEq.mjEQ_WELD):
                continue
            objects = [int(m.eq_obj1id[k]), int(m.eq_obj2id[k])]
            if hasattr(m, 'eq_objtype') and m.eq_objtype[k] == mj.mjtObj.mjOBJ_SITE:
                self.sites[k] = objects
                objects = [int(m.site_bodyid[s]) for s in objects]
            self.links.append(dict(id=k, name=m.equality(k).name or f"#{k+1}",
                                   kind="connect" if kind == mj.mjtEq.mjEQ_CONNECT else "weld",
                                   bodies=objects, active=bool(m.eq_active0[k]) and not self.disabled))
        self.active = [link for link in self.links if link['active']]
        self.balls = [int(m.jnt_dofadr[i]) for i in range(m.njnt)
                      if m.jnt_type[i] == mj.mjtJoint.mjJNT_BALL and not m.jnt_limited[i]]

    def residual(self, *, data):
        # Contact rows can share numeric IDs with equalities. Only select
        # active connect/weld rows, never limits, contacts or joint couplings.
        m = self.m
        eq = np.flatnonzero(a=data.efc_type == int(mj.mjtConstraint.mjCNSTR_EQUALITY))
        rows, weights = [], []
        for link in self.active:
            k = link['id']
            indices = eq[data.efc_id[eq] == k]
            weld = link['kind'] == 'weld'
            if len(indices) != (6 if weld else 3):
                return None
            rows.extend(indices[:3])
            weights.extend([1.] * 3)
            if weld and m.eq_data[k, 10] > 0:
                rows.extend(indices[3:])
                weights.extend([1. / m.eq_data[k, 10]] * 3)
        return rows, np.asarray(a=weights)

    def measurements(self, *, data):
        m = self.m
        result = []
        for link in self.links:
            k = link['id']
            if k in self.sites:
                a, b = data.site_xpos[self.sites[k]]
            else:
                # The weld layout stores body 2's anchor first.
                anchors = m.eq_data[k, :6].reshape(2, 3)
                if link['kind'] == 'weld':
                    anchors = anchors[::-1]
                a, b = [data.xpos[n] + data.xmat[n].reshape(3, 3) @ local
                        for n, local in zip(link['bodies'], anchors)]
            angle = None
            if link['kind'] == 'weld' and m.eq_data[k, 10] > 0:
                if k in self.sites:
                    first, second = data.site_xmat[self.sites[k]].reshape(2, 3, 3)
                else:
                    rel = np.empty(shape=9)
                    mj.mju_quat2Mat(rel, m.eq_data[k, 6:10])
                    first, second = data.xmat[link['bodies']].reshape(2, 3, 3)
                    first = first @ rel.reshape(3, 3)
                angle = float(np.arccos(np.clip((np.trace(first.T @ second)-1)/2, -1, 1)))
            result.append(dict(a=a.tolist(), b=b.tolist(), gap=float(np.linalg.norm(a-b)), angle=angle))
        return result

    def jacobian(self, *, data, rows, weights, linked, driver):
        m = self.m
        if mj.mj_isSparse(m):
            jac = np.zeros(shape=(len(rows), m.nv))
            for n, row in enumerate(rows):
                start = data.efc_J_rowadr[row]
                span = slice(start, start + data.efc_J_rownnz[row])
                jac[n, data.efc_J_colind[span]] = data.efc_J[span]
        else:
            jac = data.efc_J.reshape(-1, m.nv)[rows]
        jac *= weights[:, None]
        free = []
        # Differentiate the exact polynomial mapping, including chained followers.
        for i, joint in self.joints.items():
            column, factor = i, 1.
            while linked and 'driver' in self.joints[column]:
                follower = self.joints[column]
                column = follower['driver']
                if column < 0:
                    break
                x = data.qpos[m.jnt_qposadr[column]] - self.joints[column]['start']
                _, a, b, c, d = follower['polynomial']
                factor *= a + x*(2*b + x*(3*c + x*4*d))
            if column == i and i != driver:
                free.append(int(m.jnt_dofadr[i]))
            elif column >= 0 and column != i:
                jac[:, m.jnt_dofadr[column]] += factor * jac[:, m.jnt_dofadr[i]]
        for start in self.balls:
            free.extend(range(start, start+3))
        return jac[:, free], free

    def solve(self, *, data, driver, linked, assign):
        m = self.m
        # Forward position computes the exact MJCF constraint error and Jacobian
        # for both site pairs and body anchors. No time stepping or contact forces.
        def evaluate():
            assign()
            mj.mj_fwdPosition(m, data)
            layout = self.residual(data=data)
            if layout is None:
                return None
            rows, weights = layout
            return data.efc_pos[rows] * weights, rows, weights

        state = evaluate()
        for iteration in range(25):
            if state is None:
                return False
            error, rows, weights = state
            norm = np.linalg.norm(error)
            if norm <= TOLERANCE:
                return all(j['bounds'][0]-1e-10 <= data.qpos[m.jnt_qposadr[i]] <= j['bounds'][1]+1e-10
                           for i, j in self.joints.items() if m.jnt_limited[i])
            if iteration == 24:
                break
            jac, free = self.jacobian(data=data, rows=rows, weights=weights, linked=linked, driver=driver)
            if not free:
                return False
            # Damped least squares tolerates redundant rows in planar linkages.
            try:
                u, s, vt = np.linalg.svd(a=jac, full_matrices=False)
            except np.linalg.LinAlgError:
                return False
            delta = -vt.T @ ((s / (s*s + 1e-12)) * (u.T @ error))
            velocity = np.zeros(shape=m.nv)
            velocity[free] = delta / max(1., np.max(np.abs(delta)) / .25)
            original = data.qpos.copy()
            for backtrack in range(7):
                data.qpos[:] = original
                mj.mj_integratePos(m, data.qpos, velocity, .5**backtrack)
                state = evaluate()
                if state is not None and np.linalg.norm(state[0]) < norm:
                    break
            else:
                return False
        return False

    def project(self, *, data, driver, linked, assign):
        m = self.m
        requested = data.qpos.copy()
        # Subdivide large UI jumps and warm-start each step from the last
        # assembly. A failed step never leaves the displayed linkage torn apart.
        warm = driver in self.joints and self.last_good is not None and self.last_good[0] == linked
        count = 1
        if warm:
            data.qpos[:] = self.last_good[1]
            addr = m.jnt_qposadr[driver]
            start, target = data.qpos[addr], requested[addr]
            count = min(48, max(1, int(np.ceil(abs(target-start)/(.12 if self.joints[driver]['angle'] else .01)))))
        for step in range(1, count+1):
            if warm:
                data.qpos[addr] = start + (target-start)*step/count
            if not self.solve(data=data, driver=driver, linked=linked, assign=assign):
                if self.last_good is not None and self.last_good[0] == linked:
                    data.qpos[:] = self.last_good[1]
                    return 'blocked'
                data.qpos[:] = requested
                return 'open'
        self.last_good = linked, data.qpos.copy()
        return 'closed'


def pose(*, m, data, joints, values, projector, linked=True, driver=None, solve=True):
    mj.mj_resetData(m, data)
    for i, joint in joints.items():
        value = float(values.get(str(i), joint['start']))
        if not np.isfinite(value):
            raise PreviewError("invalidPosition")
        data.qpos[m.jnt_qposadr[i]] = value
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
            q = data.qpos[addr]
            if not np.isfinite(q):
                raise PreviewError("invalidPosition")
            q = np.clip(q, *joint["bounds"])
        data.qpos[addr] = q
        done.add(i)
        return q

    def assign_all():
        done.clear()
        for i in joints:
            assign(i, set())

    assign_all()
    status = 'off'
    if projector.active and solve:
        status = projector.project(data=data, driver=driver, linked=linked, assign=assign_all)
    else:
        projector.last_good = None
    mj.mj_forward(m, data)
    contacts = [dict(pair=c.geom.tolist(), pos=c.pos.tolist(), distance=float(c.dist))
                for c in data.contact if min(c.geom) >= 0]
    return dict(closure=status, anchors=projector.measurements(data=data), poses=np.column_stack((data.xpos, data.xquat)).tolist(),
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
    projector = LoopProjector(m=m, joints=joints)
    for i in range(m.nmesh):
        send(type="mesh", index=i, **mesh_data(m, i))
    send(type="model", files=[str(p) for p in files], version=mj.__version__,
         bodies=[body(m, i) for i in range(m.nbody)], joints=list(joints.values()),
         geoms=[geom(m, i) for i in range(m.ngeom)], loops=projector.links,
         **pose(m=m, data=data, joints=joints, values={}, projector=projector))
    for line in sys.stdin:
        request = json.loads(s=line)
        send(type="pose", revision=request.get("revision"),
             **pose(m=m, data=data, joints=joints, values=request['values'], projector=projector,
                    linked=request.get("linked", True), driver=request.get("driver"),
                    solve=request.get("solve", True)))


if __name__ == "__main__":
    try:
        main(Path(sys.argv[1]).resolve(strict=True))
    except PreviewError as exc:
        send(type="error", key=str(exc))
        sys.exit(1)
    except Exception as exc:
        send(type="error", message=str(exc))
        sys.exit(1)
