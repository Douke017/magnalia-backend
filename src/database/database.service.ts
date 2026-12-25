import { Inject, Injectable, OnApplicationShutdown } from '@nestjs/common';
import type pg from 'pg';
import { APP_CONFIG_KEY } from '../config/app.config.js';
import type { AppConfig } from '../config/app.config.js';
import {
  openPostgresListenerClient,
  openPostgresPool,
  type PostgresConnectionOptions,
  SqlConnection,
} from './sql-connection.js';

const PG_CHANNEL_IDENTIFIER_REGEX = /^[a-z_][a-z0-9_]{0,62}$/u;

export function isDatabaseTemporarilyUnavailable(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return (
    typeof code === 'string' &&
    (code.startsWith('08') ||
      [
        '40001',
        '40P01',
        '53300',
        '55P03',
        '57014',
        '57P01',
        '57P02',
        '57P03',
        'ECONNRESET',
        'ECONNREFUSED',
        'ETIMEDOUT',
      ].includes(code))
  );
}

@Injectable()
export class DatabaseService implements OnApplicationShutdown {
  private readonly databaseUrl: string;
  private readonly connectionOptions: PostgresConnectionOptions;
  private readonly pool: ReturnType<typeof openPostgresPool>;
  private readonly channelListeners = new Map<
    string,
    Set<(payload: string) => void>
  >();
  private listenerClient: pg.Client | null = null;
  private listenerMutex: Promise<void> = Promise.resolve();
  private shuttingDown = false;
  readonly sql: SqlConnection;

  constructor(@Inject(APP_CONFIG_KEY) config: AppConfig) {
    this.databaseUrl = config.databaseUrl;
    this.connectionOptions = {
      nodeEnv: config.nodeEnv,
      pgSslMode: config.pgSslMode,
      pgPoolMax: config.pgPoolMax,
    };
    this.pool = openPostgresPool(config.databaseUrl, this.connectionOptions);
    this.pool.on('error', () => {
      process.stderr.write(
        'PostgreSQL: se cerró una conexión inactiva del pool.\n',
      );
    });
    this.sql = new SqlConnection(this.pool);
  }

  async subscribeChannel(
    channel: string,
    onMessage: (payload: string) => void,
    onDisconnect?: () => void,
  ): Promise<() => void> {
    if (!PG_CHANNEL_IDENTIFIER_REGEX.test(channel)) {
      throw new Error(`Invalid PostgreSQL channel identifier: ${channel}`);
    }
    if (this.shuttingDown) {
      throw new Error('DatabaseService is shutting down.');
    }

    const disconnectHandlers = this.disconnectHandlers;
    await this.enqueueListenerTask(async () => {
      if (this.shuttingDown) {
        throw new Error('DatabaseService is shutting down.');
      }
      const client = await this.ensureListenerClient();
      let set = this.channelListeners.get(channel);
      if (!set) {
        await client.query(`LISTEN ${channel}`);
        set = new Set();
        this.channelListeners.set(channel, set);
      }
      set.add(onMessage);
      if (onDisconnect) {
        disconnectHandlers.add(onDisconnect);
      }
    });

    let active = true;
    return () => {
      if (!active) return;
      active = false;
      if (onDisconnect) {
        disconnectHandlers.delete(onDisconnect);
      }
      const set = this.channelListeners.get(channel);
      set?.delete(onMessage);
      if (set && set.size === 0) {
        this.channelListeners.delete(channel);
      }
      void this.enqueueListenerTask(async () => {
        if (this.shuttingDown || !this.listenerClient) {
          return;
        }
        if (!this.channelListeners.has(channel)) {
          await this.listenerClient
            .query(`UNLISTEN ${channel}`)
            .catch(() => undefined);
        }
        if (this.channelListeners.size === 0) {
          const client = this.listenerClient;
          this.listenerClient = null;
          await client.end().catch(() => undefined);
        }
      }).catch(() => undefined);
    };
  }

  private readonly disconnectHandlers = new Set<() => void>();

  private enqueueListenerTask(task: () => Promise<void>): Promise<void> {
    const next = this.listenerMutex.then(task);
    this.listenerMutex = next.catch(() => undefined);
    return next;
  }

  private async ensureListenerClient(): Promise<pg.Client> {
    if (this.listenerClient) {
      return this.listenerClient;
    }
    const client = openPostgresListenerClient(
      this.databaseUrl,
      this.connectionOptions,
    );
    client.on('notification', (notification) => {
      if (!notification.payload) return;
      const listeners = this.channelListeners.get(notification.channel);
      if (!listeners) return;
      for (const callback of listeners) {
        try {
          callback(notification.payload);
        } catch {
          // Isolate individual subscriber errors.
        }
      }
    });
    const handleConnectionDrop = () => {
      if (this.listenerClient !== client) return;
      this.listenerClient = null;
      this.channelListeners.clear();
      const handlers = [...this.disconnectHandlers];
      this.disconnectHandlers.clear();
      void client.end().catch(() => undefined);
      for (const handler of handlers) {
        try {
          handler();
        } catch {
          // Ignore close callback errors.
        }
      }
    };
    client.on('error', handleConnectionDrop);
    client.on('end', handleConnectionDrop);

    let searchPathOption: string | null = null;
    try {
      const parsed = new URL(this.databaseUrl);
      const optionsParam = parsed.searchParams.get('options');
      const match = optionsParam
        ? /-c\s+search_path=([a-zA-Z_][a-zA-Z0-9_]*)/u.exec(optionsParam)
        : null;
      searchPathOption = match?.[1] ?? null;
    } catch {
      searchPathOption = null;
    }

    await client.connect();
    if (searchPathOption) {
      await client.query(`SET search_path TO ${searchPathOption}`);
    }
    this.listenerClient = client;
    return client;
  }

  async onApplicationShutdown(): Promise<void> {
    this.shuttingDown = true;
    this.channelListeners.clear();
    this.disconnectHandlers.clear();
    await this.listenerMutex.catch(() => undefined);
    if (this.listenerClient) {
      const client = this.listenerClient;
      this.listenerClient = null;
      await client.end().catch(() => undefined);
    }
    await this.pool.end();
  }
}
