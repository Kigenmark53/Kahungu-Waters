const test = require('node:test');
const assert = require('node:assert/strict');
const { streamType, STREAM_TYPE } = require('../lib/revenue');

test('revenue streams: meter payments and direct sales are income, new connections are expense', () => {
    assert.equal(streamType('Meter Payments'), 'income');
    assert.equal(streamType('Direct Sales'), 'income');
    assert.equal(streamType('New Connections'), 'expense');
    assert.equal(streamType('  New Connections  '), 'expense');
    assert.deepEqual(STREAM_TYPE, {
        'Direct Sales': 'income',
        'Meter Payments': 'income',
        'New Connections': 'expense'
    });
});
