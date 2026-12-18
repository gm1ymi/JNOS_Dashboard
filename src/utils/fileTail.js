'use strict';

const fs = require('fs');

const DEFAULT_MAX_BYTES = 64 * 1024; // 64 KB

/**
 * Reads only the trailing chunk (up to maxBytes) of a file so startup seeding
 * stays O(maxBytes) instead of loading multi-megabyte log files into memory.
 * Drops any partial first line when reading from a non-zero byte offset.
 */
function readTailLines(filePath, maxLines = 50, maxBytes = DEFAULT_MAX_BYTES) {
    if (!filePath || !fs.existsSync(filePath)) return [];

    let fd = null;
    try {
        fd = fs.openSync(filePath, 'r');
        const st = fs.fstatSync(fd);
        if (!st.isFile() || st.size === 0) return [];

        const readLen = Math.min(st.size, Math.max(1, maxBytes));
        const offset = Math.max(0, st.size - readLen);
        const buf = Buffer.allocUnsafe(readLen);

        let totalRead = 0;
        while (totalRead < readLen) {
            const bytesRead = fs.readSync(fd, buf, totalRead, readLen - totalRead, offset + totalRead);
            if (bytesRead <= 0) break;
            totalRead += bytesRead;
        }

        let text = buf.toString('utf8', 0, totalRead);
        if (offset > 0) {
            const firstNewline = text.indexOf('\n');
            if (firstNewline === -1) return [];
            text = text.slice(firstNewline + 1);
        }

        const lines = text.split(/\r?\n/).filter((l) => l.length > 0);
        return maxLines > 0 ? lines.slice(-maxLines) : lines;
    } catch (err) {
        console.error(`Failed to read tail of ${filePath}:`, err.message);
        return [];
    } finally {
        if (fd !== null) {
            try {
                fs.closeSync(fd);
            } catch {
                // ignore close errors
            }
        }
    }
}

module.exports = {
    DEFAULT_MAX_BYTES,
    readTailLines
};
