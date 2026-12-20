// Minimal ECMA-119 + Joliet CD for NoCloud. Both directory trees address
// identical payloads. Exact lowercase names are available in the Joliet tree.
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';

const block = 2048;
function number16(buf, offset, value) {
  buf.writeUInt16LE(value, offset);
  buf.writeUInt16BE(value, offset + 2);
}
function number32(buf, offset, value) {
  buf.writeUInt32LE(value, offset);
  buf.writeUInt32BE(value, offset + 4);
}

function record(id, extent, size, directory = false) {
  const r = Buffer.alloc(33 + id.length + (id.length % 2 === 0 ? 1 : 0));
  r[0] = r.length;
  number32(r, 2, extent);
  number32(r, 10, size);
  r.set([126, 1, 1, 0, 0, 0, 0], 18);
  r[25] = directory ? 2 : 0;
  number16(r, 28, 1);
  r[32] = id.length;
  id.copy(r, 33);
  return r;
}

export function makeSeed(template, publicKey) {
  assert(/^ssh-ed25519 [A-Za-z0-9+/]{68}$/.test(publicKey), 'Expected a dedicated Ed25519 public key');
  assert.equal(template.split('@PUBLIC_KEY@').length, 2);
  const meta = Buffer.from('instance-id: oaa-' + randomUUID() + '\nlocal-hostname: oaa-demo\n');
  const user = Buffer.from(template.replace('@PUBLIC_KEY@', publicKey));
  assert(user.length <= 16 * block);
  const disc = Buffer.alloc(64 * block);
  const sector = n => disc.subarray(n * block, (n + 1) * block);
  meta.copy(sector(26));
  user.copy(disc, 27 * block);

  function volume(joliet) {
    const encode = s => joliet ? Buffer.from(s, 'utf16le').swap16() : Buffer.from(s);
    const descriptor = sector(joliet ? 17 : 16);
    const path = joliet ? 22 : 19;
    const root = path + 2;
    descriptor[0] = joliet ? 2 : 1;
    descriptor.write('CD001', 1);
    descriptor[6] = 1;
    encode('OAA'.padEnd(joliet ? 16 : 32)).copy(descriptor, 8);
    encode('CIDATA'.padEnd(joliet ? 16 : 32)).copy(descriptor, 40);
    number32(descriptor, 80, 64);
    if (joliet) descriptor.write('%/E', 88);
    number16(descriptor, 120, 1);
    number16(descriptor, 124, 1);
    number16(descriptor, 128, block);
    number32(descriptor, 132, 10);
    descriptor.writeUInt32LE(path, 140);
    descriptor.writeUInt32BE(path + 1, 148);
    sector(path).set([1,0,root,0,0,0,1,0,0,0]);
    sector(path + 1).set([1,0,0,0,0,root,0,1,0,0]);
    const dot = record(Buffer.of(0), root, block, true);
    dot.copy(descriptor, 156);
    descriptor.fill(32, 190, 813);
    for (let n = 813; n < 881; n += 17) descriptor.fill(48, n, n + 16);
    descriptor[881] = 1;
    Buffer.concat([
      dot, record(Buffer.of(1), root, block, true),
      record(encode(joliet ? 'meta-data' : 'META_DAT.;1'), 26, meta.length),
      record(encode(joliet ? 'user-data' : 'USER_DAT.;1'), 27, user.length)
    ]).copy(sector(root));
  }
  volume(false);
  volume(true);
  sector(18)[0] = 255;
  sector(18).write('CD001', 1);
  sector(18)[6] = 1;
  return disc;
}
