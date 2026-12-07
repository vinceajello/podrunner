import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

const API_KEY_SECRET = 'runpod.apiKey';
const ACTIVE_POD_STATE_KEY = 'runpod.activePodId';

export class ConfigService {
  private readonly onDidChangeEmitter = new vscode.EventEmitter<void>();
  public readonly onDidChange = this.onDidChangeEmitter.event;

  constructor(private readonly context: vscode.ExtensionContext) {}

  public async getApiKey(): Promise<string | undefined> {
    const key = await this.context.secrets.get(API_KEY_SECRET);
    return key?.trim() || undefined;
  }

  public async setApiKey(apiKey: string): Promise<void> {
    const trimmed = apiKey.trim();
    if (!trimmed) {
      await this.clearApiKey();
      return;
    }
    await this.context.secrets.store(API_KEY_SECRET, trimmed);
    await vscode.commands.executeCommand('setContext', 'runpod.hasApiKey', true);
    this.onDidChangeEmitter.fire();
  }

  public async clearApiKey(): Promise<void> {
    await this.context.secrets.delete(API_KEY_SECRET);
    await vscode.commands.executeCommand('setContext', 'runpod.hasApiKey', false);
    this.onDidChangeEmitter.fire();
  }

  public async syncContextKeys(): Promise<boolean> {
    const hasKey = Boolean(await this.getApiKey());
    await vscode.commands.executeCommand('setContext', 'runpod.hasApiKey', hasKey);
    return hasKey;
  }

  public getActivePodId(): string | undefined {
    return this.context.workspaceState.get<string>(ACTIVE_POD_STATE_KEY);
  }

  public async setActivePodId(podId: string | undefined): Promise<void> {
    await this.context.workspaceState.update(ACTIVE_POD_STATE_KEY, podId);
    this.onDidChangeEmitter.fire();
  }

  public getRemoteWorkspaceRoot(): string {
    const config = vscode.workspace.getConfiguration('runpod');
    return (config.get<string>('remoteWorkspaceRoot') || '/workspace').trim() || '/workspace';
  }

  public getConfirmBeforeUpload(): boolean {
    const config = vscode.workspace.getConfiguration('runpod');
    return config.get<boolean>('confirmBeforeUpload', true);
  }

  public async setConfirmBeforeUpload(value: boolean): Promise<void> {
    await vscode.workspace
      .getConfiguration('runpod')
      .update('confirmBeforeUpload', value, vscode.ConfigurationTarget.Global);
  }

  public getExcludePatterns(): string[] {
    const config = vscode.workspace.getConfiguration('runpod');
    return config.get<string[]>('excludePatterns', [
      '.git',
      'node_modules',
      '.venv',
      'venv',
      '__pycache__',
      '.DS_Store',
      '*.pyc',
      'dist',
      'out',
    ]);
  }

  public getAutoRefreshIntervalSeconds(): number {
    const config = vscode.workspace.getConfiguration('runpod');
    const val = config.get<number>('autoRefreshIntervalSeconds', 15);
    return Number.isFinite(val) && val >= 0 ? val : 15;
  }

  public getPreferSshProxy(): boolean {
    const config = vscode.workspace.getConfiguration('runpod');
    return config.get<boolean>('preferSshProxy', false);
  }

  public getSshSkipHostKeyChecking(): boolean {
    const config = vscode.workspace.getConfiguration('runpod');
    return config.get<boolean>('sshSkipHostKeyChecking', true);
  }

  public getConfiguredSshKeyPath(): string {
    const config = vscode.workspace.getConfiguration('runpod');
    return (config.get<string>('sshPrivateKeyPath') || '').trim();
  }

  public async setSshPrivateKeyPath(keyPath: string): Promise<void> {
    const config = vscode.workspace.getConfiguration('runpod');
    await config.update('sshPrivateKeyPath', keyPath.trim(), vscode.ConfigurationTarget.Global);
    this.onDidChangeEmitter.fire();
  }

  /**
   * Resolves the SSH private key path, checking explicit setting first, then standard ~/.ssh keys.
   */
  public resolveSshPrivateKeyPath(): string | undefined {
    const configured = this.getConfiguredSshKeyPath();
    if (configured) {
      const expanded = expandHome(configured);
      if (fs.existsSync(expanded)) {
        return expanded;
      }
      return undefined;
    }

    const candidates = [
      path.join(os.homedir(), '.ssh', 'id_ed25519'),
      path.join(os.homedir(), '.ssh', 'id_rsa'),
      path.join(os.homedir(), '.ssh', 'id_ecdsa'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return undefined;
  }

  /**
   * Reads the matching .pub key for the resolved SSH private key, if present.
   */
  public readSshPublicKey(): string | undefined {
    const privPath = this.resolveSshPrivateKeyPath();
    if (!privPath) {
      return undefined;
    }
    const pubPath = `${privPath}.pub`;
    if (!fs.existsSync(pubPath)) {
      return undefined;
    }
    try {
      return fs.readFileSync(pubPath, 'utf8').trim() || undefined;
    } catch {
      return undefined;
    }
  }
}

export function expandHome(inputPath: string): string {
  if (inputPath === '~') {
    return os.homedir();
  }
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}
