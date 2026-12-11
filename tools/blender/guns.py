# Builds the game's guns, and the health, armor and ammo pickups, from bevelled shapes and writes them to one glb.
# usage: blender -b -P guns.py -- out.glb [preview_dir]
#   preview_dir: also renders each gun to <dir>/<id>.png for a look.
# Frame (Blender): map units (1 = an inch), +X forward (muzzle), +Z up, +Y left.
# Each gun is an empty named by its weapon id with the body mesh under it, and empties
#   <id>_grip (right hand), <id>_support (left hand), <id>_muzzle. The chaingun's barrels
#   are a separate mesh, chaingun_spinner, turning about its own X axis.
# Materials whose name starts with "glow" are drawn unlit and bright in the game.
import bpy, math, sys
from mathutils import Matrix, Vector, Euler

args = sys.argv[sys.argv.index("--") + 1:]
out = args[0]
preview = args[1] if len(args) > 1 else None
only = args[2].split(",") if len(args) > 2 else None
bpy.ops.wm.read_factory_settings(use_empty=True)

MATS = {}
def mat(name, color, metal=0.0, rough=0.5, emit=None):
    if name in MATS: return MATS[name]
    m = bpy.data.materials.new(name)
    try: m.use_nodes = True
    except Exception: pass
    b = m.node_tree.nodes.get("Principled BSDF")
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Metallic"].default_value = metal
    b.inputs["Roughness"].default_value = rough
    if emit:
        b.inputs["Emission Color"].default_value = (*emit, 1)
        b.inputs["Emission Strength"].default_value = 1.0
    MATS[name] = m
    return m

# The palette: dark metal and polymer; colour only in small accents and lit strips.
GUNMETAL = mat("gunmetal", (0.045, 0.048, 0.055), 0.85, 0.36)
POLY = mat("polymer", (0.02, 0.021, 0.024), 0.0, 0.62)
STEEL = mat("steel", (0.32, 0.33, 0.35), 1.0, 0.28)
BORE = mat("bore", (0.004, 0.004, 0.004), 0.0, 0.9)
RUBBER = mat("rubber", (0.012, 0.012, 0.012), 0.0, 0.85)
BRASS = mat("brass", (0.55, 0.36, 0.11), 1.0, 0.3)
SHELL = mat("shellred", (0.32, 0.02, 0.015), 0.0, 0.45)
BRONZE = mat("bronze", (0.18, 0.09, 0.035), 0.9, 0.35)
OLIVE = mat("olive", (0.07, 0.085, 0.04), 0.2, 0.55)
CRIMSON = mat("crimson", (0.16, 0.018, 0.012), 0.5, 0.45)
CERAMIC = mat("ceramic", (0.2, 0.205, 0.21), 0.0, 0.35)
NAVY = mat("navy", (0.014, 0.022, 0.038), 0.8, 0.36)
TEAL = mat("teal", (0.006, 0.032, 0.034), 0.8, 0.36)
DARKWOOD = mat("darkwood", (0.04, 0.0145, 0.006), 0.0, 0.36)
SHELLBRASS = mat("shellbrass", (0.42, 0.27, 0.08), 0.6, 0.6)  # duller than BRASS: flat heads facing the light would flare
SHELLRED = mat("shelldeep", (0.2, 0.011, 0.009), 0.0, 0.45)
BLUED = mat("blued", (0.025, 0.03, 0.045), 0.9, 0.25)
HAZARD = mat("hazard", (0.55, 0.38, 0.02), 0.1, 0.5)
G_CYAN = mat("glow_cyan", (0, 0, 0), emit=(0.3, 0.85, 1.0))
G_ORANGE = mat("glow_orange", (0, 0, 0), emit=(1.0, 0.45, 0.15))
G_YELLOW = mat("glow_yellow", (0, 0, 0), emit=(1.0, 0.85, 0.3))
G_LIME = mat("glow_lime", (0, 0, 0), emit=(0.6, 1.0, 0.3))
G_RED = mat("glow_red", (0, 0, 0), emit=(1.0, 0.035, 0.025))
G_ARC = mat("glow_arc", (0, 0, 0), emit=(0.04, 0.42, 0.85))
G_TEAL = mat("glow_teal", (0, 0, 0), emit=(0.02, 0.62, 0.5))
G_AMBER = mat("glow_amber", (0, 0, 0), emit=(1.0, 0.6, 0.15))


def new_obj(name, me):
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    return o


def cube_mesh():
    v = [(x, y, z) for x in (-.5, .5) for y in (-.5, .5) for z in (-.5, .5)]
    f = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    me = bpy.data.meshes.new("c")
    me.from_pydata(v, [], f)
    return me


def cyl_mesh(seg, r0, r1):
    """Along +X, length 1, centred; radius r0 at the back, r1 at the front."""
    v, f = [], []
    for i in range(seg):
        a = 2 * math.pi * i / seg
        v.append((-.5, math.cos(a) * r0, math.sin(a) * r0))
        v.append((.5, math.cos(a) * r1, math.sin(a) * r1))
    for i in range(seg):
        j = (i + 1) % seg
        f.append((2 * i, 2 * j, 2 * j + 1, 2 * i + 1))
    f.append(tuple(2 * i for i in reversed(range(seg))))
    f.append(tuple(2 * i + 1 for i in range(seg)))
    me = bpy.data.meshes.new("y")
    me.from_pydata(v, [], f)
    return me


def rounded(points, radius=0.3, steps=4):
    """Rounds a closed outline's corners. Points are (x, z) or (x, z, r) to give a corner its own radius (0: sharp)."""
    pts = [(p[0], p[1], p[2] if len(p) > 2 else radius) for p in points]
    out = []
    n = len(pts)
    for i in range(n):
        px, pz, r = pts[i]
        if r <= 0:
            out.append((px, pz))
            continue
        ax, az, _ = pts[i - 1]
        bx, bz, _ = pts[(i + 1) % n]
        la, lb = math.hypot(px - ax, pz - az), math.hypot(bx - px, bz - pz)
        d = min(r, la * 0.45, lb * 0.45)
        s0 = (px - (px - ax) / la * d, pz - (pz - az) / la * d)
        s1 = (px + (bx - px) / lb * d, pz + (bz - pz) / lb * d)
        for k in range(steps + 1):  # a quadratic curve through the corner
            t = k / steps
            out.append(((1 - t) ** 2 * s0[0] + 2 * (1 - t) * t * px + t * t * s1[0],
                        (1 - t) ** 2 * s0[1] + 2 * (1 - t) * t * pz + t * t * s1[1]))
    return out


def profile_mesh(points, width):
    """A side outline (x, z) extruded `width` across (centred on y = 0)."""
    area = sum(points[i - 1][0] * points[i][1] - points[i][0] * points[i - 1][1] for i in range(len(points)))
    if area < 0:
        points = list(reversed(points))
    n = len(points)
    h = width / 2
    v = [(x, -h, z) for x, z in points] + [(x, h, z) for x, z in points]
    f = [tuple(range(n)), tuple(n + i for i in reversed(range(n)))]
    for i in range(n):
        j = (i + 1) % n
        f.append((i, j, n + j, n + i))
    me = bpy.data.meshes.new("o")
    me.from_pydata(v, [], f)
    import bmesh
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    return me


