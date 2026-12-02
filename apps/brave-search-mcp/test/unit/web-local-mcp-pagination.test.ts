// @vitest-environment jsdom

import type { LocalSearchAppProps } from '../../ui/src/lib/local/LocalSearchApp.js';
import type { WebSearchAppProps } from '../../ui/src/lib/web/WebSearchApp.js';
import type { ToolResult } from '../../ui/src/widget-props.js';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { TOOL_NAMES } from '../../src/tool-catalog.js';
import LocalMcpAppMode from '../../ui/src/lib/local/local-mcp-mode.js';
import WebMcpAppMode from '../../ui/src/lib/web/web-mcp-mode.js';

const host = vi.hoisted(() => ({
  app: {},
  toolInputs: {} as Record<string, unknown>,
  toolResult: null as ToolResult | null,
  callServerTool: vi.fn(),
  props: null as WebSearchAppProps | LocalSearchAppProps | null,
}));

vi.mock('../../ui/src/hooks/useMcpApp.js', () => ({ useMcpApp: () => host }));
vi.mock('../../ui/src/lib/web/WebSearchApp.js', () => ({
  default: (props: WebSearchAppProps) => {
    host.props = props;
    return null;
  },
}));
vi.mock('../../ui/src/lib/local/LocalSearchApp.js', () => ({
  default: (props: LocalSearchAppProps) => {
    host.props = props;
    return null;
  },
}));

function pendingPage() {
  let resolve!: (result: ToolResult) => void;
  const promise = new Promise<ToolResult>(resolvePage => {
    resolve = resolvePage;
  });
  return { promise, resolve };
}

it.each([
  { name: TOOL_NAMES.web, Component: WebMcpAppMode, filters: { freshness: 'pd' } },
  { name: TOOL_NAMES.local, Component: LocalMcpAppMode, filters: {} },
])(
  '$name drops cached and pending pages when the host reruns the same query',
  async ({ name, Component, filters }) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host.callServerTool.mockReset();
    const query = 'coffee shops';
    const justification = 'Find nearby options';
    const page = (offset: number, count = 10): ToolResult => ({
      content: [],
      _meta: { structuredContent: { query, count, offset } },
    });
    host.toolInputs = { query, count: 10, justification, ...filters };
    host.toolResult = page(0);

    const root = createRoot(document.createElement('div'));
    const render = () => act(async () => root.render(createElement(Component)));

    try {
      await render();
      const cachedPage = page(1);
      host.callServerTool.mockResolvedValueOnce(cachedPage);
      await act(async () => host.props!.onLoadPage!(1));
      expect(host.props?.toolResult).toBe(cachedPage);
      expect(host.callServerTool).toHaveBeenLastCalledWith({
        name,
        arguments: { query, count: 10, offset: 1, justification, ...filters },
      });

      const previousSearchPage = pendingPage();
      host.callServerTool.mockReturnValueOnce(previousSearchPage.promise);
      let previousRequest: Promise<void> | undefined;
      await act(async () => {
        previousRequest = host.props!.onLoadPage!(2);
      });
      expect(host.props?.isLoading).toBe(true);

      host.toolInputs = { ...host.toolInputs, count: 5 };
      await render();
      expect(host.props?.toolResult).toBeNull();
      expect(host.props?.isInitialLoading).toBe(true);

      const newFirstPage = page(0, 5);
      host.toolResult = newFirstPage;
      await render();
      expect(host.props?.toolResult).toBe(newFirstPage);
      expect(host.props?.isLoading).toBe(false);

      const newSearchPage = pendingPage();
      host.callServerTool.mockReturnValueOnce(newSearchPage.promise);
      let newRequest: Promise<void> | undefined;
      await act(async () => {
        newRequest = host.props!.onLoadPage!(1);
      });

      await act(async () => {
        previousSearchPage.resolve(page(2));
        await previousRequest;
      });
      expect(host.props?.toolResult).toBe(newFirstPage);
      expect(host.props?.isLoading).toBe(true);

      const newSecondPage = page(1, 5);
      await act(async () => {
        newSearchPage.resolve(newSecondPage);
        await newRequest;
      });
      expect(host.props?.toolResult).toBe(newSecondPage);
      expect(host.props?.isLoading).toBe(false);
      expect(host.callServerTool).toHaveBeenLastCalledWith({
        name,
        arguments: { query, count: 5, offset: 1, justification, ...filters },
      });

      const refreshedFirstPage = page(0, 5);
      host.toolResult = refreshedFirstPage;
      await render();
      expect(host.props?.toolResult).toBe(refreshedFirstPage);
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  },
);
