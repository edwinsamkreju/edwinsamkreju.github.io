// Fixed 4:3 preview crop with a centered square ROI matching the on-screen guide.
import {GRID} from "./encoder.js";

const MIN_CALIBRATION_DISTANCE = 28;
const HEADER_BYTES = 21;
const BLOCK_BYTES = 100;

function sampleCell(pixels, width, height, left, top, cellSize, cellX, cellY) {
  const centerX = left + (cellX + 0.5) * cellSize;
  const centerY = top + (cellY + 0.5) * cellSize;
  let red = 0, green = 0, blue = 0, samples = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const x = Math.max(0, Math.min(width - 1, Math.round(centerX + dx)));
      const y = Math.max(0, Math.min(height - 1, Math.round(centerY + dy)));
      const index = (y * width + x) * 4;
      red += pixels[index];
      green += pixels[index + 1];
      blue += pixels[index + 2];
      samples++;
    }
  }
  return [red / samples, green / samples, blue / samples];
}

function calibrate(pixels, width, height, left, top, cellSize) {
  const sums = Array.from({length: 4}, () => [0, 0, 0, 0]);
  for (let x = 5; x < 27; x++) {
    const colorIndex = (x - 5) % 4;
    const sample = sampleCell(pixels, width, height, left, top, cellSize, x, 0);
    for (let channel = 0; channel < 3; channel++) sums[colorIndex][channel] += sample[channel];
    sums[colorIndex][3]++;
  }
  const palette = sums.map(entry => entry.slice(0, 3).map(value => value / entry[3]));
  let minimumDistance = Infinity;
  for (let a = 0; a < 4; a++) {
    for (let b = a + 1; b < 4; b++) {
      const distance = Math.sqrt(
        (palette[a][0] - palette[b][0]) ** 2 +
        (palette[a][1] - palette[b][1]) ** 2 +
        (palette[a][2] - palette[b][2]) ** 2
      );
      minimumDistance = Math.min(minimumDistance, distance);
    }
  }
  return minimumDistance >= MIN_CALIBRATION_DISTANCE ? palette : null;
}

function nearestColor(sample, palette) {
  let best = 0;
  let bestDistance = Infinity;
  for (let color = 0; color < 4; color++) {
    const candidate = palette[color];
    const distance =
      (sample[0] - candidate[0]) ** 2 +
      (sample[1] - candidate[1]) ** 2 +
      (sample[2] - candidate[2]) ** 2;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = color;
    }
  }
  return best;
}

function hasFinders(cells) {
  const origins = [[0, 0], [28, 0], [0, 28], [28, 28]];
  let matches = 0;
  let total = 0;
  for (const [left, top] of origins) {
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        const expected = (x === 0 || y === 0 || x === 3 || y === 3)
          ? 0
          : ((x === 1 && y === 1) || (x === 2 && y === 2) ? 2 : 1);
        if (cells[(top + y) * GRID + left + x] === expected) matches++;
        total++;
      }
    }
  }
  return matches / total >= 0.72;
}

function decodeCells(cells) {
  const bytes = [];
  let value = 0;
  let bits = 0;
  for (let y = 4; y < 28; y++) {
    for (let x = 4; x < 28; x++) {
      if ((x < 8 && y < 8) || (x > 23 && y < 8) || (x < 8 && y > 23)) continue;
      const color = cells[y * GRID + x];
      value = (value << 2) | color;
      bits += 2;
      if (bits === 8) {
        bytes.push(value);
        value = 0;
        bits = 0;
      }
    }
  }

  const data = Uint8Array.from(bytes);
  if (data.length < HEADER_BYTES || data[0] !== 79 || data[1] !== 70 ||
      data[2] !== 83 || data[3] !== 49 || data[4] !== 1) return null;

  const read16 = index => (data[index] << 8) | data[index + 1];
  const read32 = index => (
    data[index] * 0x1000000 + data[index + 1] * 0x10000 +
    data[index + 2] * 256 + data[index + 3]
  ) >>> 0;
  const count = read16(5);
  const seed = read32(7);
  const blockSize = read16(11);
  const length = read32(13);
  const checksum = read32(17);
  if (!count || count > 3000 || blockSize !== BLOCK_BYTES ||
      length > 262144 || count !== Math.max(1, Math.ceil(length / blockSize)) ||
      data.length < HEADER_BYTES + blockSize) return null;

  return {count, seed, blockSize, length, checksum, data: data.slice(HEADER_BYTES, HEADER_BYTES + blockSize)};
}

self.onmessage = event => {
  try {
    const pixels = new Uint8ClampedArray(event.data.pixels);
    const width = event.data.width;
    const height = event.data.height;
    if (!width || !height || pixels.length !== width * height * 4) {
      self.postMessage({status: "no-finder"});
      return;
    }

    // 4:3 preview: guide is 60% of width by 80% of height, a centered square.
    const side = Math.min(width * 0.6, height * 0.8);
    const left = (width - side) / 2;
    const top = (height - side) / 2;
    const cellSize = side / GRID;
    const palette = calibrate(pixels, width, height, left, top, cellSize);
    if (!palette) {
      self.postMessage({status: "bad-calibration"});
      return;
    }

    const cells = new Array(GRID * GRID);
    for (let y = 0; y < GRID; y++) {
      for (let x = 0; x < GRID; x++) {
        const sample = sampleCell(pixels, width, height, left, top, cellSize, x, y);
        cells[y * GRID + x] = nearestColor(sample, palette);
      }
    }
    if (!hasFinders(cells)) {
      self.postMessage({status: "no-finder"});
      return;
    }
    const packet = decodeCells(cells);
    if (!packet) {
      self.postMessage({status: "bad-header"});
      return;
    }
    self.postMessage({packet});
  } catch {
    self.postMessage({status: "no-finder"});
  }
};
