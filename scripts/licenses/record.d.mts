import type { Plugin } from 'vite';
export declare const RECORD_DIR: string;
export declare function normalizeId(id: string, root?: string): string;
export declare function recordRendererModules(): Plugin;
export declare function recordElectronModules(results: unknown[], builder: { tool: string; version: string }): void;
