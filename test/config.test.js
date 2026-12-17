'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { loadConfig } = require('../src/config');

test('config.js enforces precedence: process.env > .env > config.json > defaults', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnos-cfg-test-'));
    try {
        fs.writeFileSync(
            path.join(tmpDir, 'config.json'),
            JSON.stringify({
                port: 4000,
                stationCallsign: 'FROMJSON',
                logDir: '/json/logs',
                redactIps: true
            }),
            'utf8'
        );
        fs.writeFileSync(
            path.join(tmpDir, '.env'),
            [
                '# comment line',
                'PORT=5000',
                'STATION_CALLSIGN="FROMDOTENV"',
                'REDACT_IPS=false'
            ].join('\n'),
            'utf8'
        );

        const cfg = loadConfig({
            baseDir: tmpDir,
            env: {
                PORT: '6000'
            }
        });

        assert.equal(cfg.port, 6000); // process.env wins
        assert.equal(cfg.stationCallsign, 'FROMDOTENV'); // .env beats config.json
        assert.equal(cfg.redactIps, false); // .env false overrides config.json true
        assert.equal(cfg.logDir, '/json/logs'); // config.json beats default
        assert.equal(cfg.traceLogPath, '/jnos/trace.log'); // default fallback
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
