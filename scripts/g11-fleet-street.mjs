// Fixed display samples. The same occupants and vehicle dimensions in each edition.
// Run on a test server with Chromium: node scripts/g11-fleet-street.mjs OUT [TW GB US JP]
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { launch } from "./demo-cdp.mjs";

const [out, ...markets] = process.argv.slice(2);
if (!out) throw new Error("give a directory for the street pictures");
const samples = { TW:[25.01,121.31], GB:[51.49,-0.23], US:[41.86,-87.67], JP:[35.67,139.77] };
const marketList = markets.length ? markets : Object.keys(samples);
for (const code of marketList) assert.ok(Object.hasOwn(samples,code),code);

// A queue on either side of an imaginary urban street. The coordinates only choose
// a regional style. Nothing here is a surveyed street, a measured mix or a traffic run.
function street(code) {
  const [lat,lon] = samples[code], left = code === "GB" || code === "JP", side = left ? 1 : -1;
  const coordinate_frame = { axes:"ENU", origin:{lat,lon,elevation_m:0}, projection:"WGS84-ECEF-ENU-local-layout-height" };
  const lanes = [], agents = [], buildings = [], sidewalks = [], lamps = [], trees = [];
  for (const dir of [1,-1]) {
    const edge = dir*side;
    for (const [y,width_m] of [[1.75,3.5],[5.25,3.5],[7.95,1.9]]) {
      lanes.push({ id:"line-"+dir+"-"+y, width_m, centerline_m:[[-108*dir,edge*y,0],[108*dir,edge*y,0]] });
    }
    sidewalks.push({ line:[[-104,edge*10.74],[104,edge*10.74]], width:3.5 });
    for (let i = -7; i < 7; i++) {
      const x = i*14;
      if (dir > 0 && x >= -14 && x <= 28) continue;
      const levels = 2 + (i+8+(dir+1))%4;
      const footprint = [[x,13],[x+13.8,13],[x+13.8,23],[x,23]].map(([a,b]) => [a,edge*b]);
      if (edge < 0) footprint.reverse();
      buildings.push({ id:100 + dir*25 + i, footprint, levels, kind:"apartments", min_height:0,
        height:3.3*levels, variation:((i+8)*13+(dir+1)*5)%29/29 });
      if (i%2 === 0) lamps.push({position:[x+1.7,edge*9.55]});
      trees.push({ position:[x+8.4,edge*11.8], height:5.2+levels*0.43, seed:(i+9)/18, mapped:true });
    }
  }
  function add(dir, x, y, kind, length_m, width_m, height_m) {
    const type = kind.split(".")[0], person = type === "pedestrian";
    agents.push({ id:"street-"+agents.length, type, variant:kind.includes(".") ? kind : undefined,
      length_m, width_m, height_m, valid:true, position_m:[x,dir*side*y,person ? 0.13 : 0],
      yaw_rad:dir === 1 ? 0 : Math.PI, velocity_mps:[0,0,0] });
  }
  for (const x of [4.6,-2,-8.4,-14.9,-21.5,-28.2]) add(1,x,1.75,"car",4.5,1.8,1.53);
  add(1,4,5.25,"car.suv",4.46,1.825,1.62);
  add(1,-2.3,5.25,"car.sedan",4.63,1.78,1.435);
  add(1,-8.7,5.25,"car.van",4.165,1.685,1.955);
  add(1,-18.8,5.25,"bus",12,2.5,3.28);
  add(1,-29.6,5.25,"car",4.5,1.8,1.53);
  for (const x of [5.3,1.2,-3.1,-7.6]) add(1,x,7.95,"motorcycle",1.86,0.72,1.1);
  add(1,-12,7.95,"bicycle.standard",1.8,0.60,1.1);
  add(1,-16,7.95,"bicycle.e_bike",1.8,0.60,1.1);
  for (const x of [-28.5,-20.8,-13.7,-7.2,0.3,7.2]) add(-1,x,1.75,"car",4.5,1.8,1.53);
  add(-1,-25,5.25,"bus",12,2.5,3.28);
  add(-1,-11.2,5.25,"heavy_vehicle",10.5,2.49,3.3);
  add(-1,-0.6,5.25,"car",4.5,1.8,1.53);
  add(-1,6.1,5.25,"car.van",4.165,1.685,1.955);
  for (const x of [-22,-12.3,-8.1,-4,1.1,3,8]) add(-1,x,10.5,"pedestrian",0.42,0.58,1.74);
  const map = { topology_version:"1", coordinate_frame, import_metadata:{driving_side:left?"left":"right"},
    lanes, movements:[], signal_groups:[], stop_lines:[] };
  return { code, side, map, scenery:{ buildings, sidewalks, lamps, trees }, agents };
}

