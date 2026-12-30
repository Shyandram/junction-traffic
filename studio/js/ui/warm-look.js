// The first real place opened otherwise waits a second for the realistic view's vehicle templates and shaders. They are made
// here while the page is idle. The realistic view is switched off again; the detail tier stays raised, because going back to
// the lower one would throw the templates away (a plain view opened next builds its own again). -> whether it was done
export function warmRealLook(renderer, { look, busy }) {
  if (busy || !look.realism || !renderer.setRealism) return false;
  renderer.setTier(look.tier);
  if (renderer.setRealism(true)) renderer.setRealism(false);
  return true;
}
