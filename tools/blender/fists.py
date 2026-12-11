# The bare fist in your own view when you carry no gun: the right forearm and hand of a Mixamo
# character, cut off a little above the elbow, the fingers clenched with the hand's own bones.
# usage: blender -b -P fists.py -- char.fbx out.glb texsize [preview_dir]
# Frame: map units (1 = an inch), +X along the arm to the knuckles, +Z the back of the hand,
#   +Y the thumb's side, the middle of the fist at the origin. The game mirrors it for the left.
import bpy, math, sys, os
from mathutils import Vector, Matrix, Quaternion, noise
from mathutils.bvhtree import BVHTree
import numpy as np

args = sys.argv[sys.argv.index("--") + 1:]
src, out, texsize = args[0], args[1], int(args[2])
preview = args[3] if len(args) > 3 else None
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=src)
arm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
arm.animation_data_clear()
prefix = next(b.name[:-4] for b in arm.data.bones if b.name.endswith("Hips"))
B = lambda n: prefix + "Right" + n
for pb in arm.pose.bones:
    pb.matrix_basis.identity()
bpy.context.view_layer.update()
W = arm.matrix_world.copy()
at = lambda n: W @ arm.pose.bones[B(n)].head

# Keep only the forearm and the hand.
body = max((o for o in bpy.data.objects if o.type == "MESH"),
           key=lambda o: sum(1 for v in o.data.vertices if any(o.vertex_groups[g.group].name.startswith(B("Hand")) and g.weight > 0.3 for g in v.groups)))
for o in list(bpy.data.objects):
    if o.type == "MESH" and o is not body:
        bpy.data.objects.remove(o)
import bmesh
wrist, elbow = at("Hand"), at("ForeArm")
along = (wrist - elbow).normalized()
cut = -0.13  # from the elbow, in metres: some upper arm, so a straight punch doesn't show the end
keepers = {g.index for g in body.vertex_groups if g.name.startswith((B("Hand"), B("ForeArm"), B("Arm")))}
bm = bmesh.new()
bm.from_mesh(body.data)
dl = bm.verts.layers.deform.active
MW = body.matrix_world
gone = [v for v in bm.verts if sum(w for g, w in v[dl].items() if g in keepers) < 0.5 or (MW @ v.co - elbow).dot(along) < cut]
bmesh.ops.delete(bm, geom=gone, context="VERTS")
bm.to_mesh(body.data)
bm.free()
print("KEPT", len(body.data.vertices), "MATERIALS", [m.name for m in body.data.materials], "IMAGES", [(i.name, i.size[:]) for i in bpy.data.images])

def turn(name, q):
    """Turns a bone (and what hangs off it) about its own joint by a world-space rotation."""
    pb = arm.pose.bones[B(name)]
    m = W @ pb.matrix
    p = m.translation.copy()
    pb.matrix = W.inverted() @ (Matrix.Translation(p) @ q.to_matrix().to_4x4() @ Matrix.Translation(-p) @ m)
    bpy.context.view_layer.update()

def aim(name, child, d, twist=0.0):
    now = (at(child) - at(name)).normalized()
    d = Vector(d).normalized()
    turn(name, now.rotation_difference(d))
    if twist:
        turn(name, Quaternion(d, math.radians(twist)))

# Fingers: each joint bent about the line across the knuckles. The little finger side closes a bit more.
across = (at("HandIndex1") - at("HandPinky1")).normalized()
# `lean` tips each finger towards the thumb's side, so they press together and point at the base of the thumb.
for f, bends, lean in (("Index", (84, 108, 72), -9), ("Middle", (87, 108, 72), 1), ("Ring", (89, 108, 72), 7), ("Pinky", (90, 106, 70), 15)):
    d = (at(f"Hand{f}2") - at(f"Hand{f}1")).normalized()
    flat = (d - across * d.dot(across)).normalized()
    turn(f"Hand{f}1", d.rotation_difference(flat))  # no splay
    for j, a in enumerate(bends):
        turn(f"Hand{f}{j + 1}", Quaternion(across, math.radians(a)))
        if j == 0:
            now = (at(f"Hand{f}2") - at(f"Hand{f}1")).normalized()
            turn(f"Hand{f}1", now.rotation_difference((now + across * math.tan(math.radians(lean))).normalized()))
