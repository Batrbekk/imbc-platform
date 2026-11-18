import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { SOURCE, require } from './contract.mjs';
import { gitRead } from './git-read.mjs';
export async function verifyCheckout(root, source = SOURCE) {
  require(await realpath(root) === root, 'source-realpath');
  require(gitRead(root, 'rev-parse', 'HEAD').trim() === source, 'source-head');
  // No pathspec: root workspace/build config and every other tracked/untracked path count.
  require(!gitRead(root, 'status', '--porcelain', '--untracked-files=all').trim(), 'source-dirty');
  const tree = gitRead(root, 'ls-tree', '-rz', '--full-tree', source).split('\0').filter(Boolean);
  for (const entry of tree) {
    const match = /^(100644|100755) blob ([a-f0-9]{40})\t([\s\S]+)$/.exec(entry);
    require(match, 'source-nonregular-entry');
    const [, mode, oid, path] = match, file = join(root, path), stat = await lstat(file);
    require(!stat.isSymbolicLink() && stat.isFile() && await realpath(file) === file, 'source-symlink');
    require(Boolean(stat.mode & 0o111) === (mode === '100755'), 'source-file-mode');
    const bytes = await readFile(file);
    const actual = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    // Also detects assume-unchanged / skip-worktree files that git status may conceal.
    require(actual === oid, 'source-file-bytes');
  }
}

export async function verifyDist(dist, assets) {
  const files = [];
  async function walk(path, relative = '') {
    const st = await lstat(path);
    require(!st.isSymbolicLink() && await realpath(path) === path, 'dist-symlink');
    if (st.isDirectory()) {
      require(relative === '' || assets.some(a => a.path.startsWith(relative + '/')), 'source-asset-set');
      for (const name of await readdir(path)) await walk(join(path, name), `${relative}/${name}`);
    } else {
      require(st.isFile(), 'dist-nonregular');
      files.push(relative);
    }
  }
  require((await lstat(dist)).isDirectory(), 'dist-directory');
  await walk(dist);
  require(JSON.stringify(files.sort()) === JSON.stringify(assets.map(a => a.path).sort()), 'source-asset-set');
  for (const asset of assets) require(createHash('sha256').update(await readFile(join(dist, asset.path))).digest('hex') === asset.sha256, 'source-asset-hash');
}
