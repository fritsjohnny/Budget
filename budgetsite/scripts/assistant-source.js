const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const root = path.resolve(__dirname, '..');
const files = {
  'purchase-review.ts': 'src/app/assistant/purchase-review.ts',
  'local-model.ts': 'src/app/assistant/local-model.ts',
  'assistant-tools.ts': 'src/app/assistant/assistant-tools.ts',
  'budget-assistant.component.ts': 'src/app/assistant/budget-assistant.component.ts',
  'account.component.ts': 'src/app/components/account/account.component.ts',
  'budget.component.ts': 'src/app/components/budget/budget.component.ts',
  'cardsnotifications.component.ts': 'src/app/components/cardsnotifications/cardsnotifications.component.ts',
  'cardpostings.component.ts': 'src/app/components/cardpostings/cardpostings.component.ts',
  'accountpostings.component.ts': 'src/app/components/accountpostings/accountpostings.component.ts'
};
let revision = 'unknown';
try { revision = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(); } catch {}
const sources = {};
for (const [name, file] of Object.entries(files)) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  if (/(password|apiKey|secret|connectionString)\s*=\s*["'][^"']{12,}/i.test(source)) {
    throw new Error('Fonte requer revisão de segredos: ' + name);
  }
  sources[name] = source;
}
fs.writeFileSync(path.join(root, 'src/assets/assistant-source.json'), JSON.stringify({ revision, sources }, null, 2) + '\n');
