#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { listTestFiles, scanAnnotations } from './lib/annotations.js';
import { scanFeatures } from './lib/gherkin.js';
import { evaluate, validateMapShape } from './lib/map.js';
import { formatFindings, formatSummary, renderMatrix } from './lib/report.js';
import { buildSurface, diffSurfaces, serializeSurface } from './lib/surface.js';
import { readProviderSchema } from './lib/terraform.js';

/** The tool's README, which the generated matrix links to. */
const README = path.join(path.dirname(fileURLToPath(import.meta.url)), 'README.md');

/** No provider schema: the map describes a product through its feature files only. */
const NO_SURFACE = Object.freeze({ provider: '' });

export const USAGE = `Usage: node .gemini/tools/productmap/cli.js <command> [options]

Keeps a product map honest: every use case in the included feature files must be run by a test of
its tier, and the committed coverage matrix must be current. For a terraform provider (a map with a
"surface"), every entry point in the provider schema must also be mapped, every lifecycle
permutation the map derives must have an annotated test, and the committed surface must be current.
Exits 0 on pass, 1 on findings or stale files, and 2 on usage or configuration errors.

Commands:
  surface             Regenerate the surface file from the provider schema (provider maps only)
  matrix              Regenerate the coverage matrix
  check               Evaluate the map against the surface and the test annotations, and verify
                      that the matrix is current

Options:
  --root <dir>        Repository root (default: current directory)
  --map <file>        Product map, relative to the root (default: product-map/map.json)
  --schema <file>     surface: read \`terraform providers schema -json\` output from a file instead of
                      running terraform against the locally built provider
  --terraform <bin>   surface: terraform executable (default: terraform)
  --check             surface: fail if the committed surface is stale instead of rewriting it
  -h, --help          Show this help
`;

/**
 * Command-line entry point.
 * @param {string[]} argv - Arguments after the script name
 * @param {{ stdout: { write: (s: string) => void }, stderr: { write: (s: string) => void }, cwd: string }} io
 * @param {{ readProviderSchema?: typeof readProviderSchema }} [deps] - Injected by tests
 * @returns {Promise<number>} Process exit code
 */
export async function main(argv, io, deps = {}) {
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        root: { type: 'string' },
        map: { type: 'string' },
        schema: { type: 'string' },
        terraform: { type: 'string' },
        check: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    }));
  } catch (err) {
    io.stderr.write(`productmap: ${err.message}\n\n${USAGE}`);
    return 2;
  }
  if (values.help) {
    io.stdout.write(USAGE);
    return 0;
  }
  const command = positionals[0];
  if (positionals.length !== 1 || !['surface', 'matrix', 'check'].includes(command)) {
    io.stderr.write(`productmap: expected one command (surface, matrix or check)\n\n${USAGE}`);
    return 2;
  }

  let ctx;
  try {
    ctx = loadContext(path.resolve(io.cwd, values.root ?? '.'), values.map ?? 'product-map/map.json');
  } catch (err) {
    io.stderr.write(`productmap: ${err.message}\n`);
    return 2;
  }

  try {
    if (command === 'surface') {
      return await surfaceCommand(ctx, values, io, deps.readProviderSchema ?? readProviderSchema);
    }
    const surface = ctx.surfacePath ? readJson(ctx.surfacePath, 'surface') : NO_SURFACE;
    const files = listTestFiles(ctx.root, ctx.map.tests);
    const features = ctx.map.features ? scanFeatures(ctx.root, listTestFiles(ctx.root, ctx.map.features)) : [];
    const evaluation = evaluate({ map: ctx.map, surface, annotations: scanAnnotations(ctx.root, files), features });
    const { findings, coverage } = evaluation;
    const matrix = renderMatrix({
      map: ctx.map,
      surface,
      coverage,
      features: evaluation.features,
      mapPath: ctx.mapRel,
      readmeLink: toPosix(path.relative(path.dirname(ctx.matrixPath), README)),
      regenerate: ctx.regenerate,
    });
    if (command === 'matrix') {
      fs.writeFileSync(ctx.matrixPath, matrix);
      io.stdout.write(`productmap: wrote ${toPosix(path.relative(ctx.root, ctx.matrixPath))}\n`);
      return 0;
    }
    io.stdout.write(formatFindings(findings));
    io.stdout.write(formatSummary(coverage));
    const stale = !fs.existsSync(ctx.matrixPath) || fs.readFileSync(ctx.matrixPath, 'utf8') !== matrix;
    if (stale) {
      io.stdout.write(
        `productmap: ${toPosix(path.relative(ctx.root, ctx.matrixPath))} is stale; run \`${ctx.regenerate}\`\n`,
      );
    }
    const pass = findings.length === 0 && !stale;
    io.stdout.write(`RESULT: ${pass ? 'PASS' : 'FAIL'}\n`);
    return pass ? 0 : 1;
  } catch (err) {
    io.stderr.write(`productmap: ${err.message}\n`);
    return 2;
  }
}