class Gun:
    def __init__(self, gid):
        self.id = gid
        self.root = new_obj(gid, None)
        self.parts = []
        self.spin = []
        self.spin_at = None
        # A hanging belt: segments, each [pivot (x, y, z), parts], hinged one below the other.
        self.belt = []
        # Parts moved here (`to_stock`) become `<id>_stock`, which your own view leaves out.
        self.stock = []
        # Parts that move on their own (`to_part`): name -> [pivot, parts], made into `<id>_<name>`.
        self.moving = {}

    def _add(self, me, m, loc, rot, scale, spin):
        o = new_obj("p", me)
        o.data.materials.append(m)
        o.location = loc
        o.rotation_euler = Euler(rot)
        o.scale = scale
        if spin:
            self.spin.append(o)
        elif self.belt and self.belt[-1][2]:
            self.belt[-1][1].append(o)
        else:
            self.parts.append(o)
        return o

    def to_stock(self, o):
        self.parts.remove(o)
        self.stock.append(o)

    def to_part(self, o, name, pivot=(0, 0, 0)):
        """Puts `o` in the moving part `name`, which the game slides or turns about `pivot`."""
        self.parts.remove(o)
        self.moving.setdefault(name, [pivot, []])[1].append(o)

    def belt_segment(self, pivot):
        """Parts added from now on hang from `pivot`, below the previous segment (`belt_end` stops)."""
        if self.belt:
            self.belt[-1][2] = False
        self.belt.append([pivot, [], True])

    def belt_end(self):
        if self.belt:
            self.belt[-1][2] = False

    def box(self, x0, x1, w, z0, z1, m, y=0.0, rot=(0, 0, 0), spin=False):
        """A box from x0 to x1, w wide (centred on y), z0 to z1; rot turns it about its centre."""
        return self._add(cube_mesh(), m, ((x0 + x1) / 2, y, (z0 + z1) / 2), rot, (x1 - x0, w, z1 - z0), spin)

    def profile(self, points, width, m, y=0.0, radius=0.3, rot=(0, 0, 0)):
        """A part drawn as its side outline (x, z points, corners rounded) and extruded `width` across."""
        return self._add(profile_mesh(rounded(points, radius), width), m, (0, y, 0), rot, (1, 1, 1), False)

    def cyl(self, x0, x1, r, m, y=0.0, z=0.0, r1=None, seg=18, rot=(0, 0, 0), spin=False):
        """A cylinder (or cone, r to r1) along X from x0 to x1."""
        r1 = r if r1 is None else r1
        k = max(r, r1)
        return self._add(cyl_mesh(seg, r / k, r1 / k), m, ((x0 + x1) / 2, y, z), rot, (x1 - x0, k, k), spin)

    def lathe(self, points, m, y=0.0, z=0.0, seg=28):
        """One smooth turned shape round the X axis, from (x, r) points back to front."""
        v = [(x, math.cos(2 * math.pi * i / seg) * r, math.sin(2 * math.pi * i / seg) * r) for x, r in points for i in range(seg)]
        f = []
        for k in range(len(points) - 1):
            for i in range(seg):
                j = (i + 1) % seg
                f.append((k * seg + i, k * seg + j, (k + 1) * seg + j, (k + 1) * seg + i))
        f.append(tuple(reversed(range(seg))))
        f.append(tuple((len(points) - 1) * seg + i for i in range(seg)))
        me = bpy.data.meshes.new("l")
        me.from_pydata(v, [], f)
        return self._add(me, m, (0, y, z), (0, 0, 0), (1, 1, 1), False)

    def hose(self, points, r, m, seg=10, steps=8):
        """A bent cable through (x, y, z) points (a smooth curve through all of them)."""
        P = [Vector(q) for q in points]
        path = []
        for i in range(len(P) - 1):
            a, b = P[i], P[i + 1]
            ta = (b - P[i - 1]) / 2 if i else b - a
            tb = (P[i + 2] - a) / 2 if i + 2 < len(P) else b - a
            for k in range(steps + (i == len(P) - 2)):
                t = k / steps
                path.append((2 * t**3 - 3 * t**2 + 1) * a + (t**3 - 2 * t**2 + t) * ta + (3 * t**2 - 2 * t**3) * b + (t**3 - t**2) * tb)
        v, f = [], []
        side = None
        for i, q in enumerate(path):
            d = (path[min(i + 1, len(path) - 1)] - path[max(i - 1, 0)]).normalized()
            # Carried along from ring to ring, so the cable doesn't twist.
            side = d.orthogonal() if side is None else side - d * side.dot(d)
            side.normalize()
            up = d.cross(side)
            v += [tuple(q + (side * math.cos(2 * math.pi * j / seg) + up * math.sin(2 * math.pi * j / seg)) * r) for j in range(seg)]
        for i in range(len(path) - 1):
            for j in range(seg):
                k = (j + 1) % seg
                f.append((i * seg + j, i * seg + k, (i + 1) * seg + k, (i + 1) * seg + j))
        me = bpy.data.meshes.new("h")
        me.from_pydata(v, [], f)
        return self._add(me, m, (0, 0, 0), (0, 0, 0), (1, 1, 1), False)

    def spoke(self, points, width, m, angle, z, radius=0.15):
        """A part drawn as (x, distance from the axis at height z), turned `angle` round that axis."""
        o = self.profile(points, width, m, radius=radius, rot=(angle, 0, 0))
        o.location = (0, 0, z)
        return o

    def disc(self, x, y, z, r, thick, m, axis="Z", seg=32):
        """A flat cylinder whose axis is `axis`."""
        rot = {"X": (0, 0, 0), "Y": (0, 0, math.pi / 2), "Z": (0, -math.pi / 2, 0)}[axis]
        return self._add(cyl_mesh(seg, 1, 1), m, (x, y, z), rot, (thick, r, r), False)

    def ring(self, x, r, minor, m, y=0.0, z=0.0, seg=28, spin=False):
        """A torus round the X axis."""
        me = bpy.data.meshes.new("t")
        v, f, sm = [], [], 8
        for i in range(seg):
            a = 2 * math.pi * i / seg
            for j in range(sm):
                b = 2 * math.pi * j / sm
                rr = r + math.cos(b) * minor
                v.append((math.sin(b) * minor, math.cos(a) * rr, math.sin(a) * rr))
        for i in range(seg):
            for j in range(sm):
                a, b2 = i * sm + j, i * sm + (j + 1) % sm
                c, d = ((i + 1) % seg) * sm + j, ((i + 1) % seg) * sm + (j + 1) % sm
                f.append((a, c, d, b2))
        me.from_pydata(v, [], f)
        return self._add(me, m, (x, y, z), (0, 0, 0), (1, 1, 1), spin)

    def plate(self, points, thick, m, z, radius=0.15):
        """A flat part drawn from above (x, y) and `thick` high, centred at height z."""
        o = self.profile([(q[0], -q[1]) + tuple(q[2:]) for q in points], thick, m, radius=radius, rot=(math.pi / 2, 0, 0))
        o.location = (0, 0, z)
        return o

    def blade(self, x, z, r, thick, teeth=14, turn=0.0):
        """A saw disc lying flat: hooked steel teeth round a lit ring and a dark hub."""
        pts = []
        for k in range(teeth):
            a = turn + 2 * math.pi * k / teeth
            for da, rr in ((0.0, r), (0.08, r * 0.86), (2 * math.pi / teeth * 0.6, r * 0.89)):
                pts.append((x + math.cos(a + da) * rr, math.sin(a + da) * rr))
        self.plate(pts, thick, STEEL, z, radius=0)
        self.disc(x, 0, z, r * 0.66, thick + 0.1, G_TEAL)
        self.disc(x, 0, z, r * 0.56, thick + 0.2, GUNMETAL)
        self.disc(x, 0, z, r * 0.2, thick + 0.4, STEEL, seg=6)

    def mark(self, name, x, y, z):
        e = new_obj(f"{self.id}_{name}", None)
        e.location = (x, y, z)
        e.parent = self.root

    # Shared pieces.
    def pistol_grip(self, x=0.0, m=None):
        """A raked grip (its centre near x, z -1.8), trigger and guard; marks the hand."""
        m = m or POLY
        self.box(x - 1.1, x + 1.1, 1.5, -4.4, 0.6, m, rot=(0, 0.3, 0))
        self.box(x - 1.5, x + 0.9, 1.56, -4.6, -4.0, m, rot=(0, 0.3, 0))  # heel
        for i in range(3):  # finger ridges
            self.box(x + 0.75, x + 1.15, 1.3, -1.4 - i * 0.9, -0.9 - i * 0.9, RUBBER, rot=(0, 0.3, 0))
        self.box(x + 1.4, x + 4.4, 0.5, -1.35, -1.1, m)  # guard
        self.box(x + 4.1, x + 4.4, 0.5, -1.35, 0.5, m)
        self.box(x + 2.0, x + 2.35, 0.25, -0.9, 0.4, STEEL, rot=(0, 0.25, 0))  # trigger
        self.mark("grip", x - 0.2, 0, -1.4)

    def rifle_grip(self, dx=0.0):
        """The MG's shaped pistol grip, trigger guard and trigger, moved `dx` along; marks the hand."""
        sh = lambda pts: [(p[0] + dx,) + tuple(p[1:]) for p in pts]
        self.profile(sh([(-1.4, 0.55, 0.1), (1.0, 0.55, 0.1), (0.75, -0.4, 0.3), (0.35, -1.3, 0.5), (0.55, -2.2, 0.5), (0.1, -3.2, 0.5),
                         (-0.2, -4.4, 0.4), (-2.6, -4.6, 0.5), (-2.2, -2.0, 0.6), (-1.9, -0.3, 0.8), (-2.0, 0.4, 0.3)]), 1.3, POLY)
        self.profile(sh([(1.0, 0.5, 0), (1.0, -0.95, 0.3), (3.9, -0.95, 0.3), (3.9, 0.3, 0), (3.65, 0.3, 0), (3.65, -0.7, 0.15),
                         (1.25, -0.7, 0.15), (1.25, 0.5, 0)]), 0.5, GUNMETAL)
        self.profile(sh([(2.0, 0.5), (2.35, 0.5), (2.25, -0.2), (2.45, -0.55), (2.2, -0.6), (1.95, -0.1)]), 0.25, STEEL, radius=0.1)
        self.box(-2.0 + dx, 4.0 + dx, 1.8, 0.4, 1.7, GUNMETAL)  # the lower the grip hangs from
        self.mark("grip", -0.7 + dx, 0, -1.6)

    def muzzle(self, x, z, r, y=0.0, mark=True):
        """The dark bore at the end of a barrel, and (unless told not to) the muzzle mark."""
        self.cyl(x - 0.3, x + 0.02, r, BORE, y=y, z=z)
        if mark:
            self.mark("muzzle", x, y, z)

    def rail(self, x0, x1, z, w=1.2):
        """A toothed accessory rail on top."""
        self.box(x0, x1, w, z, z + 0.35, GUNMETAL)
        n = int((x1 - x0) / 0.8)
        for i in range(n):
            xs = x0 + 0.2 + i * 0.8
            self.box(xs, xs + 0.45, w + 0.15, z + 0.35, z + 0.6, GUNMETAL)

    def finish(self, bevel=0.14):
        """Joins the parts into one mesh (and the spinner into another), with bevelled, shaded edges."""
        def join(objs, name, origin):
            # Bake each part's placement into its mesh, so the joined mesh sits at the origin unscaled.
            for o in objs:
                o.data.transform(o.matrix_basis)
                o.matrix_basis = Matrix.Identity(4)
            target = objs[0]
            with bpy.context.temp_override(active_object=target, selected_editable_objects=objs, object=target):
                bpy.ops.object.join()
            target.name = name
            target.data.name = name
            if origin is not None:
                # Moves the mesh so its origin sits at `origin` (the spinner's axis).
                target.data.transform(Matrix.Translation(-Vector(origin)))
                target.location = Vector(origin)
            target.data.shade_smooth()
            b = target.modifiers.new("bevel", "BEVEL")
            b.width = bevel
            b.segments = 2
            b.limit_method = "ANGLE"
            b.angle_limit = math.radians(35)
            b.harden_normals = False
            target.modifiers.new("normals", "WEIGHTED_NORMAL").keep_sharp = True
            target.data.set_sharp_from_angle(angle=math.radians(40))
            target.parent = self.root
            return target
        join(self.parts, f"{self.id}_body", None)
        if self.spin:
            join(self.spin, f"{self.id}_spinner", self.spin_at)
        if self.stock:
            join(self.stock, f"{self.id}_stock", None)
        for name, (pivot, objs) in self.moving.items():
            join(objs, f"{self.id}_{name}", pivot)
        # Belt segments, each hung from the one before (the game swings them about their pivots).
        parent, at = self.root, Vector((0, 0, 0))
        for i, (pivot, objs, _) in enumerate(self.belt):
            seg = join(objs, f"{self.id}_belt{i}", pivot)
            seg.parent = parent
            seg.location = Vector(pivot) - at
            parent, at = seg, Vector(pivot)


