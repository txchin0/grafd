// What a path a .flow file is given may look like. One rule for every platform and backend: a
// workspace made on Linux or in a browser has to open on Windows too, where some of these names
// are refused and others are worse than refused — `bad:name.flow` is written, silently, into a
// hidden stream of a file called `bad`. The rule is for paths being given to a file. A file that
// already has an odd name elsewhere still opens and saves under it.

export const IGNORED_DIRECTORIES: ReadonlySet<string> = new Set(['node_modules', '.git', '.claude', 'dist']);

const FORBIDDEN_CHARACTERS = /[<>:"|?*\\]/;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
// Windows reserves these whatever extension follows, so `con.flow` is as unusable as `con`.
const RESERVED_WINDOWS_NAME = /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])\s*(\.|$)/i;
const FLOW_EXTENSION = '.flow';

// Why no .flow file may be given this path, in words for the user, or null when one may.
export function flowPathProblem(path: string): string | null {
  const segments = path.split('/');
  for (const [index, segment] of segments.entries()) {
    const isFileName = index === segments.length - 1;
    const problem = isFileName ? fileNameProblem(segment) : folderNameProblem(segment);
    if (problem) return problem;
  }
  return null;
}

function fileNameProblem(name: string): string | null {
  if (!name.endsWith(FLOW_EXTENSION)) return `A flow is kept in a file whose name ends in ${FLOW_EXTENSION}.`;
  const stem = name.slice(0, -FLOW_EXTENSION.length);
  if (stem === '') return 'The file needs a name.';
  if (endsInDotOrSpace(stem)) return 'A name cannot end with a dot or a space.';
  return nameProblem(name);
}

function folderNameProblem(name: string): string | null {
  if (IGNORED_DIRECTORIES.has(name)) return `Files in a folder named “${name}” are hidden from the workspace.`;
  return nameProblem(name);
}

function nameProblem(name: string): string | null {
  if (name === '') return 'A folder in the path has no name.';
  if (name === '.' || name === '..') return `A path cannot contain “${name}”. Start it from the top of the workspace.`;
  const forbidden = name.match(FORBIDDEN_CHARACTERS);
  if (forbidden) return `A name cannot contain ${forbidden[0]} — these are not allowed: < > : " | ? * \\`;
  if (CONTROL_CHARACTERS.test(name)) return 'A name cannot contain invisible control characters.';
  if (name.startsWith('.')) return 'Names starting with “.” are hidden from the workspace.';
  if (endsInDotOrSpace(name)) return 'A name cannot end with a dot or a space.';
  if (RESERVED_WINDOWS_NAME.test(name)) return `“${name}” is a name Windows keeps for itself — pick another.`;
  return null;
}

function endsInDotOrSpace(name: string): boolean {
  return /[.\s]$/.test(name);
}
