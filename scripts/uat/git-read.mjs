import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { SmokeError, require } from './contract.mjs';

/** The only production Git reader. No inherited GIT_*, replacement objects, hooks or transports. */
export function gitRead(root, ...args) {
  require(isAbsolute(root) && realpathSync(root) === root, 'source-realpath');
  require(['rev-parse', 'status', 'ls-tree', 'show'].includes(args[0]), 'source-git-command');
  const env = { PATH: '/usr/bin:/bin', LANG: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_ALLOW_PROTOCOL: '' };
  const prefix = ['--no-replace-objects', '--no-lazy-fetch', '--literal-pathspecs',
    '-c', 'protocol.allow=never', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.untrackedCache=false', '-C', root];
  const read = command => {
    try { return execFileSync('/usr/bin/git', [...prefix, ...command], { env, encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000, maxBuffer: 16 * 1024 * 1024 }); }
    catch { throw new SmokeError('source-git-read'); }
  };
  require(read(['rev-parse', '--show-toplevel']).trim() === root, 'source-git-toplevel');
  return read(args);
}
