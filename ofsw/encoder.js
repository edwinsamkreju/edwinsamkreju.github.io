// 32x32 optical packet. Each cell carries two bits across four calibrated colors.
export const GRID = 32;
export const COLORS = ["#080b12", "#f5f7fb", "#ed4b4b", "#2878ed"];
const HEADER_BYTES = 21;
const BLOCK_BYTES = 100;
const DATA_CELLS = 24 * 24 - 3 * 16;
export const PACKET_CAPACITY_BYTES = DATA_CELLS / 4;

function packetBytes(packet) {
  if (packet.data.length !== packet.blockSize || packet.blockSize !== BLOCK_BYTES) {
    throw new Error("Invalid packet block size.");
  }
  const output = new Uint8Array(HEADER_BYTES + packet.data.length);
  output.set([79, 70, 83, 49], 0); // OFS1
  output[4] = 1;
  output[5] = packet.count >>> 8;
  output[6] = packet.count & 255;
  output[7] = packet.seed >>> 24;
  output[8] = packet.seed >>> 16;
  output[9] = packet.seed >>> 8;
  output[10] = packet.seed;
  output[11] = packet.blockSize >>> 8;
  output[12] = packet.blockSize & 255;
  output[13] = packet.length >>> 24;
  output[14] = packet.length >>> 16;
  output[15] = packet.length >>> 8;
  output[16] = packet.length;
  output[17] = packet.checksum >>> 24;
  output[18] = packet.checksum >>> 16;
  output[19] = packet.checksum >>> 8;
  output[20] = packet.checksum;
  output.set(packet.data, HEADER_BYTES);
  if (output.length > PACKET_CAPACITY_BYTES) throw new Error("Packet exceeds barcode capacity.");
  return output;
}

function setFinder(cells, left, top) {
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      cells[top + y][left + x] = (x === 0 || y === 0 || x === 3 || y === 3)
        ? 0
        : ((x === 1 && y === 1) || (x === 2 && y === 2) ? 2 : 1);
    }
  }
}

export function drawPacket(canvas, packet) {
  if (canvas.width !== canvas.height) throw new Error("Barcode canvas must be square.");
  const context = canvas.getContext("2d");
  const cellSize = canvas.width / GRID;
  const cells = Array.from({length: GRID}, () => Array(GRID).fill(1));

  setFinder(cells, 0, 0);
  setFinder(cells, GRID - 4, 0);
  setFinder(cells, 0, GRID - 4);
  setFinder(cells, GRID - 4, GRID - 4);

  // Repeated known color swatches allow the receiver to estimate this frame's palette.
  for (let x = 5; x < 27; x++) cells[0][x] = (x - 5) % 4;

  const bytes = packetBytes(packet);
  let cellIndex = 0;
  for (let y = 4; y < 28; y++) {
    for (let x = 4; x < 28; x++) {
      if ((x < 8 && y < 8) || (x > 23 && y < 8) || (x < 8 && y > 23)) continue;
      const byte = bytes[cellIndex >> 2] || 0;
      cells[y][x] = (byte >> (6 - ((cellIndex & 3) * 2))) & 3;
      cellIndex++;
    }
  }

  context.imageSmoothingEnabled = false;
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      context.fillStyle = COLORS[cells[y][x]];
      const left = Math.round(x * cellSize);
      const top = Math.round(y * cellSize);
      const right = Math.round((x + 1) * cellSize);
      const bottom = Math.round((y + 1) * cellSize);
      context.fillRect(left, top, right - left, bottom - top);
    }
  }
  return {capacity: PACKET_CAPACITY_BYTES, bytes: bytes.length};
}
