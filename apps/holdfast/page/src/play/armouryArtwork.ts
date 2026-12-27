import { Box3, Group } from "three/webgpu";

export function artworkLibrary(load: (file: string) => Promise<Group>) {
  const inputs = new Map<string, Promise<Group>>();
  const assemblies = new Map<string, Promise<Group>>();
  function read(file: string) {
    if (!/^attachments\/[a-zA-Z0-9_-]+$/.test(file)) throw Error("Invalid artwork key " + file);
    if (!inputs.has(file))
      inputs.set(
        file,
        load(file).catch((error) => {
          inputs.delete(file);
          throw error;
        }),
      );
    return inputs.get(file)!;
  }
  function prepare(files: readonly string[]) {
    const key = files.join("|");
    if (!assemblies.has(key))
      assemblies.set(
        key,
        (async () => {
          const [shell, base] = await Promise.all(files.map(read));
          const prop = shell.clone();
          if (new Box3().setFromObject(prop, true).isEmpty()) throw Error("Empty artwork " + files[0]);
          if (!base) return prop;
          const platform = base.clone();
          platform.rotation.y = Math.PI / 2;
          const support = new Box3().setFromObject(platform, true);
          if (support.isEmpty()) throw Error("Empty artwork " + files[1]);
          const display = new Box3().setFromObject(prop, true);
          platform.position.set(
            0,
            display.min.y - support.max.y,
            (display.min.z + display.max.z - support.min.z - support.max.z) / 2,
          );
          return new Group().add(prop, platform);
        })().catch((error) => {
          assemblies.delete(key);
          throw error;
        }),
      );
    return assemblies.get(key)!;
  }
  return { prepare };
}
