// @vitest-environment jsdom

import type { OpenAIWidgetRuntime } from '../../ui/src/openai.d.js';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import {
  extractToolStructuredContent,
  useChatGptSearchData,
} from '../../ui/src/hooks/useChatGptBridge.js';

const searchData = { query: 'orange cats', count: 1, items: [{ title: 'Orange cat' }] };
const summary = { summary: 'Found 1 image result' };

function wrap(data: typeof searchData, envelope: string) {
  return { [envelope]: { _meta: { structuredContent: data } } };
}

async function withWidget(
  initialGlobals: OpenAIWidgetRuntime,
  test: (
    container: HTMLElement,
    updateGlobals: (globals: Partial<OpenAIWidgetRuntime>) => void,
  ) => Promise<void>,
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const openai = { ...initialGlobals };
  vi.stubGlobal('openai', openai);
  const container = document.createElement('div');
  const root = createRoot(container);

  function Widget() {
    const { data } = useChatGptSearchData<typeof searchData>();
    return data?.items[0]?.title ?? 'Waiting for results';
  }

  function updateGlobals(globals: Partial<OpenAIWidgetRuntime>) {
    Object.assign(openai, globals);
    window.dispatchEvent(new CustomEvent('openai:set_globals', { detail: { globals } }));
  }

  try {
    await act(async () => root.render(createElement(Widget)));
    await test(container, updateGlobals);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
}

describe('widget results in ChatGPT', () => {
  it.each(['mcp_tool_result', 'call_tool_result'])(
    'reads private data from the %s envelope',
    key => {
      expect(
        extractToolStructuredContent({
          status: 'success',
          [key]: { structuredContent: summary, _meta: { structuredContent: searchData } },
        }),
      ).toBe(searchData);
    },
  );

  it.each([
    searchData,
    { structuredContent: searchData },
    { structuredContent: summary, _meta: { structuredContent: searchData } },
    { structuredContent: summary, meta: { structuredContent: searchData } },
  ])('reads search data from earlier bridge responses', result => {
    expect(extractToolStructuredContent(result)).toBe(searchData);
  });

  it('ignores a model-facing summary with no search data', () => {
    expect(extractToolStructuredContent({ structuredContent: summary })).toBeNull();
    expect(extractToolStructuredContent(summary)).toBeNull();
  });

  it.each([
    { envelope: 'mcp_tool_result', nextQuery: 'dogs' },
    { envelope: 'mcp_tool_result', nextQuery: 'orange cats' },
    { envelope: 'call_tool_result', nextQuery: 'orange cats' },
  ])(
    'uses fresh output for $nextQuery while $envelope still contains the previous results',
    async ({ envelope, nextQuery }) => {
      await withWidget(
        {
          toolInput: { query: 'orange cats' },
          toolResponseMetadata: wrap(searchData, envelope),
          toolOutput: { structuredContent: searchData },
        },
        async (container, updateGlobals) => {
          expect(container.textContent).toBe('Orange cat');

          await act(async () => updateGlobals({ toolInput: { query: nextQuery } }));
          expect(container.textContent).toBe('Waiting for results');

          const newData = { query: nextQuery, count: 1, items: [{ title: 'Fresh output' }] };
          await act(async () => updateGlobals({ toolOutput: { structuredContent: newData } }));
          expect(container.textContent).toBe('Fresh output');

          const newMetadata = { ...newData, items: [{ title: 'Fresh metadata' }] };
          await act(async () =>
            updateGlobals({ toolResponseMetadata: wrap(newMetadata, envelope) }),
          );
          expect(container.textContent).toBe('Fresh metadata');

          const batchData = { ...newData, items: [{ title: 'Batched metadata' }] };
          await act(async () =>
            updateGlobals({
              toolInput: { query: nextQuery },
              toolResponseMetadata: wrap(batchData, envelope),
            }),
          );
          expect(container.textContent).toBe('Batched metadata');
        },
      );
    },
  );

  it.each(['mcp_tool_result', 'call_tool_result'])(
    'keeps separate invocation boundaries for %s events in one render',
    async envelope => {
      const toolInput = { query: searchData.query };
      await withWidget(
        { toolInput, toolResponseMetadata: wrap(searchData, envelope) },
        async (container, updateGlobals) => {
          await act(async () => updateGlobals({ toolInput: { ...toolInput } }));
          const secondResult = { ...searchData, items: [{ title: 'Second result' }] };
          await act(async () => {
            updateGlobals({ toolResponseMetadata: wrap(secondResult, envelope) });
            updateGlobals({ toolInput: { ...toolInput } });
          });
          expect(container.textContent).toBe('Waiting for results');

          const thirdResult = { ...searchData, items: [{ title: 'Third result' }] };
          await act(async () => updateGlobals({ toolOutput: { structuredContent: thirdResult } }));
          expect(container.textContent).toBe('Third result');
        },
      );
    },
  );

  it.each([
    ['mcp_tool_result', { toolResponseMetadata: wrap(searchData, 'mcp_tool_result') }],
    ['call_tool_result', { toolResponseMetadata: wrap(searchData, 'call_tool_result') }],
    ['toolOutput', { toolOutput: { structuredContent: searchData } }],
  ])(
    'uses the matching %s result when it arrives before the next query',
    async (_, earlyGlobals) => {
      const previousData = { ...searchData, query: 'dogs', items: [{ title: 'Dog' }] };
      await withWidget(
        { toolInput: { query: 'dogs' }, toolOutput: previousData },
        async (container, updateGlobals) => {
          expect(container.textContent).toBe('Dog');
          await act(async () => updateGlobals(earlyGlobals));
          expect(container.textContent).not.toBe('Orange cat');

          await act(async () => updateGlobals({ toolInput: { query: searchData.query } }));
          expect(container.textContent).toBe('Orange cat');
        },
      );
    },
  );
});