async function surfaceCommand(ctx, values, io, readSchema) {
  if (!ctx.surfacePath) {
    throw new Error('the product map names no surface file, so there is no provider schema to read');
  }
  const source = ctx.map.provider?.source;
  if (typeof source !== 'string' || source === '') {
    throw new Error('the product map must name the provider in provider.source');
  }
  const schema =
    values.schema === undefined
      ? await readSchema({
          source,
          providerDir: insideRoot(ctx.root, ctx.root, ctx.map.provider.directory ?? 'bin', 'provider directory'),
          terraform: values.terraform,
        })
      : readJson(path.resolve(io.cwd, values.schema), 'schema');
  const surface = buildSurface(schema, source);
  const surfaceRel = toPosix(path.relative(ctx.root, ctx.surfacePath));
  if (!values.check) {
    fs.writeFileSync(ctx.surfacePath, serializeSurface(surface));
    io.stdout.write(`productmap: wrote ${surfaceRel}\n`);
    return 0;
  }
  const committed = fs.existsSync(ctx.surfacePath) ? readJson(ctx.surfacePath, 'surface') : { provider: '' };
  const diff = diffSurfaces(committed, surface);
  if (diff.length === 0) {
    io.stdout.write(`productmap: ${surfaceRel} is current\n`);
    return 0;
  }
  io.stdout.write(
    `productmap: ${surfaceRel} is stale; run \`${ctx.regenerate}\`:\n${diff.map((d) => `  ${d}\n`).join('')}`,
  );
  return 1;
}

/**
 * Loads the map and resolves the files it refers to.
 * @param {string} root
 * @param {string} mapRel
 */
export function loadContext(root, mapRel) {
  const mapPath = path.resolve(root, mapRel);
  const map = readJson(mapPath, 'product map');
  validateMapShape(map);
  const dir = path.dirname(mapPath);
  return {
    root,
    map,
    mapRel: toPosix(path.relative(root, mapPath)),
    surfacePath: map.surface === undefined ? undefined : insideRoot(root, dir, map.surface, 'surface file'),
    matrixPath: insideRoot(root, dir, map.matrix ?? 'MATRIX.md', 'matrix file'),
    regenerate: map.regenerate ?? 'make productmap',
  };
}

/**
 * Resolves a path that the product map names and rejects one outside the repository root. The
 * map is repository data, so a path in it must not make the tool read or write files elsewhere.
 * Symbolic links are followed: the real path of the target (or of its nearest existing ancestor,
 * for a file the tool is about to create) must be inside the real path of the root.
 * @param {string} root - Repository root
 * @param {string} base - Directory the path is relative to
 * @param {string} rel - Path from the map
 * @param {string} what - What the path names, for the error message
 * @returns {string} The resolved path
 */
export function insideRoot(root, base, rel, what) {
  const resolved = path.resolve(base, rel);
  const fromRoot = path.relative(realPath(root), realPath(resolved));
  if (fromRoot === '..' || fromRoot.startsWith(`..${path.sep}`) || path.isAbsolute(fromRoot)) {
    throw new Error(`the product map's ${what} ${rel} is outside the repository root ${root}`);
  }
  return resolved;
}

/**
 * Returns the real path of p, resolving symbolic links in its nearest existing ancestor when p
 * does not exist yet. The filesystem root always exists, so the walk ends.
 * @param {string} p - An absolute path
 * @returns {string}
 */
function realPath(p) {
  const rest = [];
  let current = p;
  while (!fs.existsSync(current)) {
    rest.unshift(path.basename(current));
    current = path.dirname(current);
  }
  return path.join(fs.realpathSync(current), ...rest);
}

function readJson(file, what) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`cannot read the ${what} ${file}: ${err.message}`, { cause: err });
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`the ${what} ${file} is not valid JSON: ${err.message}`, { cause: err });
  }
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

/**
 * Reports whether this module is the process entry point (symlink-safe).
 * @param {string} moduleUrl
 * @param {string | undefined} entry - `process.argv[1]`
 * @returns {boolean}
 */
export function isMainModule(moduleUrl, entry) {
  if (!entry || !fs.existsSync(entry)) {
    return false;
  }
  return fs.realpathSync(fileURLToPath(moduleUrl)) === fs.realpathSync(entry);
}

if (isMainModule(import.meta.url, process.argv[1])) {
  process.exitCode = await main(process.argv.slice(2), {
    stdout: process.stdout,
    stderr: process.stderr,
    cwd: process.cwd(),
  });
}
