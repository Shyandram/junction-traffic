// The static site (GitHub Pages or any plain HTTP server): no Studio server, no C++ core service, no third-party requests.
// The export marks the page with <meta name="junction-mode" content="static"> (scripts/static-studio-files.mjs). Everything that is
// specific to that mode is behind isStaticSite(), so the server-backed Studio never runs any of it.

export const STATIC_REASON = "Run Studio locally";
// Paths that only the Studio server answers. A static page must never send one of them.
const SERVER_PATHS = ["/studio-api/", "/core/", "/core"];

export const isStaticSite = () => document.querySelector('meta[name="junction-mode"]')?.content === "static";

// Where 「怎麼在本機執行」 lives. The Pages build sets it (../#start); a plain static export has no such page, so there is no link.
export const installUrl = () => document.querySelector('meta[name="junction-install-url"]')?.content || null;

// Wraps fetch so that a request for a server path fails at once, with the plain reason, instead of leaving the page (a 404 from the
// host, or a call to some other path of the same host). Every blocked URL is listed in window.__junctionStaticBlocked, which the browser
// check reads: a screen that reaches for the server is a dead end to fix, not something to hide.
export function blockServerRequests(target = globalThis) {
  const original = target.fetch?.bind(target);
  const blocked = target.__junctionStaticBlocked = [];
  target.fetch = (input, init) => {
    const url = new URL(typeof input === "string" ? input : input?.url ?? String(input), target.location?.href ?? "http://localhost/");
    const path = url.pathname;
    if (url.origin === target.location?.origin && SERVER_PATHS.some(prefix => path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`))) {
      blocked.push(path);
      return Promise.reject(new TypeError(STATIC_REASON));
    }
    return original(input, init);
  };
  return blocked;
}
