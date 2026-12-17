import { configurePlatformServices } from '../platform';
import { chromeFileSystemAccessService } from '../platform/chrome/fileSystemAccess';
import type {
  FileSystemDirectoryHandleLike,
  FileSystemFileHandleLike,
  FileSystemPermissionState,
  FileSystemWritableFileStreamLike
} from '../platform/chrome/localVaultCore';
import { createVaultWriteSession } from '../background/services/obsidianWriter';
import type { RestConnection, RestClient } from '../shared/interfaces/restClient';
import {
  installLocalVaultIndexedDbHarness,
  type LocalVaultIndexedDbHarnessController
} from './localVaultIndexedDbHarness';

interface HarnessState {
  root: FakeDirectoryHandle;
  selection?: { id: string; name: string };
  restCalls: Array<{ filePath: string; contentType?: string }>;
}

interface ResetOptions {
  queryPermission?: FileSystemPermissionState;
  requestPermission?: FileSystemPermissionState;
  failWrites?: boolean;
}

interface HarnessSnapshot {
  selection?: { id: string; name: string };
  files: Record<string, string>;
  restCalls: Array<{ filePath: string; contentType?: string }>;
}

class FakeWritableFileStream implements FileSystemWritableFileStreamLike {
  constructor(
    private readonly file: FakeFileHandle,
    private readonly root: FakeDirectoryHandle
  ) {}

  private staged: string | undefined;
  private finished = false;
  async write(data: string | Blob | ArrayBuffer | Uint8Array): Promise<void> {
    if (this.root.failWrites) {
      throw new Error('fake local write failed');
    }
    const staged = await stringifyContent(data);
    if (this.finished) throw new Error('Stream ended');
    this.staged = staged;
  }

  abort(): Promise<void> {
    this.staged = undefined;
    this.finished = true;
    return Promise.resolve();
  }
  close(): Promise<void> {
    if (this.finished) return Promise.reject(new Error('Stream ended'));
    if (this.staged !== undefined) this.file.content = this.staged;
    this.finished = true;
    return Promise.resolve();
  }
}

class FakeFileHandle implements FileSystemFileHandleLike {
  content = '';

  constructor(
    readonly name: string,
    private readonly root: FakeDirectoryHandle
  ) {}

  createWritable(): Promise<FileSystemWritableFileStreamLike> {
    return Promise.resolve(new FakeWritableFileStream(this, this.root));
  }
}

class FakeDirectoryHandle implements FileSystemDirectoryHandleLike {
  readonly directories = new Map<string, FakeDirectoryHandle>();
  readonly files = new Map<string, FakeFileHandle>();
  failWrites = false;

  constructor(
    readonly name: string,
    private permission: FileSystemPermissionState,
    private requestResult: FileSystemPermissionState,
    private readonly root: FakeDirectoryHandle | null = null
  ) {}

  queryPermission(): Promise<FileSystemPermissionState> {
    return Promise.resolve(this.permission);
  }

  requestPermission(): Promise<FileSystemPermissionState> {
    this.permission = this.requestResult;
    return Promise.resolve(this.requestResult);
  }

  setPermission(permission: FileSystemPermissionState, requestResult = permission): void {
    this.permission = permission;
    this.requestResult = requestResult;
  }

  getDirectoryHandle(
    name: string,
    options: { create?: boolean } = {}
  ): Promise<FileSystemDirectoryHandleLike> {
    const existing = this.directories.get(name);
    if (existing) {
      return Promise.resolve(existing);
    }
    if (!options.create) {
      throw new Error(`Directory not found: ${name}`);
    }
    const directory = new FakeDirectoryHandle(
      name,
      this.permission,
      this.requestResult,
      this.root ?? this
    );
    this.directories.set(name, directory);
    return Promise.resolve(directory);
  }

  getFileHandle(
    name: string,
    options: { create?: boolean } = {}
  ): Promise<FileSystemFileHandleLike> {
    const existing = this.files.get(name);
    if (existing) {
      return Promise.resolve(existing);
    }
    if (!options.create) {
      throw new DOMException('File not found', 'NotFoundError');
    }
    const file = new FakeFileHandle(name, this.root ?? this);
    this.files.set(name, file);
    return Promise.resolve(file);
  }
}

let indexedDbController: LocalVaultIndexedDbHarnessController | null = null;
let state: HarnessState;

function installDirectoryPicker(root: FakeDirectoryHandle): void {
  Object.defineProperty(globalThis, 'showDirectoryPicker', {
    configurable: true,
    value: () => Promise.resolve(root)
  });
}

async function stringifyContent(data: string | Blob | ArrayBuffer | Uint8Array): Promise<string> {
  if (typeof data === 'string') {
    return data;
  }
  if (data instanceof Blob) {
    return data.text();
  }
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  return Array.from(bytes)
    .map((byte) => String.fromCharCode(byte))
    .join('');
}

function collectFiles(directory: FakeDirectoryHandle, prefix = ''): Record<string, string> {
  const files: Record<string, string> = {};
  for (const [name, file] of directory.files) {
    files[`${prefix}${name}`] = file.content;
  }
  for (const [name, child] of directory.directories) {
    Object.assign(files, collectFiles(child, `${prefix}${name}/`));
  }
  return files;
}

