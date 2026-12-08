import Database from 'better-sqlite3';
import { dataConfig } from './config.js';
import { pushDiagnostics, workerAlive } from './diagnostics.js';

let db: Database.Database | undefined;
try {
  const { file } = dataConfig();
  db = new Database(file, { readonly: true, fileMustExist: true, timeout: 1000 });
  const now = Date.now();
  if (!workerAlive(pushDiagnostics(db, now).workerLastSeen, now)) process.exitCode = 1;
} catch {
  process.exitCode = 1;
} finally {
  db?.close();
}
