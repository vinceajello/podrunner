export type PodDesiredStatus = 'RUNNING' | 'EXITED' | 'CREATED' | 'TERMINATED' | string;

export interface PodPort {
  ip: string;
  isIpPublic: boolean;
  privatePort: number;
  publicPort: number;
  type: string;
}

export interface PodGpuRuntime {
  id: string;
  gpuUtilPercent: number;
  memoryUtilPercent: number;
}

export interface PodContainerRuntime {
  cpuPercent: number;
  memoryPercent: number;
}

export interface PodRuntime {
  uptimeInSeconds: number;
  ports: PodPort[];
  gpus: PodGpuRuntime[];
  container?: PodContainerRuntime | null;
}

export interface PodMachine {
  gpuDisplayName?: string | null;
  podHostId?: string | null;
}

export interface PodNetworkMount {
  volumeId: string;
  path: string;
}

export interface PodGlobalMount {
  volumeId: string;
  path?: string;
}

export type VolumeType = 'STANDARD' | 'HIGH_PERFORMANCE';

export interface NetworkVolume {
  id: string;
  name: string;
  size: number;
  dataCenter: string;
  type: VolumeType | string;
}

export interface GlobalVolume {
  id: string;
  name: string;
  createdAt?: string;
  createdByUserId?: string | null;
}

export interface CreateNetworkVolumeInput {
  name: string;
  size: number;
  dataCenter: string;
  type?: VolumeType | string;
}

export interface CreateGlobalVolumeInput {
  name: string;
}

export interface DataCenterGpuAvailability {
  id: string;
  name: string;
  availability: string;
}

export interface DataCenter {
  id: string;
  name: string;
  region: string;
  networkVolumeTypes: Array<VolumeType | string>;
  gpuAvailability?: DataCenterGpuAvailability[];
}

export interface Pod {
  id: string;
  name: string;
  desiredStatus: PodDesiredStatus;
  imageName: string;
  gpuCount: number;
  vcpuCount: number;
  memoryInGb: number;
  volumeInGb: number;
  containerDiskInGb: number;
  costPerHr: number;
  volumeMountPath?: string | null;
  ports?: string | null;
  dataCenterId?: string | null;
  networkMounts?: PodNetworkMount[];
  globalMounts?: PodGlobalMount[];
  machine?: PodMachine | null;
  runtime?: PodRuntime | null;
}

export interface GpuType {
  id: string;
  displayName: string;
  memoryInGb: number;
  secureCloud: boolean;
  communityCloud: boolean;
  securePrice?: number | null;
  communityPrice?: number | null;
}

export interface AccountInfo {
  id: string;
  email: string;
  clientBalance: number;
  currentSpendPerHr: number;
  pubKey?: string | null;
  pods: Pod[];
}

export type CloudType = 'ALL' | 'SECURE' | 'COMMUNITY';

export interface CreatePodInput {
  name: string;
  gpuTypeId: string;
  gpuCount: number;
  cloudType: CloudType;
  imageName: string;
  volumeInGb: number;
  containerDiskInGb: number;
  minVcpuCount?: number;
  minMemoryInGb?: number;
  volumeMountPath: string;
  ports: string;
  networkVolumeId?: string;
  globalVolumeId?: string;
  dataCenterId?: string;
  env?: Array<{ key: string; value: string }>;
}

export interface PodTemplate {
  id: string;
  label: string;
  description: string;
  imageName: string;
  ports: string;
  volumeInGb: number;
  containerDiskInGb: number;
}

export interface SshTarget {
  mode: 'direct' | 'proxy';
  host: string;
  port: number;
  username: string;
  displayCommand: string;
}
