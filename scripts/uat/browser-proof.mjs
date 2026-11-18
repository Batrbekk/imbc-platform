import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { SmokeError, require, PRODUCTS, validateBrowserPin } from './contract.mjs';

export async function verifyBrowserPin(pin) {
  validateBrowserPin(pin);
  require(process.platform === 'darwin', 'browser-product-platform-unsupported');
  const product = PRODUCTS[pin.channel], bundle = pin.appBundle;
  require(await realpath(bundle) === bundle && (await lstat(bundle)).isDirectory(), 'browser-bundle-realpath');
  if (pin.channel === 'safari') require(bundle === await realpath('/Applications/Safari.app'), 'browser-system-safari');
  const readPlist = field => {
    try { return execFileSync('/usr/libexec/PlistBuddy', ['-c', `Print :${field}`, join(bundle, 'Contents/Info.plist')],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim(); }
    catch { throw new SmokeError('browser-product-metadata'); }
  };
  require(readPlist('CFBundleIdentifier') === product.id && readPlist('CFBundleExecutable') === product.executable &&
    readPlist('CFBundleShortVersionString') === pin.version, 'browser-product-metadata');
  const binary = join(bundle, 'Contents/MacOS', product.executable);
  require(await realpath(binary) === binary && (await lstat(binary)).isFile(), 'browser-binary-realpath');
  const signature = `identifier "${product.id}" and anchor apple${product.team ? ` generic and certificate leaf[subject.OU] = "${product.team}"` : ''}`;
  try { execFileSync('/usr/bin/codesign', ['--verify', '--strict', '-R', signature, bundle],
    { stdio: ['ignore', 'ignore', 'ignore'], timeout: 20_000 }); }
  catch { throw new SmokeError('browser-product-signature'); }
  require(createHash('sha256').update(await readFile(binary)).digest('hex') === pin.binarySha256, 'browser-binary-hash');
  return { binary, receipt: { product: product.product, version: pin.version, binarySha256: pin.binarySha256,
    signedProductVerified: true, requestedBinary: pin.channel === 'safari' ? 'verified-system-safari' : 'explicit-capability',
    actualDriverBinary: 'owner-attested', headed: 'owner-attested', noArgumentOverrides: 'owner-attested' } };
}
