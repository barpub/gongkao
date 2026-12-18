import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Database } from './model.js';

export const defaultStorePath = fileURLToPath(new URL('../data/store.json', import.meta.url));

async function save(file: string, data: Database) {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600, flush: true });
    await rename(temp, file);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

export class JsonStore {
  private pending: Promise<void> = Promise.resolve();

  private constructor(private readonly file: string, private state: Database) {}

  static async open(file: string, seed: () => Database): Promise<JsonStore> {
    await mkdir(dirname(file), { recursive: true });
    let data: Database;
    try {
      data = JSON.parse(await readFile(file, 'utf8'));
      if (data.schema !== 'kaogong-store/v1' || !Array.isArray(data.catalog) || !Array.isArray(data.accounts)) {
        throw new Error('数据文件格式无效，请检查 store.json');
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      data = seed();
      await save(file, data);
    }
    return new JsonStore(file, data);
  }

  get data(): Database {
    return this.state;
  }

  // Mutations run in order. Readers see the previous snapshot until rename succeeds.
  update<T>(mutate: (draft: Database) => T): Promise<T> {
    const operation = this.pending.then(async () => {
      const draft = structuredClone(this.state);
      const result = mutate(draft);
      await save(this.file, draft);
      this.state = draft;
      return result;
    });
    this.pending = operation.then(() => {}, () => {});
    return operation;
  }

  async drain() {
    await this.pending;
  }
}
