import * as vscode from 'vscode';
import { ConfigService } from '../services/configService';
import { AccountInfo, Pod } from '../types';

export class AccountConfigItem extends vscode.TreeItem {
  constructor(
    id: string,
    label: string,
    description: string,
    iconId: string,
    command?: vscode.Command,
  ) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.id = id;
    this.description = description;
    this.iconPath = new vscode.ThemeIcon(iconId);
    this.command = command;
  }
}

export class AccountTreeProvider implements vscode.TreeDataProvider<AccountConfigItem> {
  private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<
    AccountConfigItem | undefined
  >();
  public readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;

  private hasApiKey = false;
  private accountInfo: AccountInfo | undefined;
  private activePod: Pod | undefined;
  private errorMessage: string | undefined;

  constructor(private readonly configService: ConfigService) {}

  public update(params: {
    hasApiKey: boolean;
    accountInfo?: AccountInfo;
    activePod?: Pod;
    errorMessage?: string;
  }): void {
    this.hasApiKey = params.hasApiKey;
    this.accountInfo = params.accountInfo;
    this.activePod = params.activePod;
    this.errorMessage = params.errorMessage;
    this.onDidChangeTreeDataEmitter.fire(undefined);
  }

  public getTreeItem(element: AccountConfigItem): vscode.TreeItem {
    return element;
  }

  public getChildren(): AccountConfigItem[] {
    const items: AccountConfigItem[] = [];

    items.push(
      new AccountConfigItem(
        'cfg:apiKey',
        'API Key',
        this.hasApiKey ? 'Configured (click to update)' : 'Not configured (click to set)',
        'key',
        { command: 'runpod.configureApiKey', title: 'Configure API Key' },
      ),
    );

    if (this.errorMessage) {
      items.push(
        new AccountConfigItem('cfg:error', 'API Status', this.errorMessage, 'warning'),
      );
    } else if (this.accountInfo) {
      items.push(
        new AccountConfigItem(
          'cfg:email',
          'Account',
          this.accountInfo.email || this.accountInfo.id,
          'account',
        ),
      );
      items.push(
        new AccountConfigItem(
          'cfg:balance',
          'Balance',
          `$${(this.accountInfo.clientBalance ?? 0).toFixed(2)} (Spend: $${(this.accountInfo.currentSpendPerHr ?? 0).toFixed(2)}/hr)`,
          'credit-card',
        ),
      );
    }

    const sshPath = this.configService.resolveSshPrivateKeyPath();
    items.push(
      new AccountConfigItem(
        'cfg:sshKey',
        'SSH Private Key',
        sshPath || 'Not found (click to configure)',
        'lock',
        { command: 'runpod.configureSshKey', title: 'Configure SSH Private Key' },
      ),
    );

    items.push(
      new AccountConfigItem(
        'cfg:activePod',
        'Active Target Pod',
        this.activePod ? `${this.activePod.name} (${this.activePod.desiredStatus})` : 'None (click to select)',
        'pin',
        { command: 'runpod.selectActivePodQuickPick', title: 'Select Active Target Pod' },
      ),
    );

    items.push(
      new AccountConfigItem(
        'cfg:remoteRoot',
        'Remote Workspace',
        this.configService.getRemoteWorkspaceRoot(),
        'folder',
      ),
    );

    return items;
  }
}
