require('dotenv').config();
const app = require('./app');

const port = Number(process.env.PORT || 3000);
const server = app.listen(port, () => {
    console.log(`Order Routing API listening on port ${port}`);
});

function shutdown() {
    server.close(() => {
        const { pool } = require('./repositories/db');
        pool.end().then(() => process.exit(0));
    });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
