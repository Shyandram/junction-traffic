import createCore from "./core/engine.mjs";
import { summarise } from "./frames.mjs";

// A fresh worker and virtual filesystem per run isolate C++ state and allow cancellation.
self.onmessage = async ({ data: key }) => {
  try {
    const lines = [];
    const [core, bundle] = await Promise.all([
      createCore({noInitialRun:true, print: line => lines.push(line), printErr: line => console.warn(line)}),
      fetch("./core/inputs.json").then(response => response.json()),
    ]);
    if (!Object.hasOwn(bundle.cases,key)) throw Error("Unsupported scenario");
    core.FS.mkdir("/run");
    for (const [file, index] of Object.entries(bundle.cases[key])) {
      if (!/^[a-z]+\.json$/.test(file)) throw Error("Invalid input");
      core.FS.writeFile("/run/" + file, bundle.files[index]);
    }
    const status = core.callMain(["/run", "--record-stride", "4"]);
    if (status) throw Error("Core exited with code " + status);
    self.postMessage({run:summarise(lines), recording:new Blob([lines.join("\n"),"\n"],{type:"application/x-ndjson"})});
  } catch (error) {
    self.postMessage({error: String(error)});
  }
};
