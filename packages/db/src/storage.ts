import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, unlink, realpath, lstat } from 'node:fs/promises';
import { dirname, isAbsolute, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Kysely } from 'kysely';
import type { DB } from './types.js';

export class Storage {
  readonly root: string;
  constructor(root: string, private readonly db?: Kysely<DB>) {
    this.root = resolve(root);
  }

  withDatabase(db: Kysely<DB>) {
    return new Storage(this.root, db);
  }

  private async path(relativePath: string, create = true): Promise<string> {
    if (!relativePath || isAbsolute(relativePath)) throw new Error('Caminho de arquivo inválido.');
    const parts = relativePath.split(/[\\/]/);
    if (parts.some((part) => part === '..' || !part || part.includes(':')))
      throw new Error('Caminho de arquivo inválido.');
    const target = resolve(this.root, relativePath);
    if (!target.startsWith(this.root + sep)) throw new Error('Caminho de arquivo inválido.');
    if (create) {
      await mkdir(this.root, { recursive: true });
      let directory = dirname(target);
      while (directory !== this.root) {
        try {
          if ((await lstat(directory)).isSymbolicLink())
            throw new Error('Links simbólicos não são permitidos no armazenamento.');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        directory = dirname(directory);
      }
      await mkdir(dirname(target), { recursive: true });
    }
    return target;
  }

  async write(relativePath: string, stream: Readable): Promise<string> {
    const target = await this.path(relativePath, true);
    await pipeline(stream, createWriteStream(target));
    return relativePath;
  }

  async writeAtomic(relativePath: string, stream: Readable): Promise<void> {
    const target = await this.path(relativePath, true);
    const pending = `${target}.${randomUUID()}.partial`;
    try {
      await pipeline(stream, createWriteStream(pending, { flags: 'wx' }));
      await rename(pending, target);
    } finally {
      await unlink(pending).catch(() => undefined);
    }
  }

  async read(relativePath: string): Promise<Readable> {
    const target = await this.path(relativePath, false);
    return createReadStream(target);
  }

  async exists(relativePath: string): Promise<boolean> {
    try {
      const target = await this.path(relativePath, false);
      await lstat(target);
      return true;
    } catch {
      return false;
    }
  }

  async remove(relativePath: string): Promise<void> {
    const target = await this.path(relativePath, false);
    await unlink(target);
  }

  async url(relativePath: string): Promise<string> {
    return `/api/storage/${relativePath}`;
  }
}
