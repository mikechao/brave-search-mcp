// @vitest-environment jsdom

import type { App } from '@modelcontextprotocol/ext-apps';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import NewsMcpAppMode from '../../ui/src/lib/news/news-mcp-mode.js';

const host = vi.hoisted(() => ({
  app: { updateModelContext: vi.fn(async () => ({})) },
  toolInputs: { query: 'local news' },
  toolResult: {
    content: [],
    _meta: {
      structuredContent: {
        query: 'local news',
        count: 2,
        items: [
          {
            title: 'Local <strong>news</strong> &amp; events',
            url: 'https://example.com/local-news',
            age: '1 hour ago',
            source: 'Example',
          },
          {
            title: 'Another article',
            url: 'https://example.com/another-article',
            age: '2 hours ago',
            source: 'Example',
          },
        ],
      },
    },
  },
  sendMessage: undefined as App['sendMessage'] | undefined,
}));

vi.mock('../../ui/src/hooks/useMcpApp.js', () => ({ useMcpApp: () => host }));

it('sends only the selected article on explicit action and lets the user retry a rejected message', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = () => act(async () => root.render(createElement(NewsMcpAppMode)));
  const getSendButton = () =>
    [...container.querySelectorAll('button')].find(button => button.textContent === 'Send to chat');

  try {
    await render();
    const select = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Add to context"]',
    );
    expect(select).not.toBeNull();
    expect(getSendButton()).toBeUndefined();

    const sendMessage = vi.fn().mockResolvedValueOnce({ isError: true }).mockResolvedValue({});
    host.sendMessage = sendMessage;
    await render();
    expect(getSendButton()?.disabled).toBe(true);
    expect(
      getSendButton()?.closest('footer')?.querySelector('[aria-label="Pagination"]'),
    ).toBeTruthy();
    await act(async () => select?.click());
    expect(sendMessage).not.toHaveBeenCalled();
    expect(getSendButton()?.disabled).toBe(false);
    await act(async () => getSendButton()?.click());
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith({
      role: 'user',
      content: [
        {
          type: 'text',
          text: 'Selected Brave News Search results\n\n1. Local news & events\nhttps://example.com/local-news',
        },
      ],
    });
    expect(container.querySelector('[role="status"]')?.textContent).toContain('Try again');

    await act(async () => getSendButton()?.click());
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[role="status"]')?.textContent).toContain('Check the chat');

    const remove = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Remove from context"]',
    );
    expect(remove).not.toBeNull();
    await act(async () => remove?.click());
    expect(getSendButton()?.disabled).toBe(true);
    expect(sendMessage).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.sendMessage = undefined;
    vi.unstubAllGlobals();
  }
});
