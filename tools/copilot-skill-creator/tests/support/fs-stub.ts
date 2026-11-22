import { createRequire, syncBuiltinESMExports } from "node:module";
import path from "node:path";

type AnyFunction = (...args: unknown[]) => unknown;

const requireBuiltin = createRequire(import.meta.url);

/**
 * Replaces one function of a built-in module for every module that imports it, until the returned
 * function is called. The wrapper receives the original, so it can record a call and pass it on.
 */
function stubBuiltin(
  moduleName: string,
  name: string,
  wrap: (original: AnyFunction) => AnyFunction,
): () => void {
  const builtin = requireBuiltin(moduleName) as Record<string, AnyFunction | undefined>;
  const original = builtin[name];
  if (original === undefined) throw new Error(`${moduleName} has no function ${name}`);
  builtin[name] = wrap(original);
  syncBuiltinESMExports();
  return () => {
    builtin[name] = original;
    syncBuiltinESMExports();
  };
}

/**
 * Replaces one `node:fs/promises` function for every module that imports it, until the returned
 * function is called. Used to show that code did, or did not, reach the file system.
 */
export function stubFsPromises(
  name: string,
  wrap: (original: AnyFunction) => AnyFunction,
): () => void {
  return stubBuiltin("node:fs/promises", name, wrap);
}

/** The same for a function of `node:fs` that does not return a promise, such as `rmSync`. */
export function stubFsSync(name: string, wrap: (original: AnyFunction) => AnyFunction): () => void {
  return stubBuiltin("node:fs", name, wrap);
}

/**
 * Makes removing a folder that sits directly under `root` fail with EBUSY, as it does on Windows
 * while a process still holds a file inside it. The folder stays where it is. Removals deeper
 * down, and everything else, pass through, so a test can still look inside what it made.
 */
export function failRemovalUnder(root: string): { attempts: string[]; restore: () => void } {
  const attempts: string[] = [];
  const base = path.resolve(root);
  const restore = stubFsPromises("rm", (original) => async (target, ...rest) => {
    const relative = path.relative(base, path.resolve(String(target)));
    const directChild =
      relative !== "" &&
      !relative.startsWith("..") &&
      !path.isAbsolute(relative) &&
      !relative.includes(path.sep);
    if (!directChild) return original(target, ...rest);
    attempts.push(String(target));
    throw Object.assign(new Error(`EBUSY: resource busy or locked, rmdir '${String(target)}'`), {
      code: "EBUSY",
    });
  });
  return { attempts, restore };
}

/**
 * Records the first argument of every `realpath` call. A path that starts with two separators (a
 * UNC or device path; the code under test strips `\\?\` before it asks) is answered "not found"
 * without being looked up, so a test can never reach the network, even when the code is wrong.
 */
export function recordRealpathCalls(): { calls: string[]; restore: () => void } {
  const calls: string[] = [];
  const restore = stubFsPromises("realpath", (original) => async (target, ...rest) => {
    const text = String(target);
    calls.push(text);
    if (/^[\\/]{2}/.test(text)) {
      throw Object.assign(new Error(`ENOENT: not looked up by the test: ${text}`), {
        code: "ENOENT",
      });
    }
    return original(target, ...rest);
  });
  return { calls, restore };
}
