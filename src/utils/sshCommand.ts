import * as path from 'path';
import { Pod, SshTarget } from '../types';

/**
 * Escapes a string for safe inclusion inside POSIX single quotes.
 */
export function posixQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Resolves the best SSH connection target for a running RunPod pod.
 * Prefers Direct TCP (port 22 mapped to public IP/port) unless preferProxy is true
 * or Direct TCP is unavailable, in which case it falls back to RunPod's SSH proxy.
 */
export function resolveSshTarget(pod: Pod, preferProxy = false): SshTarget | undefined {
  const ports = pod.runtime?.ports ?? [];
  const directSsh = ports.find((p) => p.privatePort === 22 && p.ip && p.publicPort > 0);
  const hostId = pod.machine?.podHostId;

  if (!preferProxy && directSsh) {
    return {
      mode: 'direct',
      host: directSsh.ip,
      port: directSsh.publicPort,
      username: 'root',
      displayCommand: `ssh root@${directSsh.ip} -p ${directSsh.publicPort}`,
    };
  }

  if (hostId) {
    return {
      mode: 'proxy',
      host: 'ssh.runpod.io',
      port: 22,
      username: hostId,
      displayCommand: `ssh ${hostId}@ssh.runpod.io`,
    };
  }

  if (directSsh) {
    return {
      mode: 'direct',
      host: directSsh.ip,
      port: directSsh.publicPort,
      username: 'root',
      displayCommand: `ssh root@${directSsh.ip} -p ${directSsh.publicPort}`,
    };
  }

  return undefined;
}

/**
 * Builds RunPod's HTTPS proxy URL for an exposed HTTP container port.
 */
export function getPodHttpProxyUrl(podId: string, privatePort: number): string {
  return `https://${podId}-${privatePort}.proxy.runpod.net`;
}

/**
 * Normalizes a remote POSIX path without trailing slashes (except '/').
 */
export function joinPosix(...parts: string[]): string {
  const joined = path.posix.join(...parts);
  return joined.length > 1 && joined.endsWith('/') ? joined.slice(0, -1) : joined;
}

export interface SshConfigHostParams {
  hostAlias: string;
  hostName: string;
  port: number;
  user: string;
  identityFile?: string;
  skipHostKeyChecking: boolean;
  nullHostsFile: string;
}

/**
 * Builds a stable SSH config Host alias for a RunPod pod.
 */
export function buildSshConfigAlias(podId: string): string {
  const safeId = podId.replace(/[^a-zA-Z0-9_-]/g, '-');
  return `runpod-${safeId}`;
}

/**
 * Inserts or updates a managed RunPod Host block in an SSH config string.
 */
export function upsertSshConfigHostBlock(
  existingConfig: string,
  params: SshConfigHostParams,
): string {
  const beginMarker = `# >>> runpod-vscode: ${params.hostAlias} >>>`;
  const endMarker = `# <<< runpod-vscode: ${params.hostAlias} <<<`;

  const lines = [
    beginMarker,
    `Host ${params.hostAlias}`,
    `  HostName ${params.hostName}`,
    `  Port ${params.port}`,
    `  User ${params.user}`,
  ];
  if (params.identityFile) {
    lines.push(`  IdentityFile "${params.identityFile}"`);
  }
  if (params.skipHostKeyChecking) {
    lines.push('  StrictHostKeyChecking no');
    lines.push(`  UserKnownHostsFile ${params.nullHostsFile}`);
  }
  lines.push(endMarker);
  const block = lines.join('\n');

  const escapedBegin = beginMarker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedEnd = endMarker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const blockRegex = new RegExp(`${escapedBegin}[\\s\\S]*?${escapedEnd}`, 'm');

  if (blockRegex.test(existingConfig)) {
    return existingConfig.replace(blockRegex, block);
  }

  const trimmed = existingConfig.trimEnd();
  return trimmed.length > 0 ? `${trimmed}\n\n${block}\n` : `${block}\n`;
}
