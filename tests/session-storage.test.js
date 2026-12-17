const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// The browser session must end when the tab closes, so the token must never be
// written to localStorage (which survives tab close). Guard against regressions.
const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

test('session token is stored in sessionStorage, not localStorage', () => {
    const tokenWrites = src.split('\n').filter((line) => /kahungu_token/.test(line) && !/^\s*\/\//.test(line));
    const offenders = tokenWrites.filter((line) => /localStorage/.test(line) && !/localStorage\.removeItem/.test(line));
    assert.deepEqual(offenders, []);
    assert.match(src, /sessionStorage\.setItem\('kahungu_token'/);
    assert.match(src, /sessionStorage\.getItem\('kahungu_token'\)/);
});

test('sign-in always opens the Overview', () => {
    assert.match(src, /function enterApp[\s\S]*?switchView\('overview'\)/);
});
