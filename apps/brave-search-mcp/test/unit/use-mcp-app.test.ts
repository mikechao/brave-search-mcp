// @vitest-environment jsdom

import type { McpUiHostContext } from '@modelcontextprotocol/ext-apps';
import type { ToolResult } from '../../ui/src/widget-props.js';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useMcpApp } from '../../ui/src/hooks/useMcpApp.js';

const host = vi.hoisted(() => ({
  ontoolresult: (_result: ToolResult) => {},
  onhostcontextchanged: (_context: McpUiHostContext) => {},
  connect: vi.fn(async () => {}),
  close: vi.fn(),
  getHostContext: () => ({ containerDimensions: { maxHeight: 600 } }),
  sendSizeChanged: vi.fn(async (_size: { height: number }) => {}),
}));

vi.mock('@modelcontextprotocol/ext-apps', () => ({
  App: class {
    connect = host.connect;
    close = host.close;
    getHostContext = host.getHostContext;
    sendSizeChanged = host.sendSizeChanged;

    set ontoolresult(handler: typeof host.ontoolresult) {
      host.ontoolresult = handler;
    }

    set onhostcontextchanged(handler: typeof host.onhostcontextchanged) {
      host.onhostcontextchanged = handler;
    }
  },
  PostMessageTransport: class {},
}));

const APP_INFO = { name: 'Test widget', version: '1.0.0' };

function Widget() {
  useMcpApp({ appInfo: APP_INFO });
  return null;
}

it('reports the rendered inline height after results arrive and clears it in fullscreen', async () => {
  const widget = document.createElement('div');
  widget.id = 'root';
  document.body.append(widget);
  const root = createRoot(widget);
  const disconnect = vi.fn();
  let notifyResize = () => {};
  const observe = vi.fn();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        notifyResize = callback;
      }
      observe = observe;
      disconnect = disconnect;
    },
  );
  const layout = vi
    .spyOn(widget, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(0, 0, 760, 730));

  try {
    await act(async () => root.render(createElement(Widget)));
    expect(observe).not.toHaveBeenCalled();

    await act(async () => host.ontoolresult({ content: [] }));
    expect(observe).toHaveBeenCalledWith(widget);
    notifyResize();
    expect(host.sendSizeChanged).toHaveBeenLastCalledWith({ height: 600 });
    expect(document.documentElement.style.height).toBe('600px');

    layout.mockReturnValue(new DOMRect(0, 0, 760, 315.5));
    notifyResize();
    notifyResize();
    expect(host.sendSizeChanged.mock.calls).toEqual([[{ height: 600 }], [{ height: 316 }]]);
    expect(document.documentElement.style.height).toBe('316px');

    await act(async () => host.onhostcontextchanged({ displayMode: 'fullscreen' }));
    expect(disconnect).toHaveBeenCalledOnce();
    expect(document.documentElement.style.height).toBe('');
  } finally {
    await act(async () => root.unmount());
    widget.remove();
    vi.unstubAllGlobals();
  }
});