# Thumb: down beside the fist, then across the first two fingers.
THUMB = ((-0.84, -0.30, -0.45), (-0.80, 0.22, -0.56), (-0.22, 0.97, 0.08))
for j, d in enumerate(THUMB):
    aim(f"HandThumb{j + 1}", f"HandThumb{j + 2}", d, (0, 25, 25)[j])
k = [at(f"Hand{f}{j}") for f in ("Index", "Middle", "Ring", "Pinky") for j in (1, 2, 3)]
middle = sum(k, Vector()) / len(k)
raw = [(at(f"Hand{f}{j}"), r) for f in ("Index", "Middle", "Ring", "Pinky") for j, r in ((1, 0.62), (2, 0.5))]

# Freeze the pose, smooth it, and turn it into the game's frame.
bpy.context.view_layer.objects.active = body
body.select_set(True)
for m in list(body.modifiers):
    if m.type != "ARMATURE": body.modifiers.remove(m)
for m in body.modifiers:
    m.use_deform_preserve_volume = True
sub = body.modifiers.new("sub", "SUBSURF")
sub.levels = sub.render_levels = 1
dg = bpy.context.evaluated_depsgraph_get()
me = bpy.data.meshes.new_from_object(body.evaluated_get(dg), depsgraph=dg)
GAME = Matrix.Scale(39.37, 4) @ Matrix.Rotation(math.pi, 4, "Z") @ Matrix.Translation(-middle)
me.transform(GAME @ MW)
raw = [(GAME @ p, r) for p, r in raw]
fist = bpy.data.objects.new("fist", me)
bpy.context.collection.objects.link(fist)
for o in list(bpy.data.objects):
    if o is not fist: bpy.data.objects.remove(o)
for p in me.polygons: p.use_smooth = True
xs = [v.co.x for v in me.vertices]
print("FIST verts", len(me.vertices), "x", min(xs), max(xs))

# Creases between clenched fingers are dark: how much open air each point sees, as vertex colour.
bvh = BVHTree.FromPolygons([v.co for v in me.vertices], [tuple(p.vertices) for p in me.polygons])
n = 48
dirs = []
for i in range(n):
    z = 1 - (i + 0.5) / n
    r = math.sqrt(1 - z * z)
    dirs.append(Vector((r * math.cos(i * 2.39996), r * math.sin(i * 2.39996), z)))
shade = []
for v in me.vertices:
    q = Vector((0, 0, 1)).rotation_difference(v.normal)
    o = v.co + v.normal * 0.03
    open_, total = 0.0, 0.0
    for d in dirs:
        total += d.z
        hit = bvh.ray_cast(o, q @ d, 2.5)
        open_ += d.z * (1.0 if hit[0] is None else min(1.0, (hit[3] / 2.5)) * 0.8)
    shade.append(open_ / total)
col = me.color_attributes.new("Color", "BYTE_COLOR", "POINT")
for i, s in enumerate(shade):
    s = s ** 1.3
    # Skin shadows stay warm: red falls off slowest.
    c = [s ** 0.8, s ** 1.1, s ** 1.2]
    # Knuckles that have been used: raw and reddened, in patches.
    p = me.vertices[i].co
    sore = max(0.0, max(1 - max(0.0, (p - q).length - 0.12) / (r * 0.85) for q, r in raw))
    sore = min(1.0, sore * 1.5) * (0.6 + 0.6 * max(0.0, noise.noise(p * 2.3) + 0.4))
    sore = min(1.0, sore)
    c = [c[0] * (1 - 0.14 * sore), c[1] * (1 - 0.5 * sore), c[2] * (1 - 0.48 * sore)]
    # Uneven skin: faint blotches all the way up the arm.
    b = 1 + 0.13 * noise.noise(p * 0.9) + 0.07 * noise.noise(p * 2.7)
    col.data[i].color = (min(1, c[0] * b), min(1, c[1] * b * b), min(1, c[2] * b * b), 1)
me.color_attributes.active_color = col
me.color_attributes.render_color_index = 0

# One plain skin material with just the part of the body's texture sheet the arm uses.
uv = me.uv_layers.active.data
us = np.array([u.uv[:] for u in uv])
lo, hi = us.min(0) - 0.004, us.max(0) + 0.004
print("UV", lo, hi)
def sheet(socket):
    """The image feeding a socket of the body's material, through whatever nodes are between."""
    todo = [l.from_node for l in socket.links]
    while todo:
        n = todo.pop()
        if n.type == "TEX_IMAGE": return n.image
        todo += [l.from_node for i in n.inputs for l in i.links]
