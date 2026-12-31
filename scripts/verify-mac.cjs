// Run after npm run build:mac -- --arm64. Accepts an alternate .app path.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const asar = require('@electron/asar');
const source = require('../package.json');
const app = path.resolve(process.argv[2] || 'release-final/mac-arm64/Lark Copilot.app');
const contents = path.join(app, 'Contents');
const resources = path.join(contents, 'Resources');
const archive = path.join(resources, 'app.asar');
const info = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', path.join(contents, 'Info.plist')]));
assert.equal(info.CFBundleIdentifier, 'com.larkcopilot.desktop');
assert.equal(info.CFBundleShortVersionString, source.version);
assert.equal(info.CFBundleExecutable, 'Lark Copilot');
const arch = execFileSync('file', ['-b', path.join(contents, 'MacOS', info.CFBundleExecutable)], { encoding: 'utf8' });
assert.match(arch, /arm64/);
assert.ok(fs.statSync(path.join(resources, info.CFBundleIconFile)).size > 0);
for (const key of ['NSMicrophoneUsageDescription', 'NSScreenCaptureUsageDescription', 'NSAudioCaptureUsageDescription']) {
  assert.ok(info[key]?.startsWith('Lark Copilot'), key);
}
console.log(info.CFBundleIdentifier, info.CFBundleShortVersionString, arch.trim(), 'icon and three usage descriptions present');
const pkg = JSON.parse(asar.extractFile(archive, 'package.json'));
assert.equal(pkg.main, source.main);
assert.equal(pkg.version, source.version);
const files = asar.listPackage(archive).map(name => name.slice(1)).filter(name => !asar.statFile(archive, name).files);
const expected = ['package.json', ...['dist', 'dist-electron'].flatMap(dir =>
  fs.readdirSync(dir, { recursive: true }).map(file => path.join(dir, file)).filter(file => fs.statSync(file).isFile()))];
assert.deepEqual(files.sort(), expected.sort());
for (const name of files) {
  const data = asar.extractFile(archive, name);
  if (name !== 'package.json') assert.ok(data.equals(fs.readFileSync(name)), 'Stale package file ' + name);
  assert.ok(!/AIza[\w-]{35}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(data.toString()), 'Credential marker in ' + name);
}
const worker = files.find(name => /pdf\.worker.*\.mjs$/.test(name));
assert.ok(worker && asar.statFile(archive, worker).unpacked, 'PDF worker must be unpacked');
console.log(files.length, 'files, compiled outputs byte-matched, no secret markers, unpacked worker', worker);
execFileSync('codesign', ['--verify', '--deep', '--strict', app]);
const signature = spawnSync('codesign', ['-dv', '--verbose=4', app], {encoding:'utf8'});
assert.equal(signature.status, 0);
console.log(signature.stderr.split('\n').filter(s => /flags=|Signature=|TeamIdentifier=|Authority=/.test(s)).join('\n'));
if (!signature.stderr.includes('Signature=adhoc')) assert.match(signature.stderr, /flags=.*runtime/);
const entitlements = execFileSync('codesign', ['-d', '--entitlements', '-', '--xml', app]);
const ent = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', '-'], {input: entitlements}));
assert.equal(ent['com.apple.security.cs.allow-jit'], true);
assert.equal(ent['com.apple.security.device.audio-input'], true);
assert.ok(!ent['com.apple.security.cs.allow-unsigned-executable-memory'] && !ent['com.apple.security.cs.disable-library-validation']);
console.log('Verified strict signature and entitlements. Notarization not assessed.');
