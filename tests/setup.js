require('dotenv').config();
const appDatabase = process.env.DB_NAME || 'order_routing_db';
const testDatabase = 'furnishka_qa_audit';

if (appDatabase === testDatabase) {
    throw new Error('Refusing to run tests: DB_NAME points to the isolated QA database');
}

process.env.APP_DB_NAME = appDatabase;
process.env.DB_NAME = testDatabase;
process.env.DB_POOL_MAX = '1';
