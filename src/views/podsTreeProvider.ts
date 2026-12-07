import * as vscode from 'vscode';
import { RemoteFileEntry, SshService } from '../services/sshService';
import { GlobalVolume, NetworkVolume, Pod, PodGlobalMount, PodNetworkMount, PodPort } from '../types';
import { getPodHttpProxyUrl, resolveSshTarget } from '../utils/sshCommand';

export type PodTreeNode =
  | PodItemNode
  | PodSectionNode
  | PodInfoLeafNode
  | PodPortNode
  | PodVolumeMountNode
  | PodRemoteFileNode;

export class PodItemNode extends vscode.TreeItem {
  public readonly kind = 'pod';

  constructor(
    public readonly pod: Pod,
    public readonly isActive: boolean,
  ) {
    super(pod.name || pod.id, vscode.TreeItemCollapsibleState.Collapsed);
    const isRunning = pod.desiredStatus === 'RUNNING';
    const gpuLabel = pod.machine?.gpuDisplayName || 'GPU';
    const uptime = pod.runtime?.uptimeInSeconds ? formatUptime(pod.runtime.uptimeInSeconds) : undefined;
    const price = `$${(pod.costPerHr ?? 0).toFixed(2)}/hr`;

    const parts = [`${pod.gpuCount}x ${gpuLabel}`, price];
    if (pod.dataCenterId) {
      parts.push(pod.dataCenterId);
    }
    if (isRunning && uptime) {
      parts.push(`Up ${uptime}`);
    } else if (!isRunning) {
      parts.push(pod.desiredStatus);
    }
    if (isActive) {
      parts.unshift('Active');
    }

    this.description = parts.join(' • ');
    this.id = `pod:${pod.id}`;

    const attachSuffix = pod.volumeInGb === 0 ? '-attachable' : '';
    if (isRunning) {
      this.iconPath = new vscode.ThemeIcon(
        'vm-running',
        new vscode.ThemeColor('testing.iconPassed'),
      );
      this.contextValue = `${isActive ? 'pod-running-active' : 'pod-running'}${attachSuffix}`;
    } else if (pod.desiredStatus === 'EXITED' || pod.desiredStatus === 'STOPPED') {
      this.iconPath = new vscode.ThemeIcon(
        'debug-stop',
        new vscode.ThemeColor('descriptionForeground'),
      );
      this.contextValue = `${isActive ? 'pod-stopped-active' : 'pod-stopped'}${attachSuffix}`;
    } else {
      this.iconPath = new vscode.ThemeIcon(
        'sync~spin',
        new vscode.ThemeColor('charts.yellow'),
      );
      this.contextValue = `${isActive ? 'pod-pending-active' : 'pod-pending'}${attachSuffix}`;
    }

    this.tooltip = buildPodTooltip(pod, isActive);
  }
}

export class PodSectionNode extends vscode.TreeItem {
  public readonly kind = 'section';

  constructor(
    public readonly pod: Pod,
    public readonly sectionType: 'details' | 'volumes' | 'metrics' | 'ports' | 'files',
    label: string,
    iconId: string,
    public readonly remotePath?: string,
  ) {
    super(label, vscode.TreeItemCollapsibleState.Collapsed);
    this.id = `section:${pod.id}:${sectionType}:${remotePath ?? ''}`;
    this.iconPath = new vscode.ThemeIcon(iconId);
    if (sectionType === 'volumes') {
      this.contextValue =
        pod.volumeInGb === 0 ? 'pod-section-volumes-attachable' : 'pod-section-volumes-locked';
    } else {
      this.contextValue = `pod-section-${sectionType}`;
    }
  }
}

export class PodInfoLeafNode extends vscode.TreeItem {
  public readonly kind = 'info';

  constructor(id: string, label: string, description: string, iconId: string) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.id = id;
    this.description = description;
    this.iconPath = new vscode.ThemeIcon(iconId);
    this.contextValue = 'pod-info';
  }
}

export class PodPortNode extends vscode.TreeItem {
  public readonly kind = 'port';
  public readonly httpUrl?: string;

