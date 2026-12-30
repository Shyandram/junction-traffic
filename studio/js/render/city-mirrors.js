// The five city buses share a shell. The US variant's front is 5 cm further back
// in its own coordinates. As supplied, both mirror centres are behind the A-pillars
// from the driver's seat. Lengthen the arms in the close-up only. The file, its other
// levels and the collision body stay untouched. Offsets in metres are design choices.
const offsets = { bus_city_1: 0, bus_city_2: 0, bus_us: -0.05, bus_gb_green: 0, bus_gb_red: 0 };
const driver = [-0.15, 0.075], passenger = [0.255, 0];

export function cityMirrors(name) {
  if (!Object.hasOwn(offsets, name)) return null;
  const x = 5.832 + offsets[name];
  return {
    door: [x + driver[0], 1.404 + driver[1], 2.2, 0.17, 0.44],
    right: [x + passenger[0], -1.404 - passenger[1], 2.2, 0.17, 0.44],
  };
}

// Local to the GPU upload. Each head moves rigidly, its stem blends back into the roof mount.
export function cityMirrorVertices(key, source, stride) {
  const name = key?.replace(/:rhd$/, "");
  if (!Object.hasOwn(offsets, name)) return source;
  const bytes = source.slice(), view = new DataView(bytes.buffer), flip = name === key ? 1 : -1;
  for (let o = 0; o < bytes.length; o += stride) {
    const x = view.getFloat32(o, true), y = view.getFloat32(o+4, true), z = view.getFloat32(o+8, true);
    if (Math.abs(y) < 1.29 || x < 5.76 + offsets[name] || z < 1.9 || z >= 2.78) continue;
    const [dx, dy] = y * flip > 0 ? driver : passenger;
    const weight = Math.min(1, (2.78 - z) / 0.36);
    view.setFloat32(o, x + dx*weight, true);
    view.setFloat32(o+4, y + Math.sign(y)*dy*weight, true);
  }
  return bytes;
}
