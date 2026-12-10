// Draco-compresses the geometry inside .glb files, in place. Motions, textures, bones and
// materials are copied byte for byte. Files already compressed are left alone.
// usage: npm run models:compress -- public/assets/models/spectre.glb ...
// The encoder is the one that ships with three; src/render/gltf.ts unpacks the result.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { gzipSync } from "node:zlib";

const require = createRequire(import.meta.url);
const EXT = "KHR_draco_mesh_compression";
// Bits kept per value. Weights (which bones pull each vertex) go in as GENERIC.
const BITS = { POSITION: 14, NORMAL: 12, TEX_COORD: 13, COLOR: 10, GENERIC: 12 };
const SIZES = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const ARRAYS = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const ADD = { 5121: "AddUInt8Attribute", 5123: "AddUInt16Attribute", 5125: "AddUInt32Attribute", 5126: "AddFloatAttribute" };

function dracoModule(file, name) {
  const code = readFileSync(new URL(`../node_modules/three/examples/jsm/libs/draco/gltf/${file}`, import.meta.url), "utf8");
  const make = new Function("require", "__dirname", "__filename", `${code}\nreturn ${name};`)(require, "", "");
  // Not awaited directly: the module is a "thenable" that hands back itself, which never settles.
  return new Promise((done) => make({ onModuleLoaded: (m) => done({ m }) }));
}
const { m: enc } = await dracoModule("draco_encoder.js", "DracoEncoderModule");
const { m: dec } = await dracoModule("draco_decoder.js", "DracoDecoderModule");

/** What the encoder made, read back: how many vertices and triangles really came out. */
function readBack(bytes) {
  const decoder = new dec.Decoder();
  const mesh = new dec.Mesh();
  const status = decoder.DecodeArrayToMesh(bytes, bytes.length, mesh);
  if (!status.ok()) throw new Error(`Draco can't read its own output: ${status.error_msg()}`);
  const out = { points: mesh.num_points(), faces: mesh.num_faces() };
  dec.destroy(mesh);
  dec.destroy(decoder);
  return out;
}

