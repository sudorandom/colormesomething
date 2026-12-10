/// <reference types="vite/client" />

declare const __APP_VERSION__: string | undefined;
declare const __APP_COMMIT__: string | undefined;
declare const __APP_PACKAGE_VERSION__: string | undefined;
declare const __APP_BUILD_NUMBER__: string | undefined;
declare const __INCLUDE_POKEMON__: boolean | undefined;
declare const __ENABLE_WEB_ANALYTICS__: boolean | undefined;

declare module 'virtual:external-catalogs' {
  import type { ColoringSheet } from './types/sheets';
  export const openArchiveSheets: ColoringSheet[];
  export const pastelkiSheets: ColoringSheet[];
  export const pokemonSheets: ColoringSheet[];
  export const legacyCardSheets: ColoringSheet[];
}

declare module 'pdfjs-dist/legacy/build/pdf.worker.min.mjs' {
  export const WorkerMessageHandler: unknown;
}
