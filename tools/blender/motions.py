# Mixamo motions (FBX, any character, one motion each) -> one small glb of the
# skeleton and its motions, named for the game. Source for character.py.
# usage: blender -b -P motions.py -- out.glb Idle="Rifle Idle.fbx" Walk="Walk With Rifle.fbx" ...
import bpy, sys
args = sys.argv[sys.argv.index("--")+1:]
out, pairs = args[0], [a.split("=", 1) for a in args[1:]]
bpy.ops.wm.read_factory_settings(use_empty=True)
master = None
for name, path in pairs:
    before = set(bpy.data.objects)
    bpy.ops.import_scene.fbx(filepath=path)
    new = [o for o in bpy.data.objects if o not in before]
    arm = [o for o in new if o.type == 'ARMATURE'][0]
    act = arm.animation_data.action
    act.name = name
    print("MOTION", name, tuple(act.frame_range))
    if master is None:
        master = arm
        for o in new:
            if o is not arm: bpy.data.objects.remove(o)
    else:
        for o in new: bpy.data.objects.remove(o)
prefix = next(b.name[:-4] for b in master.data.bones if b.name.endswith("Hips"))
def curves(a):
    if hasattr(a, "layers"):
        for layer in a.layers:
            for strip in layer.strips:
                for cb in strip.channelbags:
                    yield from cb.fcurves
    else:
        yield from a.fcurves
for a in bpy.data.actions:
    for fc in curves(a): fc.data_path = fc.data_path.replace(prefix, "")
for b in master.data.bones:
    if b.name.startswith(prefix): b.name = b.name[len(prefix):]
master.animation_data.action = None
for a in bpy.data.actions:
    t = master.animation_data.nla_tracks.new(); t.name = a.name; st = t.strips.new(a.name, int(a.frame_range[0]), a)
    if hasattr(st, "action_slot") and len(a.slots): st.action_slot = a.slots[0]
bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_animations=True, export_animation_mode='NLA_TRACKS', export_yup=True)
