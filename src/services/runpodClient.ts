import {
  AccountInfo,
  CreateGlobalVolumeInput,
  CreateNetworkVolumeInput,
  CreatePodInput,
  DataCenter,
  GlobalVolume,
  GpuType,
  NetworkVolume,
  Pod,
  PodGlobalMount,
  PodNetworkMount,
  PodTemplate,
} from '../types';

const RUNPOD_GRAPHQL_ENDPOINT = 'https://api.runpod.io/graphql';
const RUNPOD_REST_V2_ENDPOINT = 'https://api.runpod.io/v2';

export const DEFAULT_POD_TEMPLATES: PodTemplate[] = [
  {
    id: 'pytorch-24',
    label: 'RunPod PyTorch 2.4 (CUDA 12.4)',
    description: 'runpod/pytorch:2.4.0-py3.11-cuda12.4.1-devel-ubuntu22.04',
    imageName: 'runpod/pytorch:2.4.0-py3.11-cuda12.4.1-devel-ubuntu22.04',
    ports: '8888/http,22/tcp',
    volumeInGb: 40,
    containerDiskInGb: 30,
  },
  {
    id: 'pytorch-21',
    label: 'RunPod PyTorch 2.1 (CUDA 11.8)',
    description: 'runpod/pytorch:2.1.0-py3.10-cuda11.8.0-devel-ubuntu22.04',
    imageName: 'runpod/pytorch:2.1.0-py3.10-cuda11.8.0-devel-ubuntu22.04',
    ports: '8888/http,22/tcp',
    volumeInGb: 40,
    containerDiskInGb: 30,
  },
  {
    id: 'cuda-ubuntu',
    label: 'RunPod Base CUDA 12.4 (Ubuntu 22.04)',
    description: 'runpod/base:0.6.2-cuda12.4.1',
    imageName: 'runpod/base:0.6.2-cuda12.4.1',
    ports: '22/tcp',
    volumeInGb: 30,
    containerDiskInGb: 20,
  },
  {
    id: 'vllm',
    label: 'vLLM OpenAI Server',
    description: 'vllm/vllm-openai:latest',
    imageName: 'vllm/vllm-openai:latest',
    ports: '8000/http,22/tcp',
    volumeInGb: 80,
    containerDiskInGb: 40,
  },
];

interface GraphQLResponse<T> {
  data?: T;
  errors?: Array<{ message: string }>;
}

export class RunPodApiError extends Error {
  constructor(message: string, public readonly statusCode?: number) {
    super(message);
    this.name = 'RunPodApiError';
  }
}

export class RunPodClient {
  constructor(
    private readonly endpoint = RUNPOD_GRAPHQL_ENDPOINT,
    private readonly restEndpoint = RUNPOD_REST_V2_ENDPOINT,
  ) {}

  private async rest<T>(
    apiKey: string,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<T> {
    if (!apiKey) {
      throw new RunPodApiError('RunPod API key is not configured.');
    }

    const base = this.restEndpoint.replace(/\/+$/, '');
    const url = `${base}${path}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`,
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const response = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      let detail = text || response.statusText;
      try {
        const parsed = JSON.parse(text) as { error?: string; message?: string };
        detail = parsed.error || parsed.message || detail;
      } catch {
        // Keep raw text when response is not JSON
      }
      throw new RunPodApiError(`RunPod API HTTP ${response.status}: ${detail}`, response.status);
    }

    if (response.status === 204) {
      return undefined as T;
    }
    const text = await response.text();
    if (!text) {
      return undefined as T;
    }
    return JSON.parse(text) as T;
  }

