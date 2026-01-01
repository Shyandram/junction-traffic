import { requireValid } from "./road-map.mjs";

const EPS = 1e-8;
const dot = ([x, y], [u, v]) => x * u + y * v;
const minus = ([x, y], [u, v]) => [x - u, y - v];
const shifted = (point, normal, offset) => normal.map((value, axis) => point[axis] + offset * value);

function separated(first, second) {
  return [first, second].some(cell => cell.some((point, index) => {
    const [x, y] = minus(cell[(index + 1) % cell.length], point);
    const length = Math.hypot(x, y);
    const normal = [-y / length, x / length];
    const a = first.map(vertex => dot(minus(vertex, point), normal));
    const b = second.map(vertex => dot(minus(vertex, point), normal));
    return Math.max(...a) <= Math.min(...b) + EPS || Math.max(...b) <= Math.min(...a) + EPS;
  }));
}

function pointsFor(span) {
  const from = span.start.slice(0, 2);
  return [from, from.map((value, axis) => value + span.direction[axis] * (span.end - span.offset))];
}

export function createEmergencyRibbon(spans, tangents, normals, miters, width, id) {
  const halfRoad = width / 2;
  const turnChord = tangents.slice(1).reduce((max, tangent, index) =>
    Math.max(max, Math.hypot(...minus(tangent, tangents[index]))), 0);
  const pieces = spans.map((span, index) => {
    const [from, end] = pointsFor(span);
    const tangent = tangents[index], normal = normals[index];
    const first = miters[index], last = miters[index + 1];
    return { span, from, end, tangent, normal, first, last,
      length: dot(minus(end, from), tangent), horizontal: Math.hypot(...span.direction.slice(0, 2)),
      slant: Math.max(Math.abs(dot(first, tangent)), Math.abs(dot(last, tangent))) };
  });
  let checkedWidth = 0;
  function validateWidth(halo) {
    if (checkedWidth >= halo) return;
    const cells = pieces.map(({ from, end, first, last, length, tangent }) => {
      requireValid(length > halo * Math.abs(dot(minus(last, first), tangent)) + EPS,
        `Emergency ribbon ${id} folds inside its swept width`);
      return [shifted(from, first, -halo), shifted(end, last, -halo),
        shifted(end, last, halo), shifted(from, first, halo)];
    });
    for (let index = 0; index < cells.length; index++) for (let earlier = 0; earlier + 1 < index; earlier++) {
      requireValid(separated(cells[index], cells[earlier]), `Emergency ribbon ${id} has overlapping noncontiguous sections`);
    }
    checkedWidth = halo;
  }
  validateWidth(halfRoad + width);

  const chart = pieces.map(({ span, from, tangent, normal, first, last, horizontal }) => {
    const size = span.end - span.offset;
    const shear = dot(minus(last, first), tangent) / size;
    function point(station, across) {
      const distance = station - span.offset;
      const miter = first.map((value, axis) => value + distance / size * (last[axis] - value));
      return [from[0] + span.direction[0] * distance + across * miter[0],
        from[1] + span.direction[1] * distance + across * miter[1], span.start[2] + span.direction[2] * distance];
    }
    function coordinates(position) {
      const delta = minus(position, from);
      const across = dot(delta, normal);
      return { station: span.offset + (dot(delta, tangent) - dot(first, tangent) * across) / (horizontal + shear * across), across };
    }
    return { start: span.offset, end: span.end, point, coordinates, polygon(start, end, lower, upper) {
      return [point(start, lower), point(end, lower), point(end, upper), point(start, upper)];
    } };
  });
  const run = {
    pieces: chart,
    validateWidth,
    point(station, across) {
      const piece = chart.find(row => station < row.end) ?? chart.at(-1);
      return piece.point(station, across);
    },
    edge(across) {
      return [...chart.map(piece => piece.point(piece.start, across)), chart.at(-1).point(chart.at(-1).end, across)];
    },
    stationAt(position) {
      let closest;
      for (const piece of chart) {
        const sample = piece.coordinates(position);
        if (Math.abs(sample.across) > halfRoad + EPS ||
            sample.station < piece.start - EPS || sample.station > piece.end + EPS) continue;
        if (!closest || Math.abs(sample.across) < Math.abs(closest.across)) closest = sample;
      }
      return closest?.station;
    },
  };

  function sectionRange(piece, minAlong, maxAlong, minAcross, maxAcross, halo) {
    if (maxAcross < -halo - EPS || minAcross > halo + EPS) return null;
    const slant = piece.slant * Math.min(halo, Math.max(-minAcross, maxAcross));
    const from = Math.max(0, minAlong - slant) / piece.horizontal + piece.span.offset;
    const until = Math.min(piece.length, maxAlong + slant) / piece.horizontal + piece.span.offset;
    return from <= until + EPS ? { from, until } : null;
  }

  function extent({ length, width: bodyWidth }) {
    const bodyRadius = Math.hypot(length, bodyWidth) / 2;
    // At a bend joint, a material point can rotate between both adjoining headings.
    const rotationPad = bodyRadius * turnChord;
    const halfLength = length / 2 + rotationPad, halfWidth = bodyWidth / 2 + rotationPad;
    const halo = halfRoad + width + Math.hypot(halfLength, halfWidth) * 1.5;
    validateWidth(halo);
    let radius = halfLength, lateral = halfWidth;
    for (const { span, from, tangent, normal, first, last } of pieces) {
      const size = span.end - span.offset;
      const chunks = Math.ceil(size / 1.5);
      for (let chunk = 0; chunk < chunks; chunk++) {
        const lower = chunk / chunks, upper = (chunk + 1) / chunks;
        const corners = [];
        for (const progress of [lower, upper]) {
          const centre = from.map((value, axis) => value + span.direction[axis] * size * progress);
          const bank = first.map((value, axis) => value + (last[axis] - value) * progress);
          for (const offset of [-halfRoad, halfRoad]) for (const x of [-halfLength, halfLength]) {
            for (const y of [-halfWidth, halfWidth]) {
              corners.push({ offset, position: centre.map((value, axis) => value + bank[axis] * offset + tangent[axis] * x + normal[axis] * y) });
            }
          }
        }
        for (const target of pieces) {
          let minAlong = Infinity, maxAlong = -Infinity, minAcross = Infinity, maxAcross = -Infinity, deviation = 0;
          for (const { offset, position } of corners) {
            const delta = minus(position, target.from);
            const along = dot(delta, target.tangent), across = dot(delta, target.normal);
            minAlong = Math.min(minAlong, along);
            maxAlong = Math.max(maxAlong, along);
            minAcross = Math.min(minAcross, across);
            maxAcross = Math.max(maxAcross, across);
            deviation = Math.max(deviation, Math.abs(across - offset));
          }
          // The corner hull must stay inside the validated strip, apart from the two terminal caps.
          // Otherwise a body could reach a nonlocal part of the road from outside the station map.
          for (const edge of [-halo, halo]) {
            requireValid(edge < minAcross - EPS || edge > maxAcross + EPS ||
              !sectionRange(target, minAlong, maxAlong, edge, edge, halo),
            `Emergency ribbon ${id} cannot enclose this vehicle's swept width`);
          }
          const range = sectionRange(target, minAlong, maxAlong, minAcross, maxAcross, halo);
          if (!range) continue;
          radius = Math.max(radius, range.until - span.offset - size * lower, span.offset + size * upper - range.from);
          lateral = Math.max(lateral, deviation);
        }
      }
    }
    return { radius, lateral };
  }

  function obstacleInterval({ x, y, ux, uy, halfLength, halfWidth }) {
    let from = Infinity, until = -Infinity;
    for (const piece of pieces) {
      const delta = minus([x, y], piece.from);
      const along = dot(delta, piece.tangent), across = dot(delta, piece.normal);
      const lengthAxis = [ux, uy], widthAxis = [-uy, ux];
      const axialRadius = halfLength * Math.abs(dot(lengthAxis, piece.tangent)) + halfWidth * Math.abs(dot(widthAxis, piece.tangent));
      const normalRadius = halfLength * Math.abs(dot(lengthAxis, piece.normal)) + halfWidth * Math.abs(dot(widthAxis, piece.normal));
      const range = sectionRange(piece, along - axialRadius, along + axialRadius, across - normalRadius, across + normalRadius, halfRoad);
      if (!range) continue;
      from = Math.min(from, range.from);
      until = Math.max(until, range.until);
    }
    // A conservative strip hit at an end cap must not disappear from road occupancy.
    return from < until ? { from, until } : { from: 0, until: spans.at(-1).end };
  }
  return { extent, obstacleInterval, chart: run };
}
