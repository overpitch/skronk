# Mixamo character FBX -> game glb: plain bone names, textures shrunk, motions
# retargeted onto its skeleton (Idle, Walk, Run, Sprint, Jump, Death).
# usage: blender -b -P character.py -- char.fbx out.glb motions.glb texsize [triangle share]
#   motions.glb: tools/blender/mixamo-motions.glb (made by motions.py from Mixamo downloads),
#     or tools/blender/ual-motions.glb (Quaternius's; no Death, so the character's own is used).
#   triangle share: e.g. 0.3 for the Light copy (name.light.glb); 1 keeps every triangle.
import bpy, sys
from mathutils import Matrix
args = sys.argv[sys.argv.index("--")+1:]
src_char, out, anims, texsize = args[:4]
texsize = int(texsize)
share = float(args[4]) if len(args) > 4 else 1.0
print("BLENDER", bpy.app.version_string)
bpy.ops.wm.read_factory_settings(use_empty=True)

def load(path):
    before = set(bpy.data.objects)
    if path.endswith(".fbx"): bpy.ops.import_scene.fbx(filepath=path)
    else: bpy.ops.import_scene.gltf(filepath=path)
    new = [o for o in bpy.data.objects if o not in before]
    return [o for o in new if o.type == 'ARMATURE'][0], new

tgt, tgt_objs = load(src_char)
own_actions = list(bpy.data.actions)
before = set(bpy.data.actions)
src, src_objs = load(anims)
for o in src_objs:
    if o.type == 'MESH': bpy.data.objects.remove(o)
src_actions = {a.name.split("_Armature")[0].split("|")[0]: a for a in bpy.data.actions if a not in before}
for a in src_actions.values(): a.name = "src:" + a.name
print("SOURCE", list(src_actions))
ual = "pelvis" in src.data.bones

prefix = next(b.name[:-4] for b in tgt.data.bones if b.name.endswith("Hips"))
T = lambda n: prefix + n
MAP = {"pelvis": "Hips", "spine_01": "Spine", "spine_02": "Spine1", "spine_03": "Spine2", "neck_01": "Neck", "Head": "Head"}
for s, side in (("l", "Left"), ("r", "Right")):
    MAP.update({f"clavicle_{s}": side+"Shoulder", f"upperarm_{s}": side+"Arm", f"lowerarm_{s}": side+"ForeArm", f"hand_{s}": side+"Hand",
                f"thigh_{s}": side+"UpLeg", f"calf_{s}": side+"Leg", f"foot_{s}": side+"Foot", f"ball_{s}": side+"ToeBase"})
if ual:
    INV = {T(v): k for k, v in MAP.items() if T(v) in tgt.data.bones}
    CLIPS = {"Idle": "Idle_Loop", "Walk": "Walk_Loop", "Run": "Jog_Fwd_Loop", "Sprint": "Sprint_Loop", "Jump": "Jump_Loop"}
    root = "pelvis"
else:
    # Mixamo to Mixamo: same bones (fingers too), names without the prefix.
    INV = {b.name: b.name[len(prefix):] for b in tgt.data.bones if b.name[len(prefix):] in src.data.bones}
    CLIPS = {n: n for n in ("Idle", "Walk", "Run", "Sprint", "Jump", "Death") if n in src_actions}
    root = "Hips"
# Loops play in place: the forward drift of downloads not made "In Place" is taken out.
IN_PLACE = {"Idle", "Walk", "Run", "Sprint"}

def rot(m): return m.to_quaternion() if abs(m.to_3x3().determinant() - 1) < 1e-4 else m.decompose()[1]
A = tgt.matrix_world.copy(); A_loc, A_rot, A_scl = A.decompose()
S = src.matrix_world.copy(); S_rot = S.decompose()[1]
src_rest = {b.name: rot(S @ b.matrix_local) for b in src.data.bones}
tgt_rest_w = {b.name: A_rot @ rot(b.matrix_local) for b in tgt.data.bones}
ratio = (A @ tgt.data.bones[T("Hips")].head_local).z / (S @ src.data.bones[root].head_local).z
print("RATIO", ratio)
order = sorted(tgt.data.bones, key=lambda b: len(b.parent_recursive))
pelvis_rest = S @ src.data.bones[root].head_local
sc = bpy.context.scene
src.animation_data_create(); tgt.animation_data_create()
for pb in tgt.pose.bones: pb.rotation_mode = 'QUATERNION'

def root_at(f):
    sc.frame_set(f)
    return (S @ src.pose.bones[root].matrix).translation.copy()
