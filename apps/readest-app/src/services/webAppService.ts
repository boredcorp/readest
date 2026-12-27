import { FileSystem, BaseDir, AppPlatform, ResolvedPath, FileItem } from '@/types/system';
import { DatabaseOpts, DatabaseService } from '@/types/database';
import { SchemaType } from '@/services/database/migrate';
import { getOSPlatform, isValidURL } from '@/utils/misc';
import { isSafariBrowser } from '@/utils/ua';
import { RemoteFile } from '@/utils/file';
import { isPWA } from './environment';
import { BaseAppService } from './appService';
import { libraryDatabaseName } from '@/integrations/learningbored/library-account';
import { getLearningBoredPrivateBetaPolicy } from '@/integrations/learningbored/private-beta-policy';
import { savePrivateBookConfig } from '@/integrations/learningbored/private-book-config';
import { savePrivateLibrary } from '@/integrations/learningbored/library-merge';
import {
  type PrivateBookRestore,
  stagePrivateBook,
} from '@/integrations/learningbored/private-backup';
import { deviceRemoved } from '@/integrations/learningbored/download-removal';
import { transferOwner } from '@/integrations/learningbored/transfer-account';
import type { Book } from '@/types/book';
import { getConfigFilename, getLibraryFilename } from '@/utils/book';
import {
  DATA_SUBDIR,
  LOCAL_BOOKS_SUBDIR,
  LOCAL_FONTS_SUBDIR,
  LOCAL_IMAGES_SUBDIR,
} from './constants';

const basePrefix = async () => '';

const resolvePath = (path: string, base: BaseDir): ResolvedPath => {
  switch (base) {
    case 'Data':
      return { baseDir: 0, basePrefix, fp: `${DATA_SUBDIR}/${path}`, base };
    case 'Books':
      return { baseDir: 0, basePrefix, fp: `${LOCAL_BOOKS_SUBDIR}/${path}`, base };
    case 'Fonts':
      return { baseDir: 0, basePrefix, fp: `${LOCAL_FONTS_SUBDIR}/${path}`, base };
    case 'Images':
      return { baseDir: 0, basePrefix, fp: `${LOCAL_IMAGES_SUBDIR}/${path}`, base };
    case 'None':
      return { baseDir: 0, basePrefix, fp: path, base };
    default:
      return { baseDir: 0, basePrefix, fp: `${base}/${path}`, base };
  }
};

const dbName = 'AppFileSystem';
const dbVersion = 1;

