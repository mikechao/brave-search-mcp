import { describe, expect, it } from 'vitest';
import { pruneSdkTokens } from '../../ui/prune-widget-tokens.js';

describe('widget SDK token pruning', () => {
  it('keeps dependencies from light and dark overrides and removes unused SDK tokens', () => {
    const css = [
      ':root{--sdk-surface:var(--sdk-light);--sdk-light:white;--sdk-dark:black;--sdk-unused:red}',
      '[data-theme=dark]{--sdk-surface:var(--sdk-dark);--sdk-unused:blue}',
      '.card{color:var(--sdk-surface,fuchsia)}',
    ].join('');
    const sdkTokens = new Set(['--sdk-surface', '--sdk-light', '--sdk-dark', '--sdk-unused']);

    expect(pruneSdkTokens(css, '', sdkTokens, new Set())).toBe(
      ':root{--sdk-surface:var(--sdk-light);--sdk-light:white;--sdk-dark:black}' +
        '[data-theme=dark]{--sdk-surface:var(--sdk-dark)}.card{color:var(--sdk-surface,fuchsia)}',
    );
  });

  it('keeps tokens referenced by scripts, stylesheet conditions, and local overrides', () => {
    const css =
      ':root{--sdk-script:red;--sdk-query:dark;--sdk-local:var(--sdk-base);--sdk-base:green;--app-other:blue}' +
      '@container style(--sdk-query:dark){.card{opacity:.5}}';
    const sdkTokens = new Set(['--sdk-script', '--sdk-query', '--sdk-local', '--sdk-base']);

    expect(
      pruneSdkTokens(
        css,
        'style.getPropertyValue("--sdk-script")',
        sdkTokens,
        new Set(['--sdk-local']),
      ),
    ).toBe(css);
  });

  it('fails if a referenced SDK token is missing, including transitive references', () => {
    const css = ':root{--sdk-surface:var(--sdk-component)}.card{color:var(--sdk-surface)}';
    const sdkTokens = new Set(['--sdk-surface', '--sdk-component']);

    expect(() => pruneSdkTokens(css, '', sdkTokens, new Set())).toThrow(
      'Widget CSS is missing Apps SDK tokens: --sdk-component',
    );
  });
});
