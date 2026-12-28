import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { ApiError } from './model.js';
import type { ParseTask, ShareUpdatedEvent, SiteAnnouncement } from './types.js';

interface Events {
  share_updated: ShareUpdatedEvent;
  site_updated: { announcement: SiteAnnouncement };
  parse_progress: {
    taskId: string;
    courseId: string;
    episodeId: string;
    progress: number;
    status: string;
    detail: string;
  };
}

interface BufferedEvent {
  id: number;
  frame: string;
}

const MAX_CLIENTS = 200;
const MAX_HISTORY = 50;

export class SseHub {
  private readonly clients = new Set<Response>();
  private readonly history: BufferedEvent[] = [];
  private readonly timer: NodeJS.Timeout;
  private seq = 0;

  constructor(heartbeatMs = 15_000) {
    this.timer = setInterval(() => this.send(`: heartbeat ${Date.now()}\n\n`), heartbeatMs);
    this.timer.unref();
  }

  get size() {
    return this.clients.size;
  }

  connect(req: Request, res: Response) {
    if (this.clients.size >= MAX_CLIENTS) {
      throw new ApiError(503, '实时同步连接数已达上限，请稍后重试');
    }
    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    this.clients.add(res);
    const cleanup = () => this.clients.delete(res);
    res.once('close', cleanup);
    res.once('error', cleanup);
    const data = { clientId: randomUUID(), serverTime: new Date().toISOString(), lastEventId: this.seq };
    res.write(`retry: 3000\nevent: connected\ndata: ${JSON.stringify(data)}\n\n`);

    // Replay missed events if client reconnected with Last-Event-ID.
    const rawLast = (
      req.get('last-event-id') ||
      (typeof req.query.lastEventId === 'string' ? req.query.lastEventId : '')
    ).trim();
    const lastId = Number(rawLast);
    if (rawLast !== '' && Number.isInteger(lastId) && lastId >= 0) {
      for (const item of this.history) {
        if (item.id > lastId) {
          res.write(item.frame);
        }
      }
    }
  }

  broadcast<E extends keyof Events>(event: E, payload: Events[E]) {
    const id = ++this.seq;
    const frame = `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    this.history.push({ id, frame });
    if (this.history.length > MAX_HISTORY) this.history.shift();
    if (this.size) this.send(frame);
  }

  progress(task: ParseTask, episodeId: string) {
    const { id, courseId, progress, status, detail } = task;
    this.broadcast('parse_progress', { taskId: id, courseId, episodeId, progress, status, detail });
  }

  private send(frame: string) {
    for (const res of this.clients) {
      // Bound the write queue if an EventSource can no longer drain its socket.
      if (res.destroyed || res.writableEnded || res.writableLength > 1024 * 1024) {
        this.clients.delete(res);
        res.destroy();
      } else {
        res.write(frame);
      }
    }
  }

  close() {
    clearInterval(this.timer);
    for (const res of this.clients) res.end();
    this.clients.clear();
  }
}
