import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseChunked, stringifyChunked } from '@discoveryjs/json-ext';
import type { Database } from './model.js';

export const defaultStorePath = fileURLToPath(new URL('../data/store.json', import.meta.url));
const CHUNK_BYTES = 256 * 1024;
const ACTIVITY_THRESHOLD = 4 * 1024 * 1024;

interface ActivitySnapshot {
  base: string;
  accounts: Database['accounts'];
  analytics?: Database['analytics'];
  views: number[];
}

// Intern repeated paths and links per course. Each episode keeps independently editable records.
function shareHandoutStrings(data: Database) {
  for (const { course } of data.catalog) {
    const strings = new Map<string, string>();
    function intern(value: string) {
      const match = strings.get(value);
      if (match !== undefined) return match;
      strings.set(value, value);
      return value;
    }
    for (const episode of course.episodes) {
      for (const file of episode.handoutFiles ?? []) {
        file.name = intern(file.name);
        if (file.folderPath) file.folderPath = intern(file.folderPath);
        if (file.transferUrl) file.transferUrl = intern(file.transferUrl);
        if (file.matchReason) file.matchReason = intern(file.matchReason);
      }
      for (const link of episode.handoutLinks) link.url = intern(link.url);
    }
  }
}

async function atomicWrite(file: string, contents: string | Iterable<Buffer>) {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, contents, { flag: 'wx', mode: 0o600, flush: true });
    await rename(temp, file);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

// A snapshot applies only to the exact v1 file it was written against. A crash after
// replacing store.json but before removing the snapshot cannot replay old activity.
async function save(file: string, data: Database) {
  const hash = createHash('sha256');
  let size = 0;
  function* chunks() {
    for (const text of stringifyChunked(data, { highWaterMark: CHUNK_BYTES })) {
      const chunk = Buffer.from(text);
      hash.update(chunk);
      size += chunk.length;
      yield chunk;
    }
  }
  await atomicWrite(file, chunks());
  return size >= ACTIVITY_THRESHOLD ? hash.digest('hex') : undefined;
}

export class JsonStore {
  private pending: Promise<void> = Promise.resolve();
  private dirty = false;
  private librarySource: Pick<Database, 'catalog' | 'papers'>;

  private constructor(private readonly file: string, private state: Database, private base?: string) {
    this.librarySource = { catalog: state.catalog, papers: state.papers };
  }

  static async open(file: string, seed: () => Database): Promise<JsonStore> {
    await mkdir(dirname(file), { recursive: true });
    const hash = createHash('sha256');
    const input = createReadStream(file, { highWaterMark: CHUNK_BYTES });
    let data: Database;
    try {
      data = await parseChunked(async function* () {
        for await (const chunk of input) {
          hash.update(chunk);
          yield chunk;
        }
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      data = seed();
      return new JsonStore(file, data, await save(file, data));
    }
    if (data?.schema !== 'kaogong-store/v1' || !Array.isArray(data.catalog) || !Array.isArray(data.accounts)) {
      throw new Error('数据文件格式无效，请检查 store.json');
    }
    if (input.bytesRead < ACTIVITY_THRESHOLD) return new JsonStore(file, data);
    shareHandoutStrings(data);
    const store = new JsonStore(file, data, hash.digest('hex'));
    await store.restoreActivity();
    return store;
  }

  private get activityFile() {
    return this.file + '.activity.json';
  }

  private async restoreActivity() {
    let snapshot: ActivitySnapshot;
    try {
      snapshot = JSON.parse(await readFile(this.activityFile, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    if (snapshot.base !== this.base) return;
    if (!Array.isArray(snapshot.accounts) || !Array.isArray(snapshot.views) ||
        snapshot.views.length !== this.state.catalog.length || !snapshot.views.every(Number.isFinite)) {
      throw new Error('学习记录快照格式无效，请检查 ' + this.activityFile);
    }
    this.state.accounts = snapshot.accounts;
    this.state.analytics = snapshot.analytics;
    this.state.catalog.forEach((entry, i) => { entry.course.views = snapshot.views[i]; });
    this.dirty = true;
  }

  get data(): Database {
    return this.state;
  }

  // Paper and handout indexes stay valid across account updates and view increments.
  get library() {
    return this.librarySource;
  }

  private async checkpoint(data: Database) {
    this.base = await save(this.file, data);
    if (this.dirty) {
      this.dirty = false;
      await unlink(this.activityFile).catch(() => {});
    }
  }

  // Mutations run in order. Readers see the previous snapshot until rename succeeds.
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const operation = this.pending.then(work);
    this.pending = operation.then(() => {}, () => {});
    return operation;
  }

  update<T>(mutate: (draft: Database) => T): Promise<T> {
    return this.enqueue(async () => {
      const draft = structuredClone(this.state);
      const result = mutate(draft);
      shareHandoutStrings(draft);
      await this.checkpoint(draft);
      this.state = draft;
      this.librarySource = { catalog: draft.catalog, papers: draft.papers };
      return result;
    });
  }

  // Account and analytics writes share the immutable catalog. A video click replaces
  // only that course's header, so readers never see a view count before commit.
  updateActivity<T>(area: 'accounts' | 'analytics', mutate: (draft: Database) => T): Promise<T> {
    return this.enqueue(async () => {
      const draft = { ...this.state, [area]: structuredClone(this.state[area]) };
      const result = mutate(draft);
      if (this.base) {
        const snapshot: ActivitySnapshot = {
          base: this.base, accounts: draft.accounts, analytics: draft.analytics,
          views: draft.catalog.map(entry => entry.course.views),
        };
        await atomicWrite(this.activityFile, JSON.stringify(snapshot));
        this.dirty = true;
      } else {
        await this.checkpoint(draft);
      }
      this.state = draft;
      return result;
    });
  }

  drain() {
    return this.enqueue(async () => {
      if (this.dirty) await this.checkpoint(this.state);
    });
  }
}
