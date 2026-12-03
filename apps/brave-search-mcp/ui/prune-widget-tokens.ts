import type { Plugin } from 'vite';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import postcss from 'postcss';

function readCustomProperties(files: string[]): Set<string> {
  const names = new Set<string>();
  for (const file of files) {
    postcss.parse(readFileSync(file, 'utf8'), { from: file }).walkDecls(/^--[\w-]+$/, decl => {
      names.add(decl.prop);
    });
  }
  return names;
}

export function pruneSdkTokens(
  css: string,
  markupAndScripts: string,
  sdkTokens: ReadonlySet<string>,
  protectedTokens: ReadonlySet<string>,
): string {
  const root = postcss.parse(css);
  const defined = new Set<string>();
  const used = new Set<string>();
  const dependencies = new Map<string, Set<string>>();

  function collectReferences(text: string, destination = used) {
    for (const name of text.match(/--[\w-]+/g) ?? []) {
      if (sdkTokens.has(name)) destination.add(name);
    }
  }

  collectReferences(markupAndScripts);
  root.walkRules(rule => collectReferences(rule.selector));
  root.walkAtRules(rule => collectReferences(rule.params));
  root.walkDecls(decl => {
    if (sdkTokens.has(decl.prop)) defined.add(decl.prop);
    if (!sdkTokens.has(decl.prop) || protectedTokens.has(decl.prop)) {
      collectReferences(decl.value);
      return;
    }
    // Combine references from every declaration of a token, including theme overrides.
    const references = dependencies.get(decl.prop) ?? new Set<string>();
    collectReferences(decl.value, references);
    dependencies.set(decl.prop, references);
  });

  for (const name of used) {
    for (const dependency of dependencies.get(name) ?? []) used.add(dependency);
  }

  const missing = [...used].filter(name => !defined.has(name)).sort();
  if (missing.length > 0) {
    throw new Error(`Widget CSS is missing Apps SDK tokens: ${missing.join(', ')}`);
  }

  root.walkDecls(decl => {
    if (!dependencies.has(decl.prop) || used.has(decl.prop)) return;
    const parent = decl.parent;
    decl.remove();
    if (parent?.type === 'rule' && parent.nodes.length === 0) parent.remove();
  });
  return root.toString();
}

export function pruneWidgetTokens(sourceDir: string): Plugin {
  const resolve = createRequire(import.meta.url).resolve;
  const stylesDir = dirname(resolve('@openai/apps-sdk-ui/css'));
  // Include the omitted component sheet so newly referenced component tokens fail the build.
  const sdkTokens = readCustomProperties(
    ['variables-primitive.css', 'variables-semantic.css', 'variables-components.css'].map(file =>
      join(stylesDir, file),
    ),
  );
  const protectedTokens = readCustomProperties([
    join(stylesDir, 'base.css'),
    join(stylesDir, 'globals.css'),
    ...readdirSync(sourceDir, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile() && entry.name.endsWith('.css'))
      .map(entry => join(entry.parentPath, entry.name)),
  ]);

  return {
    name: 'prune-widget-tokens',
    apply: 'build',
    generateBundle: {
      // Run after Vite emits the CSS asset and before vite-plugin-singlefile inlines it.
      order: 'post',
      handler(_options, bundle) {
        const files = Object.values(bundle);
        const stylesheet = files.find(
          file => file.type === 'asset' && file.fileName.endsWith('.css'),
        );
        if (stylesheet?.type !== 'asset') return;

        const markupAndScripts = files
          .flatMap(file => {
            if (file.type === 'chunk') return [file.code];
            return file.fileName.endsWith('.html') ? [file.source.toString()] : [];
          })
          .join('\n');
        stylesheet.source = pruneSdkTokens(
          stylesheet.source.toString(),
          markupAndScripts,
          sdkTokens,
          protectedTokens,
        );
      },
    },
  };
}
