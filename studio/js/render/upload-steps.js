// A buffer of many megabytes sent in one call holds the page for tenths of a second; sent in pieces it fits between frames.
// One piece a frame: several at once fill the way to the graphics process, and the call then waits.
import { NEXT_FRAME } from "./deferred.js";

export const UPLOAD_PIECE = 1 << 18; // floats: a megabyte

export function* uploadSteps(gl, buffer, array) {
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, array.byteLength, gl.STATIC_DRAW);
  yield NEXT_FRAME;
  for (let from = 0; from < array.length; from += UPLOAD_PIECE) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer); // a frame between the steps binds its own
    gl.bufferSubData(gl.ARRAY_BUFFER, from * 4, array, from, Math.min(UPLOAD_PIECE, array.length - from));
    yield NEXT_FRAME;
  }
}