def machinegun():
    """A modern assault rifle: split receiver, curved magazine, octagonal handguard, holographic sight, padded stock."""
    g = Gun("machinegun")
    # Upper and lower receiver, charging handle, forward assist, ejection port (right side).
    g.profile([(-3.8, 1.8, 0.1), (9.6, 1.8, 0.1), (9.6, 3.6, 0.2), (9.0, 3.95, 0.2), (-3.4, 3.95, 0.2), (-3.8, 3.5, 0.2)], 2.05, GUNMETAL)
    g.profile([(-4.7, 3.25), (-3.7, 3.25), (-3.7, 3.9), (-4.7, 3.9)], 1.5, GUNMETAL, radius=0.15)
    g.cyl(-0.2, 1.4, 0.36, GUNMETAL, y=-1.05, z=3.0, seg=12)
    g.box(3.6, 7.2, 0.08, 2.35, 3.35, BORE, y=-1.03)
    g.profile([(-3.8, 1.8, 0.1), (9.4, 1.8, 0.1), (9.4, 1.1, 0.3), (7.4, 0.4, 0.3), (7.3, -0.9, 0.15), (3.9, -0.9, 0.15),
               (3.7, 0.3, 0.3), (1.2, 0.5, 0.2), (-1.5, 0.5, 0.2), (-3.8, 1.2, 0.4)], 1.95, GUNMETAL)
    g.box(4.2, 6.9, 0.06, -0.6, 1.2, POLY, y=-0.98)  # magwell panel
    # Curved magazine and its baseplate.
    steps = 8
    rear = [(4.0 + 1.6 * (t / steps) ** 2, -0.9 - 6.2 * t / steps) for t in range(steps + 1)]
    front = [(7.2 + 1.7 * (t / steps) ** 2, -0.9 - 5.7 * t / steps) for t in range(steps + 1)]
    g.profile(rear + list(reversed(front)), 1.0, POLY, radius=0.12)
    (rx, rz), (fx, fz) = rear[-1], front[-1]
    g.profile([(rx - 0.15, rz + 0.25), (fx + 0.15, fz + 0.25), (fx + 0.2, fz - 0.3), (rx - 0.1, rz - 0.3)], 1.2, GUNMETAL, radius=0.15)
    for k in (0.3, 0.55):  # ribs
        a, b = rear[int(steps * k)], front[int(steps * k)]
        g.profile([(a[0] + 0.3, a[1]), (b[0] - 0.3, b[1]), (b[0] - 0.3, b[1] - 0.25), (a[0] + 0.3, a[1] - 0.25)], 1.06, POLY, radius=0.05)
    # Shaped pistol grip, trigger guard, trigger.
    g.profile([(-1.4, 0.55, 0.1), (1.0, 0.55, 0.1), (0.75, -0.4, 0.3), (0.35, -1.3, 0.5), (0.55, -2.2, 0.5), (0.1, -3.2, 0.5),
               (-0.2, -4.4, 0.4), (-2.6, -4.6, 0.5), (-2.2, -2.0, 0.6), (-1.9, -0.3, 0.8), (-2.0, 0.4, 0.3)], 1.3, POLY)
    g.profile([(1.0, 0.5, 0), (1.0, -0.95, 0.3), (3.9, -0.95, 0.3), (3.9, 0.3, 0), (3.65, 0.3, 0), (3.65, -0.7, 0.15),
               (1.25, -0.7, 0.15), (1.25, 0.5, 0)], 0.5, GUNMETAL)
    g.profile([(2.0, 0.5), (2.35, 0.5), (2.25, -0.2), (2.45, -0.55), (2.2, -0.6), (1.95, -0.1)], 0.25, STEEL, radius=0.1)
    # Octagonal handguard with slots and a rail, gas block, barrel, ported brake, front sight.
    g.cyl(9.6, 21, 1.3, POLY, z=2.7, seg=8, rot=(math.pi / 8, 0, 0))
    for k in range(5):
        x = 11 + k * 1.9
        g.box(x, x + 1.2, 2.46, 2.45, 2.95, BORE)
        g.box(x, x + 1.2, 0.6, 1.4, 1.55, BORE)
    g.rail(9.9, 20.6, 3.85, 0.9)
    g.box(21.4, 22.3, 0.95, 2.3, 3.5, GUNMETAL)
    g.cyl(21, 25, 0.36, STEEL, z=2.7, seg=14)
    g.cyl(25, 27.6, 0.6, GUNMETAL, z=2.7, seg=12)
    for k in range(3):
        g.box(25.45 + k * 0.7, 25.85 + k * 0.7, 0.75, 3.1, 3.4, BORE)
    g.muzzle(27.6, 2.7, 0.28)
    g.profile([(20.1, 4.2), (21.0, 4.2), (20.8, 5.0), (20.3, 5.0)], 0.35, GUNMETAL, radius=0.1)
    # Upper rail and a hooded holographic sight (lit reticle on the glass you look through).
    g.rail(-3.0, 9.0, 3.95)
    g.profile([(2.0, 4.5, 0.1), (6.8, 4.5, 0.1), (6.8, 5.4, 0.3), (6.2, 6.6, 0.5), (2.6, 6.6, 0.5), (2.0, 5.6, 0.3)], 1.7, GUNMETAL)
    g.box(6.72, 6.9, 1.25, 4.9, 6.1, BORE)
    g.box(1.9, 2.08, 1.25, 4.9, 6.1, BORE)
    g.box(1.86, 1.9, 0.18, 5.45, 5.65, G_CYAN)
    # Stock: buffer tube, a buttstock sloped for the cheek, and a curved rubber pad (no square corners at the shoulder).
    g.cyl(-11.5, -3.8, 0.62, GUNMETAL, z=2.6, seg=16)
    g.profile([(-6.8, 3.5, 0.6), (-13.6, 3.75, 0.8), (-13.9, -1.3, 0.8), (-12.4, -1.3, 0.6), (-8.0, 1.5, 1.2), (-6.8, 1.7, 0.4)], 1.8, POLY)
    g.profile([(-14.6, 3.8, 0.7), (-13.7, 3.85, 0.3), (-13.95, -1.45, 0.3), (-14.9, -1.5, 0.7), (-14.85, 1.2, 2.0)], 1.9, RUBBER)
    g.box(-8.4, -7.4, 0.6, 1.55, 2.0, GUNMETAL)  # adjustment lever
    for s in (1, -1):
        g.box(-3.0, 2.5, 0.04, 2.6, 2.72, G_CYAN, y=s * 1.04)  # thin lit line on the upper
    g.mark("grip", -0.7, 0, -1.6)
    g.mark("support", 15, 0, 1.0)
    g.finish(0.1)


def shotgun():
    """A brute of a side-by-side: two fat short barrels under a vented rib, a slab of an action with
    twin hammers, a ribbed walnut forend, spare shells on its left side, a pistol grip and heavy stock."""
    g = Gun("shotgun")
    Z = 3.2
    # Barrels: heavy at the chambers, thick-walled at the muzzles.
    for s in (1, -1):
        g.lathe([(5.8, 1.72), (9.0, 1.7), (11.0, 1.5), (20.6, 1.46), (20.7, 1.72), (22.9, 1.72), (23.1, 1.6), (23.1, 1.16), (21.5, 1.14)], BLUED, y=s * 1.52, z=Z, seg=32)
        g.cyl(21.4, 21.7, 1.15, BORE, y=s * 1.52, z=Z, seg=28)
    g.mark("muzzle", 23.1, 0, Z)
    g.box(6.0, 22.6, 0.8, Z - 0.7, Z + 0.7, BLUED)  # the fill between them
    # Vented rib on posts, with a lit bead.
    g.box(6.2, 22.4, 1.1, Z + 1.6, Z + 1.95, GUNMETAL)
    for k in range(7):
        g.box(7.0 + k * 2.4, 7.9 + k * 2.4, 0.85, Z + 0.6, Z + 1.65, GUNMETAL)
    g.disc(21.8, 0, Z + 2.1, 0.26, 0.4, G_ORANGE, seg=14)
    # A steel band round both barrels.
    g.profile([(18.3, Z - 1.5, 0.2), (19.3, Z - 1.5, 0.2), (19.3, Z + 1.1, 0.3), (18.3, Z + 1.1, 0.3)], 6.4, GUNMETAL)
    # The action: a slab of steel with side plates, screws, and a rounded back.
    g.profile([(-2.6, 4.1, 0.9), (-1.4, 4.75, 0.6), (6.6, 4.75, 0.3), (6.6, 1.3, 0.4), (5.4, 0.6, 0.8), (-1.6, 0.6, 0.6), (-2.7, 1.6, 0.8)], 5.0, GUNMETAL)
    g.profile([(-1.5, 3.9, 0.8), (5.7, 4.2, 0.5), (5.7, 1.9, 0.6), (4.4, 1.2, 0.8), (-0.9, 1.2, 0.8)], 5.3, STEEL)
    for x, z in ((-0.6, 2.2), (4.9, 3.5)):
        g.cyl(-2.75, 2.75, 0.28, GUNMETAL, seg=12, rot=(0, 0, math.pi / 2)).location = (x, 0, z)
    # A steel strap down the middle of the back, the part you see, running into the grip.
    g.profile([(-2.3, 4.75, 0.2), (-2.75, 4.2, 0.7), (-2.98, 3.3, 0.4), (-2.98, 1.5, 0.5), (-2.6, 0.5, 0.4), (-2.2, 0.5, 0), (-2.2, 4.4, 0)], 1.5, STEEL)
    g.cyl(-3.06, -2.9, 0.3, GUNMETAL, z=2.1, seg=12)
    # Twin hammers, cocked, and the lever that breaks it open.
    # Each turns about its foot: down when its barrel has been fired (the right one goes first).
    for i, s in enumerate((1, -1)):
        h = g.profile([(-0.2, 4.4, 0.2), (-0.1, 5.5, 0.4), (-1.5, 6.3, 0.2), (-2.4, 6.3, 0.25), (-2.2, 5.85, 0.2), (-1.5, 5.5, 0.5), (-1.5, 4.4, 0.2)], 0.75, STEEL, y=s * 1.45)
        g.to_part(h, f"hammer{i}", (-0.9, s * 1.45, 4.6))
        g.disc(0.75, s * 1.45, 4.8, 0.5, 0.5, GUNMETAL, seg=16)  # firing-pin housings
    g.profile([(-2.2, 4.6, 0.2), (2.4, 4.7, 0.2), (2.4, 5.1, 0.2), (-2.0, 5.15, 0.3)], 0.8, GUNMETAL)
    # Spare shells in a carrier on the left, the side you see.
    g.box(-0.4, 6.1, 0.35, 0.6, 2.4, RUBBER, y=2.75)
    for k in range(4):
        x = 0.4 + k * 1.6
        for z0, z1, r, m in ((-0.5, 2.5, 0.66, SHELLRED), (2.4, 3.15, 0.7, SHELLBRASS), (3.1, 3.25, 0.78, SHELLBRASS)):
            g.disc(x, 3.4, (z0 + z1) / 2, r, z1 - z0, m, seg=18)
    g.box(-0.4, 6.1, 1.55, 0.7, 1.4, RUBBER, y=3.35)
    # The pump: a fat ribbed handful of walnut with iron at both ends, sliding on a rod under the barrels.
    ribs = [(11.0, 2.0), (11.3, 2.45)]
    for k in range(5):
        x = 11.7 + k * 1.15
        ribs += [(x, 2.45), (x + 0.15, 2.2), (x + 0.45, 2.2), (x + 0.6, 2.45)]
    for pts, m in ((ribs + [(17.3, 2.4), (17.5, 2.0)], DARKWOOD), ([(10.5, 2.1), (10.6, 2.35), (11.1, 2.35), (11.2, 2.1)], STEEL), ([(17.4, 2.1), (17.5, 2.3), (17.9, 2.3), (18.0, 2.0)], STEEL)):
        part = g.lathe(pts, m, z=2.1, seg=36)
        part.scale = (1, 1.24, 0.78)
        g.to_part(part, "pump")
    g.cyl(6.0, 19.0, 0.62, STEEL, z=1.0, seg=20)
    g.lathe([(18.3, 0.7), (18.4, 1.0), (19.6, 1.0), (19.9, 0.7)], GUNMETAL, z=1.0, seg=24)
    # Pistol grip, double triggers in a big guard.
    g.profile([(-2.3, 1.2, 0.2), (1.2, 1.2, 0.2), (0.8, -0.6, 0.6), (0.35, -1.6, 0.7), (0.5, -2.7, 0.6), (0.2, -4.4, 0.6), (-2.9, -4.7, 0.7), (-2.5, -2.0, 0.9), (-2.3, -0.2, 0.8)], 1.9, DARKWOOD)
    g.profile([(-3.0, -4.3, 0.2), (0.3, -4.0, 0.2), (0.25, -4.7, 0.3), (-3.1, -5.0, 0.3)], 2.0, GUNMETAL)
    g.profile([(0.9, 0.8, 0), (1.0, -1.2, 0.5), (4.6, -1.2, 0.8), (5.1, 0.8, 0), (4.75, 0.8, 0), (4.3, -0.9, 0.6), (1.3, -0.9, 0.3), (1.2, 0.8, 0)], 0.7, GUNMETAL)
    for x in (2.1, 3.2):
        g.profile([(x, 0.8), (x + 0.4, 0.8), (x + 0.3, 0.0), (x + 0.5, -0.55), (x + 0.2, -0.6), (x - 0.05, 0.0)], 0.32, STEEL, radius=0.1)
    g.mark("grip", -0.9, 0, -1.6)
    g.mark("support", 14.4, 0, 0.6)
    # The stock: thick walnut with a rubber pad (left out of your own view).
    for part in (
        g.profile([(-2.2, 4.0, 0.4), (-5.0, 3.5, 1.5), (-14.2, 3.3, 0.5), (-14.5, -2.8, 0.5), (-6.0, 0.6, 2.0), (-2.2, 1.0, 0.4)], 2.3, DARKWOOD),
        g.profile([(-14.1, 3.4, 0.2), (-15.2, 3.3, 0.5), (-15.5, -3.0, 0.5), (-14.4, -2.95, 0.2)], 2.4, RUBBER),
    ):
        g.to_stock(part)
    g.finish(0.14)


