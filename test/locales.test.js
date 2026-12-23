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
  assert.deepEqual(localeDirs, ['en', 'es', 'zh_CN']);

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
    for (const key of baseKeys) {
      const entry = catalogs[loc][key];
      assert.ok(entry?.message.trim(), loc + '/' + key);
      const args = message => (message.match(/\$ARG\d+\$/g) || []).sort();
      assert.deepEqual(args(entry.message), args(catalogs.en[key].message), loc + '/' + key);
      assert.deepEqual(entry.placeholders, catalogs.en[key].placeholders);
    }
    assert.deepEqual(Object.keys(catalogs[loc]).sort(), baseKeys, `Key parity mismatch for ${loc}`);
  }
});

import { resolveLocale, setLocale, t } from '../src/core/i18n.js';
import { normalizeConfig } from '../src/core/config.js';
import { languageDisplayName, mapGoogleTargetLang } from '../src/core/translator.js';

test('browser locale, UI override and translation language are independent', () => {
  assert.equal(normalizeConfig({}).uiLang, 'auto');
  for (const [browser, expected] of [['es-419','es'],['zh_TW','zh'],['en-US','en'],['de','en']]) {
    assert.equal(resolveLocale('auto', browser), expected);
    assert.equal(resolveLocale('es', browser), 'es');
  }
  for (const targetLang of ['zh-Hans', 'en', 'es']) {
    for (const uiLang of ['zh','en','es']) {
      const cfg = normalizeConfig({uiLang,targetLang});
      assert.equal(setLocale(cfg.uiLang), uiLang);
      assert.equal(cfg.targetLang, targetLang);
      assert.ok(t('failed', '$1').includes('$1'));
    }
  }
  assert.equal(languageDisplayName('es'), 'Spanish');
  assert.equal(mapGoogleTargetLang('zh-Hans'), 'zh-CN');
  for (const [sourceLang, whisper] of [['zh','chinese'],['es','spanish']]) {
    const cfg = normalizeConfig({ sourceLang });
    assert.equal(cfg.whisperLanguage, whisper);
    assert.equal(cfg.modelId, 'onnx-community/whisper-base');
  }
});

import { timelineKey } from '../src/core/video-timeline.js';
import { TranslationService } from '../src/core/translator.js';
import { TextTrackFallback } from '../src/content/text-track-fallback.js';

test('translation and video caches follow target language independently of interface', async () => {
  const service = new TranslationService();
  const cfg = normalizeConfig({sourceLang:'en',targetLang:'es',translatorProvider:'google'});
  const same = {...cfg,uiLang:'zh'};
  const other = {...cfg,targetLang:'zh-Hans'};
  assert.equal(timelineKey('video', cfg), timelineKey('video', same));
  assert.notEqual(timelineKey('video', cfg), timelineKey('video', other));
  const calls = [];
  service.google.translate = async (text, target, source) => {
    calls.push([source,target]);
    return target === 'es' ? 'Hola' : '你好';
  };
  assert.equal((await service.translate('Hello',cfg)).text, 'Hola');
  assert.equal((await service.translate('Hello',same)).cached, true);
  assert.equal((await service.translate('Hello',other)).text, '你好');
  assert.equal((await service.translate('Hello',{...cfg,targetLang:'en'})).text, 'Hello');
  assert.deepEqual(calls, [['en','es'],['en','zh-Hans']]);
});

test('native fullscreen switches language tracks and reuses each on return', () => {
  const video = {textTracks: [], addTextTrack(kind,label,language) {
    const track = {kind,label,language};
    this.textTracks.push(track);
    return track;
  }};
  const fallback = new TextTrackFallback();
  const spanish = fallback.attach(video,'es');
  const english = fallback.attach(video,'en');
  assert.equal(spanish.mode, 'hidden');
  assert.equal(english.language, 'en');
  assert.equal(fallback.attach(video,'es'), spanish);
  assert.equal(english.mode, 'hidden');
  assert.equal(video.textTracks.length, 2);
});
