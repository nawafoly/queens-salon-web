import { existsSync as testIndexExists } from 'node:fs';
import { fileURLToPath as testIndexFilePath } from 'node:url';

function resolveDirectoryIndexForTests(specifier, context) {
  if (
    !context.parentURL ||
    !context.parentURL.startsWith('file:') ||
    !(specifier.startsWith('./') || specifier.startsWith('../'))
  ) {
    return null;
  }

  const directory = new URL(
    specifier.endsWith('/') ? specifier : `${specifier}/`,
    context.parentURL
  );

  for (const filename of [
    'index.ts',
    'index.tsx',
    'index.js',
    'index.mjs',
  ]) {
    const candidate = new URL(filename, directory);

    if (testIndexExists(testIndexFilePath(candidate))) {
      return candidate.href;
    }
  }

  return null;
}

import { registerHooks } from "node:module";
import { existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { extname, resolve, sep } from "node:path";

const sourceRoot = resolve(process.cwd(), "src") + sep;

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      try {
        return nextResolve(specifier, context);
      } catch (error) {
        if (error?.code !== 'ERR_UNSUPPORTED_DIR_IMPORT') {
          throw error;
        }

        const indexUrl = resolveDirectoryIndexForTests(
          specifier,
          context
        );

        if (!indexUrl) {
          throw error;
        }

        return nextResolve(indexUrl, context);
      }
    } catch (error) {
      if (error?.code !== "ERR_MODULE_NOT_FOUND") {
        throw error;
      }

      if (
        !context.parentURL?.startsWith("file:") ||
        !(
          specifier.startsWith("./") ||
          specifier.startsWith("../")
        ) ||
        extname(specifier)
      ) {
        throw error;
      }

      const target = new URL(
        specifier,
        context.parentURL
      );

      const targetPath = fileURLToPath(target);

      if (!targetPath.startsWith(sourceRoot)) {
        throw error;
      }

      const candidates = [
        `${target.href}.ts`,
        `${target.href}.tsx`,
        `${target.href}/index.ts`,
        `${target.href}/index.tsx`
      ];

      for (const candidate of candidates) {
        const candidatePath = fileURLToPath(candidate);

        if (
          existsSync(candidatePath) &&
          statSync(candidatePath).isFile()
        ) {
          return nextResolve(candidate, context);
        }
      }

      throw error;
    }
  }
});
