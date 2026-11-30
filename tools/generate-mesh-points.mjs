#!/usr/bin/env node
/**
 * Generate the Poisson-disk point set of the whole square domain (`js/mesh-points.js`).
 *
 * The browser (`js/terrain.js`) and the Worker (`worker/mesh.mjs`) both load the
 * generated file, so they share bit-identical vertices without recomputing them.
 *
 * The domain is the square [-HALF_SIZE, HALF_SIZE]^2, sampled in Cartesian
 * coordinates only: no circle, ring or radial line enters the construction.
 * Its four sides carry evenly spaced points (BORDER_SPACING, corners included),
 * which seed Bridson's algorithm; the interior is then filled with points at
 * least MIN_DISTANCE_DISK apart inside the erodible disk and MIN_DISTANCE_SURROUND
 * apart outside it, drawn around active points by rejection in the x-z square.
 * The sample is close to maximal: a blue-noise point set with no preferred
 * direction and no long-range order. The erodible disk is not meshed separately:
 * its vertices are simply the points closer than RADIUS to the centre. Coordinates
 * are stored as integer micrometres, so that every JavaScript engine decodes the
 * same doubles.
 *
 * Two densities, one point set: the disk is dense (about one point per 0.04 m²)
 * because it is the only erodible region, while the surround is sparse (about one
 * point per 0.25 m²) because it is never eroded and only carries the fixed bedrock.
 * The distance grows smoothly from MIN_DISTANCE_DISK to MIN_DISTANCE_SURROUND
 * between GRADE_START and the disk edge, so the two meshes merge without a
 * density jump that would leave slivers in the transition zone. A point in one
 * region must keep at least the larger of the two distances from every point
 * in the other region, so the two meshes never interleave.
 *
 * Vertex order: disk points (erodible), other interior points, then the border
 * (the points of each side in sequence, then the four corners). The browser
 * inserts the border first in this order, so that no point ever falls on an
 * existing edge of the collinear border (see `delaunayTriangles()`).
 *
 * Usage: node tools/generate-mesh-points.mjs
 */
import { renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Half-side of the square domain (m); must equal `halfSize` / MESH_HALF_SIZE.
const HALF_SIZE = 30;
// Radius of the erodible disk (m); must equal `radius` / MESH_RADIUS. It only
// sorts the points: disk points come first and are the erodible vertices.
const RADIUS = 25;
// Spacing of the points along the square sides (m). With MIN_DISTANCE_SURROUND,
// every side segment is a Gabriel edge (no point within 0.25 m of its midpoint),
// hence an edge of the Delaunay triangulation, so the mesh covers the square exactly.
const BORDER_SPACING = 0.5;
// Minimum distance between two points inside the erodible disk (m); about one
// point per 0.04 m². The disk is dense only near the centre: the distance
// grows smoothly from MIN_DISTANCE_DISK to MIN_DISTANCE_SURROUND between
// GRADE_START and the disk edge, so the two densities merge without a jump
// that would leave slivers in the transition zone.
const MIN_DISTANCE_DISK = 0.2;
// Minimum distance between two points outside the erodible disk (m); about one
// point per 0.25 m². The surround is never eroded, so it carries no sediment
// and needs no fine resolution.
const MIN_DISTANCE_SURROUND = 0.5;
// Radius (m) at which the graded transition between the disk and surround
// distances starts: at GRADE_START the distance is MIN_DISTANCE_DISK and at
// RADIUS it is already MIN_DISTANCE_SURROUND.
const GRADE_START = 20;
// Candidates tried around an active point before it is retired.
const CANDIDATES = 30;
// Seed of the random sequence.
const SEED = 2026;
// Stored coordinates are integers in units of 1 / UNITS_PER_METRE m (1 µm).
const UNITS_PER_METRE = 1_000_000;

/**
 * Minimum distance for a point at (x, z): dense inside the erodible disk,
 * sparse outside it, with a smooth transition at the disk edge.
 *
 * Args:
 *   x: horizontal coordinate (m).
 *   z: depth coordinate (m).
 *
 * Returns:
 *   The minimum distance (m) between two points, growing smoothly from
 *   MIN_DISTANCE_DISK at GRADE_START to MIN_DISTANCE_SURROUND at RADIUS.
 */
function minDistanceAt(x, z) {
    const r = Math.hypot(x, z);
    if (r >= RADIUS) return MIN_DISTANCE_SURROUND;
    const t = Math.min(1, Math.max(0, (r - GRADE_START) / (RADIUS - GRADE_START)));
    const blend = t * t * (3 - 2 * t);
    return MIN_DISTANCE_DISK + (MIN_DISTANCE_SURROUND - MIN_DISTANCE_DISK) * blend;
}

/**
 * Integer avalanche hash (lowbias32) used as a counter-based random source.
 *
 * Args:
 *   x: integer key (any 32-bit value).
 *
 * Returns:
 *   An unsigned 32-bit integer.
 */
function hashUint32(x) {
    x ^= x >>> 16;
    x = Math.imul(x, 0x7feb352d);
    x ^= x >>> 15;
    x = Math.imul(x, 0x846ca68b);
    x ^= x >>> 16;
    return x >>> 0;
}

/**
 * Evenly spaced points on the sides of the square, then its corners.
 *
 * Args:
 *   halfSize: half-side of the square (m).
 *   spacing: target spacing along a side (m).
 *
 * Returns:
 *   `{ xs, zs }` (m): each side's inner points in sequence, then the corners.
 */
function borderPoints(halfSize, spacing) {
    const segments = Math.round(2 * halfSize / spacing);
    const step = 2 * halfSize / segments;
    const xs = [], zs = [];
    // Each side runs from one corner towards the next, anticlockwise in (x, z).
    const sides = [
        k => [-halfSize + k * step, -halfSize],
        k => [halfSize, -halfSize + k * step],
        k => [halfSize - k * step, halfSize],
        k => [-halfSize, halfSize - k * step]
    ];
    for (const side of sides) {
        for (let k = 1; k < segments; k++) {
            const [x, z] = side(k);
            xs.push(x);
            zs.push(z);
        }
    }
    for (const [x, z] of [[-halfSize, -halfSize], [halfSize, -halfSize], [halfSize, halfSize], [-halfSize, halfSize]]) {
        xs.push(x);
        zs.push(z);
    }
    return { xs, zs };
}

/**
 * Bridson's Poisson-disk sampling of the open square, seeded by fixed points.
 *
 * Args:
 *   halfSize: half-side of the square (m).
 *   seeds: `{ xs, zs }`, fixed points (m), also used as the first active points.
 *   candidates: candidates tried around an active point before retiring it.
 *   seed: integer seed of the random sequence.
 *
 * Returns:
 *   `{ xs, zs }`, the new points (m), in generation order.
 */
function poissonDisk(halfSize, seeds, candidates, seed) {
    let state = hashUint32(seed);
    const random = () => {
        state = hashUint32((state + 0x9e3779b9) | 0);
        return state / 4294967296;
    };
    // A cell of side MIN_DISTANCE_DISK / sqrt(2) holds at most one point, but a
    // cell may hold several points in the sparse surround, so the grid maps a
    // cell to the list of its points instead of a single index.
    const cell = MIN_DISTANCE_DISK / Math.SQRT2;
    const size = Math.ceil(2 * halfSize / cell) + 1;
    const grid = new Map();
    const xs = [], zs = [];
    const cellOf = value => Math.min(size - 1, Math.floor((value + halfSize) / cell));
    const add = (x, z) => {
        const key = `${cellOf(z)},${cellOf(x)}`;
        const bucket = grid.get(key);
        if (bucket) bucket.push(xs.length);
        else grid.set(key, [xs.length]);
        xs.push(x);
        zs.push(z);
        return xs.length - 1;
    };
    const fits = (x, z) => {
        if (Math.abs(x) >= halfSize || Math.abs(z) >= halfSize) return false;
        const cx = cellOf(x), cz = cellOf(z);
        const d = minDistanceAt(x, z);
        // 6 cells is enough to cover the largest distance any neighbour can be
        // required from (0.5 m), even for the sparsest region.
        for (let j = Math.max(0, cz - 6); j <= Math.min(size - 1, cz + 6); j++) {
            for (let i = Math.max(0, cx - 6); i <= Math.min(size - 1, cx + 6); i++) {
                const bucket = grid.get(`${j},${i}`);
                if (!bucket) continue;
                for (const q of bucket) {
                    const required = Math.max(d, minDistanceAt(xs[q], zs[q]));
                    if ((xs[q] - x) ** 2 + (zs[q] - z) ** 2 < required * required) return false;
                }
            }
        }
        return true;
    };
    const active = seeds.xs.map((x, i) => add(x, seeds.zs[i]));
    while (active.length > 0) {
        const slot = Math.floor(random() * active.length);
        const p = active[slot];
        // Draw candidates around the active point in the annulus [d_p, 2 d_p].
        const d = minDistanceAt(xs[p], zs[p]);
        let placed = false;
        for (let attempt = 0; attempt < candidates; attempt++) {
            // Uniform in the annulus [d_p, 2 d_p] by rejection from the x-z square.
            let u, v;
            do {
                u = 2 * random() - 1;
                v = 2 * random() - 1;
            } while (u * u + v * v > 1 || u * u + v * v < 0.25);
            const x = xs[p] + 2 * d * u;
            const z = zs[p] + 2 * d * v;
            if (fits(x, z)) {
                active.push(add(x, z));
                placed = true;
                break;
            }
        }
        if (!placed) {
            active[slot] = active[active.length - 1];
            active.pop();
        }
    }
    return { xs: xs.slice(seeds.xs.length), zs: zs.slice(seeds.zs.length) };
}

/**
 * Write the data module that defines `globalThis.MESH_POINTS`.
 *
 * Args:
 *   path: output file path.
 *   params: generation parameters and group boundaries, copied into the module.
 *   points: `[x, z]` integer coordinates (µm), in vertex order.
 */
function writeModule(path, params, points) {
    const bytes = Buffer.alloc(8 * points.length);
    points.forEach(([x, z], i) => {
        bytes.writeInt32LE(x, 8 * i);
        bytes.writeInt32LE(z, 8 * i + 4);
    });
    const date = new Date().toISOString().slice(0, 10);
    const source = `// Generated on ${date} by \`node tools/generate-mesh-points.mjs\`; do not edit.
// Poisson-disk sample of the square [-${params.halfSize}, ${params.halfSize}]² m in Cartesian coordinates
// (${points.length} points): sides sampled every ${params.borderSpacing} m, minimum distance
// ${params.minDistanceDisk} m inside the ${params.radius} m disk (growing smoothly from
// ${params.gradeStart} m to the edge) and ${params.minDistanceSurround} m outside it,
// ${params.candidates} candidates, seed ${params.seed}. Order: ${params.erodibleCount} points
// inside the ${params.radius} m disk (erodible), other interior points, then the border from index
// ${params.borderStart} (sides, then corners). Coordinates are little-endian Int32 pairs (x, z) in
// micrometres, base64-encoded. A plain script (no export), so that it runs as a browser
// <script>, a side-effect import in the Worker, and in vm contexts.
(function (root) {
    const params = ${JSON.stringify(params)};
    const data = '${bytes.toString('base64')}';
    // Load-time validation, part 1: parameters and payload shape, before any
    // decoding. A corrupted or hand-edited file must fail loudly here, with a
    // clear error, rather than propagate silently as wrong coordinates.
    function validateInputs() {
        const required = ['halfSize', 'radius', 'borderSpacing', 'minDistanceDisk',
            'minDistanceSurround', 'gradeStart', 'candidates', 'seed', 'unitsPerMetre',
            'erodibleCount', 'borderStart'];
        for (const key of required) {
            if (typeof params[key] !== 'number' || !Number.isFinite(params[key])) {
                throw new Error('Mesh points: param "' + key + '" is missing or not a finite number');
            }
        }
        if (!Number.isInteger(params.erodibleCount) || !Number.isInteger(params.borderStart)) {
            throw new Error('Mesh points: erodibleCount and borderStart must be integers');
        }
        if (typeof data !== 'string' || data.length === 0 || data.length % 4 !== 0) {
            throw new Error('Mesh points: data is not a non-empty base64 string (length must be a multiple of 4)');
        }
        for (let i = 0; i < data.length; i++) {
            const c = data.charCodeAt(i);
            const isBase64 = (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) ||
                c === 43 || c === 47 || c === 61;
            if (!isBase64) throw new Error('Mesh points: data contains a non-base64 character at index ' + i);
        }
    }
    validateInputs();
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const lookup = new Uint8Array(128);
    for (let i = 0; i < alphabet.length; i++) lookup[alphabet.charCodeAt(i)] = i;
    const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
    const bytes = new Uint8Array(data.length / 4 * 3 - padding);
    for (let i = 0, j = 0; i < data.length; i += 4) {
        const word = (lookup[data.charCodeAt(i)] << 18) | (lookup[data.charCodeAt(i + 1)] << 12) |
            (lookup[data.charCodeAt(i + 2)] << 6) | lookup[data.charCodeAt(i + 3)];
        if (j < bytes.length) bytes[j++] = (word >>> 16) & 255;
        if (j < bytes.length) bytes[j++] = (word >>> 8) & 255;
        if (j < bytes.length) bytes[j++] = word & 255;
    }
    // FNV-1a of the stored bytes: part of the mesh signature, so that a
    // regenerated point set never matches saves made on another one.
    let checksum = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) checksum = Math.imul(checksum ^ bytes[i], 0x01000193) >>> 0;
    // Load-time validation, part 2: decoded payload shape, before any
    // coordinate decoding.
    function validateDecoded() {
        if (bytes.length === 0 || bytes.length % 8 !== 0) {
            throw new Error('Mesh points: decoded payload is ' + bytes.length + ' bytes, not a positive multiple of 8');
        }
        const decodedCount = bytes.length / 8;
        if (!(params.erodibleCount > 0 && params.erodibleCount <= params.borderStart &&
              params.borderStart < decodedCount)) {
            throw new Error('Mesh points: erodibleCount/borderStart out of range');
        }
        // The checksum is computed at load time, so this only checks the format
        // contract: the hex string must be exactly 8 lowercase characters.
        const checksumHex = checksum.toString(16).padStart(8, '0');
        if (!/^[0-9a-f]{8}$/.test(checksumHex)) {
            throw new Error('Mesh points: checksum is not 8-char lowercase hex');
        }
    }
    validateDecoded();
    const view = new DataView(bytes.buffer);
    const count = bytes.length / 8;
    const x = new Float64Array(count);
    const z = new Float64Array(count);
    for (let i = 0; i < count; i++) {
        // Integer / integer is correctly rounded: identical on every engine.
        x[i] = view.getInt32(8 * i, true) / params.unitsPerMetre;
        z[i] = view.getInt32(8 * i + 4, true) / params.unitsPerMetre;
    }
    root.MESH_POINTS = Object.freeze({
        params: Object.freeze(params), count, x, z,
        checksum: checksum.toString(16).padStart(8, '0')
    });
})(globalThis);
`;
    // Atomic write: a reader never sees a partial file.
    const temporary = `${path}.tmp`;
    writeFileSync(temporary, source);
    renameSync(temporary, path);
}

const border = borderPoints(HALF_SIZE, BORDER_SPACING);
const interior = poissonDisk(HALF_SIZE, border, CANDIDATES, SEED);
// Quantise before sorting, so that the disk test uses the coordinates that the
// browser and the Worker will decode.
const quantise = value => Math.round(value * UNITS_PER_METRE);
const inner = interior.xs.map((x, i) => [quantise(x), quantise(interior.zs[i])]);
const inDisk = ([x, z]) => {
    const xm = x / UNITS_PER_METRE, zm = z / UNITS_PER_METRE;
    return xm * xm + zm * zm < RADIUS * RADIUS;
};
const disk = inner.filter(inDisk);
const surround = inner.filter(point => !inDisk(point));
const edge = border.xs.map((x, i) => [quantise(x), quantise(border.zs[i])]);
const params = {
    halfSize: HALF_SIZE, radius: RADIUS, borderSpacing: BORDER_SPACING,
    minDistanceDisk: MIN_DISTANCE_DISK, minDistanceSurround: MIN_DISTANCE_SURROUND,
    gradeStart: GRADE_START,
    candidates: CANDIDATES, seed: SEED,
    unitsPerMetre: UNITS_PER_METRE,
    erodibleCount: disk.length, borderStart: disk.length + surround.length
};
const output = fileURLToPath(new URL('../js/mesh-points.js', import.meta.url));
writeModule(output, params, [...disk, ...surround, ...edge]);
console.log(`${disk.length} disk, ${surround.length} surround and ${edge.length} border points written to ${output}`);
