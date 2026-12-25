// The page the client code expects, checked without a browser: every element it looks up is in
// index.html, every colour the stylesheet names is declared, and what floats over the page is
// bounded by the window.

import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const html = read('public/index.html');
const styles = read('public/style.css');
const themes = read('public/themes.css');
const clientSources = readdirSync(new URL('../src/client/', import.meta.url))
  .filter((name) => name.endsWith('.ts'))
  .map((name) => read(`src/client/${name}`));

const matchesOf = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((match) => match[1]);

// Set on an element by the code that draws it.
const TOKENS_SET_BY_SCRIPT = new Set(['--swatch-color']);

function ruleFor(selector: string): string {
  const start = styles.indexOf(`\n${selector} {`);
  if (start === -1) throw new Error(`style.css has no rule for ${selector}`);
  return styles.slice(start, styles.indexOf('}', start));
}

describe('index.html', () => {
  const ids = matchesOf(html, /\bid="([^"]+)"/g);

  it('gives every id once', () => {
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
  });

  it('has every element the client looks up by id', () => {
    const lookedUp = clientSources.flatMap((source) => matchesOf(source, /(?:elementById(?:<\w+>)?|getElementById)\('([^']+)'\)/g));
    expect(lookedUp.length).toBeGreaterThan(0);
    expect(lookedUp.filter((id) => !ids.includes(id))).toEqual([]);
  });

  it('points every label and description at an element there is', () => {
    const references = matchesOf(html, /\b(?:for|list|aria-controls|aria-labelledby|aria-describedby)="([^"]+)"/g)
      .flatMap((value) => value.split(' '));
    expect(references.filter((id) => !ids.includes(id))).toEqual([]);
  });

  it('names every tool for when its label is hidden', () => {
    const toolButtons = matchesOf(html, /<button (id="tool-[^>]+)>/g);
    expect(toolButtons).toHaveLength(6);
    for (const button of toolButtons) expect(button).toMatch(/aria-label="[^"]+".* title="[^"]+"/);
  });
});

describe('style.css', () => {
  it('uses only tokens that are declared', () => {
    const declared = new Set(matchesOf(styles + themes, /(--[\w-]+)\s*:/g));
    const used = new Set(matchesOf(styles, /var\((--[\w-]+)/g));
    expect([...used].filter((token) => !declared.has(token) && !TOKENS_SET_BY_SCRIPT.has(token))).toEqual([]);
  });

  it('bounds whatever floats over the page, and lets it scroll', () => {
    for (const [bounded, scrolling] of [
      ['.modal-panel', '.modal-panel'],
      ['.modal-panel', '.modal-body'],
      ['#inspector', '.inspector-section'],
      ['#graph-panel', '#gp-body'],
      ['.context-menu', '.context-menu'],
    ]) {
      expect(ruleFor(bounded), bounded).toMatch(/max-height:/);
      expect(ruleFor(scrolling), scrolling).toMatch(/overflow-y: auto/);
    }
  });
});
