require('dotenv').config();
const { createApp } = require('../src/app');
const db = require('../src/config/db');

const app = createApp();

module.exports = async (req, res) => {
    await db.initDb();
    return app(req, res);
};
