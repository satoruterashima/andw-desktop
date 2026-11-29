/**
 * Per-root user metadata (categories/tags) in `<userData>/metadata/<rootKey>.json`.
 * rootKey = hash of the root's real path: the metadata belongs to this PC's
 * ANDW, is never written into the user's folder, and a moved/renamed folder is
 * treated as a different root (documented limitation, ADR-024).
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { EMPTY_METADATA, sanitizeMetadata, type RootMetadata } from '../shared/metadata';

export function rootKeyOf(realRoot: string): string {
  return createHash('sha256').update(realRoot.toLowerCase()).digest('hex').slice(0, 16);
}

export class MetadataStore {
  private writing: Promise<void> = Promise.resolve();
  constructor(private readonly dir: string) {}

  private fileFor(rootKey: string): string {
    if (!/^[0-9a-f]{16}$/.test(rootKey)) throw new Error('invalid root key');
    return path.join(this.dir, `${rootKey}.json`);
  }

  async get(rootKey: string): Promise<RootMetadata> {
    const file = this.fileFor(rootKey);
    try {
      return sanitizeMetadata(JSON.parse(await fs.readFile(file, 'utf8')));
    } catch {
      // Missing or corrupt: start empty (a corrupt file is overwritten on the next save).
      return EMPTY_METADATA;
    }
  }

  async set(rootKey: string, input: unknown): Promise<RootMetadata> {
    const clean = sanitizeMetadata(input);
    const file = this.fileFor(rootKey);
    const body = JSON.stringify(clean, null, 2);
    const job = this.writing.then(async () => {
      await fs.mkdir(this.dir, { recursive: true });
      const tmp = `${file}.tmp`;
      await fs.writeFile(tmp, body, 'utf8');
      await fs.rename(tmp, file);
    });
    // The queue survives a failed write (the next save can still succeed)…
    this.writing = job.catch(() => undefined);
    // …but THIS save reports its own failure, so the renderer can tell the user instead of claiming "saved".
    await job;
    return clean;
  }
}
