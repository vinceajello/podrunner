import * as assert from 'node:assert/strict';
import * as http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { RunPodClient } from '../src/services/runpodClient';

describe('RunPodClient', () => {
  let server: http.Server;
  let endpoint: string;
  let restEndpoint: string;
  let lastBody: { query: string; variables?: Record<string, unknown> } | undefined;
  let lastRestRequest:
    | { method?: string; url?: string; body?: Record<string, unknown> }
    | undefined;

  before(async () => {
    server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url?.startsWith('/v2')) {
          lastRestRequest = {
            method: req.method,
            url: req.url,
            body: raw ? (JSON.parse(raw) as Record<string, unknown>) : undefined,
          };
          if (req.method === 'GET' && req.url === '/v2/network-volumes') {
            res.end(
              JSON.stringify({
                networkVolumes: [
                  {
                    id: 'vol-1',
                    name: 'datasets',
                    size: 100,
                    dataCenter: 'EU-RO-1',
                    type: 'STANDARD',
                  },
                ],
              }),
            );
            return;
          }
          if (req.method === 'POST' && req.url === '/v2/network-volumes') {
            res.end(
              JSON.stringify({
                id: 'vol-2',
                name: lastRestRequest.body?.name,
                size: lastRestRequest.body?.size,
                dataCenter: lastRestRequest.body?.dataCenter,
                type: lastRestRequest.body?.type ?? 'STANDARD',
              }),
            );
            return;
          }
          if (req.method === 'DELETE' && req.url?.startsWith('/v2/network-volumes/')) {
            res.statusCode = 204;
            res.end();
            return;
          }
          if (req.method === 'GET' && req.url?.startsWith('/v2/catalog/datacenters')) {
            res.end(
              JSON.stringify({
                dataCenters: [
                  {
                    id: 'EU-RO-1',
                    name: 'EU Romania 1',
                    region: 'EU',
                    networkVolumeTypes: ['STANDARD', 'HIGH_PERFORMANCE'],
                    gpuAvailability: [
                      {
                        id: 'NVIDIA GeForce RTX 4090',
                        name: 'RTX 4090',
                        availability: 'HIGH',
                      },
                    ],
                  },
                ],
              }),
            );
            return;
          }
          if (req.method === 'GET' && req.url === '/v2/global-volumes') {
            res.end(
              JSON.stringify({
                globalVolumes: [{ id: 'gv-1', name: 'shared-data' }],
              }),
            );
            return;
          }
          if (req.method === 'POST' && req.url === '/v2/global-volumes') {
            res.end(
              JSON.stringify({
                id: 'gv-2',
                name: lastRestRequest.body?.name,
              }),
            );
            return;
          }
          if (req.method === 'DELETE' && req.url?.startsWith('/v2/global-volumes/')) {
            res.statusCode = 204;
            res.end();
            return;
          }
          if (req.method === 'POST' && req.url === '/v2/pods') {
            res.end(
              JSON.stringify({
                id: 'p-gv',
                name: lastRestRequest.body?.name,
                status: 'CREATED',
                image: lastRestRequest.body?.image,
                disk: lastRestRequest.body?.disk,
                gpu: { id: 'NVIDIA GeForce RTX 4090', count: 1 },
                mounts: lastRestRequest.body?.mounts,
              }),
            );
            return;
          }
          if (req.method === 'GET' && req.url === '/v2/pods') {
            res.end(
              JSON.stringify({
                pods: [
                  {
                    id: 'p1',
                    dataCenterId: 'EU-RO-1',
                    mounts: { network: [{ volumeId: 'vol-1', path: '/workspace' }] },
                  },
                ],
              }),
            );
            return;
          }
          if (req.method === 'PATCH' && req.url?.startsWith('/v2/pods/')) {
            res.end(JSON.stringify({ id: 'p1' }));
            return;
          }
        }

        lastBody = JSON.parse(raw);
        if (lastBody?.query.includes('GetAccountAndPods')) {
          res.end(
            JSON.stringify({
              data: {
                myself: {
                  id: 'user-1',
                  email: 'dev@example.com',
                  clientBalance: 25.5,
                  currentSpendPerHr: 0.44,
                  pods: [
                    {
                      id: 'p1',
                      name: 'gpu-box',
                      desiredStatus: 'RUNNING',
                      imageName: 'runpod/pytorch:latest',
                      gpuCount: 1,
                      vcpuCount: 8,
                      memoryInGb: 32,
                      volumeInGb: 40,
                      containerDiskInGb: 30,
                      costPerHr: 0.44,
                    },
                  ],
                },
              },
            }),
          );
          return;
        }
        if (lastBody?.query.includes('GetGpuTypes')) {
          res.end(
            JSON.stringify({
              data: {
                gpuTypes: [
                  {
                    id: 'NVIDIA GeForce RTX 4090',
                    displayName: 'RTX 4090',
                    memoryInGb: 24,
                    secureCloud: true,
                    communityCloud: true,
                    securePrice: 0.69,
                    communityPrice: 0.34,
                  },
                  {
                    id: 'Unavailable GPU',
                    displayName: 'Unavailable',
                    memoryInGb: 8,
                    secureCloud: false,
                    communityCloud: false,
                  },
                ],
              },
            }),
          );
          return;
        }
        if (lastBody?.query.includes('CreatePod')) {
          res.end(
            JSON.stringify({
              data: {
                podFindAndDeployOnDemand: {
                  id: 'p-new',
                  name: 'vol-pod',
                  desiredStatus: 'CREATED',
                  imageName: 'runpod/pytorch:latest',
                  gpuCount: 1,
                  vcpuCount: 4,
                  memoryInGb: 16,
                  volumeInGb: 0,
                  containerDiskInGb: 30,
                  costPerHr: 0.44,
                },
              },
            }),
          );
          return;
        }
        res.end(JSON.stringify({ data: { podStop: { id: 'p1', desiredStatus: 'EXITED' } } }));
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        endpoint = `http://127.0.0.1:${addr.port}/graphql`;
        restEndpoint = `http://127.0.0.1:${addr.port}/v2`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('fetches account and pods via GraphQL', async () => {
    const client = new RunPodClient(endpoint);
    const account = await client.getAccountAndPods('test-key');
    assert.equal(account.email, 'dev@example.com');
    assert.equal(account.pods.length, 1);
    assert.equal(account.pods[0].name, 'gpu-box');
  });

  it('filters out unavailable GPU types', async () => {
    const client = new RunPodClient(endpoint);
    const gpus = await client.getGpuTypes('test-key');
    assert.equal(gpus.length, 1);
    assert.equal(gpus[0].displayName, 'RTX 4090');
  });

  it('calls podStop mutation with podId', async () => {
    const client = new RunPodClient(endpoint, restEndpoint);
    const res = await client.stopPod('test-key', 'p1');
    assert.equal(res.desiredStatus, 'EXITED');
    assert.deepEqual(lastBody?.variables, { input: { podId: 'p1' } });
  });

  it('passes networkVolumeId and dataCenterId when creating a pod', async () => {
    const client = new RunPodClient(endpoint, restEndpoint);
    const pod = await client.createPod('test-key', {
      name: 'vol-pod',
      gpuTypeId: 'NVIDIA GeForce RTX 4090',
      gpuCount: 1,
      cloudType: 'ALL',
      imageName: 'runpod/pytorch:latest',
      volumeInGb: 0,
      containerDiskInGb: 30,
      volumeMountPath: '/workspace',
      ports: '22/tcp',
      networkVolumeId: 'vol-1',
      dataCenterId: 'EU-RO-1',
    });
    assert.equal(pod.id, 'p-new');
    const input = lastBody?.variables?.input as Record<string, unknown>;
    assert.equal(input.networkVolumeId, 'vol-1');
    assert.equal(input.dataCenterId, 'EU-RO-1');
    assert.equal(input.volumeInGb, 0);
  });

  it('lists and creates network volumes via REST v2', async () => {
    const client = new RunPodClient(endpoint, restEndpoint);
    const volumes = await client.getNetworkVolumes('test-key');
    assert.equal(volumes.length, 1);
    assert.equal(volumes[0].name, 'datasets');

    const created = await client.createNetworkVolume('test-key', {
      name: 'models',
      size: 200,
      dataCenter: 'EU-RO-1',
      type: 'HIGH_PERFORMANCE',
    });
    assert.equal(created.id, 'vol-2');
    assert.equal(lastRestRequest?.method, 'POST');
    assert.deepEqual(lastRestRequest?.body, {
      name: 'models',
      size: 200,
      dataCenter: 'EU-RO-1',
      type: 'HIGH_PERFORMANCE',
    });
  });

  it('lists data centers, deletes volumes, and attaches/detaches volumes on pods', async () => {
    const client = new RunPodClient(endpoint, restEndpoint);
    const dcs = await client.getDataCenters('test-key');
    assert.equal(dcs[0].id, 'EU-RO-1');

    const podsV2 = await client.getPodsV2('test-key');
    assert.equal(podsV2[0].mounts?.network?.[0].volumeId, 'vol-1');

    await client.attachNetworkVolumeToPod('test-key', 'p1', 'vol-1', '/workspace');
    assert.equal(lastRestRequest?.method, 'PATCH');
    assert.equal(lastRestRequest?.url, '/v2/pods/p1');
    assert.deepEqual(lastRestRequest?.body, {
      mounts: { network: [{ volumeId: 'vol-1', path: '/workspace' }] },
    });

    await client.detachNetworkVolumeFromPod('test-key', 'p1', 'vol-1');
    assert.equal(lastRestRequest?.method, 'PATCH');
    assert.deepEqual(lastRestRequest?.body, {
      mounts: { network: [{ volumeId: 'vol-1', remove: true }] },
    });

    await client.deleteNetworkVolume('test-key', 'vol-1');
    assert.equal(lastRestRequest?.method, 'DELETE');
    assert.equal(lastRestRequest?.url, '/v2/network-volumes/vol-1');
  });

  it('manages global volumes, creates v2 pods with global mounts, and fetches DC GPU availability', async () => {
    const client = new RunPodClient(endpoint, restEndpoint);

    const dcs = await client.getDataCenters('test-key', true);
    assert.equal(lastRestRequest?.url, '/v2/catalog/datacenters?include=GPU_AVAILABILITY');
    assert.equal(dcs[0].gpuAvailability?.[0].availability, 'HIGH');

    const gvs = await client.getGlobalVolumes('test-key');
    assert.equal(gvs.length, 1);
    assert.equal(gvs[0].id, 'gv-1');

    const createdGv = await client.createGlobalVolume('test-key', { name: 'checkpoints' });
    assert.equal(createdGv.id, 'gv-2');
    assert.deepEqual(lastRestRequest?.body, { name: 'checkpoints' });

    const pod = await client.createPod('test-key', {
      name: 'gv-pod',
      gpuTypeId: 'NVIDIA GeForce RTX 4090',
      gpuCount: 1,
      cloudType: 'ALL',
      imageName: 'runpod/pytorch:latest',
      volumeInGb: 0,
      containerDiskInGb: 30,
      volumeMountPath: '/workspace',
      ports: '22/tcp',
      globalVolumeId: 'gv-1',
    });
    assert.equal(pod.id, 'p-gv');
    assert.equal(pod.volumeInGb, 0);
    assert.equal(lastRestRequest?.url, '/v2/pods');
    assert.deepEqual((lastRestRequest?.body as Record<string, unknown>)?.mounts, {
      global: [{ volumeId: 'gv-1', path: '/workspace' }],
    });

    await client.attachGlobalVolumeToPod('test-key', 'p-gv', 'gv-1', '/data');
    assert.deepEqual(lastRestRequest?.body, {
      mounts: { global: [{ volumeId: 'gv-1', path: '/data' }] },
    });

    await client.detachGlobalVolumeFromPod('test-key', 'p-gv', 'gv-1');
    assert.deepEqual(lastRestRequest?.body, {
      mounts: { global: [{ volumeId: 'gv-1', remove: true }] },
    });

    await client.deleteGlobalVolume('test-key', 'gv-1');
    assert.equal(lastRestRequest?.method, 'DELETE');
    assert.equal(lastRestRequest?.url, '/v2/global-volumes/gv-1');
  });
});
