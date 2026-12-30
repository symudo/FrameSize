import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const isStrict = args.includes('--strict');
const rawTag = args.find((arg) => !arg.startsWith('-')) || '';
const version = rawTag.replace(/^v/i, '').trim();

if (!version) {
  console.error('Usage: node scripts/extract-changelog.mjs [--strict] <tag-or-version>');
  process.exit(1);
}

const changelogPath = path.resolve('CHANGELOG.md');
if (!fs.existsSync(changelogPath)) {
  console.error('CHANGELOG.md not found');
  process.exit(1);
}

const content = fs.readFileSync(changelogPath, 'utf8').replace(/\r\n/g, '\n');
const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const headingRegex = new RegExp(`^## \\[${escaped}\\][^\\n]*\\n`, 'm');
const match = headingRegex.exec(content);

if (!match) {
  if (isStrict) {
    console.error(`No CHANGELOG.md section found for version ${version}`);
    process.exit(1);
  }
  // 未找到对应条目时回退输出默认提示，避免阻断发版
  console.log(`Release v${version}`);
  process.exit(0);
}

const start = match.index + match[0].length;
const rest = content.slice(start);
const nextHeadingIdx = rest.search(/^## \[/m);
const section = (nextHeadingIdx === -1 ? rest : rest.slice(0, nextHeadingIdx)).trim();

if (!section && isStrict) {
  console.error(`CHANGELOG.md section for version ${version} is empty`);
  process.exit(1);
}

console.log(section || `Release v${version}`);
