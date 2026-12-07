import * as vscode from 'vscode';
import { ConfigService } from '../services/configService';
import { DEFAULT_POD_TEMPLATES, RunPodClient } from '../services/runpodClient';
import {
  CloudType,
  CreatePodInput,
  DataCenter,
  GlobalVolume,
  GpuType,
  NetworkVolume,
  Pod,
  PodTemplate,
} from '../types';

export interface CreatePodPreselection {
  gpuTypeId?: string;
  template?: PodTemplate;
  networkVolumeId?: string;
  globalVolumeId?: string;
}

export class CreatePodPanel {
  private static currentPanel: CreatePodPanel | undefined;
  private readonly panel: vscode.WebviewPanel;
  private disposables: vscode.Disposable[] = [];

  private constructor(
    panel: vscode.WebviewPanel,
    private readonly runpodClient: RunPodClient,
    private readonly configService: ConfigService,
    private readonly gpus: GpuType[],
    private volumes: NetworkVolume[],
    private globalVolumes: GlobalVolume[],
    private readonly dataCenters: DataCenter[],
    private readonly preselection: CreatePodPreselection | undefined,
    private readonly onCreated: (pod: Pod) => Promise<void>,
  ) {
    this.panel = panel;
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.panel.webview.onDidReceiveMessage(
      (msg) => this.handleMessage(msg),
      null,
      this.disposables,
    );
    this.panel.webview.html = this.getHtml();
  }

  public static show(
    runpodClient: RunPodClient,
    configService: ConfigService,
    gpus: GpuType[],
    volumes: NetworkVolume[],
    globalVolumes: GlobalVolume[],
    dataCenters: DataCenter[],
    preselection: CreatePodPreselection | undefined,
    onCreated: (pod: Pod) => Promise<void>,
  ): void {
    if (CreatePodPanel.currentPanel) {
      CreatePodPanel.currentPanel.volumes = volumes;
      CreatePodPanel.currentPanel.globalVolumes = globalVolumes;
      CreatePodPanel.currentPanel.panel.reveal(vscode.ViewColumn.One);
      void CreatePodPanel.currentPanel.panel.webview.postMessage({
        type: 'updateVolumes',
        volumes,
        globalVolumes,
        networkVolumeId: preselection?.networkVolumeId,
        globalVolumeId: preselection?.globalVolumeId,
      });
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'runpodCreatePod',
      'Create RunPod Pod',
      vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true },
    );

