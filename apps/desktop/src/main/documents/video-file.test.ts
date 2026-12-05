import { expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readVideoMetadata } from './video-file';
import { VIDEO_EXTENSIONS, documentProfile, documentSurface, isOpenableDocument, isTextCandidate, videoMimeType } from '../../core/document/document-profile';
import { applyTextRevision, isDirty } from '../../core/document/document-state';
import { prepareDocumentSave } from '../../core/document/document-save';

it('routes supported videos to read-only surfaces, including mixed-case extensions', () => {
  for (const extension of VIDEO_EXTENSIONS) {
    const file = `example.${extension.toUpperCase()}`;
    expect(isOpenableDocument(file)).toBe(true);
    expect(documentProfile(file)).toEqual({ kind: 'video', preview: 'video' });
    expect(documentSurface(file, 'editor')).toBe('video');
    expect(isTextCandidate(file)).toBe(false);
  }
  expect(videoMimeType('clip.mp4')).toBe('video/mp4');
  expect(videoMimeType('clip.webm')).toBe('video/webm');
  expect(videoMimeType('file.__proto__')).toBeUndefined();
  expect(videoMimeType('film.MKV')).toBe('video/x-matroska');
  // Sound alone is not a video, and `.ts` in this application is TypeScript, not a transport stream.
  expect(isOpenableDocument('song.mp3')).toBe(false);
  expect(documentProfile('main.ts').kind).toBe('text');
  expect(documentProfile('types.mts').kind).toBe('text');
});

it('offers the same video formats to the system as the player opens', async () => {
  const desktop = path.join(import.meta.dirname, '../../..');
  const manifest = JSON.parse(await readFile(path.join(desktop, 'package.json'), 'utf8')) as { build: { asarUnpack: string[]; fileAssociations: { name: string; ext: string[] }[] } };
  expect([...manifest.build.fileAssociations.find(entry => entry.name === 'Video')!.ext].sort()).toEqual([...VIDEO_EXTENSIONS].sort());
  // The engine is a program and a library: they cannot be started from inside the archive.
  expect(manifest.build.asarUnpack).toContain('dist-electron/video-host/**/*');
  // The media-control helper is run by the system's Python, which reads no archive.
  expect(manifest.build.asarUnpack).toContain('dist-electron/video-mpris.py');
  const entry = await readFile(path.join(desktop, 'build/setdown.desktop.in'), 'utf8');
  const types = /^MimeType=(.*)$/m.exec(entry)![1].split(';');
  for (const type of ['video/mp4', 'video/webm', 'video/x-matroska', 'video/x-msvideo', 'video/quicktime', 'video/x-ms-wmv', 'video/mpeg', 'video/mp2t']) expect(types).toContain(type);
});

it('reads regular video metadata without touching the bytes and rejects text writes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'video-read-'));
  const file = path.join(root, 'clip.mp4');
  try {
    await writeFile(file, 'not really a video');
    const loaded = await readVideoMetadata(file);
    expect(loaded).toEqual({ kind: 'video', text: '', diskVersion: loaded.diskVersion });
    expect(loaded.diskVersion.size).toBe(18);
    const document = { ...loaded, path: file, name: 'clip.mp4', savedText: '', revision: 0, savedRevision: 0, isUntitled: false };
    expect(applyTextRevision(document, 'overwritten', 1)).toBe(document);
    expect(isDirty({ ...document, text: 'invalid' })).toBe(false);
    expect(() => prepareDocumentSave(document, '', file)).toThrow('read-only');
    const directory = path.join(root, 'directory.mp4'); await mkdir(directory);
    await expect(readVideoMetadata(directory)).rejects.toThrow('regular');
    await expect(readVideoMetadata(path.join(root, 'clip.mp3'))).rejects.toThrow('Unsupported');
  } finally { await rm(root, { recursive: true, force: true }); }
});