for name, clip in CLIPS.items():
    act = src_actions[clip]
    src.animation_data.action = act
    if hasattr(src.animation_data, "action_slot") and act.slots: src.animation_data.action_slot = act.slots[0]
    new = bpy.data.actions.new(name); tgt.animation_data.action = new
    f0, f1 = (int(round(v)) for v in act.frame_range)
    drift = root_at(f1) - root_at(f0) if name in IN_PLACE else None
    if drift is not None:
        drift.z = 0
        print("DRIFT", name, round(drift.length * ratio * 30 / max(1, f1 - f0), 3), "m/s at 30fps (scaled)")
    for f in range(f0, f1 + 1):
        sc.frame_set(f)
        posed = {}
        for b in order:
            pb = tgt.pose.bones[b.name]
            m0 = b.matrix_local.copy() if not b.parent else posed[b.parent.name] @ b.parent.matrix_local.inverted() @ b.matrix_local
            want = m0.copy()
            s = INV.get(b.name)
            if s:
                sw = S @ src.pose.bones[s].matrix
                d = rot(sw) @ src_rest[s].inverted()
                qa = A_rot.inverted() @ (d @ tgt_rest_w[b.name])
                want = Matrix.Translation(m0.translation) @ qa.to_matrix().to_4x4()
                if not b.parent:
                    delta = sw.translation - pelvis_rest
                    if drift is not None: delta -= drift * ((f - f0) / max(1, f1 - f0))
                    delta *= ratio
                    delta_a = (A_rot.inverted() @ delta) / A_scl.x
                    want = Matrix.Translation(m0.translation + delta_a) @ qa.to_matrix().to_4x4()
            posed[b.name] = want
            basis = m0.inverted() @ want
            loc, q, _ = basis.decompose()
            pb.rotation_quaternion = q
            pb.keyframe_insert("rotation_quaternion", frame=f - f0)
            if not b.parent:
                pb.location = loc
                pb.keyframe_insert("location", frame=f - f0)
    print("CLIP", name, f1 - f0 + 1, "frames")

# Without a Death in the motions, the character's own Mixamo motion is it.
if "Death" not in CLIPS:
    next(a for a in own_actions if "mixamo" in a.name).name = "Death"
keep = set(CLIPS) | {"Death"}
tgt.animation_data.action = None
for o in list(bpy.data.objects):
    if o not in tgt_objs: bpy.data.objects.remove(o)
for a in list(bpy.data.actions):
    if a.name not in keep: bpy.data.actions.remove(a)
# Plain bone names (vertex groups and action paths follow).
def curves(a):
    if hasattr(a, "layers"):  # Blender 4.4+: keys live in channelbags
        for layer in a.layers:
            for strip in layer.strips:
                for cb in strip.channelbags:
                    yield from cb.fcurves
    else:
        yield from a.fcurves
for a in bpy.data.actions:
    for fc in curves(a):
        fc.data_path = fc.data_path.replace(prefix, "")
for b in tgt.data.bones:
    if b.name.startswith(prefix): b.name = b.name[len(prefix):]
for o in tgt_objs:
    if o.type == 'MESH':
        for vg in o.vertex_groups:
            if vg.name.startswith(prefix): vg.name = vg.name[len(prefix):]
# Shrink textures; drop unused spec/gloss.
for im in bpy.data.images:
    if im.size[0] > texsize: im.scale(texsize, texsize)
# Every action on the armature for the exporter (Blender 5: a strip plays its action's slot only if set).
tgt.animation_data_create()
tr = tgt.animation_data.nla_tracks
for a in bpy.data.actions:
    t = tr.new(); t.name = a.name; st = t.strips.new(a.name, 0, a)
    if hasattr(st, "action_slot") and len(a.slots): st.action_slot = a.slots[0]
if share < 1:
    for o in tgt_objs:
        if o.type == 'MESH':
            mod = o.modifiers.new("decimate", 'DECIMATE'); mod.ratio = share
tris = 0
for o in tgt_objs:
    if o.type == 'MESH':
        dg = bpy.context.evaluated_depsgraph_get(); me = o.evaluated_get(dg).to_mesh(); me.calc_loop_triangles(); tris += len(me.loop_triangles); o.evaluated_get(dg).to_mesh_clear()
print("TRIS", tris, "ACTIONS", [a.name for a in bpy.data.actions])
bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_animations=True, export_animation_mode='NLA_TRACKS',
                          export_image_format='WEBP', export_yup=True, export_apply=True)
