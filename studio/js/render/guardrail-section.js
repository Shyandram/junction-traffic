// Stamped W-beam sheet, in fractions of the containing width and beam height.
// Each crown and the trough are preserved as the cross-section is refined.
const outline = [
  [0.12, 0.56], [0.30, 0.57], [0.47, 0.62], [0.50, 0.67], [0.38, 0.72],
  [0.03, 0.76], [0.03, 0.80], [0.38, 0.84], [0.50, 0.89], [0.47, 0.94],
  [0.30, 0.99], [0.12, 1.00],
].map(([offset, z]) => [offset - 0.21, (z - 0.56) / 0.44]);

export const GUARDRAIL_PANEL_BOTTOM = 0.56;
export const GUARDRAIL_PANEL_THICKNESS = 0.016;

function sampleProfile(points) {
  const last = points.length - 1;
  const spans = points.slice(1).map((point, i) => point[1] - points[i][1]);
  const gradients = spans.map((span, i) => (points[i + 1][0] - points[i][0]) / span);
  const tangents = points.map((_, i) => {
    if (i === 0 || i === last) return gradients[i === 0 ? 0 : last - 1];
    const left = gradients[i - 1], right = gradients[i];
    if (left * right <= 0) return 0;
    const leftSpan = spans[i - 1], rightSpan = spans[i];
    const a = leftSpan + 2 * rightSpan, b = 2 * leftSpan + rightSpan;
    return (a + b) / (a / left + b / right);
  });
  const samples = [];
  for (let i = 0; i < last; i++) {
    const [offset, z] = points[i];
    const [nextOffset] = points[i + 1];
    const span = spans[i];
    const midpoint = (offset + nextOffset) / 2 + span * (tangents[i] - tangents[i + 1]) / 8;
    const gradient = 1.5 * gradients[i] - (tangents[i] + tangents[i + 1]) / 4;
    samples.push([offset, z, tangents[i]], [midpoint, z + span / 2, gradient]);
  }
  samples.push([...points[last], tangents[last]]);
  return samples;
}

export const GUARDRAIL_PANEL_FACE = sampleProfile(outline);

export function guardrailSection(width, base, top) {
  const front = GUARDRAIL_PANEL_FACE.map(([y, z]) => [y * width, base + (top - base) * z]);
  return front.concat([...front].reverse().map(([y, z]) => [y - width * GUARDRAIL_PANEL_THICKNESS, z]));
}
