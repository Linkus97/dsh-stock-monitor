import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const exists = (file) => fs.existsSync(path.join(root, file));

test('package declares a DSH bundle and ships its display resources', () => {
  const pkg = readJson('package.json');
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml');
  assert.ok(exists('cordis.patch.yml'));
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  for (const file of [
    'index.js',
    'monitor.mjs',
    'commands.mjs',
    'config.example.json',
    'cordis.patch.yml',
    'locale',
    'icon.svg',
    'icon.png',
    'docs',
    'marketplace',
    'CHANGELOG.md',
    'CONTRIBUTING.md',
    'SECURITY.md',
  ]) {
    assert.ok(pkg.files.includes(file), `${file} must be in package files`);
    assert.ok(exists(file), `${file} must exist`);
  }
  assert.equal(pkg.scripts?.test, 'node --test');
});

test('localized metadata and detail documents are valid', () => {
  for (const locale of ['locale/en.json', 'locale/zh.json']) {
    const data = readJson(locale);
    assert.ok(data.meta.title);
    assert.ok(data.meta.description);
    assert.ok(data.meta.detail);
    assert.ok(exists(data.meta.detail), `${data.meta.detail} must exist`);
  }
  const detail = fs.readFileSync(path.join(root, 'docs/DETAIL.md'), 'utf8').trim();
  assert.equal(detail.split('\n').length, 1);
  assert.match(detail, /^!\[.+\]\(preview\.svg\)$/);
});

test('marketplace entry follows the community listing format', () => {
  const entry = fs.readFileSync(
    path.join(root, 'marketplace/Linkus97__dsh-stock-monitor.yml'),
    'utf8'
  );
  assert.match(entry, /^url: https:\/\/github\.com\/Linkus97\/dsh-stock-monitor$/m);
  assert.match(entry, /^category: notify$/m);
  assert.match(entry, /^icon: https:\/\/raw\.githubusercontent\.com\/Linkus97\/dsh-stock-monitor\/main\/icon\.png$/m);
  assert.match(entry, /^  en: .+\.$/m);
  assert.match(entry, /^tarball: /m);
});

test('example config does not contain a personal portfolio', () => {
  const config = readJson('config.example.json');
  assert.deepEqual(config.stocks, []);
  assert.deepEqual(config.qq.groups, []);
});

test('feature image is a self-contained 640x300 SVG', () => {
  const svg = fs.readFileSync(path.join(root, 'docs/preview.svg'), 'utf8');
  assert.match(svg, /width="640"/);
  assert.match(svg, /height="300"/);
  assert.match(svg, /viewBox="0 0 640 300"/);
  assert.doesNotMatch(svg, /<text\b|<script\b|<foreignObject\b|<style\b/i);
});
