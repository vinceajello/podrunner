import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { collectProjectFiles, matchesExcludePattern } from '../src/utils/ignoreFilter';

describe('ignoreFilter', () => {
  it('matches directory, wildcard, and exact filename patterns', () => {
    const patterns = ['.git', 'node_modules', '*.pyc', 'dist'];
    assert.equal(matchesExcludePattern('.git/HEAD', patterns), true);
    assert.equal(matchesExcludePattern('src/node_modules/pkg/index.js', patterns), true);
    assert.equal(matchesExcludePattern('trainer/__pycache__/mod.pyc', patterns), true);
    assert.equal(matchesExcludePattern('dist/bundle.js', patterns), true);
    assert.equal(matchesExcludePattern('src/train.py', patterns), false);
    assert.equal(matchesExcludePattern('configs/model.yaml', patterns), false);
  });

  it('collects non-excluded project files recursively', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runpod-test-'));
    try {
      fs.mkdirSync(path.join(tmpDir, '.git'));
      fs.writeFileSync(path.join(tmpDir, '.git', 'config'), 'ignored');
      fs.mkdirSync(path.join(tmpDir, 'src'));
      fs.writeFileSync(path.join(tmpDir, 'src', 'train.py'), 'print("hi")');
      fs.writeFileSync(path.join(tmpDir, 'src', 'cache.pyc'), 'binary');
      fs.writeFileSync(path.join(tmpDir, 'README.md'), '# project');

      const files = collectProjectFiles(tmpDir, ['.git', '*.pyc']);
      assert.deepEqual(
        files.map((f) => f.relativePosixPath),
        ['README.md', 'src/train.py'],
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
