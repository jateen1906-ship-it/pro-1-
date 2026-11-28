import cluster from 'cluster';
import os from 'os';

/**
 * Multi-core mode.
 * IMPORTANT: game rooms live in each worker's memory. Running several workers
 * requires a load balancer with sticky sessions (e.g. NGINX ip_hash) AND
 * REDIS_ENABLED=true, otherwise players in the same room can land on different
 * workers. For most deployments (Render/Railway/Fly free tier) use `npm start`.
 */
const numWorkers = parseInt(process.env.WEB_CONCURRENCY || os.cpus().length, 10);

if (cluster.isPrimary) {
  if (process.env.REDIS_ENABLED !== 'true') {
    console.warn('[Cluster] WARNING: REDIS_ENABLED is not true. Rooms will NOT be shared between workers.');
  }
  console.log(`[Cluster] Primary ${process.pid} starting ${numWorkers} workers...`);
  for (let i = 0; i < numWorkers; i++) cluster.fork();

  cluster.on('exit', (worker, code) => {
    console.warn(`[Cluster] Worker ${worker.process.pid} exited (code ${code}). Respawning...`);
    cluster.fork();
  });
} else {
  import('./server.js');
}