def nailgun():
    """Not built (the nailgun was dropped from the game); kept for its look. An industrial framing nailer made into a weapon: pneumatic driver cylinder, toothed nose, an angled
    strip of nails under it, a pressure tank for a lower stock with a hose to the body, a lit gauge."""
    g = Gun("nailgun")
    # Driver cylinder with cooling rings and a hazard band, a tapered cap, the nose and its toothed tip.
    g.cyl(4, 16, 1.7, GUNMETAL, z=3.4, seg=24)
    for k in range(6):
        g.ring(5.2 + k * 1.3, 1.72, 0.14, GUNMETAL, z=3.4)
    g.cyl(13.4, 15.2, 1.74, HAZARD, z=3.4, seg=24)
    for x in (13.4, 15.2):
        g.ring(x, 1.74, 0.1, POLY, z=3.4)
    g.cyl(16, 17.5, 1.7, GUNMETAL, z=3.4, r1=1.0, seg=24)
    g.cyl(17.5, 20.3, 0.5, STEEL, z=3.0, seg=14)
    g.cyl(20.2, 20.9, 0.72, GUNMETAL, z=3.0, seg=8)
    g.muzzle(20.9, 3.0, 0.3)
    # Rear housing in industrial yellow, black top cap.
    g.profile([(-3.2, 1.6, 0.3), (4.2, 1.6, 0.2), (4.2, 5.0, 0.3), (2.0, 5.5, 0.8), (-2.0, 5.1, 0.8), (-3.2, 4.0, 0.6)], 2.4, HAZARD)
    g.profile([(-2.2, 4.9), (2.6, 5.3), (2.6, 5.8), (-1.8, 5.5)], 1.6, POLY, radius=0.3)
    # Pressure gauge on the left side, lit.
    g.disc(0.6, 1.3, 3.4, 0.75, 0.3, GUNMETAL, axis="Y")
    g.disc(0.6, 1.47, 3.4, 0.6, 0.06, G_AMBER, axis="Y")
    g.box(0.55, 0.65, 0.04, 3.4, 3.9, POLY, y=1.51)  # needle
    # Coil drum of nails under the driver: canister, hazard lid, a window onto the brass coil, a feed neck.
    g.disc(13.2, 0, 0.3, 1.7, 2.6, GUNMETAL, axis="Z")
    g.disc(13.2, 0, -1.05, 1.75, 0.3, HAZARD, axis="Z")
    g.disc(13.2, 0, 0.35, 1.72, 1.1, BRASS, axis="Z")
    for k in range(8):
        a = 2 * math.pi * k / 8
        g.box(13.2 + math.cos(a) * 1.6 - 0.25, 13.2 + math.cos(a) * 1.6 + 0.25, 0.5, -0.25, 0.95, GUNMETAL,
              y=math.sin(a) * 1.6, rot=(0, 0, a))  # window bars
    g.box(12.2, 14.2, 1.0, 1.5, 2.1, GUNMETAL)
    # Pistol grip, guard and trigger (as the MG's), and a front grip under the cylinder.
    g.rifle_grip(-1.5)
    g.profile([(6.4, 1.8), (8.0, 1.8), (7.8, -1.4), (6.6, -1.4)], 1.2, POLY, radius=0.5)
    # Pressure tank as the lower stock, a top tube, a rounded butt; the hose on the left.
    g.cyl(-12, -3.4, 1.15, GUNMETAL, z=0.4, seg=20)
    g.cyl(-7.6, -6.6, 1.18, HAZARD, z=0.4, seg=20)
    g.cyl(-12.5, -3.2, 0.45, GUNMETAL, z=4.0, seg=12)
    g.profile([(-13.6, 4.8, 1.0), (-12.4, 4.8, 0.4), (-12.4, -1.1, 0.4), (-13.6, -1.1, 1.0)], 2.2, POLY)
    pts = [(-3.3, 0.9), (-1.2, 1.0), (0.8, 1.35), (3.0, 1.9)]
    for (x0, z0), (x1, z1) in zip(pts, pts[1:]):
        ln = math.hypot(x1 - x0, z1 - z0)
        g.cyl((x0 + x1) / 2 - ln / 2, (x0 + x1) / 2 + ln / 2, 0.28, RUBBER, y=1.35, z=(z0 + z1) / 2, seg=10,
              rot=(0, -math.atan2(z1 - z0, x1 - x0), 0))
    g.mark("support", 7.2, 0, 0.0)
    g.finish(0.1)


def chaingun():
    """A rotary gun with an open barrel cage: six barrels spread wide round a central core, held by collars
    and rings; a chain drive from a motor drum underneath to a sprocket on the rotor; a chunky body with a
    crank lever on the right; a long belt hanging from a feed port on the left. Cage, core and sprocket spin."""
    g = Gun("chaingun")
    # Chunky body, polymer side panels, amber status lights, back plate.
    g.profile([(-9.0, 0.2, 0.6), (2.0, 0.6, 0.4), (2.6, 1.2, 0.3), (2.6, 4.8, 0.3), (2.0, 5.6, 0.4), (-7.5, 5.9, 0.8), (-9.0, 4.6, 0.8)],
              3.8, GUNMETAL)
    g.profile([(-7.8, 1.2), (1.0, 1.4), (1.0, 4.6), (-7.8, 4.8)], 3.86, POLY, radius=0.4)
    g.profile([(-9.8, 0.6), (-9.0, 0.6), (-9.0, 5.0), (-9.8, 5.0)], 3.2, GUNMETAL, radius=0.4)
    for s in (1, -1):
        for k in range(3):
            g.box(-6.5 + k * 0.9, -6.0 + k * 0.9, 0.05, 4.2, 4.5, G_AMBER, y=s * 1.95)
    # Rotor housing, ribbed, with a crank lever on the right.
    g.cyl(2.6, 6.2, 2.9, GUNMETAL, z=3.0, seg=28)
    for k in range(5):
        g.ring(3.0 + k * 0.6, 2.92, 0.09, GUNMETAL, z=3.0, seg=28)
    g.cyl(3.6, 4.6, 0.7, STEEL, y=-3.0, z=3.0, seg=12, rot=(0, 0, math.pi / 2))  # crank hub
    g.cyl(-0.8, 1.6, 0.28, STEEL, y=-3.4, z=1.6, seg=10, rot=(0, -0.5, math.pi / 2))
    g.cyl(-0.6, 0.2, 0.42, RUBBER, y=-4.1, z=0.6, seg=10, rot=(0, -0.5, math.pi / 2))
    # Motor drum underneath and the chain from its sprocket up round the rotor's.
    g.cyl(3.4, 7.4, 1.3, GUNMETAL, z=-0.6, seg=20)
    g.cyl(7.4, 7.7, 1.0, STEEL, z=-0.6, seg=6)
    big, small, zb, zs, xc = 3.05, 1.4, 3.0, -0.6, 6.9
    links = []
    for k in range(26):  # over the top of the rotor sprocket
        a = math.pi * k / 25
        links.append((math.cos(a) * big, zb + math.sin(a) * big, a))
    for k in range(5):  # down the left side
        t = (k + 1) / 6
        links.append((-big + (big - small) * t * 0, zb + (zs - zb) * t, math.pi))
    for k in range(13):  # under the motor sprocket
        a = math.pi + math.pi * k / 12
        links.append((math.cos(a) * small, zs + math.sin(a) * small, a))
    for k in range(5):  # up the right side
        t = (k + 1) / 6
        links.append((big, zs + (zb - zs) * t, 0))
    for y, z, a in links:
        g.box(xc - 0.45, xc + 0.45, 0.6, z - 0.24, z + 0.24, POLY, y=y, rot=(a - math.pi / 2, 0, 0))
    # A long belt of rounds hanging free from the feed port on the left, looping down below the gun.
    g.box(-2.6, 0.6, 0.3, 2.4, 4.2, BORE, y=1.9)  # feed port
    path = [(2.0, 3.3), (3.1, 3.7), (4.2, 3.0), (4.6, 1.2), (4.4, -1.0), (3.8, -3.0), (2.8, -4.6), (1.6, -5.6), (0.4, -6.0)]
    seg = [math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(path, path[1:])]
    pts, step, d = [], 0.62, 0.0
    while d <= sum(seg):
        rest, i = d, 0
        while rest > seg[i] and i < len(seg) - 1:
            rest -= seg[i]
            i += 1
        f = min(rest / seg[i], 1)
        pts.append((path[i][0] + (path[i + 1][0] - path[i][0]) * f, path[i][1] + (path[i + 1][1] - path[i][1]) * f))
        d += step
    # Hinged in segments: the first (through the arc) from the port, then five rounds a segment.
    cuts = [0, 7, 12, 17, 22, 27, len(pts)]
    for a, b in zip(cuts, cuts[1:]):
        if a >= len(pts):
            break
        py, pz = (2.0, 3.3) if a == 0 else ((pts[a - 1][0] + pts[a][0]) / 2, (pts[a - 1][1] + pts[a][1]) / 2)
        g.belt_segment((-1.0, py, pz))
        for y, z in pts[a:b]:
            g.cyl(-2.3, 0.0, 0.3, BRASS, y=y, z=z, seg=10)
            g.cyl(0.0, 0.7, 0.3, BRASS, y=y, z=z, r1=0.1, seg=10)  # bullet
            for x in (-1.9, -0.9):
                g.box(x, x + 0.45, 0.66, z - 0.36, z + 0.36, GUNMETAL, y=y)  # links
    g.belt_end()
    # Ejection port on the right: spent cases and links fly out of it.
    g.box(-2.8, 0.4, 0.12, 2.5, 3.9, BORE, y=-1.95)
    g.mark("eject", -1.2, -2.1, 3.2)
    # Front grip under the body; pistol grip at the rear.
    g.profile([(-1.0, 0.6), (0.9, 0.6), (0.7, -2.8), (-0.8, -2.8)], 1.3, POLY, radius=0.5)
    g.rifle_grip(-5.0)
    # The spinning part, built round its axis: sprocket, central core (machined bands, a hazard band),
    # six barrels spread wide in collars and rings, the front cap.
    g.spin_at = (0, 0, 3.0)
    g.cyl(6.2, 7.6, 2.75, GUNMETAL, z=3.0, seg=28, spin=True)
    g.cyl(7.6, 11.0, 1.25, GUNMETAL, z=3.0, seg=20, spin=True)
    for k in range(5):
        g.ring(8.0 + k * 0.6, 1.28, 0.08, STEEL, z=3.0, seg=20, spin=True)
    g.cyl(11.0, 12.6, 1.3, HAZARD, z=3.0, seg=20, spin=True)
    for k in range(4):
        g.box(11.1 + k * 0.4, 11.3 + k * 0.4, 2.64, 2.2, 3.8, POLY, spin=True)
    g.cyl(12.6, 17.0, 1.2, STEEL, z=3.0, seg=20, spin=True)
    g.cyl(17.0, 18.2, 1.45, GUNMETAL, z=3.0, seg=20, spin=True)
    g.cyl(18.2, 24.6, 1.0, GUNMETAL, z=3.0, seg=18, spin=True)
    g.cyl(24.6, 26.0, 1.55, GUNMETAL, z=3.0, seg=8, spin=True)
    g.cyl(26.0, 26.3, 0.5, STEEL, z=3.0, seg=12, spin=True)
    for k in range(6):
        a = 2 * math.pi * k / 6
        y, z = math.cos(a) * 2.3, 3.0 + math.sin(a) * 2.3
        g.cyl(7.6, 27.6, 0.36, STEEL, y=y, z=z, seg=12, spin=True)
        g.cyl(27.3, 27.65, 0.22, BORE, y=y, z=z, seg=10, spin=True)
        for x in (14.0, 25.0):
            g.cyl(x, x + 0.9, 0.62, GUNMETAL, y=y, z=z, seg=12, spin=True)
    for x in (14.45, 25.45):
        g.ring(x, 2.3, 0.16, GUNMETAL, z=3.0, seg=30, spin=True)
    g.mark("support", 0.0, 0, -1.2)
    g.mark("muzzle", 27.6, 0, 3.0)
    g.finish(0.1)


