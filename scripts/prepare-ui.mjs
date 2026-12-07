import { cp, mkdir, writeFile } from 'node:fs/promises';
import { taskCatalog } from '../engine/tasks/task-registry.mjs';
import { resourceNames } from '../engine/core/resource-names.mjs';

const dist = new URL('../desktop/src-tauri/ui-dist/', import.meta.url);
await mkdir(dist, { recursive: true });
await cp(new URL('../desktop/ui/', import.meta.url), dist, { recursive: true });
await writeFile(new URL('catalog.mjs', dist), `export default ${JSON.stringify({ taskCatalog, resourceNames })};\n`);
