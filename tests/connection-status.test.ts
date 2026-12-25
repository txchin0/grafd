import { describe, expect, it } from 'vitest';
import { connectionWording, showConnection } from '../src/client/connection-status.js';

function standInElement() {
  const classes = new Set<string>();
  const attributes = new Map<string, string>();
  return {
    title: '',
    textContent: '',
    classes,
    attributes,
    classList: { toggle: (name: string, on: boolean) => void (on ? classes.add(name) : classes.delete(name)) },
    setAttribute: (name: string, value: string) => void attributes.set(name, value),
  };
}

describe('the connection status', () => {
  it('names the state on the dot, and shows the banner only while disconnected', () => {
    const dot = standInElement();
    const banner = standInElement();
    const elements = { dot, banner } as unknown as Parameters<typeof showConnection>[0];

    showConnection(elements, 'server', false);
    expect(banner.classes.has('hidden')).toBe(false);
    expect(banner.textContent).toBe('Disconnected: changes are kept in this tab and saved when the server is back');
    expect(dot.title).toBe(banner.textContent);
    expect(dot.attributes.get('aria-label')).toBe(banner.textContent);

    showConnection(elements, 'server', true);
    expect(banner.classes.has('hidden')).toBe(true);
    expect(dot.classes.has('connected')).toBe(true);
    expect(dot.title).toBe(connectionWording('server', true));
  });
});
