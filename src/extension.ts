import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { ConfigService } from './services/configService';
import { RunPodClient } from './services/runpodClient';
import { SshService } from './services/sshService';
import {
  AccountInfo,
  DataCenter,
  GlobalVolume,
  GpuType,
  NetworkVolume,
  Pod,
  VolumeType,
} from './types';
import {
  buildSshConfigAlias,
  joinPosix,
  posixQuote,
  resolveSshTarget,
  upsertSshConfigHostBlock,
} from './utils/sshCommand';
import { AccountTreeProvider } from './views/accountTreeProvider';
import {
  GpuCatalogTreeProvider,
  GpuTreeItem,
  TemplateTreeItem,
} from './views/gpuCatalogTreeProvider';
import {
  PodItemNode,
  PodPortNode,
  PodSectionNode,
  PodsTreeProvider,
  PodVolumeMountNode,
} from './views/podsTreeProvider';
import {
  VolumeAttachedPodNode,
  VolumeItemNode,
  VolumeKind,
  VolumesTreeProvider,
} from './views/volumesTreeProvider';
import { CreatePodPanel, CreatePodPreselection } from './webviews/createPodPanel';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const configService = new ConfigService(context);
  const runpodClient = new RunPodClient();
  const sshService = new SshService(configService);

  const podsProvider = new PodsTreeProvider(sshService);
  const volumesProvider = new VolumesTreeProvider();
  const catalogProvider = new GpuCatalogTreeProvider();
  const accountProvider = new AccountTreeProvider(configService);

  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('runpod.pods', podsProvider),
    vscode.window.registerTreeDataProvider('runpod.volumes', volumesProvider),
    vscode.window.registerTreeDataProvider('runpod.gpuCatalog', catalogProvider),
    vscode.window.registerTreeDataProvider('runpod.account', accountProvider),
  );

  const statusBarItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Left,
    100,
  );
  statusBarItem.command = 'runpod.selectActivePodQuickPick';
  statusBarItem.show();
  context.subscriptions.push(statusBarItem);

  let latestAccount: AccountInfo | undefined;
  let latestGpus: GpuType[] = [];
  let latestVolumes: NetworkVolume[] = [];
  let latestGlobalVolumes: GlobalVolume[] = [];
  let latestDataCenters: DataCenter[] = [];
  let isRefreshing = false;

  const updateStatusBar = (hasKey: boolean, activePod?: Pod) => {
    if (!hasKey) {
      statusBarItem.text = '$(key) RunPod: Configure API Key';
      statusBarItem.tooltip = 'Click to configure your RunPod API key';
      statusBarItem.command = 'runpod.configureApiKey';
      return;
    }
    statusBarItem.command = 'runpod.selectActivePodQuickPick';
    if (activePod) {
      const icon = activePod.desiredStatus === 'RUNNING' ? '$(vm-running)' : '$(debug-stop)';
      statusBarItem.text = `${icon} RunPod: ${activePod.name}`;
      statusBarItem.tooltip = `Active Pod: ${activePod.name} (${activePod.desiredStatus})\nClick to switch active pod`;
    } else {
      const runningCount = (latestAccount?.pods ?? []).filter(
        (p) => p.desiredStatus === 'RUNNING',
      ).length;
      statusBarItem.text = `$(server-process) RunPod: ${runningCount} running`;
      statusBarItem.tooltip = 'Click to select an active target pod';
    }
  };

  const resolveActivePod = (pods: Pod[]): Pod | undefined => {
    const savedId = configService.getActivePodId();
    if (savedId) {
      const matched = pods.find((p) => p.id === savedId);
      if (matched) {
        return matched;
      }
    }
    const firstRunning = pods.find((p) => p.desiredStatus === 'RUNNING');
    return firstRunning;
  };

  const refreshAll = async (includeGpus = false): Promise<void> => {
    if (isRefreshing) {
      return;
    }
    isRefreshing = true;
    try {
      const hasKey = await configService.syncContextKeys();
      const apiKey = await configService.getApiKey();

      if (!hasKey || !apiKey) {
        latestAccount = undefined;
        latestVolumes = [];
        latestGlobalVolumes = [];
        podsProvider.update([], undefined, [], []);
        volumesProvider.update([], [], []);
        accountProvider.update({ hasApiKey: false });
        await vscode.commands.executeCommand('setContext', 'runpod.noPods', true);
        await vscode.commands.executeCommand('setContext', 'runpod.noVolumes', true);
        updateStatusBar(false, undefined);
        return;
      }

      const [account, volumesResult, globalVolumesResult, podsV2Result] = await Promise.all([
        runpodClient.getAccountAndPods(apiKey),
        runpodClient.getNetworkVolumes(apiKey).catch(() => undefined),
        runpodClient.getGlobalVolumes(apiKey).catch(() => undefined),
        runpodClient.getPodsV2(apiKey).catch(() => undefined),
      ]);

      if (volumesResult !== undefined) {
        latestVolumes = volumesResult;
      }
      if (globalVolumesResult !== undefined) {
        latestGlobalVolumes = globalVolumesResult;
      }

      const v2ById = new Map((podsV2Result ?? []).map((p) => [p.id, p]));
      const pods = (account.pods ?? []).map((pod) => {
        const v2 = v2ById.get(pod.id);
        if (!v2) {
          return pod;
        }
        return {
          ...pod,
          dataCenterId: v2.dataCenterId ?? pod.dataCenterId,
          networkMounts: v2.mounts?.network ?? pod.networkMounts ?? [],
          globalMounts: v2.mounts?.global ?? pod.globalMounts ?? [],
        };
      });

      latestAccount = { ...account, pods };
      const activePod = resolveActivePod(pods);

      if (activePod && activePod.id !== configService.getActivePodId()) {
        await configService.setActivePodId(activePod.id);
      }

      await vscode.commands.executeCommand('setContext', 'runpod.noPods', pods.length === 0);
      await vscode.commands.executeCommand(
        'setContext',
        'runpod.noVolumes',
        latestVolumes.length === 0 && latestGlobalVolumes.length === 0,
      );
      podsProvider.update(pods, activePod?.id, latestVolumes, latestGlobalVolumes);
      volumesProvider.update(latestVolumes, pods, latestGlobalVolumes);
      accountProvider.update({
        hasApiKey: true,
        accountInfo: latestAccount,
        activePod,
      });
      updateStatusBar(true, activePod);

      if (includeGpus || latestGpus.length === 0) {
        try {
          latestGpus = await runpodClient.getGpuTypes(apiKey);
          catalogProvider.updateGpus(latestGpus);
        } catch {
          // GPU catalog fetch failure shouldn't block pods refresh
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      accountProvider.update({
        hasApiKey: Boolean(await configService.getApiKey()),
        errorMessage: message,
      });
      updateStatusBar(true, undefined);
    } finally {
      isRefreshing = false;
    }
  };

  const pickRunningPod = async (explicitNode?: PodItemNode): Promise<Pod | undefined> => {
    if (explicitNode?.pod) {
      return explicitNode.pod;
    }

    const pods = podsProvider.getPods();
    if (pods.length === 0) {
      await refreshAll();
    }

    const currentPods = podsProvider.getPods();
    const running = currentPods.filter((p) => p.desiredStatus === 'RUNNING');
    if (running.length === 0) {
      const choice = await vscode.window.showWarningMessage(
        'No running RunPod pods found. Create or start a pod first.',
        'Create Pod',
      );
      if (choice === 'Create Pod') {
        await vscode.commands.executeCommand('runpod.createPod');
      }
      return undefined;
    }

    const activeId = configService.getActivePodId();
    const activeRunning = running.find((p) => p.id === activeId);
    if (activeRunning) {
      return activeRunning;
    }

    if (running.length === 1) {
      await configService.setActivePodId(running[0].id);
      return running[0];
    }

    const picked = await vscode.window.showQuickPick(
      running.map((p) => ({
        label: p.name || p.id,
        description: `${p.gpuCount}x ${p.machine?.gpuDisplayName || 'GPU'} • $${(p.costPerHr ?? 0).toFixed(2)}/hr`,
        detail: p.imageName,
        pod: p,
      })),
      { placeHolder: 'Select a running RunPod pod' },
    );

    if (picked) {
      await configService.setActivePodId(picked.pod.id);
      podsProvider.update(currentPods, picked.pod.id);
      updateStatusBar(true, picked.pod);
    }
    return picked?.pod;
  };

  const ensureCreatePodMetadata = async (apiKey: string): Promise<void> => {
    const needsGpus = latestGpus.length === 0;
    const needsDcs = latestDataCenters.length === 0;
    if (!needsGpus && !needsDcs) {
      return;
    }
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Loading RunPod GPUs & data centers...' },
      async () => {
        const [gpus, dcs] = await Promise.all([
          needsGpus ? runpodClient.getGpuTypes(apiKey) : Promise.resolve(latestGpus),
          needsDcs
            ? runpodClient.getDataCenters(apiKey, true).catch(() => latestDataCenters)
            : Promise.resolve(latestDataCenters),
        ]);
        latestGpus = gpus;
        latestDataCenters = dcs;
        catalogProvider.updateGpus(latestGpus);
      },
    );
  };

  const confirmUpload = async (label: string, remoteTarget: string, pod: Pod): Promise<boolean> => {
    if (!configService.getConfirmBeforeUpload()) {
      return true;
    }
    const choice = await vscode.window.showInformationMessage(
      `Upload ${label} to "${pod.name}" (${remoteTarget})?`,
      { modal: true },
      'Upload',
      "Upload & Don't Ask Again",
    );
    if (!choice) {
      return false;
    }
    if (choice === "Upload & Don't Ask Again") {
      await configService.setConfirmBeforeUpload(false);
    }
    return true;
  };

  const uploadDirectoryTarget = async (
    podNode: PodItemNode | undefined,
    folderUri: vscode.Uri | undefined,
  ): Promise<void> => {
    if (!folderUri) {
      void vscode.window.showWarningMessage('Open a folder or workspace in VS Code first.');
      return;
    }

    const localRoot = fs.statSync(folderUri.fsPath).isDirectory()
      ? folderUri.fsPath
      : path.dirname(folderUri.fsPath);

    const pod = await pickRunningPod(podNode);
    if (!pod) {
      return;
    }

    const folderName = path.basename(localRoot);
    const remoteDir = joinPosix(configService.getRemoteWorkspaceRoot(), folderName);

    if (!(await confirmUpload(`folder "${folderName}"`, remoteDir, pod))) {
      return;
    }

    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Uploading "${folderName}" to ${pod.name}`,
        cancellable: true,
      },
      async (progress, token) => {
        try {
          const res = await sshService.uploadDirectory(
            pod,
            localRoot,
            remoteDir,
            progress,
            token,
          );
          void vscode.window.showInformationMessage(
            `Uploaded ${res.uploadedCount} files from "${folderName}" to ${pod.name}:${remoteDir}`,
          );
          podsProvider.update(
            podsProvider.getPods(),
            configService.getActivePodId(),
            latestVolumes,
            latestGlobalVolumes,
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          void vscode.window.showErrorMessage(`Upload failed: ${msg}`);
        }
      },
    );
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('runpod.configureApiKey', async () => {
      const apiKey = await vscode.window.showInputBox({
        title: 'Configure RunPod API Key',
        prompt: 'Enter your RunPod API key (stored securely in VS Code SecretStorage)',
        password: true,
        ignoreFocusOut: true,
        placeHolder: 'rpa_...',
      });
      if (apiKey === undefined) {
        return;
      }
      if (!apiKey.trim()) {
        void vscode.window.showWarningMessage('API key cannot be empty.');
        return;
      }

      await configService.setApiKey(apiKey);
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'Validating RunPod API key...',
        },
        async () => {
          await refreshAll(true);
        },
      );

      if (latestAccount) {
        void vscode.window.showInformationMessage(
          `Connected to RunPod (${latestAccount.email || latestAccount.id})`,
        );
      } else {
        void vscode.window.showErrorMessage(
          'Could not verify RunPod API key. Check Account & Config view for details.',
        );
      }
    }),

    vscode.commands.registerCommand('runpod.clearApiKey', async () => {
      const confirm = await vscode.window.showWarningMessage(
        'Remove stored RunPod API key?',
        { modal: true },
        'Remove',
      );
      if (confirm === 'Remove') {
        await configService.clearApiKey();
        await refreshAll();
      }
    }),

    vscode.commands.registerCommand('runpod.configureSshKey', async () => {
      const sshDir = path.join(os.homedir(), '.ssh');
      const items: Array<vscode.QuickPickItem & { keyPath?: string; browse?: boolean }> = [];
      if (fs.existsSync(sshDir)) {
        for (const file of fs.readdirSync(sshDir)) {
          if (file.endsWith('.pub') || file === 'known_hosts' || file === 'config' || file === 'authorized_keys') {
            continue;
          }
          const full = path.join(sshDir, file);
          if (fs.statSync(full).isFile()) {
            items.push({ label: `$(key) ${file}`, description: full, keyPath: full });
          }
        }
      }
      items.push({
        label: '$(folder-opened) Browse for SSH Private Key...',
        browse: true,
      });

      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: 'Select the SSH private key used to connect to RunPod pods',
      });
      if (!picked) {
        return;
      }

      let selectedPath = picked.keyPath;
      if (picked.browse) {
        const uris = await vscode.window.showOpenDialog({
          canSelectMany: false,
          openLabel: 'Select SSH Private Key',
          defaultUri: fs.existsSync(sshDir) ? vscode.Uri.file(sshDir) : undefined,
        });
        selectedPath = uris?.[0]?.fsPath;
      }

      if (selectedPath) {
        await configService.setSshPrivateKeyPath(selectedPath);
        accountProvider.update({
          hasApiKey: Boolean(await configService.getApiKey()),
          accountInfo: latestAccount,
          activePod: resolveActivePod(podsProvider.getPods()),
        });
        void vscode.window.showInformationMessage(`RunPod SSH key set to ${selectedPath}`);
      }
    }),

    vscode.commands.registerCommand('runpod.refreshPods', async () => {
      await refreshAll(true);
    }),

    vscode.commands.registerCommand('runpod.createPod', async () => {
      const apiKey = await configService.getApiKey();
      if (!apiKey) {
        await vscode.commands.executeCommand('runpod.configureApiKey');
        return;
      }
      await ensureCreatePodMetadata(apiKey);
      CreatePodPanel.show(
        runpodClient,
        configService,
        latestGpus,
        latestVolumes,
        latestGlobalVolumes,
        latestDataCenters,
        undefined,
        async (pod) => {
          await configService.setActivePodId(pod.id);
          await refreshAll();
          void vscode.window.showInformationMessage(`Pod "${pod.name}" deployed (${pod.id}).`);
        },
      );
    }),

    vscode.commands.registerCommand(
      'runpod.createPodFromTemplate',
      async (node?: GpuTreeItem | TemplateTreeItem) => {
        const apiKey = await configService.getApiKey();
        if (!apiKey) {
          await vscode.commands.executeCommand('runpod.configureApiKey');
          return;
        }
        await ensureCreatePodMetadata(apiKey);
        const preselection: CreatePodPreselection | undefined =
          node instanceof GpuTreeItem
            ? { gpuTypeId: node.gpu.id }
            : node instanceof TemplateTreeItem
              ? { template: node.template }
              : undefined;

        CreatePodPanel.show(
          runpodClient,
          configService,
          latestGpus,
          latestVolumes,
          latestGlobalVolumes,
          latestDataCenters,
          preselection,
          async (pod) => {
            await configService.setActivePodId(pod.id);
            await refreshAll();
            void vscode.window.showInformationMessage(`Pod "${pod.name}" deployed (${pod.id}).`);
          },
        );
      },
    ),

    vscode.commands.registerCommand(
      'runpod.createPodWithVolume',
      async (node?: VolumeItemNode) => {
        const apiKey = await configService.getApiKey();
        if (!apiKey) {
          await vscode.commands.executeCommand('runpod.configureApiKey');
          return;
        }
        await ensureCreatePodMetadata(apiKey);
        const preselection: CreatePodPreselection | undefined = node?.volume
          ? node.volumeKind === 'global'
            ? { globalVolumeId: node.volume.id }
            : { networkVolumeId: node.volume.id }
          : undefined;
        CreatePodPanel.show(
          runpodClient,
          configService,
          latestGpus,
          latestVolumes,
          latestGlobalVolumes,
          latestDataCenters,
          preselection,
          async (pod) => {
            await configService.setActivePodId(pod.id);
            await refreshAll();
            void vscode.window.showInformationMessage(`Pod "${pod.name}" deployed (${pod.id}).`);
          },
        );
      },
    ),

    vscode.commands.registerCommand('runpod.setActivePod', async (node?: PodItemNode) => {
      if (!node?.pod) {
        await vscode.commands.executeCommand('runpod.selectActivePodQuickPick');
        return;
      }
      await configService.setActivePodId(node.pod.id);
      podsProvider.update(podsProvider.getPods(), node.pod.id);
      accountProvider.update({
        hasApiKey: true,
        accountInfo: latestAccount,
        activePod: node.pod,
      });
      updateStatusBar(true, node.pod);
    }),

    vscode.commands.registerCommand('runpod.selectActivePodQuickPick', async () => {
      const pods = podsProvider.getPods();
      if (pods.length === 0) {
        await refreshAll();
      }
      const list = podsProvider.getPods();
      if (list.length === 0) {
        const action = await vscode.window.showInformationMessage(
          'No pods found in your RunPod account.',
          'Create New Pod',
        );
        if (action === 'Create New Pod') {
          await vscode.commands.executeCommand('runpod.createPod');
        }
        return;
      }
      const activeId = configService.getActivePodId();
      const picked = await vscode.window.showQuickPick(
        list.map((p) => ({
          label: `${p.id === activeId ? '$(pin) ' : ''}${p.name || p.id}`,
          description: `${p.desiredStatus} • ${p.gpuCount}x ${p.machine?.gpuDisplayName || 'GPU'}`,
          detail: p.imageName,
          pod: p,
        })),
        { placeHolder: 'Select active target pod for uploads and file execution' },
      );
      if (picked) {
        await configService.setActivePodId(picked.pod.id);
        podsProvider.update(list, picked.pod.id);
        accountProvider.update({
          hasApiKey: true,
          accountInfo: latestAccount,
          activePod: picked.pod,
        });
        updateStatusBar(true, picked.pod);
      }
    }),

    vscode.commands.registerCommand('runpod.stopPod', async (node?: PodItemNode) => {
      const apiKey = await configService.getApiKey();
      if (!apiKey || !node?.pod) {
        return;
      }
      await runpodClient.stopPod(apiKey, node.pod.id);
      void vscode.window.showInformationMessage(`Stopping pod "${node.pod.name}"...`);
      await refreshAll();
    }),

    vscode.commands.registerCommand('runpod.resumePod', async (node?: PodItemNode) => {
      const apiKey = await configService.getApiKey();
      if (!apiKey || !node?.pod) {
        return;
      }
      await runpodClient.resumePod(apiKey, node.pod.id, node.pod.gpuCount || 1);
      void vscode.window.showInformationMessage(`Starting pod "${node.pod.name}"...`);
      await refreshAll();
    }),

    vscode.commands.registerCommand('runpod.terminatePod', async (node?: PodItemNode) => {
      const apiKey = await configService.getApiKey();
      if (!apiKey || !node?.pod) {
        return;
      }
      const confirm = await vscode.window.showWarningMessage(
        `Permanently terminate pod "${node.pod.name}" (${node.pod.id})?`,
        { modal: true },
        'Terminate',
      );
      if (confirm !== 'Terminate') {
        return;
      }
      await runpodClient.terminatePod(apiKey, node.pod.id);
      if (configService.getActivePodId() === node.pod.id) {
        await configService.setActivePodId(undefined);
      }
      void vscode.window.showInformationMessage(`Pod "${node.pod.name}" terminated.`);
      await refreshAll();
    }),

    vscode.commands.registerCommand(
      'runpod.uploadProject',
      async (arg?: PodItemNode | vscode.Uri) => {
        const podNode = arg instanceof PodItemNode ? arg : undefined;
        const folderUri =
          arg instanceof vscode.Uri
            ? arg
            : vscode.workspace.workspaceFolders?.[0]?.uri;
        await uploadDirectoryTarget(podNode, folderUri);
      },
    ),

    vscode.commands.registerCommand('runpod.uploadFolder', async (uri?: vscode.Uri) => {
      const folderUri = uri ?? vscode.workspace.workspaceFolders?.[0]?.uri;
      await uploadDirectoryTarget(undefined, folderUri);
    }),

    vscode.commands.registerCommand('runpod.uploadFile', async (uri?: vscode.Uri) => {
      const targetUri = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!targetUri || targetUri.scheme !== 'file') {
        void vscode.window.showWarningMessage('Select a local file to upload.');
        return;
      }

      const pod = await pickRunningPod();
      if (!pod) {
        return;
      }

      const fileName = path.basename(targetUri.fsPath);
      const remoteRoot = configService.getRemoteWorkspaceRoot();
      const workspaceFolder = vscode.workspace.getWorkspaceFolder(targetUri);
      const remoteFilePath = workspaceFolder
        ? joinPosix(
          remoteRoot,
          path.basename(workspaceFolder.uri.fsPath),
          path.relative(workspaceFolder.uri.fsPath, targetUri.fsPath).split(path.sep).join('/'),
        )
        : joinPosix(remoteRoot, fileName);

      if (!(await confirmUpload(`file "${fileName}"`, remoteFilePath, pod))) {
        return;
      }

      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Uploading "${fileName}" to ${pod.name}`,
        },
        async () => {
          try {
            await sshService.uploadSingleFile(pod, targetUri.fsPath, remoteFilePath);
            void vscode.window.showInformationMessage(
              `Uploaded "${fileName}" to ${pod.name}:${remoteFilePath}`,
            );
            podsProvider.update(
              podsProvider.getPods(),
              configService.getActivePodId(),
              latestVolumes,
              latestGlobalVolumes,
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            void vscode.window.showErrorMessage(`Upload failed: ${msg}`);
          }
        },
      );
    }),

    vscode.commands.registerCommand('runpod.openSshTerminal', async (node?: PodItemNode) => {
      const pod = await pickRunningPod(node);
      if (!pod) {
        return;
      }
      const target = resolveSshTarget(pod, configService.getPreferSshProxy());
      if (!target) {
        void vscode.window.showErrorMessage(
          `Pod "${pod.name}" does not have an active SSH endpoint yet.`,
        );
        return;
      }

      const keyPath = configService.resolveSshPrivateKeyPath();
      const args: string[] = [];
      if (configService.getSshSkipHostKeyChecking()) {
        const nullHostsFile = process.platform === 'win32' ? 'NUL' : '/dev/null';
        args.push('-o', 'StrictHostKeyChecking=no', '-o', `UserKnownHostsFile=${nullHostsFile}`);
      }
      if (keyPath) {
        args.push('-i', keyPath);
      }
      if (target.port !== 22) {
        args.push('-p', String(target.port));
      }
      args.push(`${target.username}@${target.host}`);

      const terminal = vscode.window.createTerminal({
        name: `RunPod: ${pod.name}`,
        shellPath: 'ssh',
        shellArgs: args,
      });
      terminal.show();
    }),

    vscode.commands.registerCommand('runpod.openRemoteVscode', async (node?: PodItemNode) => {
      const pod = await pickRunningPod(node);
      if (!pod) {
        return;
      }

      const target = resolveSshTarget(pod, false);
      if (!target) {
        void vscode.window.showErrorMessage(
          `Pod "${pod.name}" does not have an active SSH endpoint yet.`,
        );
        return;
      }
      if (target.mode === 'proxy') {
        const proceed = await vscode.window.showWarningMessage(
          `Pod "${pod.name}" only has RunPod SSH proxy (ssh.runpod.io). Remote-SSH usually requires Direct TCP port 22/tcp.`,
          'Try Anyway',
        );
        if (proceed !== 'Try Anyway') {
          return;
        }
      }

      const hostAlias = buildSshConfigAlias(pod.id);
      const sshDir = path.join(os.homedir(), '.ssh');
      const sshConfigPath = path.join(sshDir, 'config');
      const keyPath = configService.resolveSshPrivateKeyPath();
      const nullHostsFile = process.platform === 'win32' ? 'NUL' : '/dev/null';

      fs.mkdirSync(sshDir, { recursive: true });
      const existing = fs.existsSync(sshConfigPath)
        ? fs.readFileSync(sshConfigPath, 'utf8')
        : '';
      const updated = upsertSshConfigHostBlock(existing, {
        hostAlias,
        hostName: target.host,
        port: target.port,
        user: target.username,
        identityFile: keyPath,
        skipHostKeyChecking: configService.getSshSkipHostKeyChecking(),
        nullHostsFile,
      });
      fs.writeFileSync(sshConfigPath, updated, { encoding: 'utf8', mode: 0o600 });

      const rawRoot = pod.volumeMountPath || configService.getRemoteWorkspaceRoot() || '/workspace';
      const remotePath = rawRoot.startsWith('/') ? rawRoot : `/${rawRoot}`;
      const remoteUri = vscode.Uri.parse(`vscode-remote://ssh-remote+${hostAlias}${remotePath}`);
      try {
        await vscode.commands.executeCommand('vscode.openFolder', remoteUri, {
          forceNewWindow: true,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        void vscode.window.showErrorMessage(`Failed to open Remote-SSH session: ${msg}`);
      }
    }),

    vscode.commands.registerCommand('runpod.copySshCommand', async (node?: PodItemNode) => {
      const pod = await pickRunningPod(node);
      if (!pod) {
        return;
      }
      const target = resolveSshTarget(pod, configService.getPreferSshProxy());
      if (!target) {
        void vscode.window.showWarningMessage('No SSH endpoint available for this pod yet.');
        return;
      }
      const keyPath = configService.resolveSshPrivateKeyPath();
      const extraFlags: string[] = [];
      if (configService.getSshSkipHostKeyChecking()) {
        const nullHostsFile = process.platform === 'win32' ? 'NUL' : '/dev/null';
        extraFlags.push(`-o StrictHostKeyChecking=no -o UserKnownHostsFile=${nullHostsFile}`);
      }
      if (keyPath) {
        extraFlags.push(`-i ${posixQuote(keyPath)}`);
      }
      const cmd =
        extraFlags.length > 0
          ? `${target.displayCommand} ${extraFlags.join(' ')}`
          : target.displayCommand;
      await vscode.env.clipboard.writeText(cmd);
      void vscode.window.showInformationMessage(`Copied SSH command: ${cmd}`);
    }),

    vscode.commands.registerCommand('runpod.openPortUrl', async (node?: PodPortNode) => {
      if (node?.httpUrl) {
        await vscode.env.openExternal(vscode.Uri.parse(node.httpUrl));
      }
    }),

    vscode.commands.registerCommand('runpod.createVolume', async () => {
      const apiKey = await configService.getApiKey();
      if (!apiKey) {
        await vscode.commands.executeCommand('runpod.configureApiKey');
        return;
      }

      const volumeKindPick = await vscode.window.showQuickPick(
        [
          {
            label: '$(globe) Global Volume (Recommended)',
            description: 'Any Datacenter • Elastic, usage-billed',
            detail: 'Works across all datacenters without region lock.',
            volumeKind: 'global' as VolumeKind,
          },
          {
            label: '$(database) Network Volume',
            description: 'Regional NVMe • Fixed GB + Datacenter',
            detail: 'High-throughput regional storage pinned to a single datacenter.',
            volumeKind: 'network' as VolumeKind,
          },
        ],
        {
          title: 'Create Volume: Choose Type',
          placeHolder: 'Select Global Volume (any datacenter) or Network Volume (single datacenter)',
          ignoreFocusOut: true,
        },
      );
      if (!volumeKindPick) {
        return;
      }

      if (volumeKindPick.volumeKind === 'global') {
        const name = await vscode.window.showInputBox({
          title: 'Create Global Volume: Name',
          prompt: 'Enter a name for the global volume (works in any datacenter)',
          placeHolder: 'shared-datasets',
          ignoreFocusOut: true,
          validateInput: (val) => (val.trim().length === 0 ? 'Volume name is required.' : undefined),
        });
        if (!name) {
          return;
        }
        try {
          const created = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `Creating global volume "${name.trim()}"...` },
            async () => runpodClient.createGlobalVolume(apiKey, { name: name.trim() }),
          );
          await refreshAll();
          void vscode.window.showInformationMessage(
            `Global volume "${created.name}" (${created.id}) created.`,
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          void vscode.window.showErrorMessage(`Failed to create global volume: ${msg}`);
        }
        return;
      }

      if (latestDataCenters.length === 0) {
        try {
          latestDataCenters = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: 'Loading RunPod data centers...' },
            async () => runpodClient.getDataCenters(apiKey, true),
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          void vscode.window.showErrorMessage(`Failed to load data centers: ${msg}`);
          return;
        }
      }

      const name = await vscode.window.showInputBox({
        title: 'Create Network Volume (1/4): Name',
        prompt: 'Enter a name for the network volume',
        placeHolder: 'my-dataset',
        ignoreFocusOut: true,
        validateInput: (val) => (val.trim().length === 0 ? 'Volume name is required.' : undefined),
      });
      if (!name) {
        return;
      }

      const eligibleDcs = latestDataCenters.filter((dc) => dc.networkVolumeTypes?.length > 0);
      const dcChoices = (eligibleDcs.length > 0 ? eligibleDcs : latestDataCenters).map((dc) => ({
        label: dc.id,
        description: `${dc.name} (${dc.region})`,
        detail: dc.networkVolumeTypes?.length
          ? `Supported tiers: ${dc.networkVolumeTypes.join(', ')}`
          : undefined,
        dc,
      }));

      const pickedDc = await vscode.window.showQuickPick(dcChoices, {
        title: 'Create Network Volume (2/4): Data Center',
        placeHolder: 'Select the data center where the volume will live',
        ignoreFocusOut: true,
      });
      if (!pickedDc) {
        return;
      }

      const sizeStr = await vscode.window.showInputBox({
        title: 'Create Network Volume (3/4): Size (GB)',
        prompt: 'Enter storage size in GB (10 to 4096)',
        value: '50',
        ignoreFocusOut: true,
        validateInput: (val) => {
          const num = Number(val);
          if (!Number.isInteger(num) || num < 10 || num > 4096) {
            return 'Size must be an integer between 10 and 4096 GB.';
          }
          return undefined;
        },
      });
      if (!sizeStr) {
        return;
      }
      const size = Number(sizeStr);

      let volumeType: VolumeType | undefined;
      const supportedTypes = pickedDc.dc.networkVolumeTypes ?? [];
      if (supportedTypes.length > 1) {
        const pickedType = await vscode.window.showQuickPick(
          supportedTypes.map((t) => ({
            label: t,
            description:
              t === 'HIGH_PERFORMANCE'
                ? 'High-performance NVMe storage tier'
                : 'Standard persistent network storage',
          })),
          {
            title: 'Create Network Volume (4/4): Storage Tier',
            placeHolder: 'Select storage tier',
            ignoreFocusOut: true,
          },
        );
        if (!pickedType) {
          return;
        }
        volumeType = pickedType.label as VolumeType;
      } else if (supportedTypes.length === 1) {
        volumeType = supportedTypes[0] as VolumeType;
      }

      try {
        const created = await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: `Creating volume "${name.trim()}"...` },
          async () =>
            runpodClient.createNetworkVolume(apiKey, {
              name: name.trim(),
              size,
              dataCenter: pickedDc.dc.id,
              type: volumeType,
            }),
        );
        await refreshAll();
        void vscode.window.showInformationMessage(
          `Network volume "${created.name}" (${created.size} GB in ${created.dataCenter}) created.`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        void vscode.window.showErrorMessage(`Failed to create volume: ${msg}`);
      }
    }),

    vscode.commands.registerCommand('runpod.deleteVolume', async (node?: VolumeItemNode) => {
      const apiKey = await configService.getApiKey();
      if (!apiKey) {
        return;
      }

      let volumeKind: VolumeKind | undefined = node?.volumeKind;
      let volume: GlobalVolume | NetworkVolume | undefined = node?.volume;
      if (!volume) {
        const items = [
          ...latestGlobalVolumes.map((v) => ({
            label: v.name || v.id,
            description: 'Global • Any DC',
            volumeKind: 'global' as VolumeKind,
            volume: v as GlobalVolume | NetworkVolume,
          })),
          ...latestVolumes.map((v) => ({
            label: v.name || v.id,
            description: `${v.size} GB • ${v.dataCenter}`,
            volumeKind: 'network' as VolumeKind,
            volume: v as GlobalVolume | NetworkVolume,
          })),
        ];
        const picked = await vscode.window.showQuickPick(items, {
          placeHolder: 'Select a volume to delete',
        });
        volume = picked?.volume;
        volumeKind = picked?.volumeKind;
      }
      if (!volume || !volumeKind) {
        return;
      }

      const attachments = volumesProvider.getAttachmentsForVolume(volume.id, volumeKind);
      const attachmentWarn =
        attachments.length > 0
          ? ` It is currently attached to ${attachments.map((a) => a.pod.name).join(', ')}.`
          : '';

      const confirm = await vscode.window.showWarningMessage(
        `Permanently delete ${volumeKind} volume "${volume.name}" (${volume.id})?${attachmentWarn}`,
        { modal: true },
        'Delete',
      );
      if (confirm !== 'Delete') {
        return;
      }

      try {
        if (volumeKind === 'global') {
          await runpodClient.deleteGlobalVolume(apiKey, volume.id);
        } else {
          await runpodClient.deleteNetworkVolume(apiKey, volume.id);
        }
        void vscode.window.showInformationMessage(`Volume "${volume.name}" deleted.`);
        await refreshAll();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        void vscode.window.showErrorMessage(`Failed to delete volume: ${msg}`);
      }
    }),

    vscode.commands.registerCommand(
      'runpod.attachVolumeToPod',
      async (node?: VolumeItemNode | PodItemNode | PodSectionNode) => {
        const apiKey = await configService.getApiKey();
        if (!apiKey) {
          await vscode.commands.executeCommand('runpod.configureApiKey');
          return;
        }

        const pods = podsProvider.getPods();
        let volumeKind: VolumeKind | undefined =
          node instanceof VolumeItemNode ? node.volumeKind : undefined;
        let volume: GlobalVolume | NetworkVolume | undefined =
          node instanceof VolumeItemNode ? node.volume : undefined;
        let pod: Pod | undefined =
          node instanceof PodItemNode || node instanceof PodSectionNode ? node.pod : undefined;

        if (pod && pod.volumeInGb > 0) {
          const action = await vscode.window.showWarningMessage(
            `Pod "${pod.name}" has a ${pod.volumeInGb} GB local volume disk. RunPod does not allow attaching global or network volumes to pods with a local volume disk.`,
            'Create Attachable Pod',
          );
          if (action === 'Create Attachable Pod') {
            await vscode.commands.executeCommand('runpod.createPod');
          }
          return;
        }

        if (!volume) {
          const hasGlobalMount = (pod?.globalMounts?.length ?? 0) > 0;
          const attachedNetworkIds = new Set(pod?.networkMounts?.map((m) => m.volumeId) ?? []);
          const globalCandidates = hasGlobalMount
            ? []
            : latestGlobalVolumes.map((v) => ({
              label: `$(globe) ${v.name || v.id}`,
              description: 'Global • Any DC',
              volumeKind: 'global' as VolumeKind,
              volume: v as GlobalVolume | NetworkVolume,
            }));
          const networkCandidates = latestVolumes
            .filter((v) => {
              if (attachedNetworkIds.has(v.id)) {
                return false;
              }
              if (pod?.dataCenterId && v.dataCenter !== pod.dataCenterId) {
                return false;
              }
              return true;
            })
            .map((v) => ({
              label: `$(database) ${v.name || v.id}`,
              description: `${v.size} GB • ${v.dataCenter} • ${v.type}`,
              volumeKind: 'network' as VolumeKind,
              volume: v as GlobalVolume | NetworkVolume,
            }));

          const candidates = [...globalCandidates, ...networkCandidates];
          if (candidates.length === 0) {
            void vscode.window.showWarningMessage(
              pod?.dataCenterId
                ? `No eligible global or regional (${pod.dataCenterId}) volumes available to attach.`
                : 'No available volumes to attach.',
            );
            return;
          }
          const pickedVol = await vscode.window.showQuickPick(candidates, {
            placeHolder: 'Select a Global or Network volume to attach',
          });
          volume = pickedVol?.volume;
          volumeKind = pickedVol?.volumeKind;
        }
        if (!volume || !volumeKind) {
          return;
        }

        if (!pod) {
          const matchingPods = pods.filter((p) => {
            if (p.volumeInGb > 0) {
              return false;
            }
            if (volumeKind === 'global') {
              return (p.globalMounts?.length ?? 0) === 0;
            }
            const nv = volume as NetworkVolume;
            const alreadyMounted = p.networkMounts?.some((m) => m.volumeId === nv.id);
            if (alreadyMounted) {
              return false;
            }
            if (p.dataCenterId && p.dataCenterId !== nv.dataCenter) {
              return false;
            }
            return true;
          });

          if (matchingPods.length === 0) {
            const scopeMsg =
              volumeKind === 'global'
                ? `No attachable pods (0 GB local disk) found to mount "${volume.name}".`
                : `No attachable pods (0 GB local disk) found in ${(volume as NetworkVolume).dataCenter} for "${volume.name}".`;
            const choice = await vscode.window.showWarningMessage(
              scopeMsg,
              'Deploy Pod with This Volume',
            );
            if (choice === 'Deploy Pod with This Volume') {
              await vscode.commands.executeCommand(
                'runpod.createPodWithVolume',
                new VolumeItemNode(volumeKind, volume, []),
              );
            }
            return;
          }

          const pickedPod = await vscode.window.showQuickPick(
            matchingPods.map((p) => ({
              label: p.name || p.id,
              description: `${p.desiredStatus}${p.dataCenterId ? ` • ${p.dataCenterId}` : ''}`,
              detail: p.imageName,
              pod: p,
            })),
            {
              placeHolder:
                volumeKind === 'global'
                  ? `Select any attachable pod to mount "${volume.name}"`
                  : `Select an attachable pod in ${(volume as NetworkVolume).dataCenter} to mount "${volume.name}"`,
            },
          );
          pod = pickedPod?.pod;
        }
        if (!pod) {
          return;
        }

        const usedPaths = new Set([
          ...(pod.networkMounts?.map((m) => m.path) ?? []),
          ...(pod.globalMounts?.map((m) => m.path || '/data') ?? []),
        ]);
        const defaultPath = usedPaths.has('/workspace')
          ? volumeKind === 'global'
            ? '/data'
            : '/runpod-volume'
          : '/workspace';
        const mountPath = await vscode.window.showInputBox({
          title: `Attach "${volume.name}" to "${pod.name}"`,
          prompt: 'Container mount path (updating mounts on a running pod may restart its container)',
          value: defaultPath,
          ignoreFocusOut: true,
          validateInput: (val) => {
            const trimmed = val.trim();
            if (!trimmed.startsWith('/')) {
              return 'Mount path must be an absolute path starting with /.';
            }
            if (usedPaths.has(trimmed)) {
              return `Path "${trimmed}" is already used by another volume on this pod.`;
            }
            return undefined;
          },
        });
        if (!mountPath) {
          return;
        }

        try {
          await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: `Attaching "${volume.name}" to "${pod.name}"...`,
            },
            async () => {
              if (volumeKind === 'global') {
                await runpodClient.attachGlobalVolumeToPod(
                  apiKey,
                  pod!.id,
                  volume!.id,
                  mountPath.trim(),
                );
              } else {
                await runpodClient.attachNetworkVolumeToPod(
                  apiKey,
                  pod!.id,
                  volume!.id,
                  mountPath.trim(),
                );
              }
            },
          );
          await refreshAll();
          void vscode.window.showInformationMessage(
            `Attached "${volume.name}" to "${pod.name}" at ${mountPath.trim()}.`,
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          void vscode.window.showErrorMessage(`Failed to attach volume: ${msg}`);
        }
      },
    ),

    vscode.commands.registerCommand(
      'runpod.detachVolumeFromPod',
      async (
        node?: PodVolumeMountNode | VolumeAttachedPodNode | VolumeItemNode | PodItemNode,
      ) => {
        const apiKey = await configService.getApiKey();
        if (!apiKey) {
          await vscode.commands.executeCommand('runpod.configureApiKey');
          return;
        }

        let pod: Pod | undefined;
        let volumeId: string | undefined;
        let volumeKind: VolumeKind | undefined;
        let volumeLabel: string | undefined;

        if (node instanceof PodVolumeMountNode) {
          pod = node.pod;
          volumeId = node.volumeId;
          volumeKind = node.mountKind;
          volumeLabel = node.volume?.name || volumeId;
        } else if (node instanceof VolumeAttachedPodNode) {
          pod = node.pod;
          volumeId = node.volume.id;
          volumeKind = node.volumeKind;
          volumeLabel = node.volume.name || volumeId;
        } else if (node instanceof VolumeItemNode) {
          volumeId = node.volume.id;
          volumeKind = node.volumeKind;
          volumeLabel = node.volume.name || volumeId;
          const attachments = node.attachments;
          if (attachments.length === 1) {
            pod = attachments[0].pod;
          } else if (attachments.length > 1) {
            const picked = await vscode.window.showQuickPick(
              attachments.map((a) => ({
                label: a.pod.name || a.pod.id,
                description: `${a.mountPath} • ${a.pod.desiredStatus}`,
                pod: a.pod,
              })),
              { placeHolder: `Select pod to detach "${volumeLabel}" from` },
            );
            pod = picked?.pod;
          }
        } else if (node instanceof PodItemNode) {
          pod = node.pod;
          const allMounts = [
            ...(pod.globalMounts ?? []).map((m) => ({
              kind: 'global' as VolumeKind,
              volumeId: m.volumeId,
              path: m.path || '/data',
              label: latestGlobalVolumes.find((v) => v.id === m.volumeId)?.name || m.volumeId,
            })),
            ...(pod.networkMounts ?? []).map((m) => ({
              kind: 'network' as VolumeKind,
              volumeId: m.volumeId,
              path: m.path,
              label: latestVolumes.find((v) => v.id === m.volumeId)?.name || m.volumeId,
            })),
          ];
          if (allMounts.length === 1) {
            volumeId = allMounts[0].volumeId;
            volumeKind = allMounts[0].kind;
            volumeLabel = allMounts[0].label;
          } else if (allMounts.length > 1) {
            const picked = await vscode.window.showQuickPick(
              allMounts.map((m) => ({
                label: m.label,
                description: `${m.path} • ${m.kind === 'global' ? 'Global' : 'Network'}`,
                mount: m,
              })),
              { placeHolder: `Select volume to detach from "${pod.name}"` },
            );
            volumeId = picked?.mount.volumeId;
            volumeKind = picked?.mount.kind;
            volumeLabel = picked?.label;
          }
        }

        if (!pod || !volumeId || !volumeKind) {
          void vscode.window.showWarningMessage('No attached volume found to detach.');
          return;
        }

        const confirm = await vscode.window.showWarningMessage(
          `Detach volume "${volumeLabel}" from pod "${pod.name}"?${pod.desiredStatus === 'RUNNING' ? ' This may restart the running container.' : ''}`,
          { modal: true },
          'Detach',
        );
        if (confirm !== 'Detach') {
          return;
        }

        try {
          await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: `Detaching "${volumeLabel}" from "${pod.name}"...`,
            },
            async () => {
              if (volumeKind === 'global') {
                await runpodClient.detachGlobalVolumeFromPod(apiKey, pod!.id, volumeId!);
              } else {
                await runpodClient.detachNetworkVolumeFromPod(apiKey, pod!.id, volumeId!);
              }
            },
          );
          await refreshAll();
          void vscode.window.showInformationMessage(
            `Detached "${volumeLabel}" from "${pod.name}".`,
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          void vscode.window.showErrorMessage(`Failed to detach volume: ${msg}`);
        }
      },
    ),
  );

  await refreshAll(true);

  let pollTimer: NodeJS.Timeout | undefined;
  const resetPollTimer = () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = undefined;
    }
    const seconds = configService.getAutoRefreshIntervalSeconds();
    if (seconds > 0) {
      pollTimer = setInterval(() => {
        void refreshAll(false);
      }, seconds * 1000);
    }
  };
  resetPollTimer();

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('runpod.autoRefreshIntervalSeconds')) {
        resetPollTimer();
      }
      if (e.affectsConfiguration('runpod')) {
        void refreshAll(false);
      }
    }),
    {
      dispose: () => {
        if (pollTimer) {
          clearInterval(pollTimer);
        }
      },
    },
  );
}

export function deactivate(): void {
  // Resources are disposed via context.subscriptions
}