skin = next(n for n in me.materials[0].node_tree.nodes if n.type == "BSDF_PRINCIPLED")
SHEETS = {"Diffuse": sheet(skin.inputs["Base Color"]), "Normal": sheet(skin.inputs["Normal"])}
print("SHEETS", {k: i.filepath.split("/")[-1].split(chr(92))[-1] for k, i in SHEETS.items()})
def piece(key, space):
    im = SHEETS[key]
    w, h = im.size
    px = np.empty(w * h * 4, np.float32)
    im.pixels.foreach_get(px)
    px = px.reshape(h, w, 4)
    x0, y0, x1, y1 = max(0, int(lo[0] * w)), max(0, int(lo[1] * h)), min(w, int(math.ceil(hi[0] * w))), min(h, int(math.ceil(hi[1] * h)))
    px = px[y0:y1, x0:x1].copy()
    px[..., 3] = 1
    o = bpy.data.images.new("fist_" + key.lower(), x1 - x0, y1 - y0, alpha=False)
    o.colorspace_settings.name = space
    o.pixels.foreach_set(px.ravel())
    o.update()
    print("PIECE", key, (w, h), "->", o.size[:])
    if max(o.size) > texsize:
        s = texsize / max(o.size)
        o.scale(int(o.size[0] * s), int(o.size[1] * s))
    o.pack()
    return o, (x0 / w, y0 / h, x1 / w, y1 / h)
diff, box = piece("Diffuse", "sRGB")
norm, _ = piece("Normal", "Non-Color")
for u in uv:
    u.uv = ((u.uv[0] - box[0]) / (box[2] - box[0]), (u.uv[1] - box[1]) / (box[3] - box[1]))
m = bpy.data.materials.new("skin")
m.use_nodes = True
nt = m.node_tree
p = nt.nodes["Principled BSDF"]
p.inputs["Roughness"].default_value = 0.62
p.inputs["Metallic"].default_value = 0.0
t = nt.nodes.new("ShaderNodeTexImage"); t.image = diff
c = nt.nodes.new("ShaderNodeVertexColor"); c.layer_name = "Color"
x = nt.nodes.new("ShaderNodeMix"); x.data_type = "RGBA"; x.blend_type = "MULTIPLY"; x.inputs[0].default_value = 1
nt.links.new(t.outputs[0], x.inputs[6]); nt.links.new(c.outputs[0], x.inputs[7]); nt.links.new(x.outputs[2], p.inputs["Base Color"])
tn = nt.nodes.new("ShaderNodeTexImage"); tn.image = norm
nm = nt.nodes.new("ShaderNodeNormalMap")
nt.links.new(tn.outputs[0], nm.inputs["Color"]); nt.links.new(nm.outputs[0], p.inputs["Normal"])
me.materials.clear()
me.materials.append(m)
for f in me.polygons: f.material_index = 0

bpy.ops.export_scene.gltf(filepath=out, export_format="GLB", export_yup=True, export_animations=False, export_image_format="WEBP",
                          export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=7,
                          export_draco_position_quantization=14, export_draco_normal_quantization=12)
print("WROTE", out, os.path.getsize(out))

if preview:
    sc = bpy.context.scene
    sc.render.engine = "BLENDER_EEVEE"
    sc.render.resolution_x, sc.render.resolution_y = 640, 520
    w = bpy.data.worlds.new("w"); sc.world = w; w.use_nodes = True
    w.node_tree.nodes["Background"].inputs[0].default_value = (0.35, 0.36, 0.4, 1)
    s = bpy.data.objects.new("s", bpy.data.lights.new("s", "SUN")); s.data.energy = 3.2; s.rotation_euler = (0.5, 0.35, 0)
    bpy.context.collection.objects.link(s)
    cam = bpy.data.objects.new("c", bpy.data.cameras.new("c")); cam.data.lens = 50
    bpy.context.collection.objects.link(cam); sc.camera = cam
    for name, pos in (("view", (-12, 5, 8)), ("front", (15, 5, 4)), ("thumb", (1, 16, -3)), ("top", (-1, 0, 16)), ("under", (3, 4, -15)), ("outside", (2, -15, 4))):
        cam.location = pos
        cam.rotation_euler = (Vector((-0.6, 0, 0)) - cam.location).to_track_quat("-Z", "Y").to_euler()
        sc.render.filepath = os.path.join(preview, f"fist-{name}.png")
        bpy.ops.render.render(write_still=True)
