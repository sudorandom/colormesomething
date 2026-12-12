export interface RouteSeoMeta {
  canonicalPath: string;
  title: string;
  description: string;
  heading: string;
  noindex: boolean;
}

export interface WorkerEnv {
  ASSETS: {
    fetch(request: Request): Promise<Response>;
  };
}

export function resolveLegacyRedirect(urlString: string): string | null;
export function humanizeSheetId(rawId: string): string;
export function buildRouteSeoMeta(pathname: string): RouteSeoMeta;
export function extractSheetPathsFromSitemap(xmlText: string): string[];
export function selectRelatedSheetPaths(
  canonicalPath: string,
  sheetPaths: string[],
  sheetIndexMap: Map<string, number>,
): string[];
export function rewriteSpaHtml(
  html: string,
  pathname: string,
  sheetPaths?: string[],
  sheetIndexMap?: Map<string, number>,
): string;

declare const worker: {
  fetch(request: Request, env: WorkerEnv): Promise<Response>;
};

export default worker;
