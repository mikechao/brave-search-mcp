// @vitest-environment jsdom

import type { ToolResult } from '../../ui/src/widget-props.js';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import LocalMcpAppMode from '../../ui/src/lib/local/local-mcp-mode.js';
import WebMcpAppMode from '../../ui/src/lib/web/web-mcp-mode.js';

const host = vi.hoisted(() => ({
  app: { updateModelContext: vi.fn() },
  toolInputs: { query: 'Coffee shops' },
  toolResult: null as ToolResult | null,
}));

vi.mock('../../ui/src/hooks/useMcpApp.js', () => ({ useMcpApp: () => host }));

const webResults = [
  {
    title: 'First shop',
    url: 'https://example.com/first',
    description: '<strong>Coffee</strong>',
    domain: 'example.com',
  },
  {
    title: 'Second shop',
    url: 'https://example.com/second',
    description: 'Tea',
    domain: 'example.com',
  },
];
const places = [
  { name: 'First shop', address: '123 Elm Street', rating: 4.5 },
  { name: 'Second shop', address: '456 Main Street' },
];

it.each([
  {
    variant: 'web',
    Component: WebMcpAppMode,
    items: webResults,
    expected: [{ ...webResults[0], description: 'Coffee' }, webResults[1]],
    contextLabel: 'Selected web results',
  },
  {
    variant: 'local',
    Component: LocalMcpAppMode,
    items: places,
    expected: places,
    contextLabel: 'Selected places',
  },
])(
  'adds and removes results using the $variant result card buttons',
  async ({ Component, items, expected, contextLabel }) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host.app.updateModelContext.mockReset().mockResolvedValue({});
    host.toolResult = {
      content: [],
      _meta: { structuredContent: { query: host.toolInputs.query, count: items.length, items } },
    };

    const container = document.createElement('div');
    const root = createRoot(container);
    const addButtons = () =>
      container.querySelectorAll<HTMLButtonElement>('[aria-label="Add to context"]');
    const removeButtons = () =>
      container.querySelectorAll<HTMLButtonElement>('[aria-label="Remove from context"]');
    const expectSelection = (selection: unknown[]) => {
      expect(host.app.updateModelContext).toHaveBeenLastCalledWith({
        content: [{ type: 'text', text: `${contextLabel}\n${JSON.stringify(selection)}` }],
      });
    };

    try {
      await act(async () => root.render(createElement(Component)));
      expect(addButtons()).toHaveLength(2);
      expect(host.app.updateModelContext).not.toHaveBeenCalled();

      await act(async () => addButtons()[0].click());
      expectSelection(expected.slice(0, 1));
      expect(removeButtons()).toHaveLength(1);

      await act(async () => addButtons()[0].click());
      expectSelection(expected);
      expect(removeButtons()).toHaveLength(2);

      await act(async () => removeButtons()[0].click());
      expectSelection(expected.slice(1));
      await act(async () => removeButtons()[0].click());
      expectSelection([]);
      expect(addButtons()).toHaveLength(2);
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  },
);
