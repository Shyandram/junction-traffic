// What the ground and wall texture sets share: layer numbers, fetching, and uploading a little per frame.
export const LAYER = { asphalt: 0, concrete: 1, paving: 2, flags: 3, grass: 4, soil: 5 };

export async function picture(url) {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
  return createImageBitmap(await answer.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
}

// A layer's colour and relief pictures, or null if either cannot be had: one bad file costs its own layer only.
export async function layerPictures(base, name) {
  const results = await Promise.allSettled([picture(`${base}/${name}_c.jpg`), picture(`${base}/${name}_n.jpg`)]);
  const failed = results.find(result => result.status === "rejected");
  if (!failed) return results.map(result => result.value);
  console.info(`Texture layer ${name} unavailable:`, failed.reason);
  return null;
}

// await pace() before a piece of GPU work: the first call, and any call after `budget` ms of work, waits for the next frame.
export function pacer(budget = 8) {
  let started = -Infinity;
  return async () => {
    if (performance.now() - started < budget) return;
    await new Promise(done => requestAnimationFrame(() => done()));
    started = performance.now();
  };
}