function compress(file) {
  const glb = readFileSync(file);
  const jsonLength = glb.readUInt32LE(12);
  const gltf = JSON.parse(glb.subarray(20, 20 + jsonLength).toString());
  if (gltf.extensionsUsed?.includes(EXT)) return console.log(`${file}: already compressed`);
  const bin = glb.subarray(28 + jsonLength);
  const viewBytes = (i) => {
    const v = gltf.bufferViews[i];
    return bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength);
  };
  const read = (accessor) => {
    if (accessor.sparse || gltf.bufferViews[accessor.bufferView].byteStride) throw new Error("sparse or interleaved data isn't handled");
    const Type = ARRAYS[accessor.componentType];
    const start = accessor.byteOffset ?? 0;
    const length = accessor.count * SIZES[accessor.type] * Type.BYTES_PER_ELEMENT;
    return new Type(new Uint8Array(viewBytes(accessor.bufferView).subarray(start, start + length)).buffer);
  };

  const added = [];
  for (const mesh of gltf.meshes) {
    for (const prim of mesh.primitives) {
      if (prim.targets || (prim.mode ?? 4) !== 4 || prim.indices === undefined) throw new Error(`${mesh.name}: only plain indexed triangles are handled`);
      const encoder = new enc.Encoder();
      const builder = new enc.MeshBuilder();
      const out = new enc.Mesh();
      const indices = gltf.accessors[prim.indices];
      builder.AddFacesToMesh(out, indices.count / 3, Uint32Array.from(read(indices)));
      const attributes = {};
      for (const [name, index] of Object.entries(prim.attributes)) {
        const a = gltf.accessors[index];
        const kind = name.startsWith("TEXCOORD") ? "TEX_COORD" : name.startsWith("COLOR") ? "COLOR" : name in BITS ? name : "GENERIC";
        attributes[name] = builder[ADD[a.componentType]](out, enc[kind], a.count, SIZES[a.type], read(a));
      }
      for (const [kind, bits] of Object.entries(BITS)) encoder.SetAttributeQuantization(enc[kind], bits);
      encoder.SetSpeedOptions(3, 3);
      // See-through parts are drawn in triangle order with no depth written, so the order is part of
      // the look: reordered, the back of a head can paint over its face. Sequential keeps it.
      const seeThrough = gltf.materials?.[prim.material]?.alphaMode === "BLEND";
      encoder.SetEncodingMethod(seeThrough ? enc.MESH_SEQUENTIAL_ENCODING : enc.MESH_EDGEBREAKER_ENCODING);
      const data = new enc.DracoInt8Array();
      const length = encoder.EncodeMeshToDracoBuffer(out, data);
      if (length === 0) throw new Error(`${mesh.name}: encoding failed`);
      const bytes = Buffer.alloc(length);
      for (let i = 0; i < length; i++) bytes[i] = data.GetValue(i);
      for (const o of [data, out, builder, encoder]) enc.destroy(o);

      const made = readBack(bytes);
      if (made.faces !== indices.count / 3) console.warn(`${mesh.name}: ${indices.count / 3 - made.faces} empty triangles dropped`);
      for (const index of Object.values(prim.attributes)) gltf.accessors[index].count = made.points;
      indices.count = made.faces * 3;
      for (const index of [prim.indices, ...Object.values(prim.attributes)]) {
        delete gltf.accessors[index].bufferView;
        delete gltf.accessors[index].byteOffset;
      }
      prim.extensions = { ...prim.extensions, [EXT]: { bufferView: gltf.bufferViews.length + added.length, attributes } };
      added.push(bytes);
    }
  }

  // Lay the file out again: the views still used, then the compressed meshes.
  const holders = [
    ...gltf.accessors,
    ...(gltf.images ?? []),
    ...gltf.meshes.flatMap((m) => m.primitives.map((p) => p.extensions[EXT])),
  ].filter((h) => h.bufferView !== undefined);
  const moved = new Map();
  const views = [];
  const chunks = [];
  let offset = 0;
  for (const old of [...new Set(holders.map((h) => h.bufferView))].sort((a, b) => a - b)) {
    const bytes = old < gltf.bufferViews.length ? viewBytes(old) : added[old - gltf.bufferViews.length];
    moved.set(old, views.length);
    views.push({ ...gltf.bufferViews[old], buffer: 0, byteOffset: offset, byteLength: bytes.length });
    const pad = -bytes.length & 3;
    chunks.push(bytes, Buffer.alloc(pad));
    offset += bytes.length + pad;
  }
  for (const h of holders) h.bufferView = moved.get(h.bufferView);
  gltf.bufferViews = views;
  gltf.buffers = [{ byteLength: offset }];
  gltf.extensionsUsed = [...(gltf.extensionsUsed ?? []), EXT];
  gltf.extensionsRequired = [...(gltf.extensionsRequired ?? []), EXT];

  let json = Buffer.from(JSON.stringify(gltf));
  json = Buffer.concat([json, Buffer.alloc(-json.length & 3, " ")]);
  const header = Buffer.alloc(20);
  header.write("glTF", 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(28 + json.length + offset, 8);
  header.writeUInt32LE(json.length, 12);
  header.write("JSON", 16);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(offset, 0);
  binHeader.write("BIN\0", 4);
  const result = Buffer.concat([header, json, binHeader, ...chunks]);
  writeFileSync(file, result);
  const kb = (b) => `${Math.round(b.length / 1024)} KB`;
  console.log(`${file}: ${kb(glb)} -> ${kb(result)} (zipped ${kb(gzipSync(glb))} -> ${kb(gzipSync(result))})`);
}

const files = process.argv.slice(2);
if (files.length === 0) console.log("usage: npm run models:compress -- <file.glb> ...");
for (const file of files) compress(file);
