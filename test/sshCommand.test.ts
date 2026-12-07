import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Pod } from '../src/types';
import {
  buildSshConfigAlias,
  getPodHttpProxyUrl,
  posixQuote,
  resolveSshTarget,
  upsertSshConfigHostBlock,
} from '../src/utils/sshCommand';

const samplePod: Pod = {
  id: 'pod123',
  name: 'test-pod',
  desiredStatus: 'RUNNING',
  imageName: 'runpod/pytorch:latest',
  gpuCount: 1,
  vcpuCount: 4,
  memoryInGb: 32,
  volumeInGb: 40,
  containerDiskInGb: 30,
  costPerHr: 0.44,
  machine: {
    gpuDisplayName: 'RTX 4090',
    podHostId: 'pod123-host99',
  },
  runtime: {
    uptimeInSeconds: 120,
    ports: [
      {
        ip: '203.0.113.10',
        isIpPublic: true,
        privatePort: 22,
        publicPort: 14567,
        type: 'tcp',
      },
      {
        ip: '203.0.113.10',
        isIpPublic: true,
        privatePort: 8888,
        publicPort: 8888,
        type: 'http',
      },
    ],
    gpus: [],
  },
};

describe('sshCommand utilities', () => {
  it('resolves direct TCP SSH target by default when port 22 is mapped', () => {
    const target = resolveSshTarget(samplePod, false);
    assert.deepEqual(target, {
      mode: 'direct',
      host: '203.0.113.10',
      port: 14567,
      username: 'root',
      displayCommand: 'ssh root@203.0.113.10 -p 14567',
    });
  });

  it('resolves RunPod SSH proxy when preferProxy is true or port 22 is absent', () => {
    const target = resolveSshTarget(samplePod, true);
    assert.deepEqual(target, {
      mode: 'proxy',
      host: 'ssh.runpod.io',
      port: 22,
      username: 'pod123-host99',
      displayCommand: 'ssh pod123-host99@ssh.runpod.io',
    });
  });

  it('quotes POSIX arguments safely and builds proxy URLs', () => {
    assert.equal(posixQuote("/workspace/it's/file.py"), "'/workspace/it'\\''s/file.py'");
    assert.equal(
      getPodHttpProxyUrl('pod123', 8888),
      'https://pod123-8888.proxy.runpod.net',
    );
  });

  it('inserts and updates managed RunPod Host blocks in SSH config', () => {
    const alias = buildSshConfigAlias('pod_123');
    assert.equal(alias, 'runpod-pod_123');

    const initial = 'Host github.com\n  User git\n';
    const withPod = upsertSshConfigHostBlock(initial, {
      hostAlias: alias,
      hostName: '77.93.143.67',
      port: 12995,
      user: 'root',
      identityFile: '/home/dev/.ssh/id_ed25519',
      skipHostKeyChecking: true,
      nullHostsFile: '/dev/null',
    });

    assert.match(withPod, /^Host github\.com/m);
    assert.match(withPod, /Host runpod-pod_123/);
    assert.match(withPod, /HostName 77\.93\.143\.67/);
    assert.match(withPod, /Port 12995/);
    assert.match(withPod, /StrictHostKeyChecking no/);

    const updated = upsertSshConfigHostBlock(withPod, {
      hostAlias: alias,
      hostName: '77.93.143.99',
      port: 22222,
      user: 'root',
      skipHostKeyChecking: true,
      nullHostsFile: 'NUL',
    });

    assert.equal((updated.match(/Host runpod-pod_123/g) ?? []).length, 1);
    assert.match(updated, /HostName 77\.93\.143\.99/);
    assert.match(updated, /Port 22222/);
    assert.match(updated, /UserKnownHostsFile NUL/);
  });
});
