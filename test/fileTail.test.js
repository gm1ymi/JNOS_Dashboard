'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { readTailLines } = require('../src/utils/fileTail');

test('readTailLines reads tail window without loading entire file and drops partial first line', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnos-tail-test-'));
    try {
        // Missing & empty files
        assert.deepEqual(readTailLines(path.join(tmpDir, 'missing.log'), 10), []);
        const emptyPath = path.join(tmpDir, 'empty.log');
        fs.writeFileSync(emptyPath, '', 'utf8');
        assert.deepEqual(readTailLines(emptyPath, 10), []);

        // File smaller than maxBytes returns all lines (capped by maxLines)
        const smallPath = path.join(tmpDir, 'small.log');
        fs.writeFileSync(smallPath, 'line1\nline2\nline3\n', 'utf8');
        assert.deepEqual(readTailLines(smallPath, 2, 4096), ['line2', 'line3']);
        assert.deepEqual(readTailLines(smallPath, 10, 4096), ['line1', 'line2', 'line3']);

        // File larger than maxBytes drops the truncated first line cleanly
        const bigPath = path.join(tmpDir, 'big.log');
        const allLines = [];
        for (let i = 1; i <= 500; i++) {
            allLines.push(`LINE_${String(i).padStart(4, '0')}_PAYLOAD_PADDING_1234567890`);
        }
        fs.writeFileSync(bigPath, allLines.join('\n') + '\n', 'utf8');

        const tailed = readTailLines(bigPath, 10, 1024);
        assert.equal(tailed.length, 10);
        assert.equal(tailed[0], 'LINE_0491_PAYLOAD_PADDING_1234567890');
        assert.equal(tailed[9], 'LINE_0500_PAYLOAD_PADDING_1234567890');
        for (const l of tailed) {
            assert.match(l, /^LINE_\d{4}_PAYLOAD_PADDING_1234567890$/);
        }
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
