// Systematic XOR fountain packets. New parity seeds are generated continuously by the sender.
const BLOCK_SIZE = 100;

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function randomGenerator(seed) {
  let value = seed >>> 0;
  return () => {
    value ^= value << 13;
    value ^= value >>> 17;
    value ^= value << 5;
    return (value >>> 0) / 4294967296;
  };
}

function chooseBlocks(seed, count) {
  if (seed < count) return [seed];
  const random = randomGenerator((seed + 0x9e3779b9) >>> 0);
  const draw = random();
  let degree = draw < 0.42 ? 1 : draw < 0.68 ? 2 : draw < 0.84 ? 3 : draw < 0.94 ? 4 : Math.min(8, count);
  degree = Math.min(degree, count);
  const selected = new Set();
  while (selected.size < degree) selected.add(Math.floor(random() * count));
  return [...selected];
}

export function createPacketGenerator(bytes, blockSize = BLOCK_SIZE) {
  const count = Math.max(1, Math.ceil(bytes.length / blockSize));
  if (count > 3000 || blockSize !== BLOCK_SIZE) throw new Error("Transfer exceeds the supported prototype size.");
  const blocks = [];
  for (let index = 0; index < count; index++) {
    const block = new Uint8Array(blockSize);
    block.set(bytes.slice(index * blockSize, (index + 1) * blockSize));
    blocks.push(block);
  }
  const checksum = crc32(bytes);
  let seed = 0;
  return {
    count,
    get sent() { return seed; },
    next() {
      if (seed > 0xffffffff) throw new Error("Packet sequence limit reached; restart the transfer.");
      const currentSeed = seed++;
      const ids = chooseBlocks(currentSeed, count);
      const data = new Uint8Array(blockSize);
      for (const id of ids) {
        const block = blocks[id];
        for (let index = 0; index < blockSize; index++) data[index] ^= block[index];
      }
      return {seed: currentSeed, count, blockSize, length: bytes.length, checksum, data};
    }
  };
}

export function makePackets(bytes, blockSize = BLOCK_SIZE) {
  const generator = createPacketGenerator(bytes, blockSize);
  const total = generator.count + Math.max(20, Math.ceil(generator.count * 0.75));
  return Array.from({length: total}, () => generator.next());
}

export class FountainDecoder {
  constructor() {
    this.reset();
  }

  reset() {
    this.meta = null;
    this.rows = new Map();
    this.byBlock = [];
    this.solved = new Map();
    this.seen = new Set();
    this.complete = null;
  }

  add(packet) {
    if (this.complete) return this.complete;
    if (!packet || !Number.isInteger(packet.seed) || packet.seed < 0 ||
        !Number.isInteger(packet.count) || packet.count < 1 || packet.count > 3000 ||
        packet.blockSize !== BLOCK_SIZE || !(packet.data instanceof Uint8Array) ||
        packet.data.length !== BLOCK_SIZE || !Number.isInteger(packet.length) ||
        packet.length < 0 || packet.length > 262144 ||
        packet.count !== Math.max(1, Math.ceil(packet.length / packet.blockSize))) return null;

    if (this.meta && (
      this.meta.count !== packet.count ||
      this.meta.length !== packet.length ||
      this.meta.checksum !== packet.checksum ||
      this.meta.blockSize !== packet.blockSize
    )) return null;

    this.meta = {
      count: packet.count,
      length: packet.length,
      checksum: packet.checksum,
      blockSize: packet.blockSize
    };
    if (this.seen.has(packet.seed)) return null;
    this.seen.add(packet.seed);
    while (this.byBlock.length < packet.count) this.byBlock.push(new Set());

    let ids = chooseBlocks(packet.seed, packet.count);
    const data = packet.data.slice();
    for (const id of [...ids]) {
      const known = this.solved.get(id);
      if (known) {
        ids = ids.filter(value => value !== id);
        for (let index = 0; index < data.length; index++) data[index] ^= known[index];
      }
    }

    if (ids.length === 1) {
      this.propagate([[ids[0], data]]);
    } else if (ids.length > 1) {
      const row = {ids: new Set(ids), data};
      this.rows.set(packet.seed, row);
      for (const id of ids) this.byBlock[id].add(packet.seed);
    }

    if (this.solved.size === packet.count) {
      const output = new Uint8Array(packet.count * packet.blockSize);
      for (let index = 0; index < packet.count; index++) output.set(this.solved.get(index), index * packet.blockSize);
      const trimmed = output.slice(0, packet.length);
      if (crc32(trimmed) === packet.checksum) this.complete = trimmed;
      else this.reset();
    }
    return this.complete;
  }

  propagate(queue) {
    while (queue.length) {
      const [id, block] = queue.shift();
      if (this.solved.has(id)) continue;
      this.solved.set(id, block);
      const affected = [...this.byBlock[id]];
      this.byBlock[id].clear();
      for (const key of affected) {
        const row = this.rows.get(key);
        if (!row) continue;
        row.ids.delete(id);
        for (let index = 0; index < row.data.length; index++) row.data[index] ^= block[index];
        if (row.ids.size === 1) {
          const nextId = row.ids.values().next().value;
          this.rows.delete(key);
          this.byBlock[nextId].delete(key);
          queue.push([nextId, row.data]);
        } else if (row.ids.size === 0) {
          this.rows.delete(key);
        }
      }
    }
  }

  get progress() {
    return this.meta ? Math.round(this.solved.size / this.meta.count * 100) : 0;
  }
}
