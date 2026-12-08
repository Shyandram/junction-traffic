const runtime = globalThis.process;
const addonPath = runtime?.versions?.node ? runtime.env.JUNCTION_NATIVE_CORE : undefined;

// Node 24 provides synchronous access to these built-ins. Browsers need neither
// the addon nor a Node module import to use the JavaScript physics implementation.
export const nativeCore = addonPath
  ? runtime.getBuiltinModule("module").createRequire(import.meta.url)(runtime.getBuiltinModule("path").resolve(addonPath))
  : null;
