// Works out the version and git commit the app was built from.
// The Docker build writes version.json (see Dockerfile); running from a checkout reads .git directly.
import fs from 'node:fs';
import path from 'node:path';

export function readCommit(dir) {
  try {
    const git = path.join(dir, '.git');
    const head = fs.readFileSync(path.join(git, 'HEAD'), 'utf8').trim();
    if (/^[0-9a-f]{40}$/.test(head)) return head;
    const ref = head.replace(/^ref:\s*/, '');
    const loose = path.join(git, ref);
    if (fs.existsSync(loose)) return fs.readFileSync(loose, 'utf8').trim();
    const packed = fs.readFileSync(path.join(git, 'packed-refs'), 'utf8').split('\n').find(l => l.endsWith(' ' + ref));
    return packed ? packed.split(' ')[0] : null;
  } catch { return null; }
}

export function loadVersion(root) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  let built = {};
  try { built = JSON.parse(fs.readFileSync(path.join(root, 'version.json'), 'utf8')); } catch {}
  const commit = built.commit || readCommit(root);
  return { version: pkg.version, commit, short: commit ? commit.slice(0, 7) : 'dev', builtAt: built.builtAt || null };
}

// `node src/version.js <checkout> <out.json>` is run during the Docker build.
if (process.argv[1] && process.argv[1].endsWith('version.js') && process.argv[2]) {
  const commit = readCommit(process.argv[2]);
  fs.writeFileSync(process.argv[3] || 'version.json', JSON.stringify({ commit, builtAt: new Date().toISOString() }));
  console.log('version.json:', commit);
}
