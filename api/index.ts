import { createApiApp } from '../server/app.js';

// Vercel Serverless Function entrypoint exporting the Express app without calling app.listen()
const app = createApiApp();

export default app;
