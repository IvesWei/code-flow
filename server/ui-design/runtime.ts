import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createPool, type PoolOptions } from 'mysql2/promise'
import type { UiDesignRepository } from '../../shared/ui-design.js'
import { databaseConfig, type DatabaseConfig } from '../storage/database-config.js'
import { acquireTestingRuntimeLease, type TestingRuntimeLease } from '../testing/runtime.js'
import { createUiDesignRepository, type UiDesignSqlPool } from './repository.js'

export type UiDesignPool = UiDesignSqlPool & { end(): Promise<void> }

export interface UiDesignStorageDependencies {
  config(): DatabaseConfig | undefined
  createPool(options: PoolOptions): UiDesignPool
  readCa(file: string): Promise<string>
  createRepository: typeof createUiDesignRepository
  acquireLease?(root: string): Promise<TestingRuntimeLease>
}

export type UiDesignStorageRuntime = { close(): Promise<void> } & (
  | { backend: 'json' | 'mysql'; repository: UiDesignRepository; error?: never }
  | { error: string; backend?: never; repository?: never }
)

const defaults: UiDesignStorageDependencies = {
  config: databaseConfig,
  createPool: options => createPool(options) as unknown as UiDesignPool,
  readCa: file => readFile(file, 'utf8'),
  createRepository: createUiDesignRepository,
}

export async function initializeUiDesignStorage(
  root: string,
  taskBackend: 'json' | 'mysql',
  override?: string,
  dependencies: UiDesignStorageDependencies = defaults,
): Promise<UiDesignStorageRuntime> {
  let pool: UiDesignPool | undefined
  let lease: TestingRuntimeLease | undefined
  let closing: Promise<void> | undefined
  const close = (): Promise<void> => closing ??= Promise.resolve().then(async () => {
    try { await pool?.end() }
    catch { throw new Error('UI design storage shutdown failed; check database connectivity.') }
    finally { await lease?.release() }
  })

  if (override !== undefined && override !== 'json') {
    return { error: 'Invalid UI_DESIGN_STORAGE. Set it to json or unset it to inherit TASK_STORAGE.', close }
  }
  const backend = override ?? taskBackend
  try {
    lease = await (dependencies.acquireLease ?? acquireTestingRuntimeLease)(join(root, 'ui-design', 'runtime'))
    if (backend === 'mysql') {
      const config = dependencies.config()
      if (!config) throw new Error('MySQL configuration required')
      const ca = config.caFile ? await dependencies.readCa(config.caFile) : undefined
      pool = dependencies.createPool({
        host: config.host,
        port: config.port,
        user: config.user,
        password: config.password,
        database: config.database,
        connectionLimit: config.connectionLimit,
        connectTimeout: config.connectTimeout,
        waitForConnections: true,
        queueLimit: 100,
        enableKeepAlive: true,
        keepAliveInitialDelay: 0,
        charset: 'utf8mb4',
        timezone: 'Z',
        multipleStatements: false,
        ssl: config.tls ? { rejectUnauthorized: true, ...(ca ? { ca } : {}) } : undefined,
      })
    }
    const repository = await dependencies.createRepository(backend, root, pool)
    await repository.recover()
    return { backend, repository, close }
  } catch {
    await close().catch(() => {})
    return {
      error: backend === 'mysql'
        ? 'UI Design MySQL storage not ready. Check sql/mysql-ui-design-schema.sql, database configuration, TLS, permissions and runtime lease, then restart the API. Apply DDL manually; no JSON fallback.'
        : 'UI Design JSON storage not ready. Check data directory permissions and runtime lease, then restart the API.',
      close,
    }
  }
}
