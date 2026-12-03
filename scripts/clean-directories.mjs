import { rmSync } from 'node:fs';
import process from 'node:process';

for (const directory of process.argv.slice(2)) {
  rmSync(directory, { recursive: true, force: true });
}
