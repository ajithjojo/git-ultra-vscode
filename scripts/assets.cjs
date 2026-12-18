const fs = require('node:fs');
const path = require('node:path');
const source = path.dirname(require.resolve('@vscode/codicons/package.json'));
fs.mkdirSync('dist/ui', { recursive: true });
for (const file of ['codicon.ttf', 'codicon.css']) {
  fs.copyFileSync(path.join(source, 'dist', file), 'dist/ui/' + file);
}
for (const file of ['LICENSE', 'LICENSE-CODE']) {
  fs.copyFileSync(path.join(source, file), 'dist/ui/CODICONS-' + file + '.txt');
}
