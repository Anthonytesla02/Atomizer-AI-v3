import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// Precomputed CRC32 table for standards-compliant ZIP archives
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function collectFiles(dir: string, baseDir: string): Array<{ full: string; rel: string }> {
  const out: Array<{ full: string; rel: string }> = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full, baseDir));
    } else if (entry.isFile()) {
      const rel = path.relative(baseDir, full).replace(/\\/g, '/');
      out.push({ full, rel });
    }
  }
  out.sort((a, b) => a.rel.localeCompare(b.rel));
  return out;
}

export interface PackagedZipResult {
  fileCount: number;
  sizeBytes: number;
  sha256: string;
}

/**
 * Packages a built web directory into a standards-compliant ZIP archive on disk.
 * Streams file entries directly to a temp file and renames atomically to keep RAM
 * usage low and guarantee callers never observe a partial archive.
 */
export function packageDirectoryToZipFile(
  sourceDir: string,
  outputZipPath: string
): PackagedZipResult {
  const outDir = path.dirname(outputZipPath);
  fs.mkdirSync(outDir, { recursive: true });

  const tmpPath = `${outputZipPath}.tmp-${process.pid}-${Date.now()}`;
  const files = collectFiles(sourceDir, sourceDir);
  const centralParts: Buffer[] = [];
  const sha = crypto.createHash('sha256');
  let offset = 0;
  let totalWritten = 0;

  const fd = fs.openSync(tmpPath, 'w');
  const writeChunk = (buf: Buffer) => {
    fs.writeSync(fd, buf);
    sha.update(buf);
    totalWritten += buf.length;
  };

  try {
    for (const file of files) {
      const nameBuf = Buffer.from(file.rel, 'utf8');
      const rawData = fs.readFileSync(file.full);
      const fileCrc = crc32(rawData);

      // Keep already-compressed media stored verbatim; deflate JS/CSS/HTML/JSON
      const isPrecompressed = /\.(png|jpe?g|webp|gif|woff2?|zip|mp4|pdf)$/i.test(file.rel);
      const method = isPrecompressed ? 0 : 8;
      const payload = isPrecompressed ? rawData : zlib.deflateRawSync(rawData, { level: 6 });

      const localHeader = Buffer.alloc(30);
      localHeader.writeUInt32LE(0x04034b50, 0);
      localHeader.writeUInt16LE(20, 4);
      localHeader.writeUInt16LE(0x0800, 6);
      localHeader.writeUInt16LE(method, 8);
      localHeader.writeUInt16LE(0, 10);
      localHeader.writeUInt16LE(0, 12);
      localHeader.writeUInt32LE(fileCrc, 14);
      localHeader.writeUInt32LE(payload.length, 18);
      localHeader.writeUInt32LE(rawData.length, 22);
      localHeader.writeUInt16LE(nameBuf.length, 26);
      localHeader.writeUInt16LE(0, 28);

      writeChunk(localHeader);
      writeChunk(nameBuf);
      writeChunk(payload);

      const centralHeader = Buffer.alloc(46);
      centralHeader.writeUInt32LE(0x02014b50, 0);
      centralHeader.writeUInt16LE(20, 4);
      centralHeader.writeUInt16LE(20, 6);
      centralHeader.writeUInt16LE(0x0800, 8);
      centralHeader.writeUInt16LE(method, 10);
      centralHeader.writeUInt16LE(0, 12);
      centralHeader.writeUInt16LE(0, 14);
      centralHeader.writeUInt32LE(fileCrc, 16);
      centralHeader.writeUInt32LE(payload.length, 20);
      centralHeader.writeUInt32LE(rawData.length, 24);
      centralHeader.writeUInt16LE(nameBuf.length, 28);
      centralHeader.writeUInt16LE(0, 30);
      centralHeader.writeUInt16LE(0, 32);
      centralHeader.writeUInt16LE(0, 34);
      centralHeader.writeUInt16LE(0, 36);
      centralHeader.writeUInt32LE(0, 38);
      centralHeader.writeUInt32LE(offset, 42);

      centralParts.push(centralHeader, nameBuf);
      offset += localHeader.length + nameBuf.length + payload.length;
    }

    const centralDirBuf = Buffer.concat(centralParts);
    writeChunk(centralDirBuf);

    const endRecord = Buffer.alloc(22);
    endRecord.writeUInt32LE(0x06054b50, 0);
    endRecord.writeUInt16LE(0, 4);
    endRecord.writeUInt16LE(0, 6);
    endRecord.writeUInt16LE(files.length, 8);
    endRecord.writeUInt16LE(files.length, 10);
    endRecord.writeUInt32LE(centralDirBuf.length, 12);
    endRecord.writeUInt32LE(offset, 16);
    endRecord.writeUInt16LE(0, 20);
    writeChunk(endRecord);
  } catch (err) {
    fs.closeSync(fd);
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup errors
    }
    throw err;
  }

  fs.closeSync(fd);
  fs.renameSync(tmpPath, outputZipPath);

  return {
    fileCount: files.length,
    sizeBytes: totalWritten,
    sha256: sha.digest('hex'),
  };
}
