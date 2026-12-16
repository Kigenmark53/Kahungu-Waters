require('dotenv').config();
const { createApp } = require('./src/app');
const db = require('./src/config/db');

const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '0.0.0.0';

const app = createApp();

if (require.main === module) {
    db.initDb()
        .then(() => {
            app.listen(PORT, HOST, () => {
                console.log(`🚀 Kahungu Water Supplies Console running on http://${HOST}:${PORT} [DB: ${db.getDbMode()}]`);
            });
        })
        .catch((err) => {
            console.error('❌ Failed to initialize application:', err);
            process.exit(1);
        });
}

module.exports = app;
