import * as vscode from 'vscode';
import { DEFAULT_POD_TEMPLATES } from '../services/runpodClient';
import { GpuType, PodTemplate } from '../types';

export type CatalogNode = CatalogGroupNode | TemplateTreeItem | GpuTreeItem;

export class CatalogGroupNode extends vscode.TreeItem {
  constructor(
    public readonly groupType: 'templates' | 'gpus',
    label: string,
    iconId: string,
  ) {
    super(label, vscode.TreeItemCollapsibleState.Expanded);
    this.id = `catalog-group:${groupType}`;
    this.iconPath = new vscode.ThemeIcon(iconId);
  }
}

export class TemplateTreeItem extends vscode.TreeItem {
  constructor(public readonly template: PodTemplate) {
    super(template.label, vscode.TreeItemCollapsibleState.None);
    this.id = `template:${template.id}`;
    this.description = template.imageName;
    this.iconPath = new vscode.ThemeIcon('package');
    this.contextValue = 'template-item';
    this.tooltip = `${template.label}\nImage: ${template.imageName}\nPorts: ${template.ports}`;
  }
}

export class GpuTreeItem extends vscode.TreeItem {
  constructor(public readonly gpu: GpuType) {
    super(gpu.displayName, vscode.TreeItemCollapsibleState.None);
    this.id = `gpu:${gpu.id}`;
    const price = gpu.securePrice ?? gpu.communityPrice;
    const priceLabel = price ? `$${price.toFixed(2)}/hr` : 'N/A';
    const cloudLabel = gpu.secureCloud && gpu.communityCloud
      ? 'Secure + Community'
      : gpu.secureCloud
        ? 'Secure'
        : 'Community';

    this.description = `${gpu.memoryInGb} GB • ${priceLabel} • ${cloudLabel}`;
    this.iconPath = new vscode.ThemeIcon('circuit-board');
    this.contextValue = 'gpu-item';
    this.tooltip = `${gpu.displayName} (${gpu.memoryInGb} GB VRAM)\nSecure: ${gpu.securePrice ? `$${gpu.securePrice}/hr` : 'N/A'}\nCommunity: ${gpu.communityPrice ? `$${gpu.communityPrice}/hr` : 'N/A'}`;
  }
}

export class GpuCatalogTreeProvider implements vscode.TreeDataProvider<CatalogNode> {
  private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<CatalogNode | undefined>();
  public readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;

  private gpuTypes: GpuType[] = [];

  public updateGpus(gpuTypes: GpuType[]): void {
    this.gpuTypes = [...gpuTypes].sort((a, b) => {
      const priceA = a.securePrice ?? a.communityPrice ?? 999;
      const priceB = b.securePrice ?? b.communityPrice ?? 999;
      return priceA - priceB;
    });
    this.onDidChangeTreeDataEmitter.fire(undefined);
  }

  public getGpuTypes(): GpuType[] {
    return this.gpuTypes;
  }

  public getTreeItem(element: CatalogNode): vscode.TreeItem {
    return element;
  }

  public getChildren(element?: CatalogNode): CatalogNode[] {
    if (!element) {
      return [
        new CatalogGroupNode('templates', 'Docker Image Presets', 'layers'),
        new CatalogGroupNode('gpus', `Available GPUs (${this.gpuTypes.length})`, 'server'),
      ];
    }

    if (element instanceof CatalogGroupNode) {
      if (element.groupType === 'templates') {
        return DEFAULT_POD_TEMPLATES.map((t) => new TemplateTreeItem(t));
      }
      return this.gpuTypes.map((g) => new GpuTreeItem(g));
    }

    return [];
  }
}
