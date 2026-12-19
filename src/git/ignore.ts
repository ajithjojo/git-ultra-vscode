import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

export async function addIgnoreRule(target: string, file: string): Promise<boolean> {
  if (/[\r\n]/.test(file)) { throw new Error('Git ignore rules cannot contain line breaks.'); }
  // Anchor to this repository and treat glob characters and spaces literally.
  const rule = '/' + file.replace(/[\\*?\[ ]/g, '\\$&');
  const handle = await open(target, constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW);
  try {
    const text = await handle.readFile('utf8');
    const lines = text.split(/\r?\n/);
    const lastRule = lines.reverse().find(line => line && !line.startsWith('#'));
    if (lastRule === rule) { return false; }
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const separator = text && !text.endsWith('\n') ? eol : '';
    await handle.writeFile(separator + rule + eol);
    return true;
  } finally {
    await handle.close();
  }
}