def grenadelauncher():
    """A six-shot revolving launcher: an open frame round a big fluted drum (grenade noses in its chambers),
    a fat barrel in a perforated heat shield, a heavy muzzle ring, flip-up sight, front grip, and a solid stock
    whose wrist curves into its pistol grip and whose comb rises to a tall butt."""
    g = Gun("grenadelauncher")
    z0 = 3.0
    # Rear receiver, lime strips, and the frame's top and bottom straps round the drum to the trunnion.
    g.profile([(-5.0, 0.6, 0.6), (3.4, 0.6, 0.3), (3.4, 5.6, 0.3), (-4.2, 5.6, 0.6), (-5.0, 4.6, 0.6)], 2.6, GUNMETAL)
    g.profile([(-4.0, 1.4), (2.4, 1.4), (2.4, 4.6), (-4.0, 4.6)], 2.66, POLY, radius=0.4)
    for s in (1, -1):
        g.box(-3.4, 1.8, 0.05, 4.95, 5.15, G_LIME, y=s * 1.34)
    g.profile([(2.6, 5.6, 0.2), (2.6, 6.3, 0.2), (3.6, 6.9, 0.6), (12.8, 6.9, 0.4), (12.8, 5.0, 0.3), (11.0, 5.6, 0.3)], 1.4, GUNMETAL)
    g.profile([(2.6, 0.6, 0.2), (11.0, 0.4, 0.3), (12.8, 1.0, 0.3), (12.8, -0.6, 0.3), (3.2, -0.9, 0.5), (2.6, -0.2, 0.2)], 1.6, GUNMETAL)
    g.cyl(10.9, 13.0, 2.1, GUNMETAL, z=z0, seg=24)  # trunnion
    g.cyl(2.9, 3.5, 1.3, STEEL, z=z0, seg=20)  # spring hub at the back of the drum
    # The drum: fluted, six chambers, a grenade nose (olive, lime band) in each.
    g.cyl(3.5, 10.2, 3.0, GUNMETAL, z=z0, seg=36)
    for k in range(6):
        a = 2 * math.pi * k / 6
        b = a + math.pi / 6
        zc = z0 + math.sin(b) * 2.95
        g.cyl(4.2, 9.5, 0.55, BORE, y=math.cos(b) * 2.95, z=zc, seg=10)  # flutes
        cy, cz = math.cos(a) * 1.75, z0 + math.sin(a) * 1.75
        g.cyl(10.15, 10.25, 0.9, BORE, y=cy, z=cz, seg=16)
        g.cyl(10.2, 10.45, 0.82, G_LIME, y=cy, z=cz, seg=16)
        g.cyl(10.45, 10.95, 0.82, OLIVE, y=cy, z=cz, r1=0.4, seg=16)
    g.cyl(10.2, 10.9, 0.5, STEEL, z=z0, seg=12)  # axle
    # Barrel, perforated heat shield, muzzle ring.
    g.cyl(13.0, 24.0, 1.45, GUNMETAL, z=z0, seg=24)
    g.cyl(13.6, 20.6, 1.8, POLY, z=z0, seg=12)
    for k in range(5):
        for s in (1, -1):
            g.cyl(14.4 + k * 1.3, 14.4 + k * 1.3 + 0.08, 0.35, BORE, y=s * 1.8, z=z0, seg=10, rot=(0, 0, math.pi / 2))
        g.box(14.1 + k * 1.3, 14.7 + k * 1.3, 0.6, z0 + 1.65, z0 + 1.85, BORE)
    g.cyl(22.6, 24.4, 1.7, GUNMETAL, z=z0, seg=12)
    g.muzzle(24.4, z0, 1.2)
    # Flip-up sight on top (a lime post), and a rear aperture.
    g.profile([(6.0, 6.8), (7.4, 6.8), (7.0, 8.6), (6.4, 8.6)], 0.4, GUNMETAL, radius=0.15)
    g.box(6.5, 6.9, 0.2, 8.3, 8.7, G_LIME)
    g.profile([(-3.6, 5.5), (-2.0, 5.5), (-2.2, 6.6), (-3.4, 6.6)], 1.0, GUNMETAL, radius=0.2)
    # Rail and vertical grip under the heat shield.
    g.box(13.4, 19.6, 1.0, 0.8, 1.25, GUNMETAL)
    g.profile([(14.4, 1.0), (16.4, 1.0), (16.1, -2.6), (14.7, -2.6)], 1.25, POLY, radius=0.5)
    for k in range(3):
        g.box(14.6, 16.2, 1.32, -0.4 - k * 0.7, -0.2 - k * 0.7, RUBBER)
    # One solid stock: a thin wrist curving down into its own pistol grip, the comb rising to a tall butt
    # above the bore, a rubber pad; trigger guard and trigger under the receiver.
    # The whole stock is its own part, left out of your own view (it would be at your shoulder, behind the eye);
    # a slightly smaller wrist and grip inside it stay.
    g.profile([(-4.6, 4.8, 0.3), (-7.4, 4.1, 0.8), (-8.4, 3.9, 0.8), (-8.4, -0.3, 0.5), (-7.3, -0.6, 0.5), (-6.15, -2.4, 0.6),
               (-5.0, -3.6, 0.5), (-3.9, -3.25, 0.4), (-4.2, -1.6, 0.6), (-3.6, 0.35, 0.3), (-4.6, 0.7, 0.2)], 2.0, POLY)
    g.to_stock(g.profile([(-4.6, 5.0, 0.3), (-7.5, 4.3, 1.2), (-10.5, 4.4, 1.5), (-15.0, 6.3, 1.5), (-19.0, 7.3, 0.6), (-19.2, -3.0, 0.6),
               (-14.0, -1.9, 1.5), (-9.5, -0.7, 1.2), (-7.4, -0.8, 0.9), (-6.3, -2.5, 0.9), (-5.0, -3.8, 0.6), (-3.7, -3.4, 0.5),
               (-4.0, -1.6, 0.8), (-3.4, 0.4, 0.4), (-4.6, 0.6, 0.2)], 2.2, POLY))
    g.to_stock(g.profile([(-19.0, 7.35, 0.3), (-20.1, 7.2, 0.5), (-20.3, -2.9, 0.5), (-19.2, -3.05, 0.3)], 2.3, RUBBER))
    g.profile([(-3.4, 0.6, 0), (-3.4, -0.95, 0.3), (-0.2, -0.95, 0.3), (-0.2, 0.6, 0), (-0.45, 0.6, 0), (-0.45, -0.7, 0.15),
               (-3.15, -0.7, 0.15), (-3.15, 0.6, 0)], 0.5, GUNMETAL)
    g.profile([(-2.0, 0.6), (-1.65, 0.6), (-1.75, -0.1), (-1.55, -0.45), (-1.8, -0.5), (-2.05, 0.0)], 0.25, STEEL, radius=0.1)
    g.mark("grip", -5.0, 0, -1.6)
    g.mark("support", 15.4, 0, -1.0)
    g.finish(0.1)


def rocketlauncher():
    """A shoulder-fired tube with a fat warhead sticking out of the front: vented heat guard, boxy sight on the
    left, raked front grip; the rear (blast cone, shoulder rest) is a part your own view leaves out."""
    g = Gun("rocketlauncher")
    zb = 4.2
    # Front tube, muzzle collar, bands.
    g.cyl(-5.0, 18.0, 1.7, GUNMETAL, z=zb, seg=28)
    g.cyl(16.6, 18.8, 2.1, GUNMETAL, z=zb, seg=28)
    g.cyl(18.7, 18.85, 1.75, BORE, z=zb, seg=24)
    g.ring(15.2, 1.75, 0.14, STEEL, z=zb)
    # Heat guard: an eight-sided shell with vents on top and both sides, a lit line each side.
    g.cyl(-3.4, 12.6, 2.2, POLY, z=zb, seg=8, rot=(math.pi / 8, 0, 0))
    for x in (-3.6, 12.0):
        g.cyl(x, x + 0.9, 2.3, GUNMETAL, z=zb, seg=8, rot=(math.pi / 8, 0, 0))
    for k in range(5):
        x = 5.0 + k * 1.35
        g.box(x, x + 0.8, 1.0, zb + 1.95, zb + 2.08, BORE)
        for s in (1, -1):
            g.box(x, x + 0.8, 0.12, zb - 0.45, zb + 0.45, BORE, y=s * 2.02)
    for s in (1, -1):
        g.box(-2.0, 3.6, 0.08, zb - 0.1, zb + 0.1, G_ORANGE, y=s * 2.06)
    # The loaded rocket: neck, shoulder, crimson body with an orange band, ogive nose, steel fuse.
    g.cyl(18.8, 20.4, 0.95, STEEL, z=zb, seg=20)
    nose = [(24.4 + 5.2 * t / 8, 2.25 - 1.8 * (t / 8) ** 1.8) for t in range(1, 9)]
    g.lathe([(20.4, 1.0), (21.0, 1.55), (21.6, 2.0), (22.2, 2.25), (24.4, 2.25)] + nose, CRIMSON, z=zb)
    g.ring(23.2, 2.25, 0.1, G_ORANGE, z=zb, seg=32)
    g.cyl(29.6, 30.5, 0.4, STEEL, z=zb, r1=0.25, seg=14)
    # Firing unit under the tube, pistol grip, raked front grip.
    g.profile([(-3.2, 1.4, 0.3), (9.6, 1.4, 0.4), (10.4, 2.5, 0.3), (-3.8, 2.7, 0.3)], 1.9, GUNMETAL)
    g.rifle_grip(0)
    g.profile([(7.0, 1.6), (9.2, 1.6), (10.0, -2.9), (8.2, -3.0)], 1.3, POLY, radius=0.5)
    # Sight on the left: bracket, hooded body, dark front lens, lit eyepiece.
    g.box(3.0, 5.6, 1.4, zb + 0.9, zb + 1.7, GUNMETAL, y=2.4)
    g.profile([(1.2, 5.2, 0.3), (7.6, 5.2, 0.3), (8.6, 5.6, 0.2), (8.6, 7.8, 0.3), (2.0, 7.8, 0.6), (1.2, 7.0, 0.4)], 1.7, GUNMETAL, y=3.0)
    g.box(8.5, 8.68, 1.2, 5.9, 7.4, BORE, y=3.0)
    g.box(1.1, 1.24, 0.9, 5.7, 6.6, G_ORANGE, y=3.0)
    # Breech collar: where the tube ends in your own view.
    g.cyl(-5.8, -4.2, 2.05, GUNMETAL, z=zb, seg=28)
    g.cyl(-5.86, -5.7, 1.5, BORE, z=zb, seg=24)
    # The rear: tube, hazard band, flared blast cone, curved shoulder rest.
    for part in (
        g.cyl(-15.0, -5.6, 1.7, GUNMETAL, z=zb, seg=28),
        g.cyl(-14.2, -12.8, 1.78, HAZARD, z=zb, seg=28),
        g.cyl(-15.6, -14.6, 1.95, GUNMETAL, z=zb, seg=28),
        g.cyl(-18.6, -15.6, 2.7, GUNMETAL, z=zb, r1=1.75, seg=28),
        g.cyl(-18.66, -18.5, 2.35, BORE, z=zb, seg=28),
        g.profile([(-12.4, 2.9, 0.3), (-12.8, 0.6, 0.7), (-11.4, 0.5, 0.6), (-9.4, 1.6, 1.4), (-7.2, 1.4, 0.6), (-6.6, 2.9, 0.3)], 2.0, RUBBER),
    ):
        g.to_stock(part)
    g.mark("support", 8.6, 0, -0.8)
    g.mark("muzzle", 30.5, 0, zb)
    g.finish(0.1)


