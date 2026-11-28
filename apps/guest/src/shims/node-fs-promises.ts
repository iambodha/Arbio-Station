// Browser stub: @arbio-station/tickets re-exports a data-pack loader that reads files with
// node:fs. The web app never calls it; this keeps the barrel import from crashing the page.
export const readFile = (): Promise<never> => Promise.reject(new Error('node:fs is not available in the browser'));
export default { readFile };
