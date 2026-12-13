#!/usr/bin/env node
// Checks the tarballs that the arguments name, as a release does before it
// publishes them: each has to hold the files that its package.json names
import { resolve } from 'node:path';
import process from 'node:process';
import { checkTarball } from './tarball.ts';

const paths = process.argv.slice(2);
if (paths.length === 0) {
    console.error('Usage: check-tarball <tarball>...');
    process.exitCode = 2;
}

for (const path of paths) {
    try {
        const { manifest, files } = checkTarball(resolve(path));
        console.log(
            `${manifest.name}@${manifest.version ?? ''}: ${files.length} files, ` +
                'with each that package.json names'
        );
    } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    }
}