  constructor(public readonly pod: Pod, public readonly port: PodPort) {
    const isHttp = port.type.toLowerCase() === 'http';
    const label = `${port.privatePort}/${port.type}`;
    const target = isHttp
      ? getPodHttpProxyUrl(pod.id, port.privatePort)
      : `${port.ip}:${port.publicPort}`;

    super(label, vscode.TreeItemCollapsibleState.None);
    this.id = `port:${pod.id}:${port.privatePort}:${port.type}`;
    this.description = target;
    this.iconPath = new vscode.ThemeIcon(isHttp ? 'globe' : 'plug');
    this.contextValue = isHttp ? 'pod-port-http' : 'pod-port-tcp';
    this.httpUrl = isHttp ? target : undefined;
    this.tooltip = isHttp
      ? `Click globe icon to open ${target}`
      : `Mapped TCP port ${port.privatePort} -> ${port.ip}:${port.publicPort}`;
  }
}

export class PodVolumeMountNode extends vscode.TreeItem {
  public readonly kind = 'volume-mount';

  constructor(
    public readonly pod: Pod,
    public readonly mountKind: 'network' | 'global',
    public readonly volumeId: string,
    public readonly mountPath: string,
    public readonly volume?: NetworkVolume | GlobalVolume,
  ) {
    super(volume?.name || volumeId, vscode.TreeItemCollapsibleState.None);
    this.id = `pod-vol:${pod.id}:${mountKind}:${volumeId}`;
    if (mountKind === 'global') {
      this.description = `${mountPath} • Global (Any DataCenter)`;
      this.iconPath = new vscode.ThemeIcon('globe');
      this.tooltip = `Global Volume: ${volume?.name || volumeId} (${volumeId})\nMount Path: ${mountPath}`;
    } else {
      const nv = volume as NetworkVolume | undefined;
      const sizeInfo = nv ? `${nv.size} GB • ${nv.dataCenter}` : volumeId;
      this.description = `${mountPath} • ${sizeInfo}`;
      this.iconPath = new vscode.ThemeIcon('database');
      this.tooltip = `Network Volume: ${nv?.name || volumeId} (${volumeId})\nMount Path: ${mountPath}${nv ? `\nSize: ${nv.size} GB\nData Center: ${nv.dataCenter}` : ''}`;
    }
    this.contextValue = 'pod-volume-mount';
  }
}

export class PodRemoteFileNode extends vscode.TreeItem {
  public readonly kind = 'remote-file';

  constructor(public readonly pod: Pod, public readonly entry: RemoteFileEntry) {
    super(
      entry.name,
      entry.isDirectory
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None,
    );
    this.id = `file:${pod.id}:${entry.fullPath}`;
    this.iconPath = new vscode.ThemeIcon(entry.isDirectory ? 'folder' : 'file');
    this.description = entry.isDirectory ? '' : formatBytes(entry.size);
    this.contextValue = entry.isDirectory ? 'pod-remote-dir' : 'pod-remote-file';
    this.tooltip = entry.fullPath;
  }
}

export class PodsTreeProvider implements vscode.TreeDataProvider<PodTreeNode> {
  private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<PodTreeNode | undefined>();
  public readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;

  private pods: Pod[] = [];
  private activePodId: string | undefined;
  private volumesById = new Map<string, NetworkVolume>();
  private globalVolumesById = new Map<string, GlobalVolume>();

  constructor(private readonly sshService: SshService) { }

  public update(
    pods: Pod[],
    activePodId: string | undefined,
    volumes: NetworkVolume[] = [],
    globalVolumes: GlobalVolume[] = [],
  ): void {
    this.pods = [...pods].sort((a, b) => {
      const aRun = a.desiredStatus === 'RUNNING' ? 0 : 1;
      const bRun = b.desiredStatus === 'RUNNING' ? 0 : 1;
      if (aRun !== bRun) {
        return aRun - bRun;
      }
      return (a.name || a.id).localeCompare(b.name || b.id);
    });
    this.activePodId = activePodId;
    this.volumesById = new Map(volumes.map((v) => [v.id, v]));
    this.globalVolumesById = new Map(globalVolumes.map((v) => [v.id, v]));
    this.onDidChangeTreeDataEmitter.fire(undefined);
  }

