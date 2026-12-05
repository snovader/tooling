/**
 * Node's `fs`, the default export of `node:fs`, which the hooks read files
 * through, so that they see what a preloaded script patched in, as Yarn PnP
 * does. The hooks read its functions when they call them.
 *
 * It's taken from `process.getBuiltinModule()` rather than imported, and the
 * modules use the global `process`: a process's first ESM import of
 * `node:fs` and `node:process` took about 2.9 ms, which was most of the time
 * to import an entry point. Node has loaded both already, and only creates
 * the ESM modules on an import.
 *
 * The annotation lets rolldown leave it out of a bundle that reads no file.
 */
// oxlint-disable-next-line no-inline-comments -- an annotation must precede the call
export const fs = /* @__PURE__ */ process.getBuiltinModule('node:fs');
