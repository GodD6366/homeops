declare module 'node:sqlite' {
  interface DatabaseSyncOptions {
    open?: boolean;
    readOnly?: boolean;
  }

  interface StatementSync {
    run(...values: (string | number | bigint | null)[]): { changes: number | bigint };
    get(...anonymousParameters: unknown[]): Record<string, unknown> | undefined;
  }

  export class DatabaseSync {
    constructor(path: string, options?: DatabaseSyncOptions);
    exec(sql: string): void;
    close(): void;
    prepare(sql: string): StatementSync;
  }
}