  public getPods(): Pod[] {
    return this.pods;
  }

  public getTreeItem(element: PodTreeNode): vscode.TreeItem {
    return element;
  }

  public async getChildren(element?: PodTreeNode): Promise<PodTreeNode[]> {
    if (!element) {
      return this.pods.map((pod) => new PodItemNode(pod, pod.id === this.activePodId));
    }

    if (element instanceof PodItemNode) {
      const pod = element.pod;
      const mountCount = (pod.networkMounts?.length ?? 0) + (pod.globalMounts?.length ?? 0);
      const volumeLabel =
        pod.volumeInGb > 0 ? `Storage (${pod.volumeInGb} GB Local)` : `Volumes (${mountCount})`;
      const sections: PodTreeNode[] = [
        new PodSectionNode(pod, 'details', 'Details & Specs', 'info'),
        new PodSectionNode(pod, 'volumes', volumeLabel, 'database'),
      ];
      if (pod.desiredStatus === 'RUNNING' && pod.runtime) {
        sections.push(new PodSectionNode(pod, 'metrics', 'Runtime Metrics', 'pulse'));
        sections.push(new PodSectionNode(pod, 'ports', 'Ports & Endpoints', 'plug'));
        sections.push(
          new PodSectionNode(
            pod,
            'files',
            `Files (${pod.volumeMountPath || '/workspace'})`,
            'folder-opened',
            pod.volumeMountPath || '/workspace',
          ),
        );
      }
      return sections;
    }

    if (element instanceof PodSectionNode) {
      const { pod, sectionType } = element;
      if (sectionType === 'details') {
        const sshTarget = resolveSshTarget(pod);
        const items: PodTreeNode[] = [
          new PodInfoLeafNode(`det:${pod.id}:id`, 'Pod ID', pod.id, 'tag'),
          new PodInfoLeafNode(`det:${pod.id}:img`, 'Image', pod.imageName, 'package'),
          new PodInfoLeafNode(
            `det:${pod.id}:gpu`,
            'Compute',
            `${pod.gpuCount}x ${pod.machine?.gpuDisplayName || 'GPU'} • ${pod.vcpuCount} vCPU • ${pod.memoryInGb} GB RAM`,
            'circuit-board',
          ),
          new PodInfoLeafNode(
            `det:${pod.id}:disk`,
            'Storage',
            `Volume ${pod.volumeInGb} GB • Container ${pod.containerDiskInGb} GB`,
            'database',
          ),
          new PodInfoLeafNode(
            `det:${pod.id}:cost`,
            'Cost',
            `$${(pod.costPerHr ?? 0).toFixed(3)}/hr`,
            'credit-card',
          ),
        ];
        if (pod.dataCenterId) {
          items.push(
            new PodInfoLeafNode(`det:${pod.id}:dc`, 'Data Center', pod.dataCenterId, 'globe'),
          );
        }
        if (sshTarget) {
          items.push(
            new PodInfoLeafNode(`det:${pod.id}:ssh`, 'SSH', sshTarget.displayCommand, 'terminal'),
          );
        }
        return items;
      }

      if (sectionType === 'volumes') {
        if (pod.volumeInGb > 0) {
          return [
            new PodInfoLeafNode(
              `vol:${pod.id}:locked`,
              `Local Volume Disk (${pod.volumeInGb} GB)`,
              'Global/network volumes disabled on pods with local disk',
              'lock',
            ),
          ];
        }
        const globalMounts = (pod.globalMounts ?? []).map(
          (m: PodGlobalMount) =>
            new PodVolumeMountNode(
              pod,
              'global',
              m.volumeId,
              m.path || '/data',
              this.globalVolumesById.get(m.volumeId),
            ),
        );
        const networkMounts = (pod.networkMounts ?? []).map(
          (m: PodNetworkMount) =>
            new PodVolumeMountNode(
              pod,
              'network',
              m.volumeId,
              m.path,
              this.volumesById.get(m.volumeId),
            ),
        );
        const all = [...globalMounts, ...networkMounts];
        if (all.length === 0) {
          return [
            new PodInfoLeafNode(
              `vol:${pod.id}:none`,
              'No volumes attached',
              'Use Attach Volume to mount a global or network volume',
              'circle-slash',
            ),
          ];
        }
        return all;
      }

      if (sectionType === 'metrics') {
        const rt = pod.runtime;
        if (!rt) {
          return [];
        }
        const items: PodTreeNode[] = [
          new PodInfoLeafNode(
            `met:${pod.id}:up`,
            'Uptime',
            formatUptime(rt.uptimeInSeconds),
            'clock',
          ),
        ];
        rt.gpus?.forEach((gpu, idx) => {
          items.push(
            new PodInfoLeafNode(
              `met:${pod.id}:gpu${idx}`,
              `GPU ${idx}`,
              `Core ${gpu.gpuUtilPercent}% • VRAM ${gpu.memoryUtilPercent}%`,
              'dashboard',
            ),
          );
        });
        if (rt.container) {
          items.push(
            new PodInfoLeafNode(
              `met:${pod.id}:cpu`,
              'Container CPU / RAM',
              `CPU ${rt.container.cpuPercent}% • RAM ${rt.container.memoryPercent}%`,
              'server',
            ),
          );
        }
        return items;
      }

      if (sectionType === 'ports') {
        const ports = pod.runtime?.ports ?? [];
        if (ports.length === 0) {
          return [
            new PodInfoLeafNode(`port:${pod.id}:none`, 'No exposed ports', '', 'circle-slash'),
          ];
        }
        return ports.map((p) => new PodPortNode(pod, p));
      }

      if (sectionType === 'files') {
        return this.loadRemoteFiles(pod, element.remotePath || '/workspace');
      }
    }

    if (element instanceof PodRemoteFileNode && element.entry.isDirectory) {
      return this.loadRemoteFiles(element.pod, element.entry.fullPath);
    }

    return [];
  }

