// @vitest-environment jsdom

import type { McpUiHostCapabilities } from '@modelcontextprotocol/ext-apps';
import type { ImageSearchAppProps } from '../../ui/src/lib/image/ImageSearchApp.js';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => {
  const app = {
    getHostCapabilities: vi.fn<() => McpUiHostCapabilities>(),
    updateModelContext: vi.fn(),
  };
  return {
    capturedProps: null as ImageSearchAppProps | null,
    app,
    useMcpAppReturn: {
      app,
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
      sendMessage: undefined as ImageSearchAppProps['sendMessage'],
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
    mockState.app.getHostCapabilities.mockReset().mockReturnValue({});
    mockState.app.updateModelContext.mockReset().mockResolvedValue({});
    mockState.capturedProps = null;
    mockState.useMcpAppReturn = {
      ...mockState.useMcpAppReturn,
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
      sendMessage: undefined,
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

  it.each<McpUiHostCapabilities>([{}, { updateModelContext: { text: {} } }])(
    'sends image details without downloading bytes with host capabilities %j',
    async capabilities => {
      mockState.app.getHostCapabilities.mockReturnValue(capabilities);
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
      const fetchImage = vi.fn();
      vi.stubGlobal('fetch', fetchImage);
      const ImageMcpMode = await importImageMcpMode();
      const root = createRoot(document.createElement('div'));
      const image = mockState.useMcpAppReturn.toolResult._meta.structuredContent.items[0];

      try {
        await act(async () => root.render(createElement(ImageMcpMode)));
        const onContextChange = mockState.capturedProps!.onContextChange!;
        await act(async () => onContextChange([image]));

        expect(fetchImage).not.toHaveBeenCalled();
        expect(mockState.app.updateModelContext).toHaveBeenCalledExactlyOnceWith({
          content: [
            {
              type: 'text',
              text: expect.stringContaining(
                `Title: ${image.title}\nSource: ${image.source}\nPage URL: ${image.pageUrl}\nImage URL: ${image.imageUrl}`,
              ),
            },
          ],
        });
        expect(mockState.capturedProps?.contextImages).toEqual([image]);
      } finally {
        await act(async () => root.unmount());
      }
    },
  );

  it('tries image data on a compatible host and falls back to text if rejected', async () => {
    mockState.app.getHostCapabilities.mockReturnValue({
      updateModelContext: { text: {}, image: {} },
    });
    mockState.app.updateModelContext.mockRejectedValueOnce(new Error('Image rejected'));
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
      await act(async () => mockState.capturedProps!.onContextChange!([image]));
      const metadata = { type: 'text', text: expect.stringContaining(image.imageUrl) };
      expect(mockState.app.updateModelContext).toHaveBeenNthCalledWith(
        1,
        {
          content: [metadata, { type: 'image', data: 'AQ==', mimeType: 'image/png' }],
        },
        { timeout: expect.any(Number) },
      );
      expect(mockState.app.updateModelContext).toHaveBeenNthCalledWith(2, { content: [metadata] });
      expect(mockState.capturedProps?.contextImages).toEqual([image]);
    } finally {
      await act(async () => root.unmount());
    }
  });

  it('removes the image from the local selection even if the host rejects clearing context', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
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
      mockState.app.updateModelContext.mockRejectedValueOnce(rejection);
      await act(async () => onContextChange([]));
      expect(mockState.app.updateModelContext).toHaveBeenLastCalledWith({
        content: [{ type: 'text', text: 'No images selected.' }],
      });
      expect(mockState.capturedProps?.contextImages).toEqual([]);
    } finally {
      await act(async () => root.unmount());
    }
  });

  it('keeps a selection available to send when the host rejects silent image context', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockState.app.updateModelContext.mockRejectedValueOnce(new Error('Context rejected'));
    mockState.useMcpAppReturn.sendMessage = vi.fn(async () => ({}));
    const ImageMcpMode = await importImageMcpMode();
    const root = createRoot(document.createElement('div'));
    const image = mockState.useMcpAppReturn.toolResult._meta.structuredContent.items[0];

    try {
      await act(async () => root.render(createElement(ImageMcpMode)));
      await act(async () => mockState.capturedProps!.onContextChange!([image]));
      expect(mockState.capturedProps?.contextImages).toEqual([image]);
      expect(mockState.useMcpAppReturn.sendMessage).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
    }
  });
});
