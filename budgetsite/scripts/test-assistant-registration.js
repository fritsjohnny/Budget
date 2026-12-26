const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const main = fs.readFileSync(path.join(root, 'android/app/src/main/java/com/budget/app/MainActivity.java'), 'utf8');
const onCreate = main.slice(main.indexOf('protected void onCreate'), main.indexOf('protected void onNewIntent'));
const bridge = onCreate.indexOf('super.onCreate(');
assert(bridge >= 0, 'Bridge initialization missing');
for (const plugin of ['SafeAreaPlugin', 'BudgetLocalVoicePlugin', 'BudgetLocalModelPlugin', 'BudgetImagePlugin']) {
  const registration = 'registerPlugin(' + plugin + '.class)';
  const index = onCreate.indexOf(registration);
  assert(index >= 0 && index < bridge, plugin + ' must be registered before bridge creation');
  assert.strictEqual(onCreate.indexOf(registration, index + 1), -1, plugin + ' registered twice');
}
console.log('Assistant plugin registration order passed.');
