// The surroundings of a real place, read before its roads are built, so that the roads are built once and with them.
// take(path, scene, at) starts the read and answers { ready: false } until it is there, then { ready, data } or
// { ready, error } until take.drop(): whoever uses it drops it, and nothing else is kept. Asked for another place, or after
// the drop, the files are read again. `read` is the load itself, for one who stops waiting for it frame by frame.
export const READ_WAIT_MS = 8000, MESH_WAIT_MS = 3000;

// What a frame does with a read: "wait", "build" with what was read, or "bare": show the roads without it and put it in
// when it comes. A vehicle mesh that does not come holds a finished read for MESH_WAIT_MS at the most.
export function readStep(read, vehiclesIn, now) {
  read.since ??= now;
  if (!read.ready) return now - read.since < READ_WAIT_MS ? "wait" : "bare";
  if (vehiclesIn) return "build";
  read.heldSince ??= now;
  return now - read.heldSince < MESH_WAIT_MS ? "wait" : "build";
}

export function readAhead(load) {
  let current = null;
  const take = (path, scene, at) => {
    if (current?.path !== path || current.at !== at) {
      const mine = current = { path, at, ready: false };
      mine.read = Promise.resolve().then(() => load(path, scene));
      mine.read.then(data => { mine.data = data; }, error => { mine.error = error; })
        .then(() => { mine.ready = true; });
    }
    return current;
  };
  take.drop = () => { current = null; };
  return take;
}
