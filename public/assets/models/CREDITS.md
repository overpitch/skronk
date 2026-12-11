# Models

Characters and their motions are from Adobe Mixamo (mixamo.com), used under Mixamo's terms (free in games; not to be passed on as stand-alone models). Converted by `tools/blender/character.py`:

- `spectre`, `trooper`, `hazmat`, `sweater`, `jacket`, `tshirt`: players' characters (Mixamo Ch44, Ch15, Ch11, Ch31, Ch41, Ch12).
- `fist`: the bare fist in your own view, the forearm and hand of Ch12 (`tools/blender/fists.py`).
- `xbot`, `ybot`: bots (Mixamo X Bot and Y Bot).
- `zombie`: Horde's shamblers (Mixamo "WorldWar zombie").
- Each has a `.light.glb` copy (about 30% of the triangles, 512px textures) for Light quality.

Motions: Mixamo's Rifle Idle, Walk With Rifle, Rifle Run, Sprint, Jump and Death From Front Headshot (`tools/blender/mixamo-motions.glb`). The zombie walks with motions from "Universal Animation Library" (Standard) by Quaternius (quaternius.com), CC0 (`tools/blender/ual-motions.glb`), and falls with its own Mixamo death.
