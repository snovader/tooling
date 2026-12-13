// Packs a package as it's published, or takes the tarball that was packed
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import type { Manifest } from './manifest.ts';
import { yarn } from './process.ts';
import { checkPublishConfig, checkTarball } from './tarball.ts';

/**
 * Names a directory of tarballs that were packed already, as
 * `yarn pack --out <directory>/%s.tgz` names them. With it, `pack` returns
 * those rather than packing, so that a release's tests run on the tarballs
 * that it then publishes.
 */
export const PACKED_VARIABLE = 'SNOVADER_PACKED';

/** The file name of a package's tarball, as Yarn's `%s.tgz` names it */
export function tarballName(packageName: string): string {
    return `${packageName.replaceAll('/', '-')}.tgz`;
}

/**
 * Packs the package in a directory with Yarn into another directory, and
 * returns the tarball's path. Yarn runs the package's `prepack` script, and
 * replaces its exports and bin with those of its `publishConfig`.
 *
 * Where the environment names a directory of packed tarballs, in
 * `SNOVADER_PACKED`, returns the package's tarball there instead, and throws
 * if there's none.
 *
 * Either way, throws unless `publishConfig` exports what package.json does,
 * and unless the tarball holds every file that its manifest names.
 */
export function pack(directory: string, into: string): string {
    checkPublishConfig(directory);

    const manifest = JSON.parse(
        readFileSync(join(directory, 'package.json'), 'utf8')
    ) as Manifest;
    const tarball =
        packedTarball(manifest.name) ??
        packInto(directory, manifest.name, into);
    checkTarball(tarball);

    return tarball;
}

function packedTarball(packageName: string): string | undefined {
    const packed = process.env[PACKED_VARIABLE];
    if (!packed) {
        return undefined;
    }

    const tarball = join(packed, tarballName(packageName));
    if (!existsSync(tarball)) {
        throw new Error(
            `${PACKED_VARIABLE} names ${packed}, which has no ${tarballName(packageName)}`
        );
    }

    return tarball;
}

function packInto(
    directory: string,
    packageName: string,
    into: string
): string {
    const tarball = join(into, tarballName(packageName));
    // Without the options of a test runner that runs this, which the
    // package's build would inherit
    const env = {
        ...process.env,
        NODE_OPTIONS: undefined,
        NODE_TEST_CONTEXT: undefined
    };
    yarn(['pack', '--out', tarball], { cwd: directory, env });

    return tarball;
}
