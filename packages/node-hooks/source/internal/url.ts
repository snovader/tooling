import path from 'node:path/posix';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The hooks run for every module, so the common case of a plain URL or path
// is converted with string operations rather than by parsing a URL.
const fileExtensionPattern = /(\.[^#./?]+)(?:$|\?|#)/;
const searchOrTrailingHashPattern = /\?|#$/;
const encodedUrlPattern = /\?|#|%/;
const uncRootPattern = /^\/\/[^/]*\/[^/]*/;

const isWindows = process.platform === 'win32';

// An absolute path that a URL keeps as it is, which on Windows is on a drive
const plainPathPattern = isWindows ? /^[A-Za-z]:\/[/:\w.-]*$/ : /^\/[/:\w.-]*$/;

export function extnameFromUrl(urlString: string): string {
    return fileExtensionPattern.exec(urlString)?.[1] ?? '';
}

export function isFileUrl(urlString: string): boolean {
    return urlString.startsWith('file:');
}

export function isRelativeOrAbsoluteSpecifier(specifier: string): boolean {
    return specifier[0] === '.' || specifier[0] === '/' || isFileUrl(specifier);
}

/**
 * Converts a file URL to a path with forward slashes, which `node:path/posix`
 * handles on every platform: `/dir/file`, or on Windows `C:/dir/file` and
 * `//server/share/file`. Search and hash are dropped.
 */
export function fileUrlToPath(urlString: string): string {
    // A plain URL without a host, which on Windows starts with a drive letter
    if (
        urlString.startsWith('file:///') &&
        !encodedUrlPattern.test(urlString)
    ) {
        if (!isWindows) {
            return urlString.slice('file://'.length);
        }

        if (urlString[9] === ':') {
            return urlString.slice('file:///'.length);
        }
    }

    // Node decodes the URL, finds a UNC share in a host, and rejects a Windows
    // path without a drive letter or a host on POSIX
    return normalizePath(fileURLToPath(urlString, { windows: isWindows }));
}

/**
 * Measures the root of a path from `fileUrlToPath`, which is the last
 * directory that a walk up its parents reaches: `/`, or on Windows a drive's
 * `C:` or a UNC share's `//server/share`.
 */
export function pathRootLength(filePath: string): number {
    if (!isWindows) {
        return 1;
    }

    if (filePath[1] === ':') {
        return 2;
    }

    return uncRootPattern.exec(filePath)?.[0].length ?? filePath.length;
}

/**
 * The parent of a path from `fileUrlToPath`, or undefined at its root. Past a
 * Windows root, `path.dirname` would give the relative `.`, which names the
 * working directory.
 */
export function parentDirectory(filePath: string): string | undefined {
    const parent = path.dirname(filePath);
    if (parent === filePath || parent.length < pathRootLength(filePath)) {
        return undefined;
    }

    return parent;
}

/**
 * The directory that a URL, or a path from `fileUrlToPath`, resolves relative
 * references from: itself where it ends with `/`, as the working directory's
 * URL does, without the slash, and otherwise its parent, as `path.dirname`
 * gives it. A Windows root keeps its slash.
 */
export function directoryOf(urlOrPath: string): string {
    return urlOrPath[urlOrPath.length - 1] === '/'
        ? trimTrailingSlash(urlOrPath)
        : path.dirname(urlOrPath);
}

/**
 * Calls `visit` with a directory from `fileUrlToPath`, and then with each of
 * its parents up to the root, until it gives a result other than undefined,
 * which it returns
 */
export function findUp<T>(
    directory: string,
    visit: (directory: string) => T | undefined
): T | undefined {
    let current: string | undefined = directory;

    while (current !== undefined) {
        const result = visit(current);
        if (result !== undefined) {
            return result;
        }

        current = parentDirectory(current);
    }

    return undefined;
}

/**
 * Resolves a relative path against a directory from `fileUrlToPath`, as
 * `path.resolve` does: without `.` and `..` segments, which stop at the root,
 * and without a trailing slash
 */
export function resolvePath(directory: string, relativePath: string): string {
    const rootLength = pathRootLength(directory);
    const resolved = path.join('/', directory.slice(rootLength), relativePath);

    // A Windows root has no slash of its own to keep
    return trimTrailingSlash(
        rootLength === 1
            ? resolved
            : `${directory.slice(0, rootLength)}${resolved}`
    );
}

/**
 * Removes a path's trailing slash, except at a root, so that it compares
 * with `path.dirname`'s results
 */
export function trimTrailingSlash(filePath: string): string {
    if (
        filePath.length > pathRootLength(filePath) &&
        filePath[filePath.length - 1] === '/'
    ) {
        return filePath.slice(0, -1);
    }

    return filePath;
}

/**
 * Joins a directory from `fileUrlToPath` and a relative path with a slash.
 * `path.join` would turn the `//` of a UNC share into `/`.
 */
export function joinPath(directory: string, relativePath: string): string {
    return `${directory === '/' ? '' : directory}/${relativePath}`;
}

/**
 * The working directory, with forward slashes. It's read on each call, since
 * a process can change it.
 */
export function workingDirectory(): string {
    return normalizePath(process.cwd());
}

export function pathToFileUrl(filePath: string): string {
    const normalizedPath = normalizePath(filePath);

    if (plainPathPattern.test(normalizedPath)) {
        return isWindows
            ? `file:///${normalizedPath}`
            : `file://${normalizedPath}`;
    }

    // Node drops the trailing slash of a UNC path with forward slashes
    return pathToFileURL(
        isWindows ? normalizedPath.replaceAll('/', '\\') : normalizedPath,
        { windows: isWindows }
    ).href;
}

/**
 * Carries a specifier's search and hash over to the URL it resolved to. A
 * subpath import has none: its `#`, and any `?` or `#` after it, are part of
 * the key that it looks up in `imports`.
 */
export function appendUrlSearchAndHash(
    urlString: string,
    specifier: string,
    base?: string
): string {
    if (specifier[0] !== '#' && searchOrTrailingHashPattern.test(specifier)) {
        const parsedUrl = URL.parse(specifier, base);
        if (parsedUrl?.search || parsedUrl?.hash) {
            const url = new URL(
                `${parsedUrl.search}${parsedUrl.hash}`,
                urlString
            );
            return url.href;
        }
    }

    return urlString;
}

/**
 * Turns a Windows path's backslashes into forward slashes. Elsewhere a
 * backslash belongs to a file name, and the path stays as it is.
 */
export function normalizePath(filePath: string): string {
    return isWindows ? filePath.replaceAll('\\', '/') : filePath;
}
