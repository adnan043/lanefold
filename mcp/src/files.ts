import {readFile, realpath, stat} from 'node:fs/promises';
import {basename, extname, isAbsolute, relative, resolve, sep} from 'node:path';

import {configDir} from './credentials.js';

/**
 * Which local file `attach_file` may send, and as what type. A tool an AI calls must not become a way to send this
 * computer's secrets to a board: hidden files and folders (`.ssh`, `.env`, `.aws`…) and this server's own sign-in are
 * refused, and `LANEFOLD_MCP_FILES_ROOT` keeps uploads inside one folder. The site checks the type and the plan's size
 * again (it decides); the bytes go straight to the storage.
 */
export const MAX_FILE_BYTES = 250 * 1024 * 1024;

/** The site's allowed attachment types (src/platform/files.ts ALLOWED_FILE_TYPES, minus SVG, which cards refuse). */
const TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/plain',
  '.log': 'text/plain',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.zip': 'application/zip',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export type LocalFile = {name: string; contentType: string; size: number; bytes: Uint8Array};

const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

/** Reads `path` for an upload, or throws an Error whose message says why not (shown to the AI as it is). */
export async function readUploadable(path: string, env: NodeJS.ProcessEnv = process.env, name?: string): Promise<LocalFile> {
  if (!isAbsolute(path)) throw new Error('Give the file\'s full path (an absolute path).');
  let real: string;
  try {
    real = await realpath(resolve(path));
  } catch {
    throw new Error(`No file at ${path}.`);
  }
  if (real.split(sep).some(part => part.startsWith('.') && part.length > 1)) throw new Error('Hidden files and files in hidden folders are never attached.');
  const config = await realpath(configDir(env)).catch(() => resolve(configDir(env)));
  if (inside(config, real)) throw new Error('That file is this server\'s own sign-in: it is never attached.');
  if (env.LANEFOLD_MCP_FILES_ROOT) {
    const root = await realpath(resolve(env.LANEFOLD_MCP_FILES_ROOT)).catch(() => resolve(env.LANEFOLD_MCP_FILES_ROOT!));
    if (!inside(root, real)) throw new Error(`Only files inside ${env.LANEFOLD_MCP_FILES_ROOT} can be attached (LANEFOLD_MCP_FILES_ROOT).`);
  }
  const info = await stat(real);
  if (!info.isFile()) throw new Error('That is not a file.');
  if (info.size < 1) throw new Error('That file is empty.');
  if (info.size > MAX_FILE_BYTES) throw new Error('That file is over 250 MB, the largest attachment a card takes.');
  const contentType = TYPES[extname(real).toLowerCase()];
  if (!contentType) throw new Error(`Cards take images, PDFs, text, CSV, JSON, ZIP, audio, video and Office files (${Object.keys(TYPES).join(' ')}).`);
  const bytes = new Uint8Array(await readFile(real));
  return {name: (name ?? basename(real)).slice(0, 200), contentType, size: bytes.length, bytes};
}
