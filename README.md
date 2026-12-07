# PodRunner — Unofficial RunPod VS Code Extension

A simple VS Code extension for managing **RunPod** GPU pods and volumes directly from VS Code.

## Features

### Pods
View running and stopped pods with data center ID, GPU specs, cost/hr, uptime, runtime GPU/VRAM/CPU metrics, mapped ports/HTTP proxy links, attached volumes, and remote `/workspace` files.

<img src="resources/POD.png" alt="PodRunner Pods View" width="420" />

### Volumes
Create, list, and delete **Global Volumes** (any datacenter, elastic usage-billed) and **Network Volumes** (regional NVMe, fixed GB + datacenter). Attach/detach volumes on attachable pods (`0 GB` local volume disk) or deploy a new pod directly with a volume.

<img src="resources/VOLUME.png" alt="PodRunner Volumes View" width="420" />

### GPUs & Templates
Browse live RunPod GPU availability/pricing and Docker image presets (`PyTorch 2.4`, `PyTorch 2.1`, `Base CUDA`, `vLLM`) to deploy in one click.

<img src="resources/GPUs.png" alt="PodRunner GPUs View" width="420" />

<img src="resources/TEMPLATES.png" alt="PodRunner Templates View" width="420" />

### Remote SSH & File Upload
- **Attach VS Code (Remote-SSH)**: One-click button on running pods that upserts a managed `Host runpod-<podId>` entry in `~/.ssh/config` and opens a `vscode-remote://ssh-remote+...` window.
- **Attach Shell (SSH Terminal)** & **Copy SSH Command**: Supports Direct TCP and RunPod SSH proxy, with optional `runpod.sshSkipHostKeyChecking` to avoid `known_hosts` prompts and bloat for ephemeral pods.
- **Upload Folder to Pod** / **Upload File to Pod**: Right-click any folder or file in the VS Code Explorer to upload via SFTP (respecting `runpod.excludePatterns`), with a confirmation prompt showing the target name and remote path (`Upload & Don't Ask Again` supported).

### Account & Config
Inspect account email, balance, burn rate, SSH key status, and active target pod.

<img src="resources/ACCOUNT.png" alt="PodRunner Account View" width="420" />

### Create New Pod Panel
Pick GPU type, GPU count, cloud type (`ALL` / `SECURE` / `COMMUNITY`), and optional Data Center (with per-datacenter GPU availability status). Configure Docker image, container disk size, exposed ports, environment variables, and automatic local SSH public key injection.

**3-Way Storage Mode**:
- **Attach Volume**: Mount an existing Global Volume (any datacenter) or Network Volume (pins datacenter) with `0 GB` local disk.
- **Attachable (`0 GB`)**: Deploy without a local volume disk so Global or regional Network Volumes can be attached/detached later.
- **Local Volume Disk**: Pod-scoped local disk (`volumeInGb >= 10`).

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `runpod.sshPrivateKeyPath` | `""` | Path to SSH private key (auto-detects `~/.ssh/id_ed25519` or `~/.ssh/id_rsa` if empty). |
| `runpod.remoteWorkspaceRoot` | `"/workspace"` | Base directory inside pods where projects and files are uploaded. |
| `runpod.confirmBeforeUpload` | `true` | Show a confirmation prompt with the folder/file name and remote path before uploading. |
| `runpod.excludePatterns` | `[".git", "node_modules", ...]` | Patterns excluded when uploading directories. |
| `runpod.autoRefreshIntervalSeconds` | `15` | Polling interval in seconds for pods and volumes (`0` disables polling). |
| `runpod.preferSshProxy` | `false` | Prefer `ssh.runpod.io` proxy over Direct TCP port 22. |
| `runpod.sshSkipHostKeyChecking` | `true` | Skip host key confirmation and avoid writing ephemeral pod keys to `known_hosts`. |

## Running Locally & Packaging

1. Open this folder in VS Code.
2. Run `npm install`.
3. Press `F5` to launch the **Extension Development Host**.
4. Click the **RunPod** icon in the Activity Bar and run **Configure API Key**.

### Scripts

- `npm test` — run unit tests
- `npm run typecheck` — run TypeScript type checking (`tsc --noEmit`)
- `npm run package` — build production bundle (`node esbuild.js --production`)