async function openIndexedDB(path: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    // Downloads also pass fully resolved book paths with base 'None'.
    const books = path === LOCAL_BOOKS_SUBDIR || path.startsWith(LOCAL_BOOKS_SUBDIR + '/');
    const request = indexedDB.open(books ? libraryDatabaseName(dbName) : dbName, dbVersion);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('files')) {
        db.createObjectStore('files', { keyPath: 'path' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function saveWebLibrary(books: Book[], entry?: PrivateBookRestore, importing = false) {
  const owner = transferOwner();
  const { fp } = resolvePath(getLibraryFilename(), 'Books');
  const db = await openIndexedDB(fp);
  try {
    await savePrivateLibrary(
      db,
      fp,
      books,
      // Only a deliberate import replaces this device copy. Keep other removals in force.
      (hash) =>
        !(importing && hash === entry?.book.hash) && deviceRemoved(owner ?? undefined, hash),
      entry &&
        ((store, stored) =>
          stagePrivateBook(
            store,
            stored,
            entry,
            (path) => resolvePath(path, 'Books').fp,
            importing,
          )),
    );
  } finally {
    db.close();
  }
}

const indexedDBFileSystem: FileSystem = {
  resolvePath,
  async getPrefix(base: BaseDir) {
    const { basePrefix, fp } = this.resolvePath('', base);
    const basePath = await basePrefix();
    const prefix = fp ? (basePath ? `${basePath}/${fp}` : fp) : basePath;
    return prefix.replace(/\/+$/, '');
  },
  getURL(path: string) {
    if (isValidURL(path)) {
      return path;
    } else {
      return URL.createObjectURL(new Blob([path]));
    }
  },
  async getBlobURL(path: string, base: BaseDir) {
    try {
      const content = await this.readFile(path, base, 'binary');
      return URL.createObjectURL(new Blob([content]));
    } catch {
      return path;
    }
  },
  async getImageURL(path: string) {
    return await this.getBlobURL(path, 'None');
  },
  async openFile(path: string, base: BaseDir, filename?: string, signal?: AbortSignal) {
    if (isValidURL(path)) {
      return await new RemoteFile(path, filename).open(signal);
    } else {
      const content = await this.readFile(path, base, 'binary');
      return new File([content], filename || path);
    }
  },
  async copyFile(srcPath: string, dstPath: string, base: BaseDir) {
    const { fp } = this.resolvePath(dstPath, base);
    const db = await openIndexedDB(fp);

    return new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('files', 'readwrite');
      const store = transaction.objectStore('files');
      const getRequest = store.get(srcPath);

      getRequest.onsuccess = () => {
        const data = getRequest.result;
        if (data) {
          store.put({ path: fp, content: data.content });
          resolve();
        } else {
          reject(new Error(`File not found: ${srcPath}`));
        }
      };

      getRequest.onerror = () => reject(getRequest.error);
    });
  },
  async readFile(path: string, base: BaseDir, mode: 'text' | 'binary') {
    const { fp } = this.resolvePath(path, base);
    const db = await openIndexedDB(fp);

    return new Promise<string | ArrayBuffer>((resolve, reject) => {
      const transaction = db.transaction('files', 'readonly');
      const store = transaction.objectStore('files');
      const request = store.get(fp);

      request.onsuccess = () => {
        if (request.result) {
          const content = request.result.content;
          // Previously restored ZIPs can contain binary copies of text files.
          if (content instanceof Blob) {
            resolve(mode === 'text' ? content.text() : content.arrayBuffer());
          } else if (Object.prototype.toString.call(content) === '[object ArrayBuffer]') {
            resolve(mode === 'text' ? new TextDecoder().decode(content) : content);
          } else if (typeof content === 'string') {
            resolve(mode === 'text' ? content : new TextEncoder().encode(content).buffer);
          } else {
            reject(new Error('Unsupported content type in IndexedDB'));
          }
        } else {
          reject(new Error(`File not found: ${fp}`));
        }
      };

      request.onerror = () => reject(request.error);
    });
  },
  async writePrivateBookConfig(book, content) {
    const path = this.resolvePath(getConfigFilename(book), 'Books').fp;
    const library = this.resolvePath(getLibraryFilename(), 'Books').fp;
    const db = await openIndexedDB(path);
    try {
      await savePrivateBookConfig(db, library, path, book, content);
    } finally {
      db.close();
    }
  },
  async writePrivateImport(entry) {
    return saveWebLibrary([entry.book], entry, true);
  },
  async writeFile(path, base, content, signal) {
    const { fp } = this.resolvePath(path, base);
    const db = await openIndexedDB(fp);

    if (content instanceof File) {
      content = await content.arrayBuffer();
    }
    signal?.throwIfAborted();
    const transaction = db.transaction('files', 'readwrite');
    const abort = () => {
      try {
        transaction.abort();
      } catch (error) {
        // A transaction that has already started committing cannot be stopped.
        if (!(error instanceof DOMException && error.name === 'InvalidStateError')) throw error;
      }
    };
    signal?.addEventListener('abort', abort);
    try {
      await new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(signal?.reason ?? transaction.error);
        transaction.objectStore('files').put({ path: fp, content });
      });
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  },
  async removeFile(path: string, base: BaseDir) {
    const { fp } = this.resolvePath(path, base);
    const db = await openIndexedDB(fp);

    return new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('files', 'readwrite');
      const store = transaction.objectStore('files');

      store.delete(fp);

      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  },
  async createDir(path, base, _recursive, signal) {
    return await this.writeFile(path, base, '', signal);
  },
  async removeDir(path: string, base: BaseDir) {
    const { fp } = this.resolvePath(path, base);
    const db = await openIndexedDB(fp);

    return new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('files', 'readwrite');
      const store = transaction.objectStore('files');
      const request = store.getAll();

      request.onsuccess = () => {
        const files = request.result as { path: string }[];
        files.forEach((file) => {
          if (file.path.startsWith(fp)) {
            store.delete(file.path);
          }
        });
      };

      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  },
  async listFileNames(path: string, base: BaseDir) {
    const { fp } = this.resolvePath(path, base);
    const prefix = fp.endsWith('/') ? fp : fp + '/';
    const db = await openIndexedDB(fp);
    return new Promise<string[]>((resolve, reject) => {
      const store = db.transaction('files', 'readonly').objectStore('files');
      const request = store.getAllKeys(IDBKeyRange.bound(prefix, prefix + '\uffff'));
      request.onsuccess = () =>
        resolve(
          request.result.flatMap((key) =>
            typeof key === 'string' ? [key.slice(prefix.length)] : [],
          ),
        );
      request.onerror = () => reject(request.error);
    });
  },
  async readDir(path: string, base: BaseDir) {
    const { fp } = this.resolvePath(path, base);
    const prefix = fp.endsWith('/') ? fp : `${fp}/`;
    const db = await openIndexedDB(fp);

    return new Promise<FileItem[]>((resolve, reject) => {
      const transaction = db.transaction('files', 'readonly');
      const store = transaction.objectStore('files');
      const request = store.getAll();

      request.onsuccess = () => {
        const files = request.result as { path: string; content: string | ArrayBuffer | Blob }[];
        resolve(
          files
            .filter((file) => file.path.startsWith(prefix))
            .map((file) => ({
              path: file.path.slice(prefix.length),
              size:
                file.content instanceof Blob
                  ? file.content.size
                  : typeof file.content === 'string'
                    ? file.content.length
                    : file.content instanceof ArrayBuffer
                      ? file.content.byteLength
                      : 0,
            })),
        );
      };

      request.onerror = () => reject(request.error);
    });
  },
  async exists(path: string, base: BaseDir) {
    const { fp } = this.resolvePath(path, base);
    const db = await openIndexedDB(fp);

    return new Promise<boolean>((resolve, reject) => {
      const transaction = db.transaction('files', 'readonly');
      const store = transaction.objectStore('files');
      const request = store.get(fp);

      request.onsuccess = () => resolve(!!request.result);
      request.onerror = () => reject(request.error);
    });
  },
  async stats(path: string, base: BaseDir) {
    const { fp } = this.resolvePath(path, base);
    const db = await openIndexedDB(fp);

    return new Promise((resolve, reject) => {
      const transaction = db.transaction('files', 'readonly');
      const store = transaction.objectStore('files');
      const request = store.get(fp);

      request.onsuccess = () => {
        const result = request.result;
        if (result) {
          const content = result.content;
          const size =
            content instanceof Blob
              ? content.size
              : typeof content === 'string'
                ? content.length
                : content instanceof ArrayBuffer
                  ? content.byteLength
                  : 0;
          resolve({
            isFile: true,
            isDirectory: false,
            size,
            mtime: null,
            atime: null,
            birthtime: null,
          });
        } else {
          reject(new Error(`File not found: ${fp}`));
        }
      };

      request.onerror = () => reject(request.error);
    });
  },
};