def laser():
    """A beam weapon built round its lit laser tube, open to view in a cage of steel rods: a stack of cooling
    fins, a three-pronged emitter, a power cell where a magazine would be, cables along the side. The skeleton
    stock is a part your own view leaves out."""
    g = Gun("laser")
    zb = 4.3
    # Receiver: a wedge rising to the cage, polymer side panels, a lit charge gauge each side.
    g.profile([(-5.4, 1.2, 0.5), (-4.2, 0.6, 0.4), (5.0, 0.6, 0.3), (5.0, 4.5, 0.3), (-3.0, 4.2, 0.8), (-5.4, 3.5, 0.6)], 2.8, GUNMETAL)
    g.profile([(-4.0, 1.6), (3.6, 1.6), (3.6, 3.0), (2.4, 3.9), (-3.2, 3.5)], 2.94, POLY, radius=0.35)
    for s in (1, -1):
        for k in range(5):
            g.box(-2.6 + k * 0.85, -2.0 + k * 0.85, 0.08, 2.1, 2.7, G_RED, y=s * 1.47)
    # End cap: where the gun ends in your own view.
    g.cyl(-6.0, -5.0, 1.35, GUNMETAL, z=2.8, seg=24)
    g.cyl(-6.2, -5.9, 1.0, STEEL, z=2.8, seg=6)
    g.ring(-6.0, 1.14, 0.07, G_RED, z=2.8)
    # The tube's rear end lies in an open channel along the top, between two cheeks.
    g.cyl(-2.2, 5.0, 0.72, G_RED, z=zb, seg=20)
    g.lathe([(-3.6, 0.5), (-3.2, 0.95), (-2.0, 0.95)], STEEL, z=zb)
    for s in (1, -1):
        g.profile([(-3.4, 3.6, 0.2), (5.0, 3.6, 0.2), (5.0, 5.6, 0.3), (3.6, 5.6, 0.4), (2.4, 5.0, 0.5), (-2.2, 4.9, 0.6)], 0.4, GUNMETAL, y=s * 1.15)
    for x in (-0.2, 2.4):
        g.cyl(x, x + 0.4, 0.95, GUNMETAL, z=zb, seg=20)
    # The laser tube, lit, between clamps held by four rods.
    g.cyl(4.8, 15.2, 0.72, G_RED, z=zb, seg=20)
    for x in (5.0, 8.3, 11.6, 14.6):
        g.cyl(x, x + 0.6, 1.2, GUNMETAL, z=zb, seg=20)
        for k in range(4):
            g.spoke([(x, 0.9), (x + 0.6, 0.9), (x + 0.6, 2.1), (x, 2.1)], 0.8, GUNMETAL, math.pi / 4 + k * math.pi / 2, zb)
    for k in range(4):
        a = math.pi / 4 + k * math.pi / 2
        g.cyl(4.6, 15.6, 0.26, STEEL, y=math.cos(a) * 1.75, z=zb + math.sin(a) * 1.75, seg=10)
    # Cooling fins round a dark core, shrinking towards the front.
    g.cyl(15.2, 20.6, 1.1, GUNMETAL, z=zb, seg=24)
    for k in range(7):
        g.cyl(15.4 + k * 0.7, 15.75 + k * 0.7, 2.25 - k * 0.09, GUNMETAL, z=zb, seg=28)
    # Emitter: a turned housing, the lens set back in it, three prongs closing in on the beam.
    g.lathe([(20.2, 1.1), (20.6, 1.7), (22.4, 1.7), (22.9, 1.45)], GUNMETAL, z=zb)
    g.ring(21.5, 1.7, 0.1, G_RED, z=zb)
    g.cyl(22.8, 22.98, 1.05, BORE, z=zb, seg=24)
    g.cyl(22.9, 23.1, 0.6, G_RED, z=zb, seg=20)
    for k in range(3):
        a = math.pi / 2 + k * 2 * math.pi / 3
        g.spoke([(20.8, 1.5), (20.8, 2.2), (23.4, 2.3), (26.6, 1.15), (26.6, 0.8), (23.4, 1.45)], 0.7, GUNMETAL, a, zb, radius=0.2)
    g.mark("muzzle", 26.6, 0, zb)
    # Handguard under the cage, and the power cell ahead of the trigger with a lit window.
    g.profile([(4.6, 0.6, 0.2), (14.8, 1.5, 0.5), (15.0, 2.6, 0.2), (4.6, 2.6, 0.2)], 2.0, POLY)
    for k in range(4):
        g.box(9.6 + k * 1.1, 10.1 + k * 1.1, 2.06, 1.6, 2.1, RUBBER)
    g.profile([(5.0, 1.2), (8.2, 1.2), (8.9, -3.6), (5.9, -3.9)], 1.7, GUNMETAL, radius=0.35)
    g.profile([(5.75, -3.4), (9.05, -3.1), (9.15, -3.9), (5.85, -4.2)], 1.9, RUBBER, radius=0.2)
    for s in (1, -1):
        g.profile([(6.3, 0.0), (7.3, 0.0), (7.7, -2.8), (6.7, -2.9)], 0.06, G_RED, y=s * 0.86)
    # Cables from the receiver to the emitter, along the left.
    g.hose([(2.6, 1.2, 3.6), (4.4, 2.0, 4.0), (8.5, 2.35, 3.8), (12.5, 2.4, 3.5), (15.2, 2.55, 3.8), (19.0, 2.35, 4.2), (21.0, 1.5, 4.5)], 0.24, RUBBER)
    g.hose([(2.6, 1.2, 3.0), (4.6, 2.0, 3.2), (8.5, 2.2, 3.1), (12.5, 2.2, 2.8), (15.0, 1.6, 2.7)], 0.2, CRIMSON)
    g.box(14.6, 15.2, 0.35, 6.2, 7.0, GUNMETAL)  # front sight post
    g.rifle_grip(0)
    # Skeleton stock.
    for part in (
        g.profile([(-5.2, 3.6), (-15.4, 4.9), (-15.4, 3.9), (-5.2, 2.5)], 1.2, GUNMETAL, radius=0.2),
        g.profile([(-5.2, 2.0), (-15.4, -1.4), (-15.4, -2.5), (-5.2, 1.0)], 1.2, GUNMETAL, radius=0.2),
        g.profile([(-10.2, 4.0), (-11.4, 4.1), (-11.4, -0.4), (-10.2, 0.0)], 0.9, GUNMETAL, radius=0.1),
        g.profile([(-14.6, 5.2), (-16.2, 5.2), (-16.5, -2.9), (-14.9, -2.9)], 1.8, RUBBER, radius=0.4),
    ):
        g.to_stock(part)
    g.mark("support", 12.0, 0, 1.1)
    g.finish(0.08)


def railgun():
    """A long sniper's weapon: two heavy copper-lined rails, one above the other, with the charge lit between them, held
    by yokes that shrink towards the muzzle; capacitors standing in rows on both sides of the receiver, copper
    leads to the rails, ceramic insulator, big scope, folded bipod. The stock is left out of your own view."""
    g = Gun("railgun")
    zb = 3.5
    # Receiver: a long slab with a sloped back, polymer flanks under the capacitors.
    g.profile([(-6.6, 1.3, 0.5), (-5.4, 0.6, 0.4), (8.0, 0.6, 0.4), (8.0, 4.9, 0.3), (-4.8, 4.9, 0.6), (-6.6, 3.8, 0.5)], 2.6, NAVY)
    g.box(-5.2, 5.6, 4.2, 1.0, 1.9, GUNMETAL)  # the shelf they stand on
    # Capacitors: upright cans, steel shoulders, lit tops, strapped along each side.
    up = (0, math.pi / 2, 0)
    for s in (1, -1):
        for k in range(5):
            x = -4.2 + k * 2.15
            g.cyl(x - 1.5, x + 1.5, 0.92, GUNMETAL, y=s * 2.0, z=3.3, seg=20, rot=up)
            g.cyl(x - 0.15, x + 0.15, 0.7, STEEL, y=s * 2.0, z=4.9, seg=20, rot=up)
            g.cyl(x - 0.1, x + 0.1, 0.45, G_ARC, y=s * 2.0, z=5.05, seg=16, rot=up)
        g.box(-5.3, 5.5, 0.3, 2.9, 3.5, NAVY, y=s * 2.85)
    # Ceramic insulator between the receiver and the rails.
    rib = []
    for k in range(4):
        rib += [(7.8 + k * 0.6, 1.75), (8.05 + k * 0.6, 2.1), (8.25 + k * 0.6, 2.1), (8.4 + k * 0.6, 1.75)]
    g.lathe(rib, CERAMIC, z=zb)
    # The rails, one above the other, copper on their inner faces, noses cut back; the charge lit between them.
    for s in (1, -1):
        edge = lambda pts: [(x, zb + s * r) for x, r in pts]
        g.profile(edge([(9.6, 0.75), (36.2, 0.75), (37.0, 0.95), (35.0, 1.95), (9.6, 2.1)]), 1.7, GUNMETAL, radius=0.12)
        g.profile(edge([(10.0, 0.55), (36.0, 0.55), (36.0, 0.85), (10.0, 0.85)]), 1.3, BRONZE, radius=0.05)
        g.hose([(4.4, s * 2.0, 5.0), (5.8, s * 1.9, 5.7), (8.4, s * 1.5, 5.8), (11.2, s * 0.6, 5.3)], 0.3, BRONZE)
    g.box(10.0, 34.6, 0.5, zb - 0.2, zb + 0.2, G_ARC)
    # Yokes round the rails, smaller towards the front: slanted cheeks, straps above and below.
    for k in range(5):
        x, h = 13.0 + k * 4.9, 2.6 - k * 0.1
        for s in (1, -1):
            g.profile([(x - 1.0, zb - h), (x + 0.5, zb - h), (x + 1.0, zb), (x + 0.5, zb + h), (x - 1.0, zb + h), (x - 0.2, zb)], 0.4, NAVY, y=s * 1.05, radius=0.1)
        for z0, z1 in ((zb + h - 0.6, zb + h), (zb - h, zb - h + 0.6)):
            g.box(x - 0.95, x + 0.45, 2.3, z0, z1, NAVY)
    g.mark("muzzle", 37.0, 0, zb)
    # Handguard, slug magazine, folded bipod.
    g.profile([(7.6, 0.6, 0.3), (17.6, 0.6, 0.6), (18.6, 1.7, 0.3), (7.6, 1.7, 0.2)], 2.2, POLY)
    for k in range(5):
        g.box(10.6 + k * 1.2, 11.2 + k * 1.2, 2.28, 0.8, 1.3, RUBBER)
    g.profile([(4.6, 1.0), (7.2, 1.0), (7.5, -2.0), (4.9, -2.2)], 1.5, GUNMETAL, radius=0.3)
    g.box(4.75, 7.75, 1.7, -2.6, -1.9, RUBBER)
    g.box(18.6, 20.2, 1.6, 0.7, 1.6, GUNMETAL)
    for s in (1, -1):
        g.cyl(19.4, 29.6, 0.26, GUNMETAL, y=s * 0.75, z=0.75, seg=10)
        g.cyl(29.4, 30.6, 0.4, RUBBER, y=s * 0.75, z=0.75, seg=12)
    # Scope: turned body, dark eyepiece, lit front lens, turrets, two mounts.
    zs = 7.1
    g.lathe([(-3.2, 0.95), (-2.6, 1.05), (-1.4, 1.05), (-0.6, 0.72), (5.6, 0.72), (7.0, 1.2), (9.6, 1.25), (9.8, 1.15)], GUNMETAL, z=zs)
    g.cyl(-3.3, -3.12, 0.78, BORE, z=zs, seg=24)
    g.cyl(9.7, 9.86, 1.0, G_ARC, z=zs, seg=24)
    g.cyl(2.0, 3.0, 0.5, STEEL, z=zs + 0.9, seg=14, rot=up)
    g.cyl(2.0, 3.0, 0.5, STEEL, y=-0.9, z=zs, seg=14, rot=(0, 0, math.pi / 2))
    for x in (0.2, 4.2):
        g.box(x, x + 0.8, 1.0, 4.8, 6.6, GUNMETAL)
        g.cyl(x, x + 0.8, 0.9, GUNMETAL, z=zs, seg=20)
    # Back plate: where the gun ends in your own view.
    g.box(-7.0, -6.2, 2.1, 1.5, 3.7, GUNMETAL)
    for k in range(3):
        g.box(-7.06, -6.9, 1.4, 1.85 + k * 0.6, 2.1 + k * 0.6, G_ARC if k == 1 else BORE)
    g.rifle_grip(0)
    # Stock: a deep solid butt with a raised cheek rest and a cut-out behind the grip.
    for part in (
        g.profile([(-6.4, 3.8, 0.2), (-18.6, 4.4, 0.4), (-18.6, 2.6, 0.3), (-6.4, 1.6, 0.2)], 1.7, NAVY),
        g.profile([(-11.6, 2.9, 0.3), (-18.6, 2.9, 0.3), (-18.6, -2.0, 0.5), (-15.2, -1.6, 0.8), (-13.4, 0.8, 1.0)], 1.7, NAVY),
        g.profile([(-9.0, 4.0), (-16.6, 4.3), (-16.2, 5.5), (-9.8, 5.2)], 1.3, POLY, radius=0.4),
        g.profile([(-18.4, 4.7), (-19.8, 4.7), (-20.0, -2.3), (-18.6, -2.3)], 1.9, RUBBER, radius=0.35),
    ):
        g.to_stock(part)
    g.mark("support", 13.0, 0, 0.5)
    g.finish(0.08)


