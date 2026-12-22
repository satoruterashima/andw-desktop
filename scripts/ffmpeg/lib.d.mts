export interface FfmpegPin { electron: string; asset: string; url: string; zipSize: number; zipSha256: string; dllSize: number; dllSha256: string; replacesDllSha256: string }
type Download = (url: string, init?: { redirect?: 'follow' }) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>;
export function loadPin(root: string): FfmpegPin;
export function zipEntry(zip: Buffer, name: string): Buffer;
export function pinnedDll(root: string, options?: { download?: Download }): Promise<Buffer>;
export function replaceFfmpeg(root: string, appDir: string, options?: { download?: Download }): Promise<string[]>;
export function verifyFfmpeg(root: string, appDir: string): string[];
