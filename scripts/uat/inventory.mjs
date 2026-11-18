import { execFileSync } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { CHANNELS } from './contract.mjs';

export function inventory() {
  const apps = { chrome: 'Google Chrome', edge: 'Microsoft Edge', firefox: 'Firefox', safari: 'Safari' };
  const binaries = { chrome: 'chromedriver', edge: 'msedgedriver', firefox: 'geckodriver', safari: 'safaridriver' };
  return { schemaVersion: 1, kind: 'browser-inventory-not-uat', platform: process.platform, observedAt: Date.now(),
    channels: CHANNELS.map(channel => {
      let version = null, driverInstalled = false;
      if (process.platform === 'darwin') {
        try {
          const raw = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', `/Applications/${apps[channel]}.app/Contents/Info.plist`],
            { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
          if (/^\d+(?:\.\d+){0,3}$/.test(raw)) version = raw;
        } catch { /* An absent app is never replaced with a cached Playwright engine. */ }
      }
      const search = ['/usr/bin', '/System/Cryptexes/App/usr/bin', ...(process.env.PATH ?? '').split(':').filter(p => p.startsWith('/'))];
      for (const dir of search) { try { accessSync(`${dir}/${binaries[channel]}`, constants.X_OK); driverInstalled = true; break; } catch { /* absent */ } }
      return { channel, application: version ? 'installed' : process.platform === 'darwin' ? 'not-found-in-Applications' : 'inventory-not-supported',
        version, driverInstalled, currentReleaseVerified: false, uat: 'not-run' };
    }) };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(JSON.stringify(inventory(), null, 2));
