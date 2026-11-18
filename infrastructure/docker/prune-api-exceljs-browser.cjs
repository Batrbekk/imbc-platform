const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const { dirname, join, relative, sep } = require('node:path');

// API uses the CommonJS entry. ExcelJS ships browser bundles with a separate embedded UUID.
function pruneExcelJsBrowserBundles(deployedApi) {
  assert(deployedApi, 'Expected the path to the deployed API');
  const root = fs.realpathSync(deployedApi);
  const fromApi = createRequire(join(root, 'package.json'));
  const manifest = fs.realpathSync(fromApi.resolve('exceljs/package.json'));
  assert(relative(root, manifest).startsWith('node_modules' + sep), 'ExcelJS is outside the deployed API');
  const pkg = fromApi(manifest);
  assert.deepEqual([pkg.version, pkg.main, pkg.browser], ['4.4.0', './excel.js', './dist/exceljs.min.js']);
  assert.equal(fromApi.resolve('exceljs'), join(dirname(manifest), 'excel.js'));
  const dist = join(dirname(manifest), 'dist');
  assert.equal(fs.realpathSync(dist), dist, 'Unexpected ExcelJS dist location');
  const names = ['exceljs.bare.js', 'exceljs.bare.min.js', 'exceljs.js', 'exceljs.min.js'];
  const files = names.flatMap((name) => [join(dist, name), join(dist, name + '.map')]);
  for (const file of files) assert(fs.lstatSync(file).isFile(), 'Unexpected ExcelJS bundle at ' + file);
  for (const file of files) fs.unlinkSync(file);
}

pruneExcelJsBrowserBundles(process.argv[2]);
