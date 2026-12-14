export const BUILDER_VERSION: string;
export const TEMPLATES: Record<string, { sha256: string; calls: number }>;
export function patchTemplate(name: string, content: Buffer): string;
export function applyNoWinShell(projectDir: string, config: unknown): Promise<void>;