function snapshot(): HarnessSnapshot {
  return {
    ...(state.selection ? { selection: state.selection } : {}),
    files: collectFiles(state.root),
    restCalls: [...state.restCalls]
  };
}

const restClient: RestClient = {
  matchesFile() {
    return Promise.reject(new Error('HARNESS_ATTACHMENT_READ_UNAVAILABLE'));
  },
  writeFile(
    _connection: RestConnection,
    filePath: string,
    _content: BodyInit,
    options?: { contentType?: string }
  ): Promise<void> {
    state.restCalls.push({ filePath, contentType: options?.contentType });
    return Promise.resolve();
  }
};

function reset(options: ResetOptions = {}): Promise<HarnessSnapshot> {
  indexedDbController?.dispose();
  indexedDbController = installLocalVaultIndexedDbHarness();
  const root = new FakeDirectoryHandle(
    'HarnessVault',
    options.queryPermission ?? 'prompt',
    options.requestPermission ?? 'granted'
  );
  root.failWrites = options.failWrites ?? false;
  state = { root, restCalls: [] };
  installDirectoryPicker(root);
  configurePlatformServices({
    fileSystemAccess: chromeFileSystemAccessService,
    restClient
  });
  return Promise.resolve(snapshot());
}

async function chooseDirectory(): Promise<HarnessSnapshot> {
  state.selection = await chromeFileSystemAccessService.chooseDirectory({
    suggestedName: 'HarnessVault'
  });
  return snapshot();
}

function createRestConfig() {
  if (!state.selection) {
    throw new Error('Choose a local directory before creating a write session.');
  }
  return {
    baseUrl: 'https://rest.example',
    vault: 'RemoteVault',
    apiKey: 'secret',
    localFolderId: state.selection.id,
    localFolderName: state.selection.name
  };
}

async function writeMarkdown(filePath: string, markdown = '# note'): Promise<unknown> {
  const session = await createVaultWriteSession(createRestConfig());
  await session.writeMarkdown(filePath, markdown);
  return {
    target: session.target,
    ...snapshot()
  };
}

async function writeWithDeniedPermission(): Promise<unknown> {
  state.root.setPermission('denied', 'denied');
  const session = await createVaultWriteSession(createRestConfig());
  await session.writeMarkdown('Articles/fallback.md', '# fallback');
  return {
    target: session.target,
    ...snapshot()
  };
}

async function writeAfterInlineReauthorization(): Promise<unknown> {
  const restConfig = createRestConfig();
  state.root.setPermission('prompt', 'granted');
  let reauthRequests = 0;
  const session = await createVaultWriteSession(restConfig, {
    requestLocalVaultPermission: async (request) => {
      reauthRequests += 1;
      const permissionState = await chromeFileSystemAccessService.ensurePermission(
        request.folderId
      );
      return permissionState === 'granted'
        ? { action: 'granted', permissionState }
        : { action: 'use-rest', permissionState };
    }
  });
  await session.writeMarkdown('Articles/reauthorized.md', '# reauthorized');
  return {
    target: session.target,
    reauthRequests,
    ...snapshot()
  };
}

async function writeAfterInlineRestSuppression(): Promise<unknown> {
  state.root.setPermission('prompt', 'granted');
  let reauthRequests = 0;
  const session = await createVaultWriteSession(createRestConfig(), {
    requestLocalVaultPermission: () => {
      reauthRequests += 1;
      return Promise.resolve({ action: 'use-rest', permissionState: 'denied', persistRest: true });
    }
  });
  await session.writeMarkdown('Articles/rest-suppressed.md', '# rest');
  return {
    target: session.target,
    reauthRequests,
    ...snapshot()
  };
}

async function writeWithLocalFailure(): Promise<unknown> {
  state.root.failWrites = true;
  const session = await createVaultWriteSession(createRestConfig());
  try {
    await session.writeMarkdown('Articles/fail.md', '# fail');
    return {
      ok: true,
      target: session.target,
      ...snapshot()
    };
  } catch (error) {
    return {
      ok: false,
      target: session.target,
      error: error instanceof Error ? error.message : String(error),
      code: typeof error === 'object' && error ? (error as { code?: string }).code : undefined,
      ...snapshot()
    };
  }
}

async function writeTraversalPath(): Promise<unknown> {
  const session = await createVaultWriteSession(createRestConfig());
  try {
    await session.writeMarkdown('../bad.md', '# bad');
    return { ok: true, target: session.target, ...snapshot() };
  } catch (error) {
    return {
      ok: false,
      target: session.target,
      error: error instanceof Error ? error.message : String(error),
      code: typeof error === 'object' && error ? (error as { code?: string }).code : undefined,
      ...snapshot()
    };
  }
}

await reset();

Object.assign(globalThis, {
  localVaultHarness: {
    reset,
    chooseDirectory,
    writeMarkdown,
    writeWithDeniedPermission,
    writeAfterInlineReauthorization,
    writeAfterInlineRestSuppression,
    writeWithLocalFailure,
    writeTraversalPath,
    snapshot
  }
});

document.getElementById('status')?.replaceChildren('Harness ready');
globalThis.addEventListener('pagehide', () => indexedDbController?.dispose(), { once: true });