  private async loadRemoteFiles(pod: Pod, remoteDir: string): Promise<PodTreeNode[]> {
    try {
      const entries = await this.sshService.listRemoteDirectory(pod, remoteDir);
      if (entries.length === 0) {
        return [
          new PodInfoLeafNode(`empty:${pod.id}:${remoteDir}`, '(empty directory)', '', 'info'),
        ];
      }
      return entries.map((e) => new PodRemoteFileNode(pod, e));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return [
        new PodInfoLeafNode(`err:${pod.id}:${remoteDir}`, 'Cannot list files', msg, 'warning'),
      ];
    }
  }
}

function buildPodTooltip(pod: Pod, isActive: boolean): vscode.MarkdownString {
  const md = new vscode.MarkdownString();
  md.isTrusted = true;
  md.appendMarkdown(`### ${pod.name || pod.id} ${isActive ? 'Active' : ''}\n\n`);
  md.appendMarkdown(`- **Status:** \`${pod.desiredStatus}\`\n`);
  md.appendMarkdown(`- **ID:** \`${pod.id}\`\n`);
  md.appendMarkdown(`- **Image:** \`${pod.imageName}\`\n`);
  md.appendMarkdown(
    `- **Hardware:** ${pod.gpuCount}x ${pod.machine?.gpuDisplayName || 'GPU'} (${pod.vcpuCount} vCPU, ${pod.memoryInGb} GB RAM)\n`,
  );
  md.appendMarkdown(`- **Cost:** $${(pod.costPerHr ?? 0).toFixed(3)}/hr\n`);
  const sshTarget = resolveSshTarget(pod);
  if (sshTarget) {
    md.appendMarkdown(`- **SSH:** \`${sshTarget.displayCommand}\`\n`);
  }
  return md;
}

function formatUptime(totalSeconds: number): string {
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  if (hrs > 0) {
    return `${hrs}h ${mins}m`;
  }
  if (mins > 0) {
    return `${mins}m ${secs}s`;
  }
  return `${secs}s`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
