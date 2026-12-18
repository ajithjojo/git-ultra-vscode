import { execFile } from 'node:child_process';

export class GitCli {
  constructor(readonly executable: string, readonly root: string, private readonly index?: string) {}

  withIndex(index: string): GitCli {
    return new GitCli(this.executable, this.root, index);
  }

  run(args: string[], input = '', allowMissing = false): Promise<string> {
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: ':' };
    for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX',
      'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_GLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS']) {
      delete env[key];
    }
    if (this.index) { env.GIT_INDEX_FILE = this.index; }
    return new Promise((resolve, reject) => {
      const child = execFile(this.executable, args, {
        cwd: this.root, env, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024
      }, (error, stdout, stderr) => {
        if (error && !(allowMissing && error.code === 1)) {
          reject(new Error(stderr.trim() || stdout.trim() || error.message));
        } else {
          resolve(stdout);
        }
      });
      child.stdin?.on('error', error => {
        if ((error as NodeJS.ErrnoException).code !== 'EPIPE') { reject(error); }
      });
      child.stdin?.end(input);
    });
  }
}
