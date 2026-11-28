// Browser stub for node:path (see node-fs-promises.ts).
export const join = (...parts: string[]): string => parts.join('/').replace(/\/+/g, '/');
export default { join };
