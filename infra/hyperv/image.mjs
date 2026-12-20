// User-mode preparation only. No external tools, VM control or elevated code.
// The narrow decoder accepts exactly the layout of the pinned Noble release.
// https://www.qemu.org/docs/master/interop/qcow2.html#cluster-and-l1-l2-table-entries
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, openSync, writeSync, closeSync, fsyncSync, writeFileSync, statSync } from 'node:fs';
import { crc32, inflateRawSync } from 'node:zlib';
import { join } from 'node:path';
import { strict as assert } from 'node:assert';
import { makeSeed } from './iso.mjs';

const CLUSTER = 65536;
const SIZE = 0xe0000000; // 3.5 GiB, expanded to a dynamic 80 GiB disk by Hyper-V
const MASK = (1n << 56n) - 512n;
const COMPRESSED = 1n << 62n;
const SHIFT = 54n; // 62 - (cluster_bits - 8)
const SHA256 = 'ce8aacfc51dca2628edf87901336f21d0443bb9961d8523e727f33d76c2c77e2';

export function decodeCluster(image, descriptor) {
  if (descriptor & COMPRESSED) {
    const at = Number(descriptor & ((1n << SHIFT) - 1n));
    const sectors = 1 + Number((descriptor >> SHIFT) & 255n);
    const end = at - at % 512 + sectors * 512;
    assert(at >= CLUSTER && end <= image.length, 'Invalid compressed extent');
    const result = inflateRawSync(image.subarray(at, end), {
      windowBits: 12, maxOutputLength: CLUSTER
    });
    assert.equal(result.length, CLUSTER);
    return result;
  }
  const at = Number(descriptor & MASK);
  if (at === 0 || (descriptor & 1n)) return null;
  assert(at % CLUSTER === 0 && at + CLUSTER <= image.length, 'Invalid extent');
  return image.subarray(at, at + CLUSTER);
}

export function validateLayout(image) {
  assert.equal(image.readUInt32BE(0), 0x514649fb);
  assert.equal(image.readUInt32BE(4), 3);
  assert.equal(image.readBigUInt64BE(8), 0n, 'No backing files');
  assert.equal(image.readUInt32BE(20), 16);
  assert.equal(image.readBigUInt64BE(24), BigInt(SIZE));
  assert.equal(image.readUInt32BE(32), 0, 'Unsupported encryption');
  assert.equal(image.readUInt32BE(36), 7);
  assert.equal(image.readBigUInt64BE(40), 0x30000n);
  assert.equal(image.readUInt32BE(60), 0, 'No snapshots');
  assert.equal(image.readBigUInt64BE(72), 0n, 'Unsupported features or dirty image');
}

export function checkGpt(header) {
  assert.equal(header.toString('ascii', 0, 8), 'EFI PART');
  const length = header.readUInt32LE(12);
  assert(length >= 92 && length <= 512);
  const copy = Buffer.from(header.subarray(0, length));
  const original = copy.readUInt32LE(16);
  copy.writeUInt32LE(0, 16);
  assert.equal(crc32(copy), original, 'GPT header CRC mismatch');
}

// Fixed VHD footer. Hyper-V uses current size. Saturated CHS preserves exact sector
// count across readers (see qemu block/vpc.c, force_size). No parent image.
export function footer() {
  const bytes = Buffer.alloc(512);
  bytes.write('conectix');
  bytes.writeUInt32BE(2, 8);
  bytes.writeUInt32BE(0x10000, 12);
  bytes.fill(255, 16, 24);
  bytes.writeUInt32BE(Math.floor(Date.now() / 1000) - 946684800, 24);
  bytes.write('OAA ', 28);
  bytes.writeUInt32BE(0x10000, 32);
  bytes.write('Wi2k', 36);
  bytes.writeBigUInt64BE(BigInt(SIZE), 40);
  bytes.writeBigUInt64BE(BigInt(SIZE), 48);
  bytes.writeUInt32BE(0xffff10ff, 56);
  bytes.writeUInt32BE(2, 60);
  Buffer.from(randomUUID().replaceAll('-', ''), 'hex').copy(bytes, 68);
  bytes.writeUInt32BE(~bytes.reduce((a, b) => a + b, 0) >>> 0, 64);
  return bytes;
}

function convert(imagePath, destination) {
  assert.equal(statSync(imagePath).size, 607870464);
  const image = readFileSync(imagePath);
  assert.equal(createHash('sha256').update(image).digest('hex'), SHA256, 'Wrong image');
  validateLayout(image);
  const out = openSync(destination, 'wx');
  try {
    const write = (data, at) => assert.equal(writeSync(out, data, 0, data.length, at), data.length);
    for (let l1 = 0; l1 < 7; l1++) {
      const l2 = Number(image.readBigUInt64BE(0x30000 + l1 * 8) & MASK);
      assert(l2 === 0 || (l2 % CLUSTER === 0 && l2 + CLUSTER <= image.length));
      for (let n = 0; n < CLUSTER / 8; n++) {
        const at = (l1 * (CLUSTER / 8) + n) * CLUSTER;
        const data = l2 ? decodeCluster(image, image.readBigUInt64BE(l2 + n * 8)) : null;
        if (at === 0) checkGpt(data.subarray(512, 1024));
        if (at === SIZE - CLUSTER) checkGpt(data.subarray(-512));
        if (data) write(data, at);
      }
    }
    write(footer(), SIZE);
    fsyncSync(out);
  } finally {
    closeSync(out);
  }
}

if (import.meta.main) {
  const [operation, root] = process.argv.slice(2);
  if (operation === 'vhd') {
    convert(join(root, 'ubuntu.img'), join(root, 'base.vhd.part'));
  } else if (operation === 'seed') {
    const key = readFileSync(join(root, 'id_ed25519.pub'), 'ascii').trim().split(/\s+/).slice(0, 2).join(' ');
    const template = readFileSync(new URL('seed.yaml', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
    writeFileSync(join(root, 'seed.iso.part'), makeSeed(template, key), { flag: 'wx' });
  } else throw Error('Run Prepare.ps1 instead');
}