def ricochet():
    """A disc thrower: a saw disc loaded flat between two clawed arms, the spare discs stacked in an open cage under
    the receiver, a drive spindle under the loaded one. The stock is left out of your own view."""
    g = Gun("ricochet")
    zb = 3.5
    # Receiver: a low wedge, polymer flanks with a lit slash each side.
    g.profile([(-6.2, 1.2, 0.5), (-5.0, 0.6, 0.4), (8.4, 0.6, 0.3), (9.6, 1.8, 0.4), (7.6, 4.1, 0.5), (-3.6, 4.3, 0.8), (-6.2, 3.4, 0.6)], 3.0, TEAL)
    g.profile([(-4.2, 1.3), (6.8, 1.3), (6.0, 3.6), (-3.0, 3.6)], 3.14, POLY, radius=0.35)
    for s in (1, -1):
        for k in range(3):
            g.profile([(3.4 + k * 0.9, 1.8), (3.8 + k * 0.9, 1.8), (4.4 + k * 0.9, 3.1), (4.0 + k * 0.9, 3.1)], 0.06, G_TEAL, y=s * 1.58, radius=0.03)
    # The arms: plates spreading from the receiver round the disc and ending in claws, a steel guide inside each.
    for s in (1, -1):
        arm = lambda pts: [(q[0], s * q[1]) + tuple(q[2:]) for q in pts]
        g.plate(arm([(5.6, 1.0), (7.6, 2.2, 0.5), (10.4, 4.3, 0.8), (18.6, 4.5, 0.8), (23.2, 2.7, 0.1), (19.2, 3.5, 0.6), (12.2, 3.35, 0.8), (9.0, 1.0)]), 0.9, GUNMETAL, zb)
        g.plate(arm([(11.6, 3.5), (18.4, 3.6), (18.4, 3.3), (12.0, 3.2)]), 0.5, STEEL, zb, radius=0.05)
        g.plate(arm([(10.8, 4.0), (18.4, 4.2), (20.4, 3.4), (20.4, 3.65), (18.5, 4.4), (10.7, 4.2)]), 0.14, G_TEAL, zb + 0.44, radius=0.05)
        for x in (11.6, 17.4):
            g.disc(x, s * 4.1, zb, 0.28, 1.15, STEEL, seg=6)  # bolts
    # Drive: a tongue under the disc to its spindle, and the two wheels that fling it.
    g.profile([(7.0, 0.8, 0.3), (15.6, 1.6, 0.5), (16.6, 2.4, 0.2), (7.0, 2.6, 0.2)], 1.8, GUNMETAL)
    g.disc(14.8, 0, 3.1, 1.0, 1.6, STEEL)
    for s in (1, -1):
        g.disc(9.9, s * 1.9, zb + 0.5, 0.95, 1.3, RUBBER, seg=24)
        g.disc(9.9, s * 1.9, zb + 0.5, 0.4, 1.6, STEEL, seg=6)
    g.blade(14.8, zb + 0.75, 3.85, 0.3, teeth=16)
    g.mark("muzzle", 20.0, 0, zb)
    # The spare discs: a stack hung under the receiver, open between two plates.
    xm = 7.0
    g.disc(xm, 0, 0.5, 2.5, 0.5, GUNMETAL)
    for k in range(4):
        g.blade(xm, -0.1 - k * 0.55, 2.4, 0.2, turn=k * 0.16)
    g.disc(xm, 0, -2.4, 2.5, 0.45, GUNMETAL)
    g.disc(xm, 0, -2.65, 1.2, 0.2, STEEL, seg=6)
    for k in range(4):
        a = math.pi / 4 + k * math.pi / 2
        g.cyl(xm - 1.45, xm + 1.45, 0.28, GUNMETAL, y=math.sin(a) * 2.45, z=-0.95, seg=10, rot=(0, math.pi / 2, 0)).location.x = xm + math.cos(a) * 2.45
    # Slots along the receiver's top.
    for k in range(4):
        g.box(-1.8 + k * 1.5, -1.0 + k * 1.5, 1.5, 4.05, 4.32, BORE)
    # Front grip, under the disc.
    g.profile([(12.0, 1.6), (14.4, 1.7), (14.9, -3.0), (12.9, -3.2)], 1.3, POLY, radius=0.5)
    for k in range(3):
        g.box(12.8 + k * 0.1, 14.5 + k * 0.1, 1.36, -0.6 - k * 0.8, -0.35 - k * 0.8, RUBBER)
    g.mark("support", 13.6, 0, -0.8)
    g.rifle_grip(0)
    # Back plate: where the gun ends in your own view.
    g.box(-6.7, -5.8, 2.2, 1.4, 3.3, GUNMETAL)
    g.box(-6.78, -6.6, 1.5, 2.2, 2.5, G_TEAL)
    for part in (
        g.profile([(-6.0, 3.4), (-13.6, 4.4), (-13.6, 3.2), (-6.0, 2.2)], 1.3, GUNMETAL, radius=0.2),
        g.profile([(-6.0, 2.4), (-9.0, 2.6), (-13.6, -0.4), (-13.6, -1.7), (-6.0, 1.4)], 1.3, GUNMETAL, radius=0.2),
        g.profile([(-13.2, 4.7), (-14.6, 4.7), (-14.8, -2.1), (-13.4, -2.1)], 1.8, RUBBER, radius=0.35),
    ):
        g.to_stock(part)
    g.finish(0.06)


# The other pickups (not guns): what they are should be plain from the outline alone.
# Built round the origin; the game centres them.
MEDWHITE = mat("medwhite", (0.55, 0.57, 0.58), 0.0, 0.42)
VEST = mat("vest", (0.062, 0.07, 0.045), 0.0, 0.8)
WEBBING = mat("webbing", (0.03, 0.034, 0.023), 0.0, 0.9)
CAN = mat("can", (0.075, 0.095, 0.04), 0.3, 0.5)
COPPER = mat("copper", (0.5, 0.17, 0.07), 1.0, 0.32)
G_GREEN = mat("glow_green", (0, 0, 0), emit=(0.004, 0.4, 0.06))
G_ROUND = mat("glow_round", (0, 0, 0), emit=(0.85, 0.3, 0.015))


def facing(g, points, thick, m, x, radius=0.2):
    """A part drawn from the front as (y, z) and `thick` deep, centred at x."""
    o = g.profile(points, thick, m, radius=radius, rot=(0, 0, math.pi / 2))
    o.location = (x, 0, 0)
    return o


def shell(g, at, depth, half, thick, m, nu=20, nv=10):
    """A curved panel round an upright oval body: at(u, v), u and v 0..1, gives (angle from the front, z)."""
    v, f = [], []
    for inner in (0, 1):
        for j in range(nv + 1):
            for i in range(nu + 1):
                a, z = at(i / nu, j / nv)
                v.append((math.cos(a) * (depth - thick * inner), math.sin(a) * (half - thick * inner), z))
    n = (nu + 1) * (nv + 1)
    k = lambda i, j, s=0: s * n + j * (nu + 1) + i
    for j in range(nv):
        for i in range(nu):
            f.append((k(i, j), k(i + 1, j), k(i + 1, j + 1), k(i, j + 1)))
            f.append((k(i, j, 1), k(i, j + 1, 1), k(i + 1, j + 1, 1), k(i + 1, j, 1)))
    for i in range(nu):
        f.append((k(i, 0), k(i, 0, 1), k(i + 1, 0, 1), k(i + 1, 0)))
        f.append((k(i, nv), k(i + 1, nv), k(i + 1, nv, 1), k(i, nv, 1)))
    for j in range(nv):
        f.append((k(0, j), k(0, j + 1), k(0, j + 1, 1), k(0, j, 1)))
        f.append((k(nu, j), k(nu, j, 1), k(nu, j + 1, 1), k(nu, j + 1)))
    me = bpy.data.meshes.new("s")
    me.from_pydata(v, [], f)
    return g._add(me, m, (0, 0, 0), (0, 0, 0), (1, 1, 1), False)


def health():
    """A trauma case: pale hard shell, dark bumpers, carry handle, a lit green cross on both faces."""
    g = Gun("health")
    g.profile([(-10, -7, 1.6), (10, -7, 1.6), (10, 6, 1.6), (-10, 6, 1.6)], 7.0, MEDWHITE, radius=1.6)
    # The seam where it opens, and dark bumpers on the corners.
    g.profile([(-10.2, -7.2, 1.7), (10.2, -7.2, 1.7), (10.2, 6.2, 1.7), (-10.2, 6.2, 1.7)], 0.7, GUNMETAL)
    for sx in (-1, 1):
        for z0, z1 in ((-7.4, -4.0), (3.0, 6.4)):
            g.box(min(sx * 7.6, sx * 10.4), max(sx * 7.6, sx * 10.4), 7.5, z0, z1, POLY)
    # Handle and latches on top.
    g.profile([(-4.4, 5.8, 0), (-4.0, 9.4, 0.9), (4.0, 9.4, 0.9), (4.4, 5.8, 0), (3.2, 5.8, 0), (2.9, 8.2, 0.5), (-2.9, 8.2, 0.5), (-3.2, 5.8, 0)], 1.7, POLY)
    for x in (-6.2, 6.2):
        g.box(x - 0.9, x + 0.9, 2.6, 5.2, 6.6, STEEL)
    for y in (-1, 1):
        # A dark round plate with the cross standing on it.
        g.disc(0, y * 3.55, -0.5, 5.3, 0.3, GUNMETAL, axis="Y", seg=40)
        g.box(-1.35, 1.35, 0.5, -4.5, 3.5, G_GREEN, y=y * 3.8)
        g.box(-4.0, 4.0, 0.5, -1.85, 0.85, G_GREEN, y=y * 3.8)
    g.finish(0.16)


