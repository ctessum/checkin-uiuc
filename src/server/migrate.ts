import { connectPostgres } from './db.ts';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('Set DATABASE_URL.');
const connection = connectPostgres(url);
await connection.migrate();
await connection.close();
console.log('Database is up to date.');
