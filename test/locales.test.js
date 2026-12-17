import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const localesDir = path.join(root, '_locales');

test('all shipped locales have matching keys and satisfy Chrome Web Store length limits', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  assert.equal(manifest.default_locale, 'en');
  assert.equal(manifest.name, '__MSG_extName__');
  assert.equal(manifest.description, '__MSG_extDesc__');

  const localeDirs = fs.readdirSync(localesDir).sort();
  assert.deepEqual(localeDirs, ['en', 'zh_CN']);

  const catalogs = {};
  for (const loc of localeDirs) {
    const file = path.join(localesDir, loc, 'messages.json');
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    catalogs[loc] = data;

    const nameLen = [...(data.extName?.message || '')].length;
    const descLen = [...(data.extDesc?.message || '')].length;
    const cmdLen = [...(data.cmdToggleCapture?.message || '')].length;

    assert.ok(nameLen > 0 && nameLen <= 75, `${loc} extName length ${nameLen} must be 1..75`);
    assert.ok(descLen > 0 && descLen <= 132, `${loc} extDesc length ${descLen} must be 1..132`);
    assert.ok(cmdLen > 0, `${loc} cmdToggleCapture must not be empty`);
  }

  const baseKeys = Object.keys(catalogs.en).sort();
  for (const loc of localeDirs) {
    assert.deepEqual(Object.keys(catalogs[loc]).sort(), baseKeys, `Key parity mismatch for ${loc}`);
  }
});