await mkdir(out,{ recursive:true });
const page = await launch({ cameraOnly:true, width:1280, height:720 });
try {
  await page.send("Page.navigate",{ url:page.base+"/camera.html" });
  await page.until(() => page.evaluate(() => !!globalThis.cameraPage),"camera page",60000);
  await page.evaluate(async () => {
    const { Renderer } = await import("/js/render/renderer.js");
    const { loadStudioMeshes } = await import("/js/render/mesh-assets.js");
    const canvas = document.createElement("canvas");
    Object.assign(canvas.style,{ width:"1280px",height:"720px" });
    document.body.append(canvas);
    const r = new Renderer(canvas);
    r.setQuality("high");
    r.setTier("detailed");
    if (!r.setRealism(true)) throw new Error(r.realismError);
    const store = await loadStudioMeshes();
    r.setMeshAssets(store);
    globalThis.queueView = async ({code,side,map,scenery,agents}) => {
      r.setScenery(null);
      r.setScene({ type:"scene", protocol_version:1, manifest:{ schema_version:"0.1", scenario_id:"street",
        site_id:"street", coordinate_frame:map.coordinate_frame, step_ns:1e8, duration_ticks:1 }, map },{ showGuides:false });
      if (r.country !== code || r.leftTraffic !== (side === 1)) throw new Error("wrong market "+r.country+" expected "+code);
      r.setScenery(scenery);
      r.finishScenery();
      const until = Date.now()+60000;
      const layers = [r.surfaces, r.surfaces.walls, r.street];
      while (layers.some(layer => ["idle","loading"].includes(layer.state))) {
        if (Date.now()>until) throw new Error("scenery failed to load "+layers.map(l => l.state));
        await new Promise(done => setTimeout(done,25));
      }
      if (layers.some(l => l.state !== "ready")) throw new Error("missing scenery "+layers.map(l => l.state));
      for (const a of agents) r.meshFor(a);
      await Promise.all(store.pending.values());
      const entries = agents.map(a => {
        const mesh = r.meshFor(a);
        if (!mesh) throw new Error("missing "+a.id+" "+(a.variant ?? a.type));
        return { id:a.id, kind:a.variant ?? a.type, length_m:a.length_m, position_m:a.position_m, yaw_rad:a.yaw_rad, mesh:mesh.key };
      });
      globalThis.streetPicture = angle => {
        const wide = angle === "wide", night = angle === "night";
        Object.assign(r.camera,{ mode:"orbit", held:null, target:wide ? [-6,side*0.7,0.95] : [0.3,side*3.8,1.15],
          distance:wide ? 32 : 17.4, yaw:side*(wide ? 0.78 : 0.53), pitch:wide ? 0.49 : 0.24 });
        r.render({ agents, colorMode:"natural", timeNs:2e8, timeOfDay:night ? 21 : 10, signals:{}, showShadows:true, layers:{} });
        const seen = [...r.near.models.values()].filter(e => e.agents.length).map(e => e.asset.key);
        if (r.stats.awaited || r.gl.getError() || !r.stats.drawn) throw new Error("incomplete view "+code);
        return { seen, drawn:r.stats.drawn, png:canvas.toDataURL("image/png").split(",")[1] };
      };
      return entries;
    };
  });
  const record = {};
  for (const code of marketList) {
    const entries = await page.evaluate(input => globalThis.queueView(input),street(code));
    for (const angle of ["day","wide","night"]) {
      const { png, ...data } = await page.evaluate(a => globalThis.streetPicture(a),angle);
      const name = code+"-"+angle;
      record[name] = { ...data,entries };
      await writeFile(join(out,name+".png"),Buffer.from(png,"base64"));
      console.log(name,entries.length,data.drawn,data.seen.join(" "));
    }
  }
  assert.deepEqual(page.exceptions,[]);
  await writeFile(join(out,"review.json"),JSON.stringify(record,null,2)+"\n");
} finally {
  await page.close();
}
