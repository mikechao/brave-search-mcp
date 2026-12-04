import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const reportDir = 'build-reports';
const polling = { usePolling: true };
// Vite 8.4 reads the legacy chokidar option when configuring Rolldown's watcher.
const pollingWatch = { watcher: polling, chokidar: polling };
const nodeModes = new Set(['standalone', 'server', 'watch', 'vercel', 'test']);

function buildSharedInputs(): void {
  const options = { cwd: import.meta.dirname, stdio: 'inherit' } as const;
  execFileSync('pnpm', ['run', 'build:sdk'], options);
  execFileSync('pnpm', ['run', 'build:ui'], options);
}

const sharedInputs: Plugin = {
  name: 'build-shared-inputs',
  configureServer: { order: 'pre', handler: buildSharedInputs },
  buildApp: { order: 'pre', handler: buildSharedInputs },
};

function serverArtifacts(report: boolean): Plugin {
  return {
    name: 'server-artifacts',
    async writeBundle(options, bundle) {
      const entry = bundle['index.js'];
      if (entry?.type !== 'chunk' || !options.dir) return;

      const outputFile = join(options.dir, entry.fileName);
      await chmod(outputFile, 0o755);

      if (report) {
        const moduleSizes = Object.entries(entry.modules)
          .filter(([, module]) => module.renderedLength > 0)
          .map(([id, module]) => ({
            path: isAbsolute(id) ? relative(import.meta.dirname, id) : id,
            renderedLength: module.renderedLength,
          }));
        await mkdir(reportDir, { recursive: true });
        await writeFile(
          join(reportDir, 'bundle-modules.server.json'),
          `${JSON.stringify(
            {
              outputFile: relative(import.meta.dirname, outputFile),
              outputBytes: Buffer.byteLength(entry.code),
              modules: moduleSizes,
            },
            null,
            2,
          )}\n`,
        );
      }
    },
  };
}

export default defineConfig(async ({ mode }) => {
  if (!nodeModes.has(mode)) {
    const { cloudflare } = await import('@cloudflare/vite-plugin');
    return {
      plugins: [sharedInputs, cloudflare()],
      publicDir: 'dist/ui',
      build: { outDir: '.cloudflare/build' },
    };
  }

  const watch = mode === 'watch';
  const vercel = mode === 'vercel';
  const test = mode === 'test';
  const server = !vercel && !test;
  const input: Record<string, string> = vercel
    ? { vercel: 'src/vercel.ts' }
    : test
      ? {
          'test-server': 'test/test-server.ts',
          'helpers/oauth-provider-stub': 'test/helpers/oauth-provider-stub.ts',
        }
      : { index: 'src/index.ts' };

  return {
    plugins: [(mode === 'standalone' || vercel) && sharedInputs, server && serverArtifacts(!watch)],
    ssr: vercel ? { external: true } : { noExternal: true },
    build: {
      ssr: true,
      target: 'node20',
      outDir: test ? '.test-build' : 'dist',
      // The app build cleans dist before building. Watch and Vercel share dist with the UI.
      emptyOutDir: test,
      minify: watch || vercel ? false : 'oxc',
      watch: watch ? pollingWatch : null,
      rolldownOptions: {
        input,
        output: {
          entryFileNames: '[name].js',
          codeSplitting: test,
        },
      },
    },
  };
});