def armor():
    """The vest you put on: front and back panels, shoulder straps, plates, pouches, a lit shield."""
    g = Gun("armor")
    H = 15.0
    def panel(back):
        def at(u, v):
            s = u * 2 - 1
            # Wide round the ribs, cut in at the armholes, with a scooped neck.
            wide = 1.02 if v < 0.55 else 1.02 - 0.42 * math.sin(min(1, (v - 0.55) / 0.3) * math.pi / 2)
            neck = (2.2 if back else 4.2) * max(0.0, 1 - (s / 0.62) ** 2)
            return (s * wide + (math.pi if back else 0), (H - neck) * v)
        return at
    shell(g, panel(False), 6.4, 10.4, 1.1, VEST, nu=28, nv=16)
    shell(g, panel(True), 6.4, 10.4, 1.1, VEST, nu=28, nv=16)
    for side in (1, -1):
        mid = side * math.pi / 2
        shell(g, lambda u, v: (mid + (u - 0.5) * 1.5, 1.6 + v * 5.6), 6.7, 10.7, 0.7, WEBBING, nu=14, nv=2)
        shell(g, lambda u, v: (mid + (u - 0.5) * 0.5, 3.3 + v * 2.2), 7.0, 11.0, 0.5, GUNMETAL, nu=8, nv=1)  # buckle
        # Straps over the shoulders.
        g.profile([(-6.2, H - 2.4, 0), (-5.3, H + 1.6, 1.5), (-2.6, H + 3.1, 1.5), (2.6, H + 3.1, 1.5), (5.3, H + 1.6, 1.5), (6.2, H - 2.4, 0),
                   (4.9, H - 2.4, 0), (4.1, H + 0.8, 1.2), (2.1, H + 1.9, 1.2), (-2.1, H + 1.9, 1.2), (-4.1, H + 0.8, 1.2), (-4.9, H - 2.4, 0)],
                  2.7, VEST, y=side * 4.7)
        g.box(4.6, 6.4, 3.1, H - 1.9, H - 0.7, GUNMETAL, y=side * 4.6)
    for turn in (0, math.pi):
        # Hard plates, standing proud, and rows of webbing under them.
        shell(g, lambda u, v: (turn + (u - 0.5) * (1.25 - 0.35 * max(0, v - 0.7) / 0.3), 4.9 + v * 6.6), 7.4, 11.2, 1.3, GUNMETAL, nu=16, nv=8)
        shell(g, lambda u, v: (turn + (u - 0.5) * 1.8, 0.5 + v * 0.8), 6.75, 10.75, 0.6, WEBBING, nu=20, nv=1)
    for y in (-4.5, 0, 4.5):  # magazine pouches
        x = 6.4 * math.sqrt(1 - (y / 10.4) ** 2)
        g.box(x - 0.6, x + 1.8, 3.7, 0.4, 4.5, VEST, y=y, rot=(0, 0, y * 0.05))
        g.box(x - 0.4, x + 2.1, 3.9, 3.4, 4.8, WEBBING, y=y, rot=(0, 0, y * 0.05))
    shield = lambda k: [(-2.3 * k, 8.4 + 2.5 * k, 0.2), (0, 8.4 + 3.0 * k, 0.5), (2.3 * k, 8.4 + 2.5 * k, 0.2), (2.2 * k, 8.4 - 0.4 * k, 0.8), (0, 8.4 - 3.1 * k, 0.2), (-2.2 * k, 8.4 - 0.4 * k, 0.8)]
    for side in (1, -1):
        facing(g, shield(1.0), 0.5, G_ARC, side * 7.45)
        facing(g, shield(0.68), 0.5, GUNMETAL, side * 7.6)
        facing(g, shield(0.36), 0.5, G_ARC, side * 7.75)
    g.finish(0.1)
    g.root.location.z = -8.5  # drawn from its hem up; centred like the others


def round_(g, x, y, z):
    """One belted round lying along X: brass case, copper bullet."""
    g.lathe([(x - 2.9, 0.42), (x - 2.6, 0.5), (x + 0.6, 0.5), (x + 1.1, 0.34), (x + 1.5, 0.34)], BRASS, y=y, z=z, seg=12)
    g.lathe([(x + 1.45, 0.32), (x + 2.2, 0.27), (x + 2.7, 0.14), (x + 2.9, 0.02)], COPPER, y=y, z=z, seg=12)


def ammo():
    """A steel ammo can with its lid off: full of rounds, a belt hanging over the side, lit rounds on both faces."""
    g = Gun("ammo")
    L, W, T = 9.5, 4.6, 5.2  # half length, half width, top
    for y in (-W, W):
        g.box(-L, L, 0.5, -6.5, T, CAN, y=y)
        g.box(-L + 1.2, L - 1.2, 0.5, -5.2, -4.5, CAN, y=y * 1.04)  # pressed ribs
        g.box(-L + 1.2, L - 1.2, 0.5, 2.9, 3.5, CAN, y=y * 1.04)
        g.box(-L - 0.2, L + 0.2, 0.9, T - 0.7, T + 0.1, GUNMETAL, y=y)  # rolled rim
    for x in (-L, L):
        g.box(x - 0.25, x + 0.25, 2 * W, -6.5, T, CAN)
        g.box(x - 0.45, x + 0.45, 2 * W + 0.9, T - 0.7, T + 0.1, GUNMETAL)
    g.box(-L, L, 2 * W, -6.9, -6.3, CAN)
    g.box(-L + 0.2, L - 0.2, 2 * W - 0.4, 3.6, 4.0, BORE)  # dark under the top layer of rounds
    # A handle folded against one end, a latch on the other.
    g.profile([(-2.9, 1.8), (2.9, 1.8), (2.9, -2.4), (2.2, -2.4), (2.2, 1.1), (-2.2, 1.1), (-2.2, -2.4), (-2.9, -2.4)], 0.6, STEEL, rot=(0, 0, math.pi / 2)).location = (L + 0.6, 0, 0)
    g.box(-L - 0.8, -L, 2.6, 0.6, 4.6, STEEL)
    # The rounds: two rows filling the top, and a belt from one of them down the outside.
    for cx in (-4.6, 4.4):
        for i in range(7):
            round_(g, cx, -3.6 + i * 1.2, 5.0 + 0.45 * math.sin(i * 1.9 + cx))
    drape = [(1.2, 5.6), (2.4, 6.0), (3.6, 6.3), (4.8, 6.2), (5.6, 5.4), (5.75, 4.2), (5.7, 3.0), (5.75, 1.8), (5.7, 0.6), (5.8, -0.6), (5.95, -1.8), (6.2, -2.95)]
    for y, z in drape:
        round_(g, -4.4, y, z)
    for (y0, z0), (y1, z1) in zip(drape, drape[1:]):  # links
        for x in (-6.2, -4.6):
            a = math.atan2(z1 - z0, y1 - y0)
            o = g.box(x - 0.35, x + 0.35, 1.0, (z0 + z1) / 2 - 0.5, (z0 + z1) / 2 + 0.5, GUNMETAL, y=(y0 + y1) / 2, rot=(a, 0, 0))
    # Lit rounds marking what's inside: on the belt's side they sit beside it.
    for side, xs in ((1, (1.9, 4.3, 6.7)), (-1, (-2.4, 0, 2.4))):
        mid = xs[1]
        g.box(mid - 3.9, mid + 3.9, 0.3, -4.0, 2.4, GUNMETAL, y=side * (W + 0.3))
        for x in xs:
            g.profile([(x - 0.75, -3.3, 0), (x + 0.75, -3.3, 0), (x + 0.75, 0.2, 0.2), (x + 0.4, 1.3, 0.4), (x, 1.8, 0.3), (x - 0.4, 1.3, 0.4), (x - 0.75, 0.2, 0.2)], 0.35, G_ROUND, y=side * (W + 0.45))
    g.finish(0.07)


for build in (machinegun, shotgun, chaingun, grenadelauncher, rocketlauncher, laser, railgun, ricochet, health, armor, ammo):
    build()

bpy.ops.export_scene.gltf(
    filepath=out, export_format="GLB", export_apply=True, export_yup=True,
    export_cameras=False, export_lights=False, export_animations=False,
    # Draco squeezes the geometry to a fraction of its size (gunModels.ts unpacks it). Positions
    # stay within a few thousandths of a unit; normals get extra bits so highlights stay smooth.
    export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=7,
    export_draco_position_quantization=14, export_draco_normal_quantization=12)
tris = sum(len(o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data.loop_triangles) for o in bpy.data.objects if o.type == "MESH")
print("GUNS", out, "triangles", tris)

if preview:
    import os
    os.makedirs(preview, exist_ok=True)
    sc = bpy.context.scene
    sc.render.engine = "BLENDER_EEVEE"
    sc.render.resolution_x, sc.render.resolution_y = 900, 450
    world = bpy.data.worlds.new("w")
    sc.world = world
    try: world.use_nodes = True
    except Exception: pass
    # Studio look: a pale backdrop that also lights and reflects in the metal, a strong key,
    # a fill from the other side and a rim from behind, so dark guns show their shape.
    bg = world.node_tree.nodes["Background"]
    bg.inputs[0].default_value = (0.75, 0.77, 0.8, 1)
    bg.inputs[1].default_value = 1.6
    for rot, energy in (((0.7, 0.3, 0.6), 7.0), ((1.1, 0, 3.6), 3.5), ((1.9, 0, 1.6), 5.0), ((-0.4, 0, 0), 2.0)):
        l = new_obj("sun", bpy.data.lights.new("sun", "SUN"))
        l.data.energy = energy
        l.rotation_euler = rot
    sc.view_settings.view_transform = "AgX"
    sc.view_settings.exposure = 0.0
    cam = new_obj("cam", bpy.data.cameras.new("cam"))
    cam.data.type = "ORTHO"
    cam.data.ortho_scale = 58
    sc.camera = cam
    roots = [o for o in bpy.data.objects if o.parent is None and o.type == "EMPTY" and (not only or o.name in only)]
    every = [o for o in bpy.data.objects if o.parent is None and o.type == "EMPTY"]
    for r in roots:
        for o in every:
            for c in [o] + list(o.children_recursive):
                c.hide_render = o is not r
        views = [("side", "ORTHO", (5, -60, 16), (75, 0, 0))]
        if only:
            views.append(("three-quarter", "PERSP", (40, -62, 16), (78, 0, 33)))
            views.append(("left", "PERSP", (40, 62, 16), (78, 0, 147)))
        # Cameras are set for a gun centred near x = 6; slide them to this gun's middle.
        xs = [(c.matrix_world @ Vector(v)).x for c in r.children_recursive if c.type == "MESH" for v in c.bound_box]
        shift = (min(xs) + max(xs)) / 2 - 6
        for name, kind, loc, rot in views:
            cam.data.type = kind
            cam.data.lens = 50 * min(1, 34 / (max(xs) - min(xs)))  # long guns: wider, so they fit
            cam.location = (loc[0] + shift, loc[1], loc[2])
            cam.rotation_euler = tuple(math.radians(a) for a in rot)
            sc.render.filepath = os.path.join(preview, f"{r.name}-{name}.png" if only else r.name + ".png")
            bpy.ops.render.render(write_still=True)
