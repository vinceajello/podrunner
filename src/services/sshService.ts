import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { Client, SFTPWrapper } from 'ssh2';
import { Pod, SshTarget } from '../types';
import { collectProjectFiles, LocalUploadFile } from '../utils/ignoreFilter';
import { joinPosix, posixQuote, resolveSshTarget } from '../utils/sshCommand';
import { ConfigService } from './configService';

export interface RemoteFileEntry {
  name: string;
  fullPath: string;
  isDirectory: boolean;
  size: number;
}

export class SshService {
  private readonly passphraseCache = new Map<string, string>();

  constructor(private readonly configService: ConfigService) {}

  public getTargetForPod(pod: Pod): SshTarget {
    const target = resolveSshTarget(pod, this.configService.getPreferSshProxy());
    if (!target) {
      throw new Error(
        `Pod "${pod.name}" does not expose an SSH endpoint yet. Ensure the pod is RUNNING and exposes port 22/tcp.`,
      );
    }
    return target;
  }

  private async connect(pod: Pod): Promise<{ client: Client; target: SshTarget }> {
    const target = this.getTargetForPod(pod);
    const keyPath = this.configService.resolveSshPrivateKeyPath();
    if (!keyPath) {
      throw new Error(
        'No SSH private key found. Configure "runpod.sshPrivateKeyPath" or create ~/.ssh/id_ed25519.',
      );
    }

    const privateKey = fs.readFileSync(keyPath, 'utf8');
    let passphrase = this.passphraseCache.get(keyPath);

    const attemptConnect = (pass?: string): Promise<Client> =>
      new Promise((resolve, reject) => {
        const client = new Client();
        client
          .on('ready', () => resolve(client))
          .on('error', (err) => reject(err))
          .connect({
            host: target.host,
            port: target.port,
            username: target.username,
            privateKey,
            passphrase: pass,
            readyTimeout: 20000,
            keepaliveInterval: 10000,
          });
      });

    try {
      const client = await attemptConnect(passphrase);
      return { client, target };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/passphrase|decrypt|encrypted/i.test(message)) {
        passphrase = await vscode.window.showInputBox({
          prompt: `Enter passphrase for SSH key ${path.basename(keyPath)}`,
          password: true,
          ignoreFocusOut: true,
        });
        if (passphrase !== undefined) {
          this.passphraseCache.set(keyPath, passphrase);
          const client = await attemptConnect(passphrase);
          return { client, target };
        }
      }
      throw new Error(
        `SSH connection to ${target.displayCommand} failed: ${message}`,
      );
    }
  }

  private execSimple(client: Client, command: string): Promise<{ code: number; stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      client.exec(command, (err, stream) => {
        if (err) {
          reject(err);
          return;
        }
        let stdout = '';
        let stderr = '';
        stream.on('data', (chunk: Buffer) => {
          stdout += chunk.toString('utf8');
        });
        stream.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf8');
        });
        stream.on('close', (code: number | null) => {
          resolve({ code: code ?? 0, stdout, stderr });
        });
      });
    });
  }

  private openSftp(client: Client): Promise<SFTPWrapper> {
    return new Promise((resolve, reject) => {
      client.sftp((err, sftp) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(sftp);
      });
    });
  }

  private fastPut(sftp: SFTPWrapper, localPath: string, remotePath: string): Promise<void> {
    return new Promise((resolve, reject) => {
      sftp.fastPut(localPath, remotePath, (err) => {
        if (err) {
          reject(err);
          return;
        }
        resolve();
      });
    });
  }

  public async uploadDirectory(
    pod: Pod,
    localRoot: string,
    remoteProjectDir: string,
    progress?: vscode.Progress<{ message?: string; increment?: number }>,
    token?: vscode.CancellationToken,
  ): Promise<{ uploadedCount: number; totalBytes: number }> {
    const excludePatterns = this.configService.getExcludePatterns();
    const files: LocalUploadFile[] = collectProjectFiles(localRoot, excludePatterns);
    const totalBytes = files.reduce((sum, f) => sum + f.sizeBytes, 0);

    const { client } = await this.connect(pod);
    try {
      const uniqueDirs = new Set<string>([remoteProjectDir]);
      for (const file of files) {
        const dir = path.posix.dirname(joinPosix(remoteProjectDir, file.relativePosixPath));
        uniqueDirs.add(dir);
      }

      const dirList = Array.from(uniqueDirs);
      const batchSize = 40;
      for (let i = 0; i < dirList.length; i += batchSize) {
        if (token?.isCancellationRequested) {
          throw new Error('Upload cancelled by user.');
        }
        const batch = dirList.slice(i, i + batchSize).map(posixQuote).join(' ');
        const res = await this.execSimple(client, `mkdir -p ${batch}`);
        if (res.code !== 0) {
          throw new Error(`Failed to create remote directories: ${res.stderr || res.stdout}`);
        }
      }

      const sftp = await this.openSftp(client);
      let uploadedCount = 0;
      const incrementPerFile = files.length > 0 ? 100 / files.length : 100;

      for (const file of files) {
        if (token?.isCancellationRequested) {
          throw new Error('Upload cancelled by user.');
        }
        const remoteFile = joinPosix(remoteProjectDir, file.relativePosixPath);
        progress?.report({
          message: `(${uploadedCount + 1}/${files.length}) ${file.relativePosixPath}`,
          increment: incrementPerFile,
        });
        await this.fastPut(sftp, file.localPath, remoteFile);
        uploadedCount += 1;
      }

      return { uploadedCount, totalBytes };
    } finally {
      client.end();
    }
  }

  public async uploadSingleFile(
    pod: Pod,
    localFilePath: string,
    remoteFilePath: string,
  ): Promise<void> {
    const { client } = await this.connect(pod);
    try {
      const remoteDir = path.posix.dirname(remoteFilePath);
      const res = await this.execSimple(client, `mkdir -p ${posixQuote(remoteDir)}`);
      if (res.code !== 0) {
        throw new Error(`Failed to create remote directory ${remoteDir}: ${res.stderr}`);
      }
      const sftp = await this.openSftp(client);
      await this.fastPut(sftp, localFilePath, remoteFilePath);
    } finally {
      client.end();
    }
  }

  public async listRemoteDirectory(pod: Pod, remoteDir: string): Promise<RemoteFileEntry[]> {
    const { client } = await this.connect(pod);
    try {
      const sftp = await this.openSftp(client);
      const list = await new Promise<RemoteFileEntry[]>((resolve, reject) => {
        sftp.readdir(remoteDir, (err, entries) => {
          if (err) {
            reject(err);
            return;
          }
          const mapped: RemoteFileEntry[] = entries
            .filter((e) => e.filename !== '.' && e.filename !== '..')
            .map((e) => ({
              name: e.filename,
              fullPath: joinPosix(remoteDir, e.filename),
              isDirectory: Boolean((e.attrs.mode ?? 0) & 0o040000),
              size: e.attrs.size ?? 0,
            }))
            .sort((a, b) => {
              if (a.isDirectory !== b.isDirectory) {
                return a.isDirectory ? -1 : 1;
              }
              return a.name.localeCompare(b.name);
            });
          resolve(mapped);
        });
      });
      return list;
    } finally {
      client.end();
    }
  }
}
