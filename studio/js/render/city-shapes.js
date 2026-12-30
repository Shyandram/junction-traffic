// The real roof and wall surfaces of a city model's building (scenery/city-model.js), in place of a block with a flat top. Walls get
// the windows the block would have had; what stands on the roofs is plain. No photo textures.
import { MATERIAL } from "./geometry.js";

const UPRIGHT = 0.3; // [假設] a surface whose normal is this near level is a wall

// Newell's normal, unit length; null where the surface is a line.
function normalOf(points) {
  const n = [0, 0, 0];
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length];
    n[0] += (a[1] - b[1]) * (a[2] + b[2]); n[1] += (a[2] - b[2]) * (a[0] + b[0]); n[2] += (a[0] - b[0]) * (a[1] + b[1]);
  });
  const l = Math.hypot(...n);
  return l > 0.02 ? n.map(v => v / l) : null; // twice the area in square metres
}

/** shape: { points: [[x, y, height over the ground]], roof: [[index]], wall: [[index]] }.
 *  covered(points): faces to leave out, a landmark's model stands there.
 *  wallFace(o, t, total) and plainFace(o, t), roofFace: what the renderer's walls and flat roofs are drawn with. */
export function drawShape(w, shape, { groundZ, triangulate, wallFace, plainFace, roofFace, colours, covered = null }) {
  let triangles = 0;
  const draw = (indices, isWall) => {
    if (covered?.(indices.map(i => shape.points[i]))) return;
    const points = indices.map(i => [shape.points[i][0], shape.points[i][1], groundZ + shape.points[i][2]]), n = normalOf(points);
    if (!n) return;
    const upright = Math.abs(n[2]) < UPRIGHT, level = Math.hypot(n[0], n[1]) || 1, t = [-n[1] / level, n[0] / level, 0];
    // On the surface itself: along it and up it for a wall, east and north for a roof; turned so that it runs counter-clockwise.
    const flat = points.map(([x, y, z]) => upright ? [x * t[0] + y * t[1], z] : n[2] > 0 ? [x, y] : [y, x]);
    if (upright) {
      const along = flat.map(p => p[0]), from = Math.min(...along), a = points[along.indexOf(from)];
      w.material = MATERIAL.wall;
      w.face = isWall ? wallFace(a, t, Math.max(...along) - from) : plainFace(a, t);
    } else {
      w.material = MATERIAL.roof;
      w.face = roofFace;
    }
    const colour = !upright ? colours.roof : isWall ? colours.wall(w.face) : colours.plain, tris = triangulate(flat);
    for (let k = 0; k < tris.length; k += 3) w.tri(points[tris[k]], points[tris[k + 1]], points[tris[k + 2]], colour, n);
    triangles += tris.length / 3;
  };
  for (const face of shape.wall) draw(face, true);
  for (const face of shape.roof) draw(face, false);
  w.face = null;
  return triangles;
}
