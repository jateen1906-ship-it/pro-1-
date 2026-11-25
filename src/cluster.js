import cluster from 'cluster';
import os from 'os';
import { fileURLToPath } from 'url';
import path from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const numCPUs = os.cpus().length;

if (cluster.isPrimary) {
  console.log(`[Master Cluster] Primary process PID: ${process.pid} is spinning up ${numCPUs} worker threads...`);
  console.log(`[Master Cluster] Multi-core load balancing active.`);

  // Fork workers
  for (let i = 0; i < numCPUs; i++) {
    cluster.fork();
  }

  cluster.on('exit', (worker, code, signal) => {
    console.warn(`[Master Cluster] Worker ${worker.process.pid} died (code: ${code}). Respawning replacement worker...`);
    cluster.fork();
  });
} else {
  // Worker process imports and boots the server
  import('./server.js');
}
