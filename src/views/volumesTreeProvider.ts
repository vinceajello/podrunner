import * as vscode from 'vscode';
import { GlobalVolume, NetworkVolume, Pod } from '../types';

export type VolumeKind = 'global' | 'network';

export type VolumeTreeNode =
  | VolumeItemNode
  | VolumeInfoLeafNode
  | VolumeAttachedPodNode;

export interface VolumeAttachment {
  pod: Pod;
  mountPath: string;
}

export class VolumeItemNode extends vscode.TreeItem {
  public readonly kind = 'volume';

  constructor(
    public readonly volumeKind: VolumeKind,
    public readonly volume: GlobalVolume | NetworkVolume,
    public readonly attachments: VolumeAttachment[],
  ) {
    super(volume.name || volume.id, vscode.TreeItemCollapsibleState.Collapsed);
    this.id = `volume:${volumeKind}:${volume.id}`;

    const parts: string[] = [];
    if (volumeKind === 'global') {
      parts.push('Global', 'Any DC');
    } else {
      const nv = volume as NetworkVolume;
      parts.push(`${nv.size} GB`, nv.dataCenter);
      if (nv.type) {
        parts.push(nv.type);
      }
    }

    if (attachments.length > 0) {
      const podNames = attachments.map((a) => a.pod.name || a.pod.id).join(', ');
      parts.push(`Mounted on ${podNames}`);
    }

    this.description = parts.join(' • ');
    this.iconPath = new vscode.ThemeIcon(
      volumeKind === 'global' ? 'globe' : 'database',
      attachments.length > 0 ? new vscode.ThemeColor('testing.iconPassed') : undefined,
    );
    this.contextValue = attachments.length > 0 ? 'volume-attached' : 'volume-unattached';

    if (volumeKind === 'global') {
      this.tooltip = [
        `${volume.name} (${volume.id})`,
        'Type: Global Volume (Any Datacenter, usage-billed)',
        attachments.length > 0
          ? `Attached Pods: ${attachments.map((a) => `${a.pod.name} (${a.mountPath})`).join(', ')}`
          : 'Not attached to any pod',
      ].join('\n');
    } else {
      const nv = volume as NetworkVolume;
      this.tooltip = [
        `${nv.name} (${nv.id})`,
        `Size: ${nv.size} GB`,
        `Data Center: ${nv.dataCenter}`,
        `Tier: ${nv.type || 'STANDARD'}`,
        attachments.length > 0
          ? `Attached Pods: ${attachments.map((a) => `${a.pod.name} (${a.mountPath})`).join(', ')}`
          : 'Not attached to any pod',
      ].join('\n');
    }
  }
}

export class VolumeInfoLeafNode extends vscode.TreeItem {
  public readonly kind = 'volume-info';

  constructor(id: string, label: string, description: string, iconId: string) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.id = id;
    this.description = description;
    this.iconPath = new vscode.ThemeIcon(iconId);
    this.contextValue = 'volume-info';
  }
}

export class VolumeAttachedPodNode extends vscode.TreeItem {
  public readonly kind = 'volume-attached-pod';

  constructor(
    public readonly volumeKind: VolumeKind,
    public readonly volume: GlobalVolume | NetworkVolume,
    public readonly pod: Pod,
    public readonly mountPath: string,
  ) {
    super(pod.name || pod.id, vscode.TreeItemCollapsibleState.None);
    this.id = `vol-pod:${volumeKind}:${volume.id}:${pod.id}`;
    this.description = `${mountPath} • ${pod.desiredStatus}`;
    this.iconPath = new vscode.ThemeIcon(
      pod.desiredStatus === 'RUNNING' ? 'vm-running' : 'debug-stop',
    );
    this.contextValue = 'volume-attached-pod';
    this.tooltip = `Pod: ${pod.name} (${pod.id})\nMount path: ${mountPath}\nStatus: ${pod.desiredStatus}`;
  }
}

