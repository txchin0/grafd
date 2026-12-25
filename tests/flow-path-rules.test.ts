import { describe, expect, it } from 'vitest';
import { flowPathProblem } from '../src/shared/flow-path-rules.js';
import { newFlowPathProblem, withExistingFolderSpelling, extractedFlowPath } from '../src/client/flow-paths.js';

describe('flowPathProblem', () => {
  it('allows ordinary names and folders, in any script', () => {
    for (const path of ['main.flow', 'auth/log in.flow', 'a/b/c.flow', 'v1.2 plan.flow', 'über/日本.flow', 'console.flow', 'com10.flow']) {
      expect(flowPathProblem(path), path).toBeNull();
    }
  });

  it('refuses what Windows cannot store under that name, on every platform', () => {
    const refused = [
      'bad:name?*.flow', 'what now?.flow', 'a<b.flow', 'a>b.flow', 'a"b.flow', 'a|b.flow', 'a*b.flow', 'a\\b.flow',
      'tab\there.flow', 'con.flow', 'CON.flow', 'nul.flow', 'aux.notes.flow', 'LPT1.flow', 'com9/x.flow',
      'ends in dot..flow', 'ends in space .flow', 'folder./x.flow', 'folder /x.flow',
    ];
    for (const path of refused) expect(flowPathProblem(path), path).not.toBeNull();
  });

  it('refuses empty and relative segments, and names the workspace would hide', () => {
    for (const path of ['', '.flow', 'a//b.flow', '/a.flow', './a.flow', '../a.flow', 'a/../b.flow', '.secret.flow', '.git/a.flow', 'dist/a.flow', 'notes.md']) {
      expect(flowPathProblem(path), path).not.toBeNull();
    }
  });
});

describe('newFlowPathProblem', () => {
  const files = ['main.flow', 'auth/login.flow'];

  it('names the file already there', () => {
    expect(newFlowPathProblem(files, 'Main.flow')).toMatch(/main\.flow already exists/);
  });

  it('refuses a path through a file and one that is a folder', () => {
    expect(newFlowPathProblem(files, 'main.flow/inner.flow')).toMatch(/is a file/);
    expect(newFlowPathProblem(['odd.flow/x.flow'], 'odd.flow')).toMatch(/is a folder/);
  });
});

describe('withExistingFolderSpelling', () => {
  it('spells the folders there are as they are, and leaves new ones as typed', () => {
    const files = ['Auth/Steps/one.flow'];
    expect(withExistingFolderSpelling(files, 'auth/steps/two.flow')).toBe('Auth/Steps/two.flow');
    expect(withExistingFolderSpelling(files, 'auth/New/two.flow')).toBe('Auth/New/two.flow');
    expect(withExistingFolderSpelling(files, 'Other/two.flow')).toBe('Other/two.flow');
    expect(withExistingFolderSpelling(files, 'two.flow')).toBe('two.flow');
  });
});

describe('extractedFlowPath', () => {
  it('steps around a name Windows reserves', () => {
    expect(flowPathProblem(extractedFlowPath([], 'main.flow', 'Con'))).toBeNull();
  });
});
