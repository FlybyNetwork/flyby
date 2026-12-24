"""Makes public/player.glb, the one body every player has, from Quaternius' free
Universal Animation Library (CC0, https://quaternius.itch.io/universal-animation-library):
keeps the clips the game plays, and drops textures and key frames nobody would miss.
Usage: python3 scripts/player.py UAL1_Standard.glb public/player.glb"""

import json, struct, sys

CLIPS = ["Pistol_Idle_Loop", "Pistol_Shoot", "Pistol_Reload", "Jog_Fwd_Loop", "Jump_Loop", "Death01", "Dance_Loop"]
WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}
SIZE = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}

raw = open(sys.argv[1], "rb").read()
length = struct.unpack("<I", raw[12:16])[0]
gltf = json.loads(raw[20 : 20 + length])
data = raw[28 + length :]


def read(index):
    a = gltf["accessors"][index]
    view = gltf["bufferViews"][a["bufferView"]]
    size = WIDTH[a["type"]] * SIZE[a["componentType"]]
    step = view.get("byteStride", size)
    at = view.get("byteOffset", 0) + a.get("byteOffset", 0)
    return [data[at + i * step : at + i * step + size] for i in range(a["count"])], a


out, views, accessors, kept = bytearray(), [], [], {}


def write(rows, like):
    while len(out) % 4:
        out.append(0)
    size = len(rows[0])
    # Only vertices are padded.
    stride = size if like["type"] == "SCALAR" else (size + 3) & ~3
    view = {"buffer": 0, "byteOffset": len(out), "byteLength": stride * len(rows)}
    if stride != size:
        view["byteStride"] = stride
    for row in rows:
        out.extend(row + bytes(stride - size))
    views.append(view)
    new = {k: v for k, v in like.items() if k not in ("byteOffset", "bufferView", "count")}
    accessors.append({**new, "bufferView": len(views) - 1, "count": len(rows)})
    return len(accessors) - 1


def keep(index):
    if index not in kept:
        kept[index] = write(*read(index))
    return kept[index]


for mesh in gltf["meshes"]:
    for part in mesh["primitives"]:
        part["attributes"] = {
            k: keep(v) for k, v in part["attributes"].items() if not k.startswith(("TEXCOORD", "COLOR", "TANGENT"))
        }
        part["indices"] = keep(part["indices"])
for skin in gltf["skins"]:
    skin["inverseBindMatrices"] = keep(skin["inverseBindMatrices"])

gltf["animations"] = [a for a in gltf["animations"] if a["name"] in CLIPS]
assert len(gltf["animations"]) == len(CLIPS)
thinned = {}
for clip in gltf["animations"]:
    channels, samplers = [], []
    for channel in clip["channels"]:
        # Bones only turn, but for the hips.
        path, name = channel["target"]["path"], gltf["nodes"][channel["target"]["node"]]["name"].lower()
        if path == "scale" or (path == "translation" and not any(n in name for n in ("root", "pelvis", "hips"))):
            continue
        sampler = clip["samplers"][channel["sampler"]]
        times, about = read(sampler["input"])
        values, kind = read(sampler["output"])
        # Every other key frame, and the last; one if nothing moves.
        still = all(v == values[0] for v in values)
        picks = [0] if still else sorted({*range(0, len(times), 2), len(times) - 1})
        key = (sampler["input"], tuple(picks))
        if key not in thinned:
            thinned[key] = write(
                [times[i] for i in picks],
                {**about, "min": list(struct.unpack("<f", times[picks[0]])), "max": list(struct.unpack("<f", times[picks[-1]]))},
            )
        samplers.append({**sampler, "input": thinned[key], "output": write([values[i] for i in picks], kind)})
        channels.append({**channel, "sampler": len(samplers) - 1})
    clip["channels"], clip["samplers"] = channels, samplers

for material in gltf["materials"]:
    for name in ("normalTexture", "occlusionTexture", "emissiveTexture"):
        material.pop(name, None)
    for name in ("baseColorTexture", "metallicRoughnessTexture"):
        material.get("pbrMetallicRoughness", {}).pop(name, None)
for name in ("images", "textures", "samplers"):
    gltf.pop(name, None)
gltf.update(bufferViews=views, accessors=accessors, buffers=[{"byteLength": len(out)}])
text = json.dumps(gltf, separators=(",", ":")).encode()
text += b" " * (-len(text) % 4)
out += bytes(-len(out) % 4)
with open(sys.argv[2], "wb") as f:
    f.write(struct.pack("<III", 0x46546C67, 2, 28 + len(text) + len(out)))
    f.write(struct.pack("<II", len(text), 0x4E4F534A) + text)
    f.write(struct.pack("<II", len(out), 0x004E4942) + out)
print(len(raw), "->", 28 + len(text) + len(out))