export class VolumesTreeProvider implements vscode.TreeDataProvider<VolumeTreeNode> {
  private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<
    VolumeTreeNode | undefined
  >();
  public readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;

  private globalVolumes: GlobalVolume[] = [];
  private networkVolumes: NetworkVolume[] = [];
  private pods: Pod[] = [];

  public update(
    networkVolumes: NetworkVolume[],
    pods: Pod[],
    globalVolumes: GlobalVolume[] = [],
  ): void {
    this.globalVolumes = [...globalVolumes].sort((a, b) =>
      (a.name || a.id).localeCompare(b.name || b.id),
    );
    this.networkVolumes = [...networkVolumes].sort((a, b) =>
      (a.name || a.id).localeCompare(b.name || b.id),
    );
    this.pods = pods;
    this.onDidChangeTreeDataEmitter.fire(undefined);
  }

  public getVolumes(): NetworkVolume[] {
    return this.networkVolumes;
  }

  public getGlobalVolumes(): GlobalVolume[] {
    return this.globalVolumes;
  }

  public getAttachmentsForVolume(volumeId: string, volumeKind: VolumeKind = 'network'): VolumeAttachment[] {
    const attachments: VolumeAttachment[] = [];
    for (const pod of this.pods) {
      if (volumeKind === 'global') {
        const mount = pod.globalMounts?.find((m) => m.volumeId === volumeId);
        if (mount) {
          attachments.push({ pod, mountPath: mount.path || '/data' });
        }
      } else {
        const mount = pod.networkMounts?.find((m) => m.volumeId === volumeId);
        if (mount) {
          attachments.push({ pod, mountPath: mount.path });
        }
      }
    }
    return attachments;
  }

  public getTreeItem(element: VolumeTreeNode): vscode.TreeItem {
    return element;
  }

  public getChildren(element?: VolumeTreeNode): VolumeTreeNode[] {
    if (!element) {
      const globalNodes = this.globalVolumes.map(
        (v) => new VolumeItemNode('global', v, this.getAttachmentsForVolume(v.id, 'global')),
      );
      const networkNodes = this.networkVolumes.map(
        (v) => new VolumeItemNode('network', v, this.getAttachmentsForVolume(v.id, 'network')),
      );
      return [...globalNodes, ...networkNodes];
    }

    if (element instanceof VolumeItemNode) {
      if (element.volumeKind === 'global') {
        const gv = element.volume as GlobalVolume;
        const items: VolumeTreeNode[] = [
          new VolumeInfoLeafNode(`vol:${gv.id}:id`, 'Volume ID', gv.id, 'tag'),
          new VolumeInfoLeafNode(`vol:${gv.id}:scope`, 'Scope', 'Global (Any Datacenter)', 'globe'),
          new VolumeInfoLeafNode(`vol:${gv.id}:billing`, 'Storage', 'Elastic (usage-billed)', 'layers'),
        ];
        for (const att of element.attachments) {
          items.push(new VolumeAttachedPodNode('global', gv, att.pod, att.mountPath));
        }
        return items;
      }

      const nv = element.volume as NetworkVolume;
      const items: VolumeTreeNode[] = [
        new VolumeInfoLeafNode(`vol:${nv.id}:id`, 'Volume ID', nv.id, 'tag'),
        new VolumeInfoLeafNode(`vol:${nv.id}:size`, 'Size', `${nv.size} GB`, 'archive'),
        new VolumeInfoLeafNode(`vol:${nv.id}:dc`, 'Data Center', nv.dataCenter, 'globe'),
        new VolumeInfoLeafNode(`vol:${nv.id}:type`, 'Tier', nv.type || 'STANDARD', 'layers'),
      ];
      for (const att of element.attachments) {
        items.push(new VolumeAttachedPodNode('network', nv, att.pod, att.mountPath));
      }
      return items;
    }

    return [];
  }
}
