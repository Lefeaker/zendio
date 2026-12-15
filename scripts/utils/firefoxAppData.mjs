import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

// A fresh Firefox profile alone still consults the account's profiles.ini.
// The caller owns a new private root and removes it after the browser exits.
export function createFirefoxAppData(root) {
  const data = join(root, 'app-data');
  const cache = join(root, 'local-app-data');
  mkdirSync(data, { mode: 0o700 });
  mkdirSync(cache, { mode: 0o700 });
  return { MOZ_APP_DATA: data, MOZ_LOCAL_APP_DATA: cache };
}