  private async graphql<T>(
    apiKey: string,
    query: string,
    variables?: Record<string, unknown>,
  ): Promise<T> {
    if (!apiKey) {
      throw new RunPodApiError('RunPod API key is not configured.');
    }

    const url = `${this.endpoint}?api_key=${encodeURIComponent(apiKey)}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ query, variables }),
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new RunPodApiError(
        `RunPod API HTTP ${response.status}: ${text || response.statusText}`,
        response.status,
      );
    }

    const payload = (await response.json()) as GraphQLResponse<T>;
    if (payload.errors && payload.errors.length > 0) {
      throw new RunPodApiError(payload.errors.map((e) => e.message).join('; '));
    }
    if (!payload.data) {
      throw new RunPodApiError('RunPod API returned an empty data payload.');
    }
    return payload.data;
  }

  public async getAccountAndPods(apiKey: string): Promise<AccountInfo> {
    const query = `
      query GetAccountAndPods {
        myself {
          id
          email
          clientBalance
          currentSpendPerHr
          pubKey
          pods {
            id
            name
            desiredStatus
            imageName
            gpuCount
            vcpuCount
            memoryInGb
            volumeInGb
            containerDiskInGb
            costPerHr
            volumeMountPath
            ports
            machine {
              gpuDisplayName
              podHostId
            }
            runtime {
              uptimeInSeconds
              ports {
                ip
                isIpPublic
                privatePort
                publicPort
                type
              }
              gpus {
                id
                gpuUtilPercent
                memoryUtilPercent
              }
              container {
                cpuPercent
                memoryPercent
              }
            }
          }
        }
      }
    `;

    const data = await this.graphql<{ myself: AccountInfo }>(apiKey, query);
    return data.myself;
  }

  public async getGpuTypes(apiKey: string): Promise<GpuType[]> {
    const query = `
      query GetGpuTypes {
        gpuTypes {
          id
          displayName
          memoryInGb
          secureCloud
          communityCloud
          securePrice
          communityPrice
        }
      }
    `;
    const data = await this.graphql<{ gpuTypes: GpuType[] }>(apiKey, query);
    return (data.gpuTypes ?? []).filter((g) => g.secureCloud || g.communityCloud);
  }

  public async createPod(apiKey: string, input: CreatePodInput): Promise<Pod> {
    if (input.globalVolumeId) {
      return this.createPodV2WithGlobalVolume(apiKey, input);
    }

    const mutation = `
      mutation CreatePod($input: PodFindAndDeployOnDemandInput!) {
        podFindAndDeployOnDemand(input: $input) {
          id
          name
          desiredStatus
          imageName
          gpuCount
          vcpuCount
          memoryInGb
          volumeInGb
          containerDiskInGb
          costPerHr
          volumeMountPath
          ports
          machine {
            gpuDisplayName
            podHostId
          }
        }
      }
    `;

    const variables = {
      input: {
        cloudType: input.cloudType,
        gpuCount: input.gpuCount,
        volumeInGb: input.volumeInGb,
        containerDiskInGb: input.containerDiskInGb,
        minVcpuCount: input.minVcpuCount ?? 2,
        minMemoryInGb: input.minMemoryInGb ?? 15,
        gpuTypeId: input.gpuTypeId,
        name: input.name,
        imageName: input.imageName,
        ports: input.ports,
        volumeMountPath: input.volumeMountPath,
        startSsh: true,
        ...(input.networkVolumeId ? { networkVolumeId: input.networkVolumeId } : {}),
        ...(input.dataCenterId ? { dataCenterId: input.dataCenterId } : {}),
        ...(input.env && input.env.length > 0 ? { env: input.env } : {}),
      },
    };

    const data = await this.graphql<{ podFindAndDeployOnDemand: Pod }>(apiKey, mutation, variables);
    return data.podFindAndDeployOnDemand;
  }

  private async createPodV2WithGlobalVolume(apiKey: string, input: CreatePodInput): Promise<Pod> {
    const portsList = input.ports
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    const envRecord: Record<string, string> = {};
    for (const entry of input.env ?? []) {
      envRecord[entry.key] = entry.value;
    }

    const body = {
      name: input.name,
      ...(input.cloudType !== 'ALL' ? { cloud: input.cloudType } : {}),
      ...(input.dataCenterId ? { dataCenterIds: [input.dataCenterId] } : {}),
      gpu: {
        id: input.gpuTypeId,
        count: input.gpuCount,
        minVcpuCountPerGpu: input.minVcpuCount ?? 2,
        minRamPerGpu: input.minMemoryInGb ?? 15,
      },
      image: input.imageName,
      disk: input.containerDiskInGb,
      ...(portsList.length > 0 ? { ports: portsList } : {}),
      ...(Object.keys(envRecord).length > 0 ? { env: envRecord } : {}),
      startSsh: true,
      mounts: {
        global: [
          {
            volumeId: input.globalVolumeId,
            ...(input.volumeMountPath ? { path: input.volumeMountPath } : {}),
          },
        ],
      },
    };

    const res = await this.rest<{
      id: string;
      name: string;
      status?: string;
      image?: string;
      disk?: number;
      cost?: number;
      dataCenterId?: string;
      gpu?: { id?: string; count?: number; vcpuCount?: number; memory?: number };
      mounts?: { global?: PodGlobalMount[]; network?: PodNetworkMount[] };
    }>(apiKey, 'POST', '/pods', body);

    return {
      id: res.id,
      name: res.name || input.name,
      desiredStatus: res.status || 'CREATED',
      imageName: res.image || input.imageName,
      gpuCount: res.gpu?.count ?? input.gpuCount,
      vcpuCount: res.gpu?.vcpuCount ?? 0,
      memoryInGb: res.gpu?.memory ?? 0,
      volumeInGb: 0,
      containerDiskInGb: res.disk ?? input.containerDiskInGb,
      costPerHr: res.cost ?? 0,
      volumeMountPath: input.volumeMountPath,
      ports: input.ports,
      dataCenterId: res.dataCenterId,
      networkMounts: res.mounts?.network ?? [],
      globalMounts: res.mounts?.global ?? [],
      machine: res.gpu?.id ? { gpuDisplayName: res.gpu.id } : null,
    };
  }

  public async stopPod(apiKey: string, podId: string): Promise<{ id: string; desiredStatus: string }> {
    const mutation = `
      mutation StopPod($input: PodStopInput!) {
        podStop(input: $input) {
          id
          desiredStatus
        }
      }
    `;
    const data = await this.graphql<{ podStop: { id: string; desiredStatus: string } }>(
      apiKey,
      mutation,
      { input: { podId } },
    );
    return data.podStop;
  }

  public async resumePod(
    apiKey: string,
    podId: string,
    gpuCount: number,
  ): Promise<{ id: string; desiredStatus: string }> {
    const mutation = `
      mutation ResumePod($input: PodResumeInput!) {
        podResume(input: $input) {
          id
          desiredStatus
        }
      }
    `;
    const data = await this.graphql<{ podResume: { id: string; desiredStatus: string } }>(
      apiKey,
      mutation,
      { input: { podId, gpuCount: Math.max(1, gpuCount) } },
    );
    return data.podResume;
  }

  public async terminatePod(apiKey: string, podId: string): Promise<void> {
    const mutation = `
      mutation TerminatePod($input: PodTerminateInput!) {
        podTerminate(input: $input)
      }
    `;
    await this.graphql<{ podTerminate: unknown }>(apiKey, mutation, { input: { podId } });
  }

  public async getNetworkVolumes(apiKey: string): Promise<NetworkVolume[]> {
    const data = await this.rest<{ networkVolumes?: NetworkVolume[] }>(
      apiKey,
      'GET',
      '/network-volumes',
    );
    return data?.networkVolumes ?? [];
  }

  public async createNetworkVolume(
    apiKey: string,
    input: CreateNetworkVolumeInput,
  ): Promise<NetworkVolume> {
    return this.rest<NetworkVolume>(apiKey, 'POST', '/network-volumes', {
      name: input.name,
      size: input.size,
      dataCenter: input.dataCenter,
      ...(input.type ? { type: input.type } : {}),
    });
  }

  public async deleteNetworkVolume(apiKey: string, volumeId: string): Promise<void> {
    await this.rest<void>(apiKey, 'DELETE', `/network-volumes/${encodeURIComponent(volumeId)}`);
  }

  public async getDataCenters(
    apiKey: string,
    includeGpuAvailability = false,
  ): Promise<DataCenter[]> {
    const query = includeGpuAvailability ? '?include=GPU_AVAILABILITY' : '';
    const data = await this.rest<{ dataCenters?: DataCenter[] }>(
      apiKey,
      'GET',
      `/catalog/datacenters${query}`,
    );
    return data?.dataCenters ?? [];
  }

  public async getGlobalVolumes(apiKey: string): Promise<GlobalVolume[]> {
    const data = await this.rest<{ globalVolumes?: GlobalVolume[] }>(
      apiKey,
      'GET',
      '/global-volumes',
    );
    return data?.globalVolumes ?? [];
  }

  public async createGlobalVolume(
    apiKey: string,
    input: CreateGlobalVolumeInput,
  ): Promise<GlobalVolume> {
    return this.rest<GlobalVolume>(apiKey, 'POST', '/global-volumes', {
      name: input.name,
    });
  }

  public async deleteGlobalVolume(apiKey: string, volumeId: string): Promise<void> {
    await this.rest<void>(apiKey, 'DELETE', `/global-volumes/${encodeURIComponent(volumeId)}`);
  }

  public async getPodsV2(apiKey: string): Promise<
    Array<{
      id: string;
      dataCenterId?: string;
      mounts?: { network?: PodNetworkMount[]; global?: PodGlobalMount[] };
    }>
  > {
    const data = await this.rest<{
      pods?: Array<{
        id: string;
        dataCenterId?: string;
        mounts?: { network?: PodNetworkMount[]; global?: PodGlobalMount[] };
      }>;
    }>(apiKey, 'GET', '/pods');
    return data?.pods ?? [];
  }

  public async attachNetworkVolumeToPod(
    apiKey: string,
    podId: string,
    volumeId: string,
    mountPath: string,
  ): Promise<void> {
    await this.rest<unknown>(apiKey, 'PATCH', `/pods/${encodeURIComponent(podId)}`, {
      mounts: {
        network: [{ volumeId, path: mountPath }],
      },
    });
  }

  public async detachNetworkVolumeFromPod(
    apiKey: string,
    podId: string,
    volumeId: string,
  ): Promise<void> {
    await this.rest<unknown>(apiKey, 'PATCH', `/pods/${encodeURIComponent(podId)}`, {
      mounts: {
        network: [{ volumeId, remove: true }],
      },
    });
  }

  public async attachGlobalVolumeToPod(
    apiKey: string,
    podId: string,
    volumeId: string,
    mountPath?: string,
  ): Promise<void> {
    await this.rest<unknown>(apiKey, 'PATCH', `/pods/${encodeURIComponent(podId)}`, {
      mounts: {
        global: [{ volumeId, ...(mountPath ? { path: mountPath } : {}) }],
      },
    });
  }

  public async detachGlobalVolumeFromPod(
    apiKey: string,
    podId: string,
    volumeId: string,
  ): Promise<void> {
    await this.rest<unknown>(apiKey, 'PATCH', `/pods/${encodeURIComponent(podId)}`, {
      mounts: {
        global: [{ volumeId, remove: true }],
      },
    });
  }
}
