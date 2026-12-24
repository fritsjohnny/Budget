const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const file = path.join(__dirname, '..', 'src', 'assets', 'app-version.json');

function validate(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version.versionName) ||
      !Number.isInteger(version.versionCode) || version.versionCode < 1 || version.versionCode > 2100000000) {
    throw new Error('Versão inválida em app-version.json.');
  }
  return version;
}

function compareNames(left, right) {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

const current = validate(JSON.parse(fs.readFileSync(file, 'utf8')));
const command = process.argv[2];

if (command === 'bump') {
  const parts = current.versionName.split('.').map(Number);
  parts[2]++;
  const next = validate({ versionName: parts.join('.'), versionCode: current.versionCode + 1 });
  fs.writeFileSync(file, JSON.stringify(next, null, 2) + '\n');
  console.log(`${current.versionName} -> ${next.versionName} (code ${next.versionCode})`);
} else if (command === 'check') {
  if (process.argv[3] === '--base') {
    const base = process.argv[4];
    if (!base || !/^[a-f0-9]{40}$/i.test(base)) throw new Error('Informe um SHA completo para --base.');
    const listing = execFileSync('git', ['ls-tree', '--full-tree', '--name-only', base, 'budgetsite/src/assets/app-version.json'], { encoding: 'utf8' });
    const previous = listing.trim()
      ? validate(JSON.parse(execFileSync('git', ['show', `${base}:budgetsite/src/assets/app-version.json`], { encoding: 'utf8' })))
      : { versionName: '1.0.0', versionCode: 1 };
    if (current.versionCode <= previous.versionCode || compareNames(current.versionName, previous.versionName) <= 0) {
      throw new Error('A publicação precisa de versão e versionCode superiores à base.');
    }
  }
  console.log(`Versão ${current.versionName}, code ${current.versionCode}`);
} else {
  throw new Error('Use bump ou check [--base SHA].');
}