export class WebAppService extends BaseAppService {
  fs = indexedDBFileSystem;
  override isMobile = ['android', 'ios'].includes(getOSPlatform());
  override appPlatform = 'web' as AppPlatform;
  override supportsCanvasContext2DFilter = !isSafariBrowser();
  override hasSafeAreaInset = isPWA();

  override async saveLibraryBooks(books: Book[]) {
    if (!getLearningBoredPrivateBetaPolicy().active) return super.saveLibraryBooks(books);
    return saveWebLibrary(books);
  }

  async restorePrivateBook(restore: PrivateBookRestore) {
    return saveWebLibrary([restore.book], restore);
  }

  override async init() {
    await this.loadSettings();
    await this.prepareBooksDir();
    await this.runMigrations();
  }

  override async runMigrations() {
    try {
      const settings = await this.loadSettings();
      const lastMigrationVersion = settings.migrationVersion || 0;

      await super.runMigrations(lastMigrationVersion);

      if (lastMigrationVersion < this.CURRENT_MIGRATION_VERSION) {
        await this.saveSettings({
          ...settings,
          migrationVersion: this.CURRENT_MIGRATION_VERSION,
        });
      }
    } catch (error) {
      console.error('Failed to run migrations:', error);
    }
  }

  override resolvePath(fp: string, base: BaseDir): ResolvedPath {
    return this.fs.resolvePath(fp, base);
  }

  async setCustomRootDir() {
    // No-op in web environment
  }

  async selectDirectory(): Promise<string> {
    throw new Error('selectDirectory is not supported in browser');
  }

  async selectFiles(): Promise<string[]> {
    throw new Error('selectFiles is not supported in browser');
  }

  async saveFile(
    filename: string,
    content: string | ArrayBuffer,
    options?: { filePath?: string; mimeType?: string },
  ): Promise<boolean> {
    try {
      const blob = new Blob([content], { type: options?.mimeType || 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      return true;
    } catch (error) {
      console.error('Failed to save file:', error);
      return false;
    }
  }

  async ask(message: string): Promise<boolean> {
    return window.confirm(message);
  }

  async openDatabase(
    schema: SchemaType,
    path: string,
    base: BaseDir,
    opts?: DatabaseOpts,
  ): Promise<DatabaseService> {
    const fullPath = await this.resolveFilePath(path, base);
    const { WebDatabaseService } = await import('./database/webDatabaseService');
    const db = await WebDatabaseService.open(fullPath, opts);
    const { migrate } = await import('./database/migrate');
    const { getMigrations } = await import('./database/migrations');
    await migrate(db, getMigrations(schema));
    return db;
  }
}
