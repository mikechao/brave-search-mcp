import { Buffer } from 'node:buffer';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const reportDir = 'build-reports';
const polling = { usePolling: true };
// Vite 8.4 reads the legacy chokidar option when configuring Rolldown's watcher.
const pollingWatch = { watcher: polling, chokidar: polling };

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

export default defineConfig(({ mode }) => {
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
    plugins: server ? [serverArtifacts(!watch)] : [],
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
