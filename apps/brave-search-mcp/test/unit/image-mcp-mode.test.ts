// @vitest-environment jsdom

import type { ImageSearchAppProps } from '../../ui/src/lib/image/ImageSearchApp.js';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => {
  const updateModelContext = vi.fn();
  return {
    capturedProps: null as ImageSearchAppProps | null,
    updateModelContext,
    useMcpAppReturn: {
      app: { updateModelContext },
      error: null,
      toolInputs: { query: 'northern lights' },
      toolInputsPartial: null,
      toolResult: {
        _meta: {
          structuredContent: {
            query: 'northern lights',
            count: 1,
            items: [
              {
                title: 'Aurora',
                pageUrl: 'https://example.com/aurora',
                imageUrl: 'https://imgs.search.brave.com/aurora.jpg',
                source: 'example.com',
              },
            ],
          },
        },
      },
      hostContext: null,
      callServerTool: vi.fn(),
      sendMessage: vi.fn(),
      openLink: vi.fn(async () => ({ isError: false })),
      sendLog: vi.fn(async () => {}),
      requestDisplayMode: vi.fn(async () => 'inline'),
    },
  };
});

vi.mock('../../ui/src/hooks/useMcpApp.js', () => {
  return {
    useMcpApp: vi.fn(() => mockState.useMcpAppReturn),
  };
});

vi.mock('../../ui/src/lib/image/ImageSearchApp.js', () => {
  return {
    default: (props: ImageSearchAppProps) => {
      mockState.capturedProps = props;
      return null;
    },
  };
});

async function importImageMcpMode() {
  const module = await import('../../ui/src/lib/image/image-mcp-mode.js');
  return module.default;
}

describe('imageMcpMode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    mockState.updateModelContext.mockReset().mockResolvedValue({});
    mockState.capturedProps = null;
    mockState.useMcpAppReturn = {
      ...mockState.useMcpAppReturn,
      app: { updateModelContext: mockState.updateModelContext },
      error: null,
      toolInputs: { query: 'northern lights' },
      toolInputsPartial: null,
      toolResult: {
        _meta: {
          structuredContent: {
            query: 'northern lights',
            count: 1,
            items: [
              {
                title: 'Aurora',
                pageUrl: 'https://example.com/aurora',
                imageUrl: 'https://imgs.search.brave.com/aurora.jpg',
                source: 'example.com',
              },
            ],
          },
        },
      },
      hostContext: null,
    };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('passes loadingQuery from toolInputs.query to ImageSearchApp', async () => {
    const ImageMcpMode = await importImageMcpMode();

    renderToStaticMarkup(createElement(ImageMcpMode));

    expect(mockState.capturedProps).toBeTruthy();
    expect(mockState.capturedProps?.loadingQuery).toBe('northern lights');
    expect(mockState.capturedProps?.isInitialLoading).toBe(false);
  });

  it('keeps an image selected when removal is rejected and removes it on retry', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        blob: async () => ({
          type: 'image/png',
          arrayBuffer: async () => new Uint8Array([1]).buffer,
        }),
      })),
    );
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ImageMcpMode = await importImageMcpMode();
    const root = createRoot(document.createElement('div'));
    const image = mockState.useMcpAppReturn.toolResult._meta.structuredContent.items[0];

    try {
      await act(async () => root.render(createElement(ImageMcpMode)));
      const onContextChange = mockState.capturedProps!.onContextChange!;
      await act(async () => onContextChange([image]));
      expect(mockState.capturedProps?.contextImages).toEqual([image]);

      const rejection = new Error('Host rejected removal');
      mockState.updateModelContext
        .mockRejectedValueOnce(rejection)
        .mockRejectedValueOnce(rejection);
      await act(async () => {
        await expect(onContextChange([])).rejects.toThrow(rejection.message);
      });
      expect(mockState.capturedProps?.contextImages).toEqual([image]);

      await act(async () => onContextChange([]));
      expect(mockState.capturedProps?.contextImages).toEqual([]);
    } finally {
      await act(async () => root.unmount());
    }
  });
});