    CreatePodPanel.currentPanel = new CreatePodPanel(
      panel,
      runpodClient,
      configService,
      gpus,
      volumes,
      globalVolumes,
      dataCenters,
      preselection,
      onCreated,
    );
  }

  private async handleMessage(msg: {
    type: string;
    payload?: CreatePodInput & {
      injectSshKey?: boolean;
      envText?: string;
      storageMode?: 'volume' | 'attachable' | 'local';
      selectedVolumeRef?: string;
    };
  }): Promise<void> {
    if (msg.type === 'cancel') {
      this.panel.dispose();
      return;
    }

    if (msg.type !== 'create' || !msg.payload) {
      return;
    }

    const apiKey = await this.configService.getApiKey();
    if (!apiKey) {
      void this.panel.webview.postMessage({
        type: 'error',
        message: 'RunPod API key is not configured.',
      });
      return;
    }

    try {
      const env: Array<{ key: string; value: string }> = [];
      if (msg.payload.envText) {
        for (const line of msg.payload.envText.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) {
            continue;
          }
          const eqIdx = trimmed.indexOf('=');
          if (eqIdx > 0) {
            env.push({
              key: trimmed.slice(0, eqIdx).trim(),
              value: trimmed.slice(eqIdx + 1).trim(),
            });
          }
        }
      }

      if (msg.payload.injectSshKey) {
        const pubKey = this.configService.readSshPublicKey();
        if (pubKey) {
          env.push({ key: 'PUBLIC_KEY', value: pubKey });
          env.push({ key: 'SSH_PUBLIC_KEY', value: pubKey });
        }
      }

      const storageMode = msg.payload.storageMode || 'local';
      const ref = msg.payload.selectedVolumeRef?.trim() || '';
      let networkVolumeId: string | undefined;
      let globalVolumeId: string | undefined;
      let dataCenterId: string | undefined = msg.payload.dataCenterId?.trim() || undefined;

      if (storageMode === 'volume') {
        if (ref.startsWith('global:')) {
          globalVolumeId = ref.slice('global:'.length);
        } else if (ref.startsWith('network:')) {
          networkVolumeId = ref.slice('network:'.length);
          const selectedVolume = this.volumes.find((v) => v.id === networkVolumeId);
          dataCenterId = selectedVolume?.dataCenter ?? dataCenterId;
        }
      }

      const parsedVolGb = Number(msg.payload.volumeInGb);
      const volumeInGb =
        storageMode === 'local'
          ? Number.isFinite(parsedVolGb) && parsedVolGb > 0
            ? parsedVolGb
            : 40
          : 0;

      const pod = await this.runpodClient.createPod(apiKey, {
        name: msg.payload.name.trim() || 'vscode-runpod',
        gpuTypeId: msg.payload.gpuTypeId,
        gpuCount: Number(msg.payload.gpuCount) || 1,
        cloudType: (msg.payload.cloudType || 'ALL') as CloudType,
        imageName: msg.payload.imageName.trim(),
        volumeInGb,
        containerDiskInGb: Number(msg.payload.containerDiskInGb) || 30,
        volumeMountPath: msg.payload.volumeMountPath.trim() || '/workspace',
        ports: msg.payload.ports.trim() || '8888/http,22/tcp',
        networkVolumeId,
        globalVolumeId,
        dataCenterId,
        env,
      });

      await this.onCreated(pod);
      this.panel.dispose();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      void this.panel.webview.postMessage({ type: 'error', message });
    }
  }

  private getHtml(): string {
    const nonce = getNonce();
    const localPubKey = this.configService.readSshPublicKey();
    const defaultTemplate = this.preselection?.template ?? DEFAULT_POD_TEMPLATES[0];
    const defaultGpuId =
      this.preselection?.gpuTypeId ??
      this.gpus.find((g) => g.id.includes('4090'))?.id ??
      this.gpus[0]?.id ??
      'NVIDIA GeForce RTX 4090';

    const defaultVolumeRef = this.preselection?.globalVolumeId
      ? `global:${this.preselection.globalVolumeId}`
      : this.preselection?.networkVolumeId
        ? `network:${this.preselection.networkVolumeId}`
        : '';

    const serializedData = JSON.stringify({
      gpus: this.gpus,
      volumes: this.volumes,
      globalVolumes: this.globalVolumes,
      dataCenters: this.dataCenters,
      templates: DEFAULT_POD_TEMPLATES,
      defaultTemplate,
      defaultGpuId,
      defaultVolumeRef,
      hasLocalPubKey: Boolean(localPubKey),
    }).replace(/</g, '\\u003c');

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Create RunPod Pod</title>
  <style>
    :root {
      --border: var(--vscode-panel-border, rgba(128, 128, 128, 0.28));
      --card-bg: var(--vscode-sideBar-background, rgba(128, 128, 128, 0.08));
    }
    * { box-sizing: border-box; }
    body {
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-foreground);
      background: var(--vscode-editor-background);
      margin: 0;
      padding: 24px 28px 40px;
      max-width: 860px;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      border-bottom: 1px solid var(--border);
      padding-bottom: 14px;
      margin-bottom: 20px;
    }
    .header h1 {
      margin: 0;
      font-size: 18px;
      font-weight: 600;
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .badge {
      font-size: 11px;
      padding: 2px 8px;
      border-radius: 10px;
      background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
      font-weight: 600;
    }
    .grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 16px;
    }
    .full { grid-column: 1 / -1; }
    .card {
      background: var(--card-bg);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 16px;
      margin-bottom: 16px;
    }
    .card-title {
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--vscode-descriptionForeground);
      margin: 0 0 12px 0;
      font-weight: 600;
    }
    label {
      display: block;
      font-size: 12px;
      font-weight: 500;
      margin-bottom: 5px;
      color: var(--vscode-foreground);
    }
    input, select, textarea {
      width: 100%;
      padding: 6px 9px;
      border-radius: 4px;
      border: 1px solid var(--vscode-input-border, var(--border));
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      font-family: inherit;
      font-size: 13px;
    }
    input:focus, select:focus, textarea:focus {
      outline: 1px solid var(--vscode-focusBorder);
    }
    .checkbox-row {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-top: 4px;
    }
    .checkbox-row input {
      width: auto;
    }
    .hint {
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
      margin-top: 4px;
    }
    .error-box {
      display: none;
      padding: 10px 12px;
      border-radius: 4px;
      margin-bottom: 16px;
      background: var(--vscode-inputValidation-errorBackground, rgba(255,0,0,0.12));
      border: 1px solid var(--vscode-inputValidation-errorBorder, #f14c4c);
      color: var(--vscode-errorForeground, #f48771);
      white-space: pre-wrap;
    }
    .footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-top: 20px;
      padding-top: 14px;
      border-top: 1px solid var(--border);
    }
    .price-preview {
      font-size: 13px;
      color: var(--vscode-descriptionForeground);
    }
    .price-preview strong {
      color: var(--vscode-foreground);
      font-size: 15px;
    }
    .actions {
      display: flex;
      gap: 10px;
    }
    button {
      padding: 7px 16px;
      border-radius: 4px;
      border: none;
      cursor: pointer;
      font-size: 13px;
      font-weight: 500;
    }
    button.primary {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
    }
    button.primary:hover {
      background: var(--vscode-button-hoverBackground);
    }
    button.secondary {
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
    }
    button:disabled {
      opacity: 0.6;
      cursor: wait;
    }
    .mode-group {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 8px;
      margin-bottom: 12px;
    }
    .mode-option {
      border: 1px solid var(--border);
      border-radius: 5px;
      padding: 8px 10px;
      cursor: pointer;
      background: var(--vscode-editor-background);
      transition: border-color 0.15s, background 0.15s;
    }
    .mode-option.active {
      border-color: var(--vscode-focusBorder);
      background: var(--vscode-list-activeSelectionBackground, rgba(0, 122, 204, 0.15));
    }
    .mode-option input {
      display: none;
    }
    .mode-title {
      font-size: 12px;
      font-weight: 600;
      margin-bottom: 2px;
    }
    .mode-sub {
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
    }
    .hidden {
      display: none;
    }
  </style>
</head>
<body>
  <div class="header">
    <h1>Deploy New Pod</h1>
  </div>

  <div id="errorBox" class="error-box"></div>

  <form id="createForm">
    <div class="card">
      <div class="card-title">Compute &amp; Instance</div>
      <div class="grid">
        <div>
          <label for="name">Pod Name</label>
          <input id="name" type="text" value="vscode-gpu-pod" required />
        </div>
        <div>
          <label for="cloudType">Cloud Type</label>
          <select id="cloudType">
            <option value="ALL" selected>All (Secure + Community)</option>
            <option value="SECURE">Secure Cloud</option>
            <option value="COMMUNITY">Community Cloud</option>
          </select>
        </div>
        <div>
          <label for="gpuTypeId">GPU Type</label>
          <select id="gpuTypeId"></select>
        </div>
        <div>
          <label for="gpuCount">GPU Count</label>
          <select id="gpuCount">
            <option value="1" selected>1x GPU</option>
            <option value="2">2x GPUs</option>
            <option value="4">4x GPUs</option>
            <option value="8">8x GPUs</option>
          </select>
        </div>
        <div class="full">
          <label for="dataCenterId">Data Center</label>
          <select id="dataCenterId">
            <option value="">Any Datacenter (Best Availability)</option>
          </select>
          <div id="dataCenterHint" class="hint">Leave as Any for maximum GPU availability, or pin to a datacenter where your regional network volumes live.</div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-title">Container Image &amp; Storage</div>
      <div class="grid">
        <div>
          <label for="templatePreset">Image Preset</label>
          <select id="templatePreset"></select>
        </div>
        <div>
          <label for="imageName">Docker Image</label>
          <input id="imageName" type="text" required />
        </div>
        <div class="full">
          <label>Storage Mode</label>
          <div class="mode-group" id="storageModeGroup">
            <label class="mode-option" data-mode="volume">
              <input type="radio" name="storageMode" value="volume" />
              <div class="mode-title">Attach Volume</div>
              <div class="mode-sub">Global (Any DataCenter) or Network</div>
            </label>
            <label class="mode-option" data-mode="attachable">
              <input type="radio" name="storageMode" value="attachable" />
              <div class="mode-title">Attachable (0 GB)</div>
              <div class="mode-sub">Mount volumes later</div>
            </label>
            <label class="mode-option active" data-mode="local">
              <input type="radio" name="storageMode" value="local" checked />
              <div class="mode-title">Local Volume Disk</div>
              <div class="mode-sub">Pod-scoped disk</div>
            </label>
          </div>
        </div>
        <div class="full hidden" id="volumePickerRow">
          <label for="volumeSelect">Volume to Attach</label>
          <select id="volumeSelect"></select>
          <div id="volumeHint" class="hint"></div>
        </div>
        <div class="full hidden" id="attachableInfoRow">
          <div class="hint">No local volume disk (0 GB). You can attach and detach <strong>Global Volumes</strong> from any datacenter, or <strong>Network Volumes</strong> in the pod's datacenter, at any time.</div>
        </div>
        <div id="localVolumeRow">
          <label for="volumeInGb">Local Volume Disk (GB)</label>
          <input id="volumeInGb" type="number" min="10" max="4000" value="40" />
          <div class="hint">Tied to this Pod. Global/Network volumes cannot be attached later.</div>
        </div>
        <div>
          <label for="containerDiskInGb">Container Disk (GB)</label>
          <input id="containerDiskInGb" type="number" min="10" max="1000" value="30" required />
        </div>
        <div>
          <label for="volumeMountPath">Volume Mount Path</label>
          <input id="volumeMountPath" type="text" value="/workspace" required />
        </div>
        <div>
          <label for="ports">Exposed Ports</label>
          <input id="ports" type="text" value="8888/http,22/tcp" />
          <div class="hint">Include <code>22/tcp</code> for direct SSH upload &amp; remote execution.</div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-title">SSH &amp; Environment</div>
      <div class="grid">
        <div class="full">
          <div class="checkbox-row">
            <input id="injectSshKey" type="checkbox" />
            <label for="injectSshKey" style="margin:0;">Inject local SSH public key into pod environment (<code>PUBLIC_KEY</code>)</label>
          </div>
          <div id="sshHint" class="hint"></div>
        </div>
        <div class="full">
          <label for="envText">Environment Variables (optional, one <code>KEY=VALUE</code> per line)</label>
          <textarea id="envText" rows="3" placeholder="HF_TOKEN=...&#10;WANDB_API_KEY=..."></textarea>
        </div>
      </div>
    </div>

    <div class="footer">
      <div id="pricePreview" class="price-preview"></div>
      <div class="actions">
        <button type="button" class="secondary" id="cancelBtn">Cancel</button>
        <button type="submit" class="primary" id="deployBtn">Deploy Pod</button>
      </div>
    </div>
  </form>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const initial = ${serializedData};

    const gpuSelect = document.getElementById('gpuTypeId');
    const templateSelect = document.getElementById('templatePreset');
    const imageInput = document.getElementById('imageName');
    const portsInput = document.getElementById('ports');
    const volumeInput = document.getElementById('volumeInGb');
    const containerDiskInput = document.getElementById('containerDiskInGb');
    const dataCenterSelect = document.getElementById('dataCenterId');
    const dataCenterHint = document.getElementById('dataCenterHint');
    const volumeSelect = document.getElementById('volumeSelect');
    const volumeHint = document.getElementById('volumeHint');
    const volumePickerRow = document.getElementById('volumePickerRow');
    const attachableInfoRow = document.getElementById('attachableInfoRow');
    const localVolumeRow = document.getElementById('localVolumeRow');
    const modeOptions = Array.from(document.querySelectorAll('.mode-option'));
    const gpuCountSelect = document.getElementById('gpuCount');
    const cloudSelect = document.getElementById('cloudType');
    const injectSsh = document.getElementById('injectSshKey');
    const sshHint = document.getElementById('sshHint');
    const pricePreview = document.getElementById('pricePreview');
    const errorBox = document.getElementById('errorBox');
    const deployBtn = document.getElementById('deployBtn');

    let volumesList = initial.volumes || [];
    let globalVolumesList = initial.globalVolumes || [];
    const dataCentersList = initial.dataCenters || [];
    let currentStorageMode = initial.defaultVolumeRef ? 'volume' : 'local';

    for (const dc of dataCentersList) {
      const opt = document.createElement('option');
      opt.value = dc.id;
      opt.textContent = dc.id + ' — ' + dc.name + ' (' + dc.region + ')';
      dataCenterSelect.appendChild(opt);
    }

    function renderGpuOptions() {
      const prevValue = gpuSelect.value || initial.defaultGpuId;
      const selectedDc = dataCentersList.find(d => d.id === dataCenterSelect.value);
      const availMap = new Map();
      if (selectedDc && Array.isArray(selectedDc.gpuAvailability)) {
        for (const item of selectedDc.gpuAvailability) {
          availMap.set(item.id, item.availability);
        }
      }

      gpuSelect.innerHTML = '';
      if (initial.gpus.length === 0) {
        const opt = document.createElement('option');
        opt.value = initial.defaultGpuId;
        opt.textContent = initial.defaultGpuId;
        gpuSelect.appendChild(opt);
        return;
      }

      for (const g of initial.gpus) {
        const opt = document.createElement('option');
        opt.value = g.id;
        const price = g.securePrice ?? g.communityPrice;
        let text = g.displayName + ' (' + g.memoryInGb + ' GB' + (price ? ', $' + price.toFixed(2) + '/hr' : '') + ')';
        if (selectedDc && Array.isArray(selectedDc.gpuAvailability)) {
          const av = availMap.get(g.id);
          text += av ? ' • ' + av : ' • Unavailable in ' + selectedDc.id;
        }
        opt.textContent = text;
        gpuSelect.appendChild(opt);
      }
      if (Array.from(gpuSelect.options).some(o => o.value === prevValue)) {
        gpuSelect.value = prevValue;
      }
    }

    for (const t of initial.templates) {
      const opt = document.createElement('option');
      opt.value = t.id;
      opt.textContent = t.label;
      templateSelect.appendChild(opt);
    }
    const customOpt = document.createElement('option');
    customOpt.value = 'custom';
    customOpt.textContent = 'Custom Docker Image...';
    templateSelect.appendChild(customOpt);

    function renderVolumeOptions(selectedRef) {
      volumeSelect.innerHTML = '';
      const hasAny = globalVolumesList.length > 0 || volumesList.length > 0;
      if (!hasAny) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'No volumes found — create one in the Volumes view';
        volumeSelect.appendChild(opt);
      } else {
        if (globalVolumesList.length > 0) {
          const grp = document.createElement('optgroup');
          grp.label = 'Global Volumes (Any Datacenter)';
          for (const gv of globalVolumesList) {
            const opt = document.createElement('option');
            opt.value = 'global:' + gv.id;
            opt.textContent = gv.name + ' (Global • Any DC)';
            grp.appendChild(opt);
          }
          volumeSelect.appendChild(grp);
        }
        if (volumesList.length > 0) {
          const grp = document.createElement('optgroup');
          grp.label = 'Network Volumes (Regional NVMe)';
          for (const nv of volumesList) {
            const opt = document.createElement('option');
            opt.value = 'network:' + nv.id;
            opt.textContent = nv.name + ' (' + nv.size + ' GB • ' + nv.dataCenter + ')';
            grp.appendChild(opt);
          }
          volumeSelect.appendChild(grp);
        }
        if (selectedRef && Array.from(volumeSelect.options).some(o => o.value === selectedRef)) {
          volumeSelect.value = selectedRef;
        }
      }
      syncStorageUI();
    }

    function setStorageMode(mode) {
      currentStorageMode = mode;
      for (const el of modeOptions) {
        const isActive = el.dataset.mode === mode;
        el.classList.toggle('active', isActive);
        el.querySelector('input').checked = isActive;
      }
      syncStorageUI();
    }

    function syncStorageUI() {
      volumePickerRow.classList.toggle('hidden', currentStorageMode !== 'volume');
      attachableInfoRow.classList.toggle('hidden', currentStorageMode !== 'attachable');
      localVolumeRow.classList.toggle('hidden', currentStorageMode !== 'local');

      if (currentStorageMode === 'volume') {
        const ref = volumeSelect.value || '';
        if (ref.startsWith('network:')) {
          const nvId = ref.slice('network:'.length);
          const nv = volumesList.find(v => v.id === nvId);
          if (nv) {
            dataCenterSelect.value = nv.dataCenter;
            dataCenterSelect.disabled = true;
            dataCenterHint.textContent = 'Pinned to ' + nv.dataCenter + ' to match network volume "' + nv.name + '".';
            volumeHint.textContent = 'Regional NVMe (' + nv.size + ' GB in ' + nv.dataCenter + '). Local volume disk set to 0 GB.';
          }
        } else if (ref.startsWith('global:')) {
          const gvId = ref.slice('global:'.length);
          const gv = globalVolumesList.find(v => v.id === gvId);
          dataCenterSelect.disabled = false;
          dataCenterHint.textContent = 'Global volumes work in any datacenter — leave as Any for best GPU availability.';
          volumeHint.textContent = 'Global Volume "' + (gv ? gv.name : gvId) + '" (elastic, any datacenter). Local volume disk set to 0 GB.';
        } else {
          dataCenterSelect.disabled = false;
          dataCenterHint.textContent = 'Leave as Any for maximum GPU availability, or pin to a specific datacenter.';
          volumeHint.textContent = 'Create a Global or Network volume first, or switch to Attachable (0 GB).';
        }
      } else {
        dataCenterSelect.disabled = false;
        dataCenterHint.textContent = 'Leave as Any for maximum GPU availability, or pin to a datacenter where your regional network volumes live.';
      }
      renderGpuOptions();
    }

    function applyTemplate(tpl) {
      imageInput.value = tpl.imageName;
      portsInput.value = tpl.ports;
      volumeInput.value = String(tpl.volumeInGb);
      containerDiskInput.value = String(tpl.containerDiskInGb);
    }

    templateSelect.value = initial.defaultTemplate.id;
    applyTemplate(initial.defaultTemplate);
    renderVolumeOptions(initial.defaultVolumeRef);
    setStorageMode(currentStorageMode);

    for (const el of modeOptions) {
      el.addEventListener('click', () => setStorageMode(el.dataset.mode));
    }
    volumeSelect.addEventListener('change', syncStorageUI);
    dataCenterSelect.addEventListener('change', renderGpuOptions);

    templateSelect.addEventListener('change', () => {
      const found = initial.templates.find(t => t.id === templateSelect.value);
      if (found) applyTemplate(found);
    });

    if (initial.hasLocalPubKey) {
      injectSsh.checked = true;
      sshHint.textContent = 'Local SSH public key detected and ready to inject.';
    } else {
      injectSsh.checked = false;
      injectSsh.disabled = true;
      sshHint.textContent = 'No local .pub key detected. Pod will still use SSH keys registered in your RunPod account.';
    }

    function updatePricePreview() {
      const gpu = initial.gpus.find(g => g.id === gpuSelect.value);
      const count = Number(gpuCountSelect.value) || 1;
      const cloud = cloudSelect.value;
      let unit = null;
      if (gpu) {
        unit = cloud === 'COMMUNITY'
          ? (gpu.communityPrice ?? gpu.securePrice)
          : cloud === 'SECURE'
            ? (gpu.securePrice ?? gpu.communityPrice)
            : (gpu.communityPrice ?? gpu.securePrice);
      }
      if (unit) {
        pricePreview.innerHTML = 'Estimated compute: <strong>$' + (unit * count).toFixed(2) + '/hr</strong>';
      } else {
        pricePreview.textContent = 'Estimated compute: depends on cloud availability';
      }
    }

    gpuSelect.addEventListener('change', updatePricePreview);
    gpuCountSelect.addEventListener('change', updatePricePreview);
    cloudSelect.addEventListener('change', updatePricePreview);
    updatePricePreview();

    document.getElementById('cancelBtn').addEventListener('click', () => {
      vscode.postMessage({ type: 'cancel' });
    });

    document.getElementById('createForm').addEventListener('submit', (e) => {
      e.preventDefault();
      errorBox.style.display = 'none';
      deployBtn.disabled = true;
      deployBtn.textContent = 'Deploying...';

      vscode.postMessage({
        type: 'create',
        payload: {
          name: document.getElementById('name').value,
          cloudType: cloudSelect.value,
          gpuTypeId: gpuSelect.value,
          gpuCount: Number(gpuCountSelect.value),
          dataCenterId: dataCenterSelect.value || undefined,
          imageName: imageInput.value,
          storageMode: currentStorageMode,
          selectedVolumeRef: volumeSelect.value || '',
          volumeInGb: currentStorageMode === 'local' ? Number(volumeInput.value) : 0,
          containerDiskInGb: Number(containerDiskInput.value),
          volumeMountPath: document.getElementById('volumeMountPath').value,
          ports: portsInput.value,
          injectSshKey: injectSsh.checked,
          envText: document.getElementById('envText').value
        }
      });
    });

    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (msg.type === 'updateVolumes') {
        volumesList = msg.volumes || [];
        globalVolumesList = msg.globalVolumes || [];
        const ref = msg.globalVolumeId
          ? 'global:' + msg.globalVolumeId
          : msg.networkVolumeId
            ? 'network:' + msg.networkVolumeId
            : '';
        renderVolumeOptions(ref);
        if (ref) {
          setStorageMode('volume');
        }
        return;
      }
      if (msg.type === 'error') {
        errorBox.textContent = msg.message || 'Failed to create pod.';
        errorBox.style.display = 'block';
        deployBtn.disabled = false;
        deployBtn.textContent = 'Deploy Pod';
      }
    });
  </script>
</body>
</html>`;
  }

  private dispose(): void {
    CreatePodPanel.currentPanel = undefined;
    while (this.disposables.length) {
      this.disposables.pop()?.dispose();
    }
  }
}

function getNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let result = '';
  for (let i = 0; i < 32; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}
