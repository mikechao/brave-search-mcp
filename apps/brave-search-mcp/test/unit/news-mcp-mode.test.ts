// @vitest-environment jsdom

import type { NewsSearchAppProps } from '../../ui/src/lib/news/NewsSearchApp.js';
import type { ToolResult } from '../../ui/src/widget-props.js';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { TOOL_NAMES } from '../../src/tool-catalog.js';
import NewsMcpAppMode from '../../ui/src/lib/news/news-mcp-mode.js';

const host = vi.hoisted(() => ({
  app: {},
  toolInputs: {} as Record<string, unknown>,
  toolResult: null as ToolResult | null,
  callServerTool: vi.fn(),
  props: null as NewsSearchAppProps | null,
}));

vi.mock('../../ui/src/hooks/useMcpApp.js', () => ({ useMcpApp: () => host }));
vi.mock('../../ui/src/lib/news/NewsSearchApp.js', () => ({
  default: (props: NewsSearchAppProps) => {
    host.props = props;
    return null;
  },
}));

function page(query: string, offset: number): ToolResult {
  return { content: [], _meta: { structuredContent: { query, count: 10, offset } } };
}

it('discards a cached news page and ignores late responses when the host repeats a query', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const query = 'fixture news';
  host.toolInputs = { query, freshness: 'pd', justification: 'Find current coverage' };
  host.toolResult = page(query, 0);
  const root = createRoot(document.createElement('div'));
  const render = () => act(async () => root.render(createElement(NewsMcpAppMode)));

  try {
    await render();
    const cachedPage = page(query, 1);
    host.callServerTool.mockResolvedValueOnce(cachedPage);
    await act(async () => host.props!.onLoadPage!(1));
    expect(host.props?.toolResult).toBe(cachedPage);
    expect(host.callServerTool).toHaveBeenCalledWith({
      name: TOOL_NAMES.news,
      arguments: {
        query,
        count: 10,
        offset: 1,
        freshness: 'pd',
        justification: 'Find current coverage',
      },
    });

    let resolveLatePage!: (result: ToolResult) => void;
    const latePage = new Promise<ToolResult>(resolve => {
      resolveLatePage = resolve;
    });
    host.callServerTool.mockReturnValueOnce(latePage);
    let loadingPreviousPage: Promise<void> | undefined;
    await act(async () => {
      loadingPreviousPage = host.props!.onLoadPage!(2);
    });
    expect(host.props?.isLoading).toBe(true);

    host.toolInputs = { ...host.toolInputs, freshness: 'pw' };
    await render();
    expect(host.props?.toolResult).toBeNull();
    expect(host.props?.isInitialLoading).toBe(true);

    const newFirstPage = page(query, 0);
    host.toolResult = newFirstPage;
    await render();
    expect(host.props?.toolResult).toBe(newFirstPage);
    expect(host.props?.isLoading).toBe(false);

    await act(async () => {
      resolveLatePage(page(query, 2));
      await loadingPreviousPage;
    });
    expect(host.props?.toolResult).toBe(newFirstPage);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
