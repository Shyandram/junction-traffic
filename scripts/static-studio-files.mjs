// The static Studio: browser files of studio/, physics/ and library/ as a package that any plain HTTP server can host (no Studio
// server behind it). Used by export-website.mjs (a zip-able folder) and build-pages.mjs (the Pages site). The Studio page carries
// <meta name="junction-mode" content="static">; main.js then runs the browser sandbox and the recordings and leaves out everything
// that needs the server (studio/js/static-mode.js).
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../", import.meta.url));
export const studioRedirect = `<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="refresh" content="0; url=studio/index.html">
  <title>Junction Studio</title>
</head>
<body><a href="studio/index.html">開啟 Junction Studio</a></body>
</html>
`;

// The how-to clips the public site shows (studio/media/README.md lists which ones are fit for it: no local file names on screen).
export const PUBLIC_CLIPS = Object.freeze(["explain-pipeline", "explain-scales", "real-place", "draw-road", "region-select"]);
// Clips of group "carla" (Junction replays rendered in CARLA, port/carla/tools/render_clip.py) are public when clips.json says `"public": true`.
// They go to the landing page's CARLA section; the Studio's own 怎麼用 list does not show them (see studioClips).
export const CARLA_GROUP = "carla";
const CLIP_EXTENSIONS = ["webm", "mp4", "jpg"];

// The public clips as listed in studio/media/clips.json: the how-to clips in PUBLIC_CLIPS order, then the public CARLA clips in file order.
export async function publicClips() {
  const list = JSON.parse((await sourceFile("studio/media/clips.json")).toString("utf8")).clips;
  const howto = PUBLIC_CLIPS.map(id => {
    const clip = list.find(row => row.id === id);
    if (!clip) throw new Error(`studio/media/clips.json has no clip ${id}`);
    return clip;
  });
  return [...howto, ...list.filter(clip => clip.group === CARLA_GROUP && clip.public === true && !PUBLIC_CLIPS.includes(clip.id))];
}

// The public clips that belong in the Studio's own 怎麼用 list (everything but the CARLA clips).
export async function studioClips() {
  return (await publicClips()).filter(clip => clip.group !== CARLA_GROUP);
}

export async function requireSourceDirectory(directory) {
  const sourceDirectory = join(root, directory);
  if (!(await lstat(sourceDirectory)).isDirectory()) {
    throw new Error(`expected an export source directory: ${directory}`);
  }
  return sourceDirectory;
}

async function browserScripts(directory, recursive = true) {
  const paths = [];
  const sourceDirectory = await requireSourceDirectory(directory);
  for (const entry of await readdir(sourceDirectory, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory() && recursive) {
      paths.push(...await browserScripts(path));
    } else if (entry.isFile() && entry.name.endsWith(".js") && !entry.name.endsWith(".test.js")) {
      paths.push(path);
    }
  }
  return paths;
}

export async function sourceFile(source) {
  const path = join(root, source);
  if (!(await lstat(path)).isFile()) throw new Error(`expected a regular export source file: ${source}`);
  return readFile(path);
}

// Files of the static Studio as [{ path, source, body }], sorted by path.
// prefix: a folder for the whole set (the introduction keeps it under demo/).
// meta: more <meta name content> tags for studio/index.html (the Pages build sets junction-install-url and junction-replays).
// media: "inside" puts the public clips and a clips.json that lists them under studio/media/ (the start page's 怎麼用 section reads it);
// "outside" writes only that clips.json, with paths that climb to a media/ folder beside studio/ (the Pages site keeps one copy for
// the landing page and the Studio); false leaves the clips out (the section then shows its text steps only, after one failed request).
// redirect: false leaves out the root index.html that sends a visitor to studio/ (the Pages site has its own landing page there).
export async function staticStudioFiles({ prefix = "", meta = {}, redirect = true, media = "inside" } = {}) {
  await requireSourceDirectory("studio");
  const paths = new Map();
  if (redirect) paths.set(`${prefix}index.html`, null);
  for (const path of ["studio/index.html", "studio/studio.css", "studio/map.css", "studio/builder.css", "studio/shell.css"]) paths.set(`${prefix}${path}`, path);
  for (const path of [
    ...await browserScripts("studio/js"),
    ...await browserScripts("studio/sandbox"),
    ...await browserScripts("physics", false),
    ...await browserScripts("library"),
  ]) paths.set(`${prefix}${path}`, path);

  // Only a public export supplies this manifest. Never enumerate a private asset directory.
  const assetList = "studio/assets/public-assets.json";
  const assets = await sourceFile(assetList).then(data => JSON.parse(data), error => {
    if (error.code === "ENOENT") return {};
    throw error;
  });
  for (const path of Object.keys(assets)) {
    if (!/^studio\/assets\/(street|textures|meshes)\/[\w-]+\.\w+$/.test(path)) throw new Error(`invalid public asset: ${path}`);
    paths.set(prefix + path, path);
  }
  const clips = media ? await studioClips() : [];
  const mediaFiles = new Map();
  if (media === "inside") for (const clip of clips) for (const extension of CLIP_EXTENSIONS) mediaFiles.set(`${prefix}studio/media/${clip.id}.${extension}`, `studio/media/${clip.id}.${extension}`);
  for (const [path, source] of mediaFiles) paths.set(path, source);
  const clipsJson = () => {
    const below = media === "outside" ? "../media/" : "media/";
    const move = value => (typeof value === "string" ? value.replace(/^media\//u, below) : value);
    return Buffer.from(`${JSON.stringify({ clips: clips.map(clip => ({ ...clip, file: move(clip.file), poster: move(clip.poster), mp4: move(clip.mp4) })) }, null, 2)}\n`);
  };
  if (media) paths.set(`${prefix}studio/media/clips.json`, "studio/media/clips.json");

  return Promise.all([...paths.keys()].sort().map(async path => {
    const source = paths.get(path);
    let body = source === null ? Buffer.from(studioRedirect) : source === "studio/media/clips.json" ? clipsJson() : await sourceFile(source);
    if (Object.hasOwn(assets, source) && createHash("sha256").update(body).digest("hex") !== assets[source]) {
      throw new Error(`changed public asset: ${source}`);
    }
    if (source === "studio/index.html") {
      const studioHtml = body.toString("utf8");
      const tags = Object.entries(meta).map(([name, content]) => {
        if (!/^junction-[a-z-]+$/u.test(name) || /["<>&]/u.test(content)) throw new Error(`bad meta tag: ${name}`);
        return `  <meta name="${name}" content="${content}">\n`;
      }).join("");
      const staticHtml = studioHtml.replace("</head>", `  <meta name="junction-mode" content="static">\n${tags}</head>`);
      if (staticHtml === studioHtml) throw new Error("Studio entry point has no closing head tag");
      body = Buffer.from(staticHtml);
    }
    return { path, source, body };
  }));
}

// Writes files ({ path, body }) into a new directory (an old export or unrelated files must not enter the package).
export async function writeFiles(files, output) {
  await mkdir(dirname(output), { recursive: true });
  await mkdir(output);
  for (const file of files) {
    const destination = join(output, file.path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, file.body);
  }
}
